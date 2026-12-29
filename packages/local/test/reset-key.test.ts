import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { RequestError } from "../src/client.ts";
import { JOIN_ASK_FILE } from "../src/cloud/admission-wait.ts";
import {
  CLOUD_FILE,
  type CloudFile,
  removeCloudFile,
  writeCloudFile,
} from "../src/cloud/cloud-file.ts";
import { type CloudStatus, resetKey } from "../src/cloud/reset-key.ts";
import { CONFIRM_KEY_FILE, createConfirmKey } from "../src/confirm-key.ts";
import { CONFIRM_KEY_NONE_FILE, noteNoConfirmKey } from "../src/confirm-key-none.ts";
import { DEVICE_KEY_FILE, deviceKey, readDeviceKey, replaceDeviceKey } from "../src/device-key.ts";
import { prepareHome } from "../src/home.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// `batolin device reset-key` on the data directory (5.10, 4.15): the old device revoked first
// (through the cloud, stood in for here), then cloud.json removed, then the key replaced.

const ORIGIN = "https://cloud.example.test";

function home(t: TestContext): string {
  return prepareHome(join(new Sandbox(t).home, "home"), undefined, { socket: false }).path;
}

function joined(dir: string): CloudFile {
  const file = { origin: ORIGIN, device_id: deviceKey(dir).thumbprint, device_name: "box" };
  writeCloudFile(dir, file);
  return file;
}

/** A revoke that must not be asked. */
const noRevoke = async (): Promise<never> => assert.fail("no revocation asked");

/** What the data directory holds of the key and cloud.json, byte for byte. */
function files(dir: string): Record<string, string | null> {
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), "utf8");
    } catch {
      return null;
    }
  };
  return { key: read(DEVICE_KEY_FILE), cloud: read(CLOUD_FILE) };
}

describe("resetKey", () => {
  // Fails if a device that never joined is asked to revoke anything, or its key (or none, or a
  // refused file) is not replaced by a new usable one, mode 0600, with no temporary file left.
  it("never joined: the key replaced at once, whatever was there", async (t) => {
    for (const before of ["none", "a key", "a refused file"] as const) {
      const dir = home(t);
      let old: string | null = null;
      if (before !== "none") old = deviceKey(dir).thumbprint;
      if (before === "a refused file") chmodSync(join(dir, DEVICE_KEY_FILE), 0o644);
      const r = await resetKey({ home: dir, cloud: null, revoke: noRevoke });
      assert.equal(r.old, "not_joined", before);
      assert.deepEqual(
        Object.keys(r).sort(),
        ["confirm_key_retired", "device_id", "mode", "old", "origin", "previous"],
        "no key",
      );
      assert.equal(r.origin, null);
      assert.equal(r.previous, before === "a key" ? old : null, before);
      assert.notEqual(r.device_id, old, before);
      const now = readDeviceKey(dir);
      assert.equal(now.kind === "present" && now.key.thumbprint, r.device_id, before);
      assert.equal(statSync(join(dir, DEVICE_KEY_FILE)).mode & 0o777, 0o600, before);
      assert.deepEqual(
        readdirSync(dir).filter((e) => e.endsWith(".tmp")),
        [],
        "no temporary file left",
      );
    }
  });

  // Fails if what the old device asked for goes on, or "no confirm key yet" is said of a new one.
  it("a request to join, and that no confirm key was set, go with the old key", async (t) => {
    const dir = home(t);
    noteNoConfirmKey(dir, deviceKey(dir).thumbprint);
    writeFileSync(join(dir, JOIN_ASK_FILE), "{}", { mode: 0o600 });
    await resetKey({ home: dir, cloud: null, revoke: noRevoke });
    const left = readdirSync(dir).filter((f) => f === JOIN_ASK_FILE || f === CONFIRM_KEY_NONE_FILE);
    assert.deepEqual(left, []);
  });

  // Fails if a device the cloud has revoked already is asked to revoke again (its key can no
  // longer make a proposal), or cloud.json is kept, or a revoked state of another device or
  // cloud is taken for this one's.
  it("revoked already: no proposal; cloud.json removed, the key replaced", async (t) => {
    const dir = home(t);
    const file = joined(dir);
    const status: CloudStatus = { state: "revoked", origin: ORIGIN, device_id: file.device_id };
    const r = await resetKey({ home: dir, cloud: status, revoke: noRevoke });
    assert.deepEqual([r.old, r.origin, r.previous], ["revoked_already", ORIGIN, file.device_id]);
    assert.equal(files(dir)["cloud"], null);
    assert.notEqual(r.device_id, file.device_id);
    // Each differs from this device's in one thing only.
    for (const other of [
      (_f: CloudFile) => ({ state: "revoked", origin: ORIGIN, device_id: "B".repeat(43) }),
      (f: CloudFile) => ({
        state: "revoked",
        origin: "https://other.example.test",
        device_id: f.device_id,
      }),
      (f: CloudFile) => ({ state: "connected", origin: ORIGIN, device_id: f.device_id }),
    ]) {
      const d = home(t);
      const f = joined(d);
      const asked: CloudFile[] = [];
      await resetKey({
        home: d,
        cloud: other(f),
        revoke: async (x) => {
          asked.push(x);
          return "confirmed";
        },
      });
      assert.deepEqual(asked, [f], JSON.stringify(other(f)));
    }
    // The cloud's revoked state and cloud.json agree, but the key here is another one.
    const d = home(t);
    const f = joined(d);
    replaceDeviceKey(d);
    const asked: CloudFile[] = [];
    await resetKey({
      home: d,
      cloud: { state: "revoked", origin: ORIGIN, device_id: f.device_id },
      revoke: async (x) => {
        asked.push(x);
        return "forced";
      },
    });
    assert.deepEqual(asked, [f], "the key here is not the one cloud.json names");
  });

  // Fails if a joined device's key is replaced before its revocation is settled, the revocation
  // is asked for another device than cloud.json's, or a refused revocation changes anything.
  it("joined: revoked first; a refusal changes nothing", async (t) => {
    const dir = home(t);
    const file = joined(dir);
    const before = files(dir);
    const seen: Record<string, string | null>[] = [];
    await assert.rejects(
      resetKey({
        home: dir,
        cloud: { state: "connected", origin: ORIGIN, device_id: file.device_id },
        revoke: async (x) => {
          assert.deepEqual(x, file);
          seen.push(files(dir));
          throw new RequestError({ code: "rejected", message: "the person refused" });
        },
      }),
      (err: unknown) => err instanceof RequestError && err.code === "rejected",
    );
    assert.deepEqual(seen, [before], "nothing changed while revoking");
    assert.deepEqual(files(dir), before, "nothing changed after a refusal");
    for (const how of ["confirmed", "forced"] as const) {
      const d = home(t);
      const f = joined(d);
      const r = await resetKey({ home: d, cloud: null, revoke: async () => how });
      assert.deepEqual([r.old, r.previous, files(d)["cloud"]], [how, f.device_id, null]);
    }
  });

  // Fails if cloud.json is not removed before the key is replaced: a crash between the two must
  // leave the old key and no cloud.json (run again: only the key replaced), never cloud.json
  // naming a key that is gone. The crash: the key's name is taken by a directory, so replacing
  // it fails.
  it("a crash between the two: cloud.json gone already; running again finishes", async (t) => {
    const dir = home(t);
    joined(dir);
    rmSync(join(dir, DEVICE_KEY_FILE));
    mkdirSync(join(dir, DEVICE_KEY_FILE, "x"), { recursive: true });
    await assert.rejects(resetKey({ home: dir, cloud: null, revoke: async () => "confirmed" }));
    assert.equal(files(dir)["cloud"], null, "cloud.json removed first");
    rmSync(join(dir, DEVICE_KEY_FILE), { recursive: true });
    const r = await resetKey({ home: dir, cloud: null, revoke: noRevoke });
    assert.equal(r.old, "not_joined");
    assert.equal(readDeviceKey(dir).kind, "present");
  });

  // Fails if a refused cloud.json (which device it names cannot be told) is passed over, or
  // anything is changed then.
  it("a refused cloud.json: refused, nothing changed", async (t) => {
    const dir = home(t);
    deviceKey(dir);
    writeFileSync(join(dir, CLOUD_FILE), "{}", { mode: 0o600 });
    const before = files(dir);
    await assert.rejects(
      resetKey({ home: dir, cloud: null, revoke: noRevoke }),
      (err: unknown) =>
        err instanceof RequestError &&
        err.code === "bad_request" &&
        /Remove it and run this again/.test(err.message),
    );
    assert.deepEqual(files(dir), before);
  });

  // Fails if cloud.json that cannot be removed is passed over: the key would be replaced with
  // cloud.json still naming the old one. Immutable (chflags uchg), the file cannot be removed
  // while the directory stays writable, so replacing the key alone would succeed.
  it("cloud.json that cannot be removed: the key kept", {
    skip: process.platform !== "darwin" && "chflags is macOS's",
  }, async (t) => {
    const dir = home(t);
    joined(dir);
    const before = files(dir);
    const path = join(dir, CLOUD_FILE);
    execFileSync("chflags", ["uchg", path]);
    try {
      await assert.rejects(
        resetKey({ home: dir, cloud: null, revoke: async () => "confirmed" }),
        (err: unknown) => (err as NodeJS.ErrnoException).code === "EPERM",
      );
    } finally {
      // Before the sandbox is removed: it could not be otherwise.
      execFileSync("chflags", ["nouchg", path]);
    }
    assert.deepEqual(files(dir), before);
  });
});

/** Makes `dir` read-only for `fn`, writable again afterwards. */
async function readOnly<T>(dir: string, fn: () => T | Promise<T>): Promise<T> {
  chmodSync(dir, 0o500);
  try {
    return await fn();
  } finally {
    chmodSync(dir, 0o700);
  }
}

describe("the data directory's steps", () => {
  // Fails if removeCloudFile hides a failure to remove (the key would then be replaced with
  // cloud.json still naming the old one), or fails when there is nothing to remove.
  it("removeCloudFile: a failure is thrown; nothing there is no failure", async (t) => {
    const dir = home(t);
    joined(dir);
    await readOnly(dir, () =>
      assert.throws(
        () => removeCloudFile(dir),
        (err: unknown) => (err as NodeJS.ErrnoException).code === "EACCES",
      ),
    );
    assert.notEqual(files(dir)["cloud"], null, "still there");
    removeCloudFile(dir);
    assert.equal(files(dir)["cloud"], null);
    removeCloudFile(dir);
  });

  // Fails if a replacement that fails leaves anything but the old key, byte for byte, or leaves
  // a temporary file behind.
  it("replaceDeviceKey failing: the old key as it was, no temporary file", async (t) => {
    const dir = home(t);
    deviceKey(dir);
    const before = files(dir)["key"];
    await readOnly(dir, () => assert.throws(() => replaceDeviceKey(dir)));
    assert.equal(files(dir)["key"], before);
    assert.deepEqual(
      readdirSync(dir).filter((e) => e.endsWith(".tmp")),
      [],
    );
  });
});

describe("resetKey retires the confirm key (5.11)", () => {
  // Fails if the confirm key stays confirm-key.json (it went with the old device: revoked on the
  // hub, and a public key is registered only once), is removed rather than kept renamed (the
  // same bytes, only the owner's), or its new name is not given; or anything is said of one
  // when there is none.
  it("renamed and kept, its name given; none: null", async (t) => {
    const dir = home(t);
    createConfirmKey(dir, "a passphrase long enough");
    const before = readFileSync(join(dir, CONFIRM_KEY_FILE), "utf8");
    const r = await resetKey({ home: dir, cloud: null, revoke: noRevoke });
    assert.match(String(r.confirm_key_retired), /^confirm-key\.replaced-\d{8}T\d{6}Z\.json$/);
    assert.ok(!readdirSync(dir).includes(CONFIRM_KEY_FILE), "no confirm-key.json");
    const kept = join(dir, r.confirm_key_retired as string);
    assert.equal(readFileSync(kept, "utf8"), before, "the same key");
    assert.equal(statSync(kept).mode & 0o777, 0o600);
    const none = await resetKey({ home: home(t), cloud: null, revoke: noRevoke });
    assert.equal(none.confirm_key_retired, null);
  });
});
