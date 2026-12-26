import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import { deviceConfirmKeyResetCommand } from "../src/cli/commands/device-confirm-key-reset.ts";
import type { RequestError } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import {
  CONFIRM_KEY_FILE,
  createConfirmKey,
  readConfirmKey,
  unlockConfirmKey,
} from "../src/confirm-key.ts";
import { CONFIRM_KEY_RESET_FILE, parseResetFile, readResetFile } from "../src/confirm-key-reset.ts";
import { deviceKey } from "../src/device-key.ts";
import { LAN_PIN, Sandbox } from "./helpers.ts";

// `batolin device confirm-key reset --local` (4.13, 5.11 "忘了口令"): a new confirm key on the
// hub machine's member device, the old one kept renamed, and the reset file for the hub.

const OLD = "the passphrase forgotten";
const NEW = "a passphrase made again";

function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-reset-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A device joined to a LAN hub with a confirm key under OLD; the command run on it. */
function device(t: TestContext, o: { joined?: boolean } = {}) {
  const sb = new Sandbox(t);
  const key = deviceKey(sb.home);
  if (o.joined !== false) {
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:7443",
      device_id: key.thumbprint,
      device_name: "box",
      ...LAN_PIN,
    });
  }
  createConfirmKey(sb.home, OLD);
  const passFile = join(tempDir(t), "pass");
  writeFileSync(passFile, `${NEW}\n`, { mode: 0o600 });
  const run = async (
    values: Record<string, unknown>,
    deps: Parameters<typeof deviceConfirmKeyResetCommand>[0] = {},
    env: NodeJS.ProcessEnv = {},
  ) => {
    const results: unknown[] = [];
    const ctx = {
      env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin", ...env },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: true,
      inHostSession: async () => false,
      language: async () => "en" as const,
      connect: async () => {
        throw new Error("not used");
      },
      emit: (r: unknown) => results.push(r),
      readStdin: async () => "",
    } as unknown as CommandContext;
    const code = await deviceConfirmKeyResetCommand(deps).run(ctx, {
      values: { "passphrase-file": passFile, ...values } as never,
      positionals: [],
    });
    return { code, results };
  };
  const oldText = readFileSync(join(sb.home, CONFIRM_KEY_FILE), "utf8");
  return { sb, key, run, oldText };
}

describe("batolin device confirm-key reset --local (5.11)", () => {
  // Fails if the new key is not under the new passphrase, the old one is removed rather than
  // kept renamed (only the owner's), or the reset file does not hold this device and the new
  // key's public half, only the owner's.
  it("a new key; the old one kept renamed; the reset file", async (t) => {
    const d = device(t);
    // One time for both runs: the second one's backup must not take the first one's name.
    const at = new Date("2026-12-13T03:15:00.000Z");
    const done = await d.run({ local: true, yes: true }, { now: () => at });
    assert.equal(done.code, EXIT.ok);
    const now = readConfirmKey(d.sb.home);
    assert.ok(now !== null);
    unlockConfirmKey(now, NEW);
    assert.throws(() => unlockConfirmKey(now, OLD));
    const backups = readdirSync(d.sb.home).filter((f) =>
      /^confirm-key\.replaced-.*\.json$/.test(f),
    );
    assert.equal(backups.length, 1);
    const backup = join(d.sb.home, backups[0] as string);
    assert.equal(readFileSync(backup, "utf8"), d.oldText, "the old key, as it was");
    assert.equal(statSync(backup).mode & 0o777, 0o600);
    const reset = readResetFile(join(d.sb.home, CONFIRM_KEY_RESET_FILE));
    assert.ok(typeof reset !== "string", String(reset));
    assert.equal(reset.device_id, d.key.thumbprint);
    assert.deepEqual(reset.public_jwk, now.public_jwk);
    assert.equal(statSync(join(d.sb.home, CONFIRM_KEY_RESET_FILE)).mode & 0o777, 0o600);
    const result = done.results[0] as Record<string, unknown>;
    assert.equal(result["state"], "reset");
    assert.equal(result["reset_file"], join(d.sb.home, CONFIRM_KEY_RESET_FILE));
    // Again: another backup, the first kept.
    await d.run({ local: true, yes: true }, { now: () => at });
    assert.equal(
      readdirSync(d.sb.home).filter((f) => /^confirm-key\.replaced-.*\.json$/.test(f)).length,
      2,
    );
  });

  // Fails if the key is replaced without the person's yes: not asked, said no, or --yes missing
  // out of a terminal.
  it("asked first; no, or no --yes out of a terminal: nothing changed", async (t) => {
    const d = device(t);
    const questions: string[] = [];
    const no = await d.run(
      { local: true },
      {
        ask: async (q) => {
          questions.push(q);
          return false;
        },
      },
    );
    assert.equal(no.code, EXIT.ok);
    assert.match(questions[0] ?? "", /confirms nothing/);
    await assert.rejects(d.run({ local: true }), UsageError);
    assert.equal(readFileSync(join(d.sb.home, CONFIRM_KEY_FILE), "utf8"), d.oldText);
    assert.ok(!readdirSync(d.sb.home).includes(CONFIRM_KEY_RESET_FILE));
  });

  // Fails if a session, a device not joined to a LAN hub, neither --local nor --code, or both, gets
  // further.
  it("refused: a session, not joined, neither --local nor --code, both", async (t) => {
    const d = device(t);
    await assert.rejects(
      d.run({ local: true, yes: true }, {}, { CLAUDE_CODE_SESSION_ID: "s" }),
      (e: RequestError) => e.code === "not_allowed",
    );
    await assert.rejects(d.run({ yes: true }), UsageError);
    await assert.rejects(d.run({ local: true, yes: true, code: "x" }), UsageError);
    const n = device(t, { joined: false });
    await assert.rejects(
      n.run({ local: true, yes: true }),
      (e: RequestError) => e.code === "not_found",
    );
    assert.equal(readFileSync(join(d.sb.home, CONFIRM_KEY_FILE), "utf8"), d.oldText);
  });
});

describe("the reset file (5.11)", () => {
  // Fails if a reset file with other keys, another version, a device id or key not of their form
  // is taken.
  it("its four keys, each of its form", () => {
    const good = {
      version: 1,
      device_id: "A".repeat(43),
      public_jwk: (() => {
        const { kty, crv, x, y } = generateKeyPairSync("ec", {
          namedCurve: "P-256",
        }).publicKey.export({
          format: "jwk",
        });
        return { kty, crv, x, y };
      })(),
      created: "2026-12-13T00:00:00.000Z",
    };
    assert.equal(typeof parseResetFile(JSON.stringify(good)), "object", "the good one");
    for (const [what, file] of [
      ["another key", { ...good, extra: 1 }],
      ["version 2", { ...good, version: 2 }],
      ["a short id", { ...good, device_id: "A" }],
      ["no created", { ...good, created: "x" }],
      ["a key not P-256", { ...good, public_jwk: { kty: "EC", crv: "P-256", x: "", y: "" } }],
    ] as const) {
      assert.equal(typeof parseResetFile(JSON.stringify(file)), "string", what);
    }
    assert.equal(typeof parseResetFile("{"), "string");
  });
});
