import { execFileSync } from "node:child_process";
import { statfsSync, statSync } from "node:fs";

// The filesystem holding the data directory must decide permissions by the file's real owner
// (specification 4.2). Node's statfs gives neither the macOS filesystem name nor its mount flags
// (f_fstypename, MNT_IGNORE_OWNERSHIP), and getattrlist needs a native module, so macOS reads
// /sbin/mount; Linux uses the statfs type number. Ones that do not (an external macOS volume with
// "ignore ownership", FAT and its kin, network filesystems) are refused. See decision 0002, "peer
// identification".

export interface MountEntry {
  device: string;
  mountPoint: string;
  type: string;
  options: string[];
}

/**
 * Finds, in `/sbin/mount` output (macOS), the mount holding a file whose `st_dev` is `dev`.
 *
 * Only the device field is read from each line: the text before the first " on ", which the
 * kernel assigns (/dev/diskNsM) and a user cannot choose. Mount points are printed unescaped
 * and anyone can choose one (" on ", parentheses), so the rest of a line is not trusted and
 * other lines are not parsed at all: an odd mount point elsewhere on the machine does not
 * matter. The entry whose device node (`/dev/…`) has `st_rdev` equal to `dev` must be exactly
 * one line; none (network, autofs, …: no device node) or several are refused. From that line,
 * the type and options come from the last parenthesized group at its end.
 *
 * Known residue: a mount point containing a newline can forge a second line for the same
 * device. That fails as "listed more than once", a refusal: availability, not spoofing.
 */
export function mountOfDevice(
  output: string,
  dev: bigint,
  rdevOf: (device: string) => bigint | null,
): MountEntry | string {
  const lines = output.split("\n").filter((line) => {
    const on = line.indexOf(" on ");
    if (on === -1) return false;
    const device = line.slice(0, on);
    return device.startsWith("/dev/") && rdevOf(device) === dev;
  });
  if (lines.length === 0) return "a filesystem that is not on a local disk device";
  if (lines.length > 1) return "a device listed more than once by mount";
  const line = lines[0] as string;
  const open = line.lastIndexOf(" (");
  if (!line.endsWith(")") || open === -1) return `a mount line it cannot read: ${line}`;
  const [type = "", ...options] = line.slice(open + 2, -1).split(", ");
  const on = line.indexOf(" on ");
  return { device: line.slice(0, on), mountPoint: line.slice(on + 4, open), type, options };
}

function rdevOf(device: string): bigint | null {
  try {
    const st = statSync(device, { bigint: true });
    return st.isBlockDevice() || st.isCharacterDevice() ? st.rdev : null;
  } catch {
    return null;
  }
}

/** macOS filesystems that enforce ownership, unless mounted with `noowners`. */
const MACOS_OWNER_FILESYSTEMS = new Set(["apfs", "hfs"]);

/** Why a macOS mount does not decide permissions by owner; null if it does. */
export function macMountProblem(e: MountEntry): string | null {
  if (!MACOS_OWNER_FILESYSTEMS.has(e.type)) {
    return `a ${e.type} filesystem (${e.mountPoint}), which does not decide permissions by owner`;
  }
  if (e.options.includes("noowners")) {
    return `a volume mounted with ownership ignored (${e.mountPoint}, noowners)`;
  }
  return null;
}

/** Linux `statfs` magic numbers of filesystems that enforce ownership. */
const LINUX_OWNER_FILESYSTEMS = new Map<number, string>([
  [0xef53, "ext2/3/4"],
  [0x58465342, "xfs"],
  [0x9123683e, "btrfs"],
  [0x01021994, "tmpfs"],
  [0x794c7630, "overlayfs"],
  [0x2fc12fc1, "zfs"],
  [0xf2f52010, "f2fs"],
]);

/** Why a Linux filesystem type does not decide permissions by owner; null if it does. */
export function linuxTypeProblem(type: number): string | null {
  if (LINUX_OWNER_FILESYSTEMS.has(type)) return null;
  return `a filesystem of type 0x${type.toString(16)}, not one known to decide permissions by owner`;
}

/** Why the filesystem holding the real path `path` is unsuitable; null if it is fine. */
export function fileSystemProblem(path: string): string | null {
  if (process.platform === "darwin") {
    const out = execFileSync("/sbin/mount", [], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const entry = mountOfDevice(out, statSync(path, { bigint: true }).dev, rdevOf);
    return typeof entry === "string" ? entry : macMountProblem(entry);
  }
  if (process.platform === "linux") return linuxTypeProblem(statfsSync(path).type);
  return `unsupported platform ${process.platform}`;
}
