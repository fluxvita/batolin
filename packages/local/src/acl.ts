import { execFileSync } from "node:child_process";

// macOS access control lists. They do not show in the permission bits, so the data directory
// check reads them separately with `/bin/ls -lde` (decision 0002, "peer identification").
// Linux needs no separate check: a POSIX ACL that grants anyone else access shows in the
// group bits, which act as its mask.

export interface AclEntry {
  /** As `ls` prints it, e.g. `user:alice`, `group:everyone`. */
  principal: string;
  allow: boolean;
  inherited: boolean;
  permissions: string[];
}

const ENTRY_RE = /^ (\d+): (\S+) (inherited )?(allow|deny) (\S+)$/;

/**
 * Parses `ls -lde -f <path>...` output into one list of ACL entries per path, in the order
 * the paths were given (`-f` keeps that order). Each path prints one line, followed by one
 * line per ACL entry (` 0: group:everyone deny delete`). Throws if the output has a shape it
 * does not recognize, so an unexpected format refuses rather than passes.
 */
export function parseAclListing(output: string, count: number): AclEntry[][] {
  const result: AclEntry[][] = [];
  for (const line of output.split("\n")) {
    if (line === "") continue;
    if (line.startsWith(" ")) {
      const m = ENTRY_RE.exec(line);
      const current = result[result.length - 1];
      if (m === null || current === undefined) throw new Error(`unrecognized ACL line: ${line}`);
      current.push({
        principal: m[2] as string,
        inherited: m[3] !== undefined,
        allow: m[4] === "allow",
        permissions: (m[5] as string).split(","),
      });
    } else {
      result.push([]);
    }
  }
  if (result.length !== count) {
    throw new Error(`expected ${count} entries from ls, got ${result.length}`);
  }
  return result;
}

/** Permissions that let someone change what a directory holds, or the directory itself. */
const MODIFYING = new Set([
  "write",
  "append",
  "add_file",
  "add_subdirectory",
  "delete_child",
  "delete",
  "writeattr",
  "writeextattr",
  "writesecurity",
  "chown",
]);

/** The first allow entry granting someone other than `self` anything; null if none. */
export function grantsOthers(entries: AclEntry[], self: string): AclEntry | null {
  return entries.find((e) => e.allow && e.principal !== `user:${self}`) ?? null;
}

/** The first allow entry granting someone other than `self` a modifying permission. */
export function grantsOthersModify(entries: AclEntry[], self: string): AclEntry | null {
  return (
    entries.find(
      (e) =>
        e.allow && e.principal !== `user:${self}` && e.permissions.some((p) => MODIFYING.has(p)),
    ) ?? null
  );
}

export function describeEntry(e: AclEntry): string {
  return `${e.principal}${e.inherited ? " inherited" : ""} allow ${e.permissions.join(",")}`;
}

/** Whether this platform has ACLs the permission bits do not show. */
export const SEPARATE_ACLS = process.platform === "darwin";

/** Reads the ACLs of `paths` (macOS only), in order. */
export function readAcls(paths: string[]): AclEntry[][] {
  for (const p of paths) {
    if (p.includes("\n")) throw new Error(`path contains a newline: ${JSON.stringify(p)}`);
  }
  const out = execFileSync("/bin/ls", ["-lde", "-f", ...paths], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return parseAclListing(out, paths.length);
}

/** Removes every ACL entry from `path` (macOS only); used on a directory just created. */
export function clearAcl(path: string): void {
  execFileSync("/bin/chmod", ["-N", path], { stdio: "ignore" });
}
