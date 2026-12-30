// The first confirm key of a computer let in with an invitation (5.11 "第一把确认密钥"): made, registered,
// and told from one that was lost. The hub is a stand-in. Each test says what makes it fail.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { devicePassphraseCommand } from "../src/cli/commands/device-passphrase.ts";
import { noPassphraseYet } from "../src/cli/commands/doctor.ts";
import { whyNoKey } from "../src/cli/no-confirm-key.ts";
import { RequestError } from "../src/client.ts";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { CONFIRM_KEY_FILE, readConfirmKey, unlockConfirmKey } from "../src/confirm-key.ts";
import { noConfirmKeyYet, noteNoConfirmKey } from "../src/confirm-key-none.ts";
import { deviceKey } from "../src/device-key.ts";
import { Presence } from "../src/ui/presence.ts";
import { assertNotRoot, removeTree } from "./helpers.ts";

assertNotRoot();

const PASS = "correct horse battery";

function rig(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bat-first-")));
  t.after(() => removeTree(home));
  const id = deviceKey(home).thumbprint;
  const der = Buffer.from("a certificate, for the sake of the test");
  writeCloudFile(home, {
    ...{ origin: "https://192.168.1.5:7443", device_id: id, device_name: "mine", mode: "lan" },
    ...{ fingerprint: certificateFingerprint(der), certificate: der.toString("base64url") },
    ...{ network_id: Buffer.alloc(16, 7).toString("base64url"), epoch: 1 },
  });
  noteNoConfirmKey(home, id);
  const asked: { op: string; key: unknown }[] = [];
  let answer: () => Record<string, unknown> = () => ({});
  const run = async (pass = PASS, env: NodeJS.ProcessEnv = {}) => {
    const file = join(home, "pass");
    writeFileSync(file, `${pass}\n`, { mode: 0o600 });
    let out = "";
    let err = "";
    const stderr = new PassThrough();
    stderr.on("data", (d) => {
      err += String(d);
    });
    const command = devicePassphraseCommand({
      device: async () => ({
        control: async (op, params) => {
          asked.push({ op, key: params?.["confirm_jwk"] });
          return answer();
        },
      }),
    });
    const ctx = {
      ...{ env: { BATOLIN_HOME: home, PATH: "/usr/bin:/bin", ...env }, json: false },
      ...{ stdin: Readable.from([]), stdout: new PassThrough(), stderr },
      signal: new AbortController().signal,
      language: async () => "en",
      emit: (_: unknown, text: () => string) => {
        out += text();
      },
    } as unknown as CommandContext;
    const values = { "new-passphrase-file": file };
    await command.run(ctx, { values, positionals: [] } as unknown as Parameters<
      typeof command.run
    >[1]);
    return { out, err };
  };
  return {
    ...{ home, id, asked, run },
    answer: (f: typeof answer) => {
      answer = f;
    },
  };
}

// Fails if the hub is not told of the key, or another is made each time, or it is still said that
// there is none.
it("made, registered, and no longer missing", async (t) => {
  const r = rig(t);
  assert.equal(noPassphraseYet(r.home, "en")[0]?.level, "info");
  const { out } = await r.run();
  assert.match(out, /Your passphrase is set/);
  const file = readConfirmKey(r.home);
  assert.ok(file);
  unlockConfirmKey(file, PASS);
  assert.deepEqual(r.asked, [{ op: "confirm_key.first", key: file.public_jwk }]);
  assert.equal(noConfirmKeyYet(r.home, r.id), false);
  assert.deepEqual(noPassphraseYet(r.home, "en"), []);
});

// Fails if a key the hub refused stays, with which everything confirmed later is refused; or the
// person cannot try again.
it("refused by the hub: as it was before", async (t) => {
  const r = rig(t);
  r.answer(() => {
    throw new RequestError({ code: "not_allowed", message: "the account has one" });
  });
  await assert.rejects(r.run(), /not set: the account has one/);
  assert.equal(existsSync(join(r.home, CONFIRM_KEY_FILE)), false);
  assert.equal(noConfirmKeyYet(r.home, r.id), true);
});

// Fails if a key that the hub may have is thrown away for another, which it would then refuse for
// good; or is registered for somebody who cannot open it.
it("no answer: the same key again", async (t) => {
  const r = rig(t);
  r.answer(() => {
    throw new RequestError({ code: "timeout", message: "no answer" });
  });
  await assert.rejects(r.run(), { code: "timeout" });
  assert.equal(noConfirmKeyYet(r.home, r.id), true);
  r.answer(() => ({}));
  await assert.rejects(r.run("another passphrase"), { code: "bad_request" });
  assert.equal(r.asked.length, 1);
  await r.run();
  assert.deepEqual(r.asked[1], r.asked[0]);
  assert.equal(noConfirmKeyYet(r.home, r.id), false);
});

// Fails if a session sets the passphrase its person is to be told by.
it("not for a session", async (t) => {
  const r = rig(t);
  await assert.rejects(r.run(PASS, { CLAUDE_CODE_SESSION_ID: "s" }), { code: "not_allowed" });
  assert.deepEqual([r.asked, readConfirmKey(r.home)], [[], null]);
});

// Fails if somebody who lost their key is told to set one, which the hub refuses; or somebody who
// never had one is told to join anew.
it("never set, or lost", async (t) => {
  const r = rig(t);
  assert.match(whyNoKey(r.home, "en", "lost"), /you have none yet.*batolin device passphrase/);
  // The same where the page asks for it.
  const page = () => new Presence({ say: () => {} }).unlock("s", r.home, PASS);
  const none = { code: "no_confirm_key" };
  await assert.rejects(page(), {
    ...none,
    message: /you have none yet.*batolin device passphrase/,
  });
  await r.run();
  unlinkSync(join(r.home, CONFIRM_KEY_FILE));
  assert.equal(whyNoKey(r.home, "en", "lost"), "lost");
  await assert.rejects(page(), { ...none, message: /it is made when the device joins/ });
  await assert.rejects(r.run(), { code: "not_found" });
});
