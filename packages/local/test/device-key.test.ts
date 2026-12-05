import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { main } from "../src/cli/main.ts";
import {
  DEVICE_KEY_FILE,
  DeviceKeyError,
  deviceKey,
  readDeviceKey,
  thumbprint,
} from "../src/device-key.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// The device key (5.1): a P-256 JWK in the data directory, made once, never replaced; a file
// that is not as it should be is refused, not made again.

describe("the device key's thumbprint (RFC 7638)", () => {
  // Fails if the thumbprint is not SHA-256 over {crv, kty, x, y} in that order with no
  // whitespace, in base64url without padding. The key is RFC 7517's example EC key (A.1); the
  // value was computed apart (Python hashlib over the canonical form) and agrees with what JOSE
  // libraries publish for it.
  it("a P-256 key's thumbprint", () => {
    assert.equal(
      thumbprint({
        kty: "EC",
        crv: "P-256",
        x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
        y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
      }),
      "oKIywvGUpTVTyxMQ3bwIIeQUudfr_CkLMjCE19ECD-U",
    );
  });
});

describe("the device key in the data directory (5.1)", () => {
  // Fails if the key is not made the first time it is needed (a P-256 JWK with its private
  // part, mode 0600), read back the same afterwards, or made again when one exists.
  it("made once, read back the same, never replaced", (t) => {
    const sb = new Sandbox(t);
    assert.deepEqual(readDeviceKey(sb.home), { kind: "absent" });
    const made = deviceKey(sb.home);
    const path = join(sb.home, DEVICE_KEY_FILE);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const kept = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    assert.equal(kept["kty"], "EC");
    assert.equal(kept["crv"], "P-256");
    assert.ok(kept["d"]);
    // As after a restart: read from the file.
    const again = readDeviceKey(sb.home);
    assert.equal(again.kind, "present");
    assert.equal(again.kind === "present" && again.key.thumbprint, made.thumbprint);
    assert.equal(deviceKey(sb.home).thumbprint, made.thumbprint, "not made again");
    assert.equal(readFileSync(path, "utf8"), `${JSON.stringify(kept)}\n`);
  });

  /** A home whose key file is `prepare`d after a good key was made. */
  function refused(t: TestContext, prepare: (path: string, home: string) => void) {
    const sb = new Sandbox(t);
    deviceKey(sb.home);
    const path = join(sb.home, DEVICE_KEY_FILE);
    prepare(path, sb.home);
    const state = readDeviceKey(sb.home);
    assert.equal(state.kind, "unusable", JSON.stringify(state));
    const before = (() => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    })();
    assert.throws(() => deviceKey(sb.home), DeviceKeyError);
    const after = (() => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    })();
    assert.equal(after, before, "not made again");
    return state.kind === "unusable" ? state.reason : "";
  }

  // Fails if a key file that is not as it should be is used, or replaced by a new key (that
  // would be another device): its mode, a link, two hard links, its contents.
  it("refused, not made again: mode, links, contents", (t) => {
    const good = JSON.parse(
      (() => {
        const sb = new Sandbox(t);
        deviceKey(sb.home);
        return readFileSync(join(sb.home, DEVICE_KEY_FILE), "utf8");
      })(),
    ) as Record<string, string>;
    assert.match(
      refused(t, (p) => chmodSync(p, 0o644)),
      /mode 644/,
    );
    assert.match(
      refused(t, (p) => writeFileSync(p, "{not json")),
      /not valid JSON/,
    );
    assert.match(
      refused(t, (p) => {
        const { d: _, ...rest } = good;
        writeFileSync(p, JSON.stringify(rest));
      }),
      /d is not/,
    );
    assert.match(
      refused(t, (p) => writeFileSync(p, JSON.stringify({ ...good, crv: "P-384" }))),
      /not a P-256 key/,
    );
    // Another key's public point with this key's private part.
    const other = (() => {
      const sb = new Sandbox(t);
      return deviceKey(sb.home).jwk;
    })();
    assert.match(
      refused(t, (p) => writeFileSync(p, JSON.stringify({ ...good, x: other.x, y: other.y }))),
      /not a usable P-256 private key/,
    );
    assert.match(
      refused(t, (p) => writeFileSync(p, JSON.stringify({ ...good, d: "AAAA" }))),
      /d is not a P-256 coordinate/,
    );
    assert.match(
      refused(t, (p, home) => {
        const other = join(home, "elsewhere.json");
        writeFileSync(other, JSON.stringify(good), { mode: 0o600 });
        unlinkSync(p);
        symlinkSync(other, p);
      }),
      /symbolic link/,
    );
    assert.match(
      refused(t, (p, home) => linkSync(p, join(home, "second-link.json"))),
      /hard links/,
    );
  });
});

describe("batolin device show (5.1)", () => {
  async function cli(argv: string[], env: NodeJS.ProcessEnv) {
    const stdout = new PassThrough();
    const out: string[] = [];
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const code = await main(argv, {
      env,
      stdin: Readable.from([]),
      stdout,
      stderr: new PassThrough(),
    });
    await new Promise((r) => setImmediate(r));
    return { code, stdout: out.join("") };
  }

  // Fails if device show makes a key, does not say there is none, does not give the key's
  // thumbprint, or does not report a refused file as an error (exit 5).
  it("none yet; the thumbprint; refused", async (t) => {
    const sb = new Sandbox(t);
    const env = { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv;
    const none = await cli(["device", "show"], env);
    assert.equal(none.code, 0);
    assert.match(none.stdout, /none yet/);
    assert.deepEqual(readDeviceKey(sb.home), { kind: "absent" }, "not made by device show");
    const key = deviceKey(sb.home);
    const shown = await cli(["--json", "device", "show"], env);
    assert.deepEqual(JSON.parse(shown.stdout), { state: "present", thumbprint: key.thumbprint });
    chmodSync(join(sb.home, DEVICE_KEY_FILE), 0o644);
    const bad = await cli(["device", "show"], env);
    assert.equal(bad.code, 5);
    assert.match(bad.stdout, /refused/);
  });
});
