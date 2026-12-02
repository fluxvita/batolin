// The rules files of the data directory (specification 4.15): reading `rules/<line>.json`
// through the data-directory checks (4.2), caching by file identity so a change takes effect
// at once, the three file states, the record of which files were ever adopted, and the last
// valid version kept in memory when a file breaks while running. On top of the pure rules
// (protocol/rules.ts) it answers the questions the rest of the local process asks, including
// the NamePolicy that B4 leaves for it.

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { checkOwnDir, readOwnFile, replaceOwnFile } from "../files.ts";
import { parseJson } from "../protocol/json-strict.ts";
import { isName } from "../protocol/names.ts";
import {
  DEFAULT_RULES,
  EMPTY_DIRECTORY,
  mayPublishByRules,
  maySubscribeByRules,
  nameListed,
  type Problem,
  type Rules,
  type SeatDirectory,
  type SubscribeVerdict,
  validateRules,
} from "../protocol/rules.ts";
import type { Actor, Verdict } from "../protocol/subjects.ts";

// ---- the record of adopted files ----

/** Which files were ever adopted (4.15 "不存在时"). Keys are paths relative to the data directory. */
export interface AdoptionRecord {
  wasAdopted(file: string): boolean;
  markAdopted(file: string): void;
  forget(file: string): void;
  /** A problem reading the record, if any (reported by the rules check). */
  readonly problem: string | null;
}

const RECORD = "adopted.json";

/**
 * The record kept as `<home>/adopted.json`. If it cannot be read or is malformed, every file
 * counts as adopted: a missing file is then judged invalid rather than silently back to the
 * defaults (fail closed), and the problem is reported.
 */
export function adoptionFile(home: string): AdoptionRecord {
  let files = new Set<string>();
  let problem: string | null = null;
  try {
    const text = readOwnFile(join(home, RECORD));
    if (text !== null) {
      const parsed = parseJson(text);
      const value = parsed.ok ? parsed.value : null;
      const list =
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? value["files"]
          : null;
      if (!Array.isArray(list) || !list.every((f) => typeof f === "string")) {
        throw new Error("malformed");
      }
      files = new Set(list as string[]);
    }
  } catch (error) {
    problem = `${RECORD} cannot be read (${(error as Error).message}); every file counts as adopted`;
  }
  const save = () => {
    replaceOwnFile(home, RECORD, `${JSON.stringify({ version: 1, files: [...files].sort() })}\n`);
  };
  return {
    wasAdopted: (file) => problem !== null || files.has(file),
    markAdopted: (file) => {
      if (files.has(file)) return;
      files.add(file);
      if (problem === null) save();
    },
    forget: (file) => {
      if (!files.delete(file)) return;
      if (problem === null) save();
    },
    get problem() {
      return problem;
    },
  };
}

/** A record kept in memory only (tests). */
export function memoryAdoption(initial: Iterable<string> = []): AdoptionRecord {
  const files = new Set(initial);
  return {
    wasAdopted: (f) => files.has(f),
    markAdopted: (f) => void files.add(f),
    forget: (f) => void files.delete(f),
    problem: null,
  };
}

// ---- the store ----

/** The state of a line's rules (4.14 `line.list` `rules`). */
export interface RulesState {
  /** ok: adopted (or no file, never adopted); stale: broken, the last valid version in use; invalid: none usable. */
  state: "ok" | "stale" | "invalid";
  /** RFC 3339: when the version in use was adopted (ok, stale), or when it became invalid. */
  since: string | null;
}

export interface RulesView extends RulesState {
  file: string;
  /** The rules in effect; null when invalid (everything on the line is refused). */
  rules: Rules | null;
  /** Problems of the file as it is now (errors of a broken file, warnings of an adopted one). */
  problems: Problem[];
}

/** B4's interface (src/local/policy.ts there): names sessions may take, sources listed. */
export interface NamePolicy {
  nameAllowed(line: string, name: string): boolean;
  isDeclared(line: string, name: string): boolean;
  hasAdmin(line: string, name: string): boolean;
  sourceListed(line: string, name: string): boolean;
}

interface Entry extends RulesView {
  /** The file's identity when this was computed. */
  key: string;
  /** The directory revision when this was computed. */
  revision: number;
  lastGood: { rules: Rules; since: string } | null;
}

export interface RulesStoreOptions {
  /** The data directory, already checked (4.2). */
  home: string;
  directory?: () => SeatDirectory;
  adoption?: AdoptionRecord;
  now?: () => Date;
  log?: (line: string) => void;
}

const RULES_DIR = "rules";

export class RulesStore {
  private readonly home: string;
  private readonly directory: () => SeatDirectory;
  private readonly adoption: AdoptionRecord;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private readonly cache = new Map<string, Entry>();

  constructor(options: RulesStoreOptions) {
    this.home = options.home;
    this.directory = options.directory ?? (() => EMPTY_DIRECTORY);
    this.adoption = options.adoption ?? adoptionFile(options.home);
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => {});
    // At startup every rules file present is judged, and adopted if valid.
    this.scan();
  }

  private fileOf(line: string): string {
    return `${RULES_DIR}/${line}.json`;
  }

  /** The file's identity: changes with any edit, replacement, permission or link change. */
  private fingerprint(path: string): string {
    try {
      const st = lstatSync(path, { bigint: true });
      return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.mode, st.nlink, st.uid].join(":");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" ? "missing" : `error:${code}`;
    }
  }

  /**
   * The rules of `line` as they are now. Every rules file is looked at first (a stat each; an
   * unchanged file is not read again), so a valid file is adopted, and recorded as adopted, even
   * if its own line has not been asked about yet: deleting or breaking it later must not drop
   * back to the defaults (4.15).
   */
  view(line: string): RulesView {
    if (!isName(line)) return this.badLine(line);
    this.scan(line);
    return this.refresh(line);
  }

  /** Not a line name: nothing is read, cached or recorded. */
  private badLine(line: string): RulesView {
    const file = `${RULES_DIR}/${line}.json`;
    return {
      file,
      state: "invalid",
      since: null,
      rules: null,
      problems: [
        {
          file,
          severity: "error",
          path: "",
          message: `${JSON.stringify(line)} is not a line name`,
        },
      ],
    };
  }

  /** Refreshes every rules file present, and every line already known, except `skip`. */
  private scan(skip?: string): void {
    const lines = new Set<string>(this.cache.keys());
    for (const name of this.rulesFiles().lines) lines.add(name);
    for (const l of lines) if (l !== skip) this.refresh(l);
  }

  /** The rules of `line`, refreshed if its file or the seat directory changed. */
  private refresh(line: string): RulesView {
    const file = this.fileOf(line);
    const dir = join(this.home, RULES_DIR);
    let dirProblem: string | null = null;
    try {
      checkOwnDir(dir);
    } catch (error) {
      dirProblem = (error as Error).message;
    }
    const key = dirProblem === null ? this.fingerprint(join(this.home, file)) : `dir:${dirProblem}`;
    const revision = this.directory().revision;
    const cached = this.cache.get(line);
    // An adopted version stays adopted when only the seat directory changed: a conflict then
    // lies with the file changed later (4.15). Shelved and invalid ones are judged again.
    if (cached && cached.key === key && (cached.state === "ok" || cached.revision === revision)) {
      return cached;
    }
    const entry = this.compute(line, file, key, revision, dirProblem, cached?.lastGood ?? null);
    if (cached && cached.state !== entry.state) {
      this.log(`rules ${file}: ${cached.state} → ${entry.state}`);
    }
    this.cache.set(line, entry);
    return entry;
  }

  private compute(
    line: string,
    file: string,
    key: string,
    revision: number,
    dirProblem: string | null,
    lastGood: Entry["lastGood"],
  ): Entry {
    const now = this.now().toISOString();
    const base = { file, key, revision };
    const adopted = (rules: Rules, problems: Problem[]): Entry => {
      const since = now;
      try {
        this.adoption.markAdopted(file);
      } catch (error) {
        this.log(`cannot record that ${file} was adopted: ${(error as Error).message}`);
      }
      return { ...base, state: "ok", since, rules, problems, lastGood: { rules, since } };
    };
    const broken = (problems: Problem[]): Entry =>
      lastGood !== null
        ? {
            ...base,
            state: "stale",
            since: lastGood.since,
            rules: lastGood.rules,
            problems,
            lastGood,
          }
        : { ...base, state: "invalid", since: now, rules: null, problems, lastGood: null };
    const problem = (message: string, path = ""): Problem[] => [
      { file, severity: "error", path, message },
    ];

    if (dirProblem !== null) return broken(problem(`the rules directory: ${dirProblem}`));
    if (key === "missing") {
      if (!this.adoption.wasAdopted(file)) {
        return {
          ...base,
          state: "ok",
          since: null,
          rules: DEFAULT_RULES,
          problems: [],
          lastGood: null,
        };
      }
      if (!this.directory().lineHasSeats(line)) {
        // Retiring a line: no seats, so deleting its rules file retires it (4.15).
        try {
          this.adoption.forget(file);
        } catch (error) {
          this.log(`cannot record that ${file} was retired: ${(error as Error).message}`);
        }
        if (!this.adoption.wasAdopted(file)) {
          return {
            ...base,
            state: "ok",
            since: null,
            rules: DEFAULT_RULES,
            problems: [],
            lastGood: null,
          };
        }
      }
      return broken(
        problem(
          'the file was adopted before and is gone; write {"version": 1} to return to the defaults, or use rules.forget',
        ),
      );
    }
    let text: string | null;
    try {
      text = readOwnFile(join(this.home, file));
    } catch (error) {
      return broken(problem(`cannot be read: ${(error as Error).message}`));
    }
    if (text === null) return this.compute(line, file, "missing", revision, null, lastGood);
    const v = validateRules(text, line, file, this.directory());
    return v.rules !== null ? adopted(v.rules, v.problems) : broken(v.problems);
  }

  /** The state of a line's rules, for `line.list`. */
  state(line: string): RulesState {
    const v = this.view(line);
    return { state: v.state, since: v.since };
  }

  /** `rules.forget`: forget that the line's rules file was ever adopted (4.15). */
  forget(line: string): void {
    if (!isName(line)) return;
    this.adoption.forget(this.fileOf(line));
    this.cache.delete(line);
  }

  /** The lines that have a rules file, or had an adopted one, or were asked about. */
  lines(): string[] {
    this.scan();
    return [...this.cache.keys()].sort();
  }

  private rulesFiles(): { lines: string[]; strays: string[] } {
    const lines: string[] = [];
    const strays: string[] = [];
    try {
      const dir = join(this.home, RULES_DIR);
      if (!checkOwnDir(dir)) return { lines, strays };
      for (const entry of readdirSync(dir)) {
        if (entry.startsWith(".")) continue;
        const m = /^(.*)\.json$/.exec(entry);
        if (m && isName(m[1])) lines.push(m[1] as string);
        else strays.push(entry);
      }
    } catch {
      // The view of each line reports the directory problem.
    }
    return { lines, strays };
  }

  /**
   * `rules.check` (4.14): every problem of every rules file, plus the state of lines whose rules
   * are not adopted as written. `ok` is false when any problem is an error.
   */
  check(): { ok: boolean; problems: Problem[] } {
    const problems: Problem[] = [];
    if (this.adoption.problem !== null) {
      problems.push({ file: RECORD, severity: "error", path: "", message: this.adoption.problem });
    }
    for (const stray of this.rulesFiles().strays) {
      problems.push({
        file: `${RULES_DIR}/${stray}`,
        severity: "warning",
        path: "",
        message: "not a rules file: rules files are named <line>.json, with a valid line name",
      });
    }
    for (const line of this.lines()) {
      const v = this.view(line);
      problems.push(...v.problems);
      if (v.state === "stale") {
        problems.push({
          file: v.file,
          severity: "error",
          path: "",
          message: `not adopted: the version adopted at ${v.since} is still in use`,
        });
      } else if (v.state === "invalid") {
        problems.push({
          file: v.file,
          severity: "error",
          path: "",
          message: `no valid version: line ${line} refuses publishing, subscribing, registering, claiming and source credentials`,
        });
      }
    }
    return { ok: !problems.some((p) => p.severity === "error"), problems };
  }

  private refusal(v: RulesView): string {
    const first = v.problems.find((p) => p.severity === "error");
    const where = first ? ` (${first.path || "/"}: ${first.message})` : "";
    return `the rules file ${v.file} is invalid${where}`;
  }

  /** Whether `actor` may publish to `subject` on `line` (4.15; not_allowed when it may not). */
  publish(line: string, actor: Actor, subject: string): Verdict {
    const v = this.view(line);
    if (v.rules === null) return { ok: false, reason: this.refusal(v) };
    return mayPublishByRules(v.rules, actor, subject);
  }

  /** Whether `seat` may subscribe to `pattern` on `line` (4.15). */
  subscribe(line: string, seat: string, pattern: string): SubscribeVerdict {
    const v = this.view(line);
    if (v.rules === null) return { ok: false, code: "not_allowed", reason: this.refusal(v) };
    return maySubscribeByRules(v.rules, seat, pattern);
  }

  /**
   * Whether the local configuration is invalid (4.15): sessions' registrations and adapters'
   * claims by convention are then refused (the operator's are not), while instances batolin
   * started and has on record are still claimed. The caller decides; nameAllowed does not fold
   * this in.
   */
  configInvalid(): boolean {
    return this.directory().state === "invalid";
  }

  /** The NamePolicy B4 asks (4.1, 4.2, 4.15). */
  readonly policy: NamePolicy = {
    // The rules file only. An invalid local configuration is for the caller to act on through
    // configInvalid(): sessions and adapters are refused then, the operator is not (4.15).
    nameAllowed: (line, name) => {
      const d = this.directory();
      const v = this.view(line);
      if (v.rules === null) return false;
      // Nobody takes a source name (4.2, 4.15).
      if (v.rules.sources.has(name)) return false;
      if (d.isDeclared(line, name)) return true;
      return nameListed(v.rules, name);
    },
    isDeclared: (line, name) => {
      const d = this.directory();
      return d.state === "ok" && d.isDeclared(line, name);
    },
    hasAdmin: () => false, // 4.9 is not supported: a file with `manage` is not adopted
    sourceListed: (line, name) => {
      const v = this.view(line);
      return v.rules?.sources.has(name) ?? false;
    },
  };
}
