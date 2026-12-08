// A line's directory in the data directory and its default rules file (4.15 "规则文件",
// "默认规则文件"; decision record 0020). Rules live at `lines/<line>/rules.json`. The first time a
// line only on this device appears (a seat declared, registered or claimed on it, a source
// registered on it, or `line init`), the local process writes the complete default rules there:
// written to a temporary file and put in place without overwriting (a hard link, which fails when
// the target exists), never when the target is there already (valid or not), is a symbolic link,
// or has the wrong owner. Once written it is recorded as adopted and is an ordinary rules file.
// A line on the cloud is not written: its rules are the control plane's (5.0).
//
// Writing it out is for the person to see what is in effect: the file says what no file would.
// So a failure stops nothing (registration and claiming go on, by the defaults); it is recorded
// (degraded rules_file_write_failed) and tried again the next time a seat appears on the line.

import {
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { INITIAL_LIMITS } from "@fluxvita/batolin-protocol/rules.ts";
import { checkOwnDir, openOwnFile } from "../files.ts";
import type { AdoptionRecord } from "./rules-store.ts";

/** The directory of the lines, in the data directory. */
export const LINES_DIR = "lines";

/** A line's rules file, relative to the data directory. */
export function rulesFileOf(line: string): string {
  return `${LINES_DIR}/${line}/rules.json`;
}

/**
 * The default rules file (4.15): the version and every limit at its initial value written out;
 * what only leaving a key out can say, in `$comment` keys. In effect it is the same as no file.
 */
export function defaultRulesText(): string {
  const doc = {
    version: 1,
    "$comment-names": "No names key: any seat name may register or be claimed on this line.",
    "$comment-seats":
      "No seats key: every seat may publish to seat.* and t.> and subscribe to t.> and $sys.seat.*.",
    "$comment-sources": "No sources key: no source may publish.",
    "$comment-other": "No star, subscriptions, manage or devices keys: none of them apply.",
    limits: { ...INITIAL_LIMITS },
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** Makes `dir` (owner only) if missing; throws if it is there but not this user's own (4.2). */
function ownDir(dir: string): void {
  if (checkOwnDir(dir)) return;
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  if (!checkOwnDir(dir)) throw new Error(`${dir} is not a directory`);
}

/**
 * Writes the default rules file of `line` unless something is at its path already: false then.
 * Throws when it cannot be written (the directories' checks, the disk).
 */
export function writeDefaultRules(home: string, line: string): boolean {
  const lines = join(home, LINES_DIR);
  ownDir(lines);
  const dir = join(lines, line);
  ownDir(dir);
  const target = join(dir, "rules.json");
  try {
    lstatSync(target);
    return false;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const temp = join(dir, `.rules.json.${process.pid}.${Date.now()}.tmp`);
  const fd = openOwnFile(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    try {
      writeSync(fd, defaultRulesText());
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Put in place only if nothing is there: a file a person made meanwhile is never replaced.
    try {
      linkSync(temp, target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
    return true;
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Gone already.
    }
  }
}

export interface DefaultRulesOptions {
  home: string;
  /** The record of adopted files (shared with the rules store). */
  adoption: AdoptionRecord;
  /** Whether a line is taken part in on the cloud (the recorded joins, 5.10). */
  isJoined: (line: string) => boolean;
  /** Records a run log event (degraded rules_file_write_failed). */
  record?: (event: {
    ts: string;
    type: "degraded";
    reason: "rules_file_write_failed";
    line: string;
  }) => void;
  log?: (line: string) => void;
  now?: () => Date;
}

/** What `ensure` did for a line (line.init's `created` and `reason`, 4.14). */
export type Ensured =
  | { created: true; reason: null }
  | { created: false; reason: "exists" | "adopted_missing" | "on_cloud" | "not_a_line" };

/** Writes the default rules file of lines that appear (4.15 "默认规则文件"). */
export class DefaultRules {
  private readonly o: DefaultRulesOptions;

  constructor(o: DefaultRulesOptions) {
    this.o = o;
  }

  /**
   * A line appeared (or is asked for by line.init): its default rules file written if it has
   * none and never had an adopted one, and it is only on this device. Throws when it cannot be
   * written; `appeared` catches that.
   */
  ensure(line: string): Ensured {
    if (!isName(line)) return { created: false, reason: "not_a_line" };
    if (this.o.isJoined(line)) return { created: false, reason: "on_cloud" };
    const file = rulesFileOf(line);
    const there = (() => {
      try {
        lstatSync(join(this.o.home, file));
        return true;
      } catch {
        return false;
      }
    })();
    if (there) return { created: false, reason: "exists" };
    if (this.o.adoption.wasAdopted(file)) return { created: false, reason: "adopted_missing" };
    if (!writeDefaultRules(this.o.home, line)) return { created: false, reason: "exists" };
    this.o.adoption.markAdopted(file);
    this.o.log?.(`wrote the default rules file ${file}`);
    return { created: true, reason: null };
  }

  /**
   * A seat or source appeared on `line` (declared, registered, claimed): its default rules file
   * written if due. A failure is recorded and stops nothing; the next appearance tries again.
   */
  appeared(line: string): void {
    try {
      this.ensure(line);
    } catch (err) {
      this.o.log?.(`cannot write the default rules file of ${line}: ${(err as Error).message}`);
      try {
        this.o.record?.({
          ts: (this.o.now ?? (() => new Date()))().toISOString(),
          type: "degraded",
          reason: "rules_file_write_failed",
          line,
        });
      } catch {
        // The run log's failure is its own.
      }
    }
  }
}
