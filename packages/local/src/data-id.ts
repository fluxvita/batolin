// The data directory's identifier (4.13 "会话怎么知道 batolin": the `batolin` field of the skill
// batolin puts in an account): 16 random hexadecimal characters in <data directory>/id, made
// the first time it is needed, readable and writable by the owner only (4.2's open rules). It
// is not derived from the path or the user's name: the skill may be committed to a dotfiles
// repository, and a hash of the path could be reversed from common user names.

import { randomBytes } from "node:crypto";
import { linkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createOwnFile, readOwnFile, UnsafeFileError } from "./files.ts";

export const DATA_ID_FILE = "id";
const DATA_ID_RE = /^[0-9a-f]{16}$/;

/** The data directory's identifier if it has one; never made here (removing, checking). */
export function existingDataDirId(home: string): string | null {
  const text = readOwnFile(join(home, DATA_ID_FILE));
  if (text === null) return null;
  const id = text.trim();
  return DATA_ID_RE.test(id) ? id : null;
}

/** The data directory's identifier, made (once, whoever comes first) when there is none. */
export function dataDirId(home: string): string {
  const path = join(home, DATA_ID_FILE);
  const read = (): string | null => {
    const text = readOwnFile(path);
    if (text === null) return null;
    const id = text.trim();
    if (!DATA_ID_RE.test(id)) {
      throw new UnsafeFileError(
        `${path} is not 16 hexadecimal characters; remove it to make a new one`,
      );
    }
    return id;
  };
  const found = read();
  if (found !== null) return found;
  // Written whole to a temporary file, then linked into place: never seen empty or half made,
  // and of two commands making it at once, the first link wins and both use that one.
  const temp = join(home, `.${DATA_ID_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    if (!createOwnFile(temp, `${randomBytes(8).toString("hex")}\n`)) {
      throw new UnsafeFileError(`${temp} is there already`);
    }
    try {
      linkSync(temp, path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Gone already.
    }
  }
  const made = read();
  if (made === null) throw new UnsafeFileError(`${path} could not be made`);
  return made;
}
