import assert from "node:assert/strict";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  type CloudFile,
  certificateFingerprint,
  writeCloudFile,
} from "../../src/cloud/cloud-file.ts";
import { upstreamIn } from "../../src/cloud/deployment.ts";
import { LeavingLines } from "../../src/cloud/leaving.ts";
import {
  newRegistrationDir,
  registrations,
  theRegistration,
  usableRegistrations,
} from "../../src/cloud/registrations.ts";
import { readConfirmKey, unlockConfirmKey } from "../../src/confirm-key.ts";
import { deviceKey, readDeviceKey } from "../../src/device-key.ts";
import { memberships } from "../../src/local/hub-standing.ts";
import { removeTree } from "../helpers.ts";
import { released, withoutTag } from "./release.ts";

// What a device registered with (cloud.json and its keys, 4.15), as the release before registrations
// were asked for in one place (0043) writes it, and as this version leaves it: the same files, byte
// for byte, read alike by both. The released version's own code writes and reads here.

const TAG = "v0.3.0";
const PASS = "correct horse battery staple";
const DER = Buffer.from("not a certificate, but bytes enough for one");

const FILES: Record<string, Omit<CloudFile, "device_id">> = {
  "a LAN hub": {
    origin: "https://192.168.77.1:7443",
    device_name: "Ana’s laptop",
    mode: "lan",
    certificate: DER.toString("base64url"),
    fingerprint: certificateFingerprint(DER),
    network_id: Buffer.alloc(16, 7).toString("base64url"),
    epoch: 3,
  },
  "a public deployment": { origin: "https://cloud.example.com", device_name: "box" },
};

function scratch(t: TestContext, name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `bl-${name}-`)));
  chmodSync(dir, 0o700);
  t.after(() => removeTree(dir));
  return dir;
}

/** All that is in `dir`: each name with its bytes, its mode, and the file it is (not rewritten). */
const all = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((name) => {
        const st = lstatSync(join(dir, name), { bigint: true });
        const bytes = readFileSync(join(dir, name)).toString("base64");
        return [name, { bytes, mode: st.mode & 0o777n, ino: st.ino, mtime: st.mtimeNs }];
      }),
  );
const bytes = (dir: string, name: string) => readFileSync(join(dir, name)).toString("base64");

describe(`the files of a registration, ${TAG} and now`, { skip: withoutTag(TAG) }, () => {
  for (const [what, given] of Object.entries(FILES)) {
    // Fails if this version, reading what the released one wrote, writes, moves or adds anything;
    // reads it otherwise; or if cloud.json written again is not, byte for byte, what the released
    // version writes then, or is not read by it as before (gone back to).
    it(`${what}: read without a trace, written the same, read by ${TAG} again`, async (t) => {
      const src = released(scratch(t, "released"), TAG);
      const old = {
        ...((await import(
          `${src}cloud/cloud-file.ts`
        )) as typeof import("../../src/cloud/cloud-file.ts")),
        ...((await import(`${src}device-key.ts`)) as typeof import("../../src/device-key.ts")),
        ...((await import(`${src}confirm-key.ts`)) as typeof import("../../src/confirm-key.ts")),
      };
      const home = scratch(t, "home");
      const key = old.deviceKey(home);
      const file: CloudFile = { ...given, device_id: key.thumbprint };
      old.writeCloudFile(home, file);
      const lan = given.mode === "lan";
      const jwk = lan ? old.createConfirmKey(home, PASS) : null;
      const before = all(home);
      assert.deepEqual(
        Object.keys(before),
        lan
          ? ["cloud.json", "confirm-key.json", "device-key.json"]
          : ["cloud.json", "device-key.json"],
      );

      const { dir, cloud } = theRegistration(home);
      assert.equal(dir, home, "where it always was");
      assert.deepEqual(cloud, old.readCloudFile(home));
      assert.deepEqual(registrations(home), [{ dir, cloud }]);
      assert.deepEqual(usableRegistrations(home)[0]?.file, file);
      assert.deepEqual(readDeviceKey(dir), old.readDeviceKey(home));
      assert.equal(deviceKey(dir).thumbprint, key.thumbprint, "the same key, none made");
      assert.equal(upstreamIn(home), lan ? "the hub" : "the cloud");
      assert.equal(memberships(home).length, 1);
      assert.deepEqual(
        new LeavingLines(
          dir,
          () => {},
          () => file.device_id,
        ).lines(),
        [],
      );
      if (jwk !== null) {
        const confirm = readConfirmKey(dir);
        assert.ok(confirm !== null);
        assert.deepEqual(confirm, old.readConfirmKey(home));
        assert.deepEqual(confirm.public_jwk, jwk);
        unlockConfirmKey(confirm, PASS);
      }
      assert.deepEqual(all(home), before, "nothing written, moved or added");

      // Written again (the hub's address changed, say): what the released version writes from the
      // same file, and no other file touched.
      const twin = scratch(t, "twin");
      const read = old.readCloudFile(home);
      assert.ok(cloud.kind === "present" && read.kind === "present");
      old.writeCloudFile(twin, read.file);
      writeCloudFile(dir, cloud.file);
      assert.equal(bytes(home, "cloud.json"), bytes(twin, "cloud.json"), "byte for byte");
      const { "cloud.json": _written, ...others } = all(home);
      const { "cloud.json": _was, ...othersBefore } = before;
      assert.deepEqual(others, othersBefore);
      assert.deepEqual(Object.keys(all(home)), Object.keys(before));
      assert.deepEqual(old.readCloudFile(home), { kind: "present", file });
    });
  }

  // Fails if a device that joins now has its files elsewhere, or under other names, than one that
  // joined by the released version: going back, it would be registered with nothing.
  it("a new registration: where the released version makes it", async (t) => {
    const src = released(scratch(t, "released"), TAG);
    const old = (await import(
      `${src}cloud/cloud-file.ts`
    )) as typeof import("../../src/cloud/cloud-file.ts");
    const home = scratch(t, "home");
    const dir = newRegistrationDir(home);
    const file: CloudFile = {
      ...(FILES["a LAN hub"] as Omit<CloudFile, "device_id">),
      device_id: deviceKey(dir).thumbprint,
    };
    writeCloudFile(dir, file);
    assert.deepEqual(readdirSync(home).sort(), ["cloud.json", "device-key.json"]);
    assert.deepEqual(old.readCloudFile(home), { kind: "present", file });
  });
});
