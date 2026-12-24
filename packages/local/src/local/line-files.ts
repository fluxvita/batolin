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
  readdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { INITIAL_LIMITS } from "@fluxvita/batolin-protocol/rules.ts";
import { checkOwnDir, openOwnFile } from "../files.ts";
import { canonicalize } from "../hub/proposals/jcs.ts";
import type { AdoptionRecord } from "./rules-store.ts";

/** The directory of the lines, in the data directory. */
export const LINES_DIR = "lines";

/** A line's rules file, relative to the data directory. */
export function rulesFileOf(line: string): string {
  return `${LINES_DIR}/${line}/rules.json`;
}

/**
 * The default rules file (4.15): the version and the limits at their initial values written out; what
 * only leaving a key out can say, in `$comment` keys. In effect it is the same as no file. Of version
 * 1, which every batolin reads, so the limit that needs version 4 (0042) is only told of.
 */
export function defaultRulesText(): string {
  const { person_seat_hour, ...limits } = INITIAL_LIMITS;
  const doc = {
    version: 1,
    "$comment-names": "No names key: any seat name may register or be claimed on this line.",
    "$comment-seats":
      "No seats key: every seat may publish to seat.* and t.>, may answer the person who writes to it (person.*), and may subscribe to t.> and $sys.seat.*.",
    "$comment-sources": "No sources key: no source may publish.",
    "$comment-other": "No star, subscriptions, manage or devices keys: none of them apply.",
    "$comment-limits": `Not in this list: person_seat_hour (your own messages to each seat an hour), ${person_seat_hour}, which this version of batolin cannot change yet.`,
    limits,
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** Whether `text` is a rules file that says the same as the default one: its `$comment`s aside. */
export function isDefaultRules(text: string): boolean {
  const plain = (t: string): string | null => {
    try {
      const doc = JSON.parse(t) as Record<string, unknown>;
      if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return null;
      const keys = Object.keys(doc).filter((k) => !k.startsWith("$comment"));
      return canonicalize(Object.fromEntries(keys.map((k) => [k, doc[k]])));
    } catch {
      return null;
    }
  };
  const given = plain(text);
  return given !== null && (given === plain(defaultRulesText()) || given === '{"version":1}');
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
export function writeDefaultRules(
  home: string,
  line: string,
  /** For tests: called just before the hard link, and just after it. */
  hooks: { beforeLink?: () => void; afterLink?: (temp: string) => void } = {},
): boolean {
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
    hooks.beforeLink?.();
    try {
      linkSync(temp, target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      // Made meanwhile: kept; only the temporary file goes.
      unlinkSync(temp);
      return false;
    }
    hooks.afterLink?.(temp);
    // The temporary name must go, or the file keeps two hard links and fails the checks of 4.2
    // for good: when it cannot, the file put in place is taken back and this fails.
    try {
      unlinkSync(temp);
    } catch (err) {
      try {
        unlinkSync(target);
      } catch {
        // Nothing more to do: the checks of 4.2 refuse a file with two links.
      }
      throw err;
    }
    return true;
  } catch (err) {
    try {
      unlinkSync(temp);
    } catch {
      // Gone already.
    }
    throw err;
  }
}

/** A temporary file writeDefaultRules leaves behind when the process stops in the middle. */
export const TEMP_NAME = /^\.rules\.json\.\d+\.\d+\.tmp$/;

/**
 * Removes what writeDefaultRules left in the line directories (a crash between writing the
 * temporary file and putting it in place): only regular files of this user named so.
 */
export function sweepTemporaryFiles(home: string): void {
  const lines = join(home, LINES_DIR);
  let entries: string[];
  try {
    if (!checkOwnDir(lines)) return;
    entries = readdirSync(lines);
  } catch {
    return;
  }
  for (const line of entries) {
    if (!isName(line)) continue;
    const dir = join(lines, line);
    try {
      if (!checkOwnDir(dir)) continue;
      for (const name of readdirSync(dir)) {
        if (!TEMP_NAME.test(name)) continue;
        const st = lstatSync(join(dir, name));
        if (st.isFile() && st.uid === (process.geteuid?.() ?? -1)) unlinkSync(join(dir, name));
      }
    } catch {
      // A directory that fails the checks is reported by the rules store.
    }
  }
}

/** A write error in words a person can act on (doctor). */
export function writeErrorText(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code;
  const message = (err as Error).message;
  if (code === "ENOTSUP" || code === "EPERM" || code === "EXDEV") {
    return `the file system of the data directory does not allow hard links (${code}), which writing it without replacing anything needs: write lines/<line>/rules.json yourself, or move the data directory`;
  }
  if (code === "ENOSPC") return "the disk is full";
  if (code === "EACCES") return `no permission to write there (${message})`;
  return message;
}

export interface DefaultRulesOptions {
  home: string;
  /** The record of adopted files (shared with the rules store). */
  adoption: AdoptionRecord;
  /** Whether a line is taken part in on the cloud (the recorded joins, 5.10). */
  isJoined: (line: string) => boolean;
  /**
   * The rules store looks at the line again (RulesStore.view): a line retired by deleting its
   * directory forgets its adoption there, so it counts as new.
   */
  refresh?: (line: string) => void;
  /** The rules store forgets what it judged of the line (it was written, and adopted). */
  written?: (line: string) => void;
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
  /** The lines whose file could not be written, with why: recorded once until it is written. */
  private readonly failing = new Map<string, string>();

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
    this.o.refresh?.(line);
    if (this.o.adoption.wasAdopted(file)) return { created: false, reason: "adopted_missing" };
    if (!writeDefaultRules(this.o.home, line)) return { created: false, reason: "exists" };
    this.o.adoption.markAdopted(file);
    this.o.written?.(line);
    this.failing.delete(line);
    this.o.log?.(`wrote the default rules file ${file}`);
    return { created: true, reason: null };
  }

  /** Why the line's default rules file could not be written last time, or null. */
  lastError(line: string): string | null {
    return this.failing.get(line) ?? null;
  }

  /**
   * A seat or source appeared on `line` (declared, registered, claimed): its default rules file
   * written if due. A failure is recorded and stops nothing; the next appearance tries again.
   */
  appeared(line: string): void {
    try {
      this.ensure(line);
    } catch (err) {
      const why = writeErrorText(err);
      // The same failure again (every seat change tries): recorded once until it is written.
      if (this.failing.get(line) === why) return;
      this.failing.set(line, why);
      this.o.log?.(`cannot write the default rules file of ${line}: ${why}`);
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
