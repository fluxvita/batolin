// Why a host's program could not be started, for whoever reads the seat's state (4.8, 4.14
// adapter.failed): Node.js gives the same error, `spawn <program> ENOENT`, for a program that is not
// there and for a working directory that is not.

import { existsSync } from "node:fs";

/** That a seat's directory is not there, in words (cli/text.ts knows them); null when it is. */
export const noDirectory = (cwd: string): string | null =>
  existsSync(cwd) ? null : `its directory ${cwd} does not exist`;

/** The error of a spawn in `cwd` that began nothing: the directory, when that is what is missing. */
export function startError(error: unknown, cwd: string): string {
  const { code, message } = error as NodeJS.ErrnoException;
  return (code === "ENOENT" ? noDirectory(cwd) : null) ?? message;
}
