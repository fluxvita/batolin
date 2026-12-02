import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";
import {
  fileSystemProblem,
  linuxTypeProblem,
  macMountProblem,
  mountOfDevice,
} from "../src/fstype.ts";

// `/sbin/mount` output: the first lines are real (macOS 26); the external volumes are mocked,
// since mounting an msdos, noowners or network volume is impractical in a test.
const MOUNTS = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s6 on /System/Volumes/VM (apfs, local, noexec, journaled, noatime, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)
/dev/disk4s1 on /Volumes/USB STICK (msdos, local, nodev, nosuid, noowners)
/dev/disk5s1 on /Volumes/Ext (apfs, local, nodev, nosuid, journaled, noowners)
/dev/disk6s2 on /Volumes/Mac (hfs, local, nodev, nosuid, journaled)
//alice@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by alice)
`;

/** Device numbers of the mocked device nodes. */
const RDEV: Record<string, bigint> = {
  "/dev/disk3s1s1": 1n,
  "/dev/disk3s6": 2n,
  "/dev/disk3s5": 3n,
  "/dev/disk4s1": 4n,
  "/dev/disk5s1": 5n,
  "/dev/disk6s2": 6n,
  "/dev/disk7s1": 7n,
};
const rdevOf = (d: string) => RDEV[d] ?? null;

function judge(output: string, dev: bigint): string | null {
  const entry = mountOfDevice(output, dev, rdevOf);
  return typeof entry === "string" ? entry : macMountProblem(entry);
}

describe("filesystem of the data directory", () => {
  // Fails if the matched line's fields are misread (a mount point with spaces, the type and
  // options from the trailing group).
  it("reads the line of the matching device", () => {
    assert.deepEqual(mountOfDevice(MOUNTS, 4n, rdevOf), {
      device: "/dev/disk4s1",
      mountPoint: "/Volumes/USB STICK",
      type: "msdos",
      options: ["local", "nodev", "nosuid", "noowners"],
    });
  });

  // Fails if the mount is chosen by path rather than by device, or a filesystem without a
  // device node passes.
  it("finds the mount by device and judges it", () => {
    assert.equal(judge(MOUNTS, 3n), null, "the data volume (where /Users lives)");
    assert.equal(judge(MOUNTS, 6n), null, "an HFS volume");
    assert.match(judge(MOUNTS, 5n) ?? "", /ownership ignored .*noowners/);
    assert.match(judge(MOUNTS, 4n) ?? "", /msdos filesystem/);
    assert.match(judge(MOUNTS, 99n) ?? "", /not on a local disk device/, "smbfs and the like");
  });

  // Fails if an odd mount point on an unrelated volume (anyone can choose one, " on " and
  // parentheses included) makes the check refuse for everyone.
  it("ignores ambiguous lines of other devices", () => {
    const odd = `${MOUNTS}/dev/disk7s1 on /Users/eve/m (x) on /Volumes/USB (apfs, local) (msdos, local, nodev, nosuid, noowners, mounted by eve)\n`;
    assert.equal(judge(odd, 3n), null);
    assert.match(judge(odd, 7n) ?? "", /msdos filesystem/, "the trailing group is the real one");
  });

  // Fails if a device that appears on two lines (e.g. a forged line from a mount point with a
  // newline) is accepted instead of refused.
  it("refuses a device listed more than once", () => {
    const twice = `${MOUNTS}/dev/disk6s2 on /Volumes/Again (hfs, local)\n`;
    assert.match(judge(twice, 6n) ?? "", /listed more than once/);
    const forged = `${MOUNTS.replace(
      "/dev/disk4s1 on /Volumes/USB STICK (msdos, local, nodev, nosuid, noowners)",
      "/dev/disk4s1 on /Volumes/x\n/dev/disk4s1 on /Volumes/USB (apfs, local) (msdos, local, noowners)",
    )}`;
    assert.match(judge(forged, 4n) ?? "", /listed more than once/);
  });

  // Fails if FAT or network filesystems pass on Linux, or the usual local ones are refused.
  it("judges Linux filesystem types", () => {
    for (const ok of [0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630]) {
      assert.equal(linuxTypeProblem(ok), null);
    }
    for (const bad of [0x4d44, 0x2011bab0, 0x6969, 0xff534d42, 0xfe534d42, 0x65735546]) {
      assert.match(linuxTypeProblem(bad) ?? "", /not one known to decide permissions by owner/);
    }
  });

  // Fails if the real filesystem the tests run on is judged unsuitable.
  it("accepts the temporary directory's filesystem", () => {
    assert.equal(fileSystemProblem(realpathSync(tmpdir())), null);
  });
});
