// How a rules file is read for its text (4.15, 5.10 "交给控制面的规则"): its size, by the one
// limit the protocol package gives the device and the hub, looked at before reading.

import { closeSync, constants, fstatSync, readFileSync } from "node:fs";
import { RULES_TEXT_MAX_BYTES } from "@fluxvita/batolin-protocol/rules.ts";
import { openOwnFile } from "./files.ts";

export { RULES_TEXT_MAX_BYTES };

/** A rules file over RULES_TEXT_MAX_BYTES: not read. */
export class RulesTooLarge extends Error {}

/**
 * The text of the rules file at `path`, opened as the owner's file only (4.2; throws
 * UnsafeFileError otherwise); null when there is none. Its size is looked at first: one over
 * RULES_TEXT_MAX_BYTES throws RulesTooLarge without being read.
 */
export function readRulesFile(path: string): string | null {
  let fd: number;
  try {
    fd = openOwnFile(path, constants.O_RDONLY);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  try {
    if (fstatSync(fd).size > RULES_TEXT_MAX_BYTES) {
      throw new RulesTooLarge(`${path} is over ${RULES_TEXT_MAX_BYTES} bytes`);
    }
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
