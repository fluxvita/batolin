// The rules files of the data directory (specification 4.15): reading `lines/<line>/rules.json`
// through the data-directory checks (4.2), caching by file identity so a change takes effect
// at once, the three file states, the record of which files were ever adopted, and the last
// valid version kept in memory when a file breaks while running. On top of the pure rules
// (rules.ts in @fluxvita/batolin-protocol) it answers the questions the rest of the local process asks,
// including the NamePolicy the callers ask (policy.ts).

import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  DEFAULT_RULES,
  EMPTY_DIRECTORY,
  mayPublishByRules,
  maySubscribeByRules,
  NO_PARTIES,
  nameListed,
  type Parties,
  type Problem,
  type Rules,
  type SeatDirectory,
  type SubscribeVerdict,
  validateRules,
} from "@fluxvita/batolin-protocol/rules.ts";
import type { Actor, Verdict } from "@fluxvita/batolin-protocol/subjects.ts";
import { type Upstream, upstreamIn } from "../cloud/deployment.ts";
import { checkOwnDir, readOwnFile, replaceOwnFile } from "../files.ts";
import { LINES_DIR, rulesFileOf } from "./line-files.ts";
import type { CloudLineRules } from "./store/cloud-lines.ts";

// ---- the record of adopted files ----

/** Which files were ever adopted (4.15 "不存在时"). Keys are paths relative to the data directory. */
export interface AdoptionRecord {
  wasAdopted(file: string): boolean;
  markAdopted(file: string): void;
  /** Throws when the record cannot be read: nothing can be forgotten then. */
  forget(file: string): void;
  /** The files on record (none when the record cannot be read: every file counts then). */
  files(): string[];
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
      if (problem !== null) throw new Error(`nothing was forgotten: ${problem}`);
      if (!files.delete(file)) return;
      save();
    },
    files: () => (problem === null ? [...files].sort() : []),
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
    files: () => [...files].sort(),
    problem: null,
  };
}

// ---- the store ----

/** The state of a line's rules (4.14 `line.list` `rules`). */
export interface RulesState {
  /**
   * ok: adopted (or no file, never adopted); stale: broken, the last valid version in use;
   * invalid: none usable; pending: a line on the cloud whose rules are not pulled yet (treated
   * as invalid, 5.0).
   */
  state: "ok" | "stale" | "invalid" | "pending";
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

/**
 * A change of a file's adoption state, for the run log's `files` events (4.14, 4.15). `line` is
 * absent for the local configuration, a device-wide file.
 */
export interface FilesEvent {
  file: string;
  line?: string;
  reason: "adopted" | "stale" | "invalid" | "conflict" | "forgotten";
}

/** The callers' interface (src/local/policy.ts): names sessions may take, sources listed. */
export interface NamePolicy {
  nameAllowed(line: string, name: string): boolean;
  isDeclared(line: string, name: string): boolean;
  hasAdmin(line: string, name: string): boolean;
  sourceListed(line: string, name: string): boolean;
}

/**
 * What the rules store needs of the local configuration to settle a cross-file conflict (4.15):
 * its declared seats as the file is on disk now (its valid current version, else the version in
 * effect) and that version's modification time. It must not ask the rules anything.
 */
export interface ConfigPeer {
  peek(): { isDeclared(line: string, name: string): boolean; mtime: bigint | null; key: string };
}

/** A rules file as it is on disk now, judged without adopting it (the configuration's checks). */
export interface RulesPeek {
  /** Its sources: the valid current version's, else the version in effect's; null if none. */
  sources: ReadonlySet<string> | null;
  /** That version's star hub (4.15 `star`), or null: no wildcard seat's prefix may match it. */
  hub?: string | null;
  /** That version's modification time. */
  mtime: bigint | null;
  /** The file's identity, so a change is noticed. */
  key: string;
}

interface Entry extends RulesView {
  /** Not adopted only because of cross-file conflicts. */
  conflict: boolean;
  /** The line was retired by deleting its rules file (4.15). */
  retired: boolean;
  /** The file's identity when this was computed. */
  key: string;
  /** Its modification time then. */
  mtime: bigint | null;
  /** The directory revision when this was computed. */
  revision: number;
  /** The configuration file's identity when this was computed. */
  configKey: string;
  lastGood: { rules: Rules; since: string; key: string; mtime: bigint | null } | null;
  /** Judged as a draft (its line is on the cloud): never recorded as adopted, no events. */
  draft: boolean;
}

/** A problem with what a person's own language can be found by, where there is such a text. */
export interface RulesProblem extends Problem {
  /**
   * The draft of `line` differs from the rules in effect in `keys`. `behind`: it was not made from
   * the rules there are now, and rules.push is refused until it is pulled.
   */
  drift?: { line: string; keys: string[]; behind: boolean; at: Upstream };
}

/** What the rules store needs of the cache of the cloud's lines (CloudLines). */
export interface CloudRules {
  isJoined(line: string): boolean;
  /** The rules part of a line's cache (no names or subscriptions), or null. */
  rulesOf(line: string): CloudLineRules | null;
  /** Moves on with every change of the cache: unchanged, nothing is read again. */
  revision(): number;
}

export interface RulesStoreOptions {
  /** The data directory, already checked (4.2). */
  home: string;
  directory?: () => SeatDirectory;
  /** The record of adopted files, required: the configuration store must share the same one. */
  adoption: AdoptionRecord;
  /** The local configuration, for cross-file conflicts (ConfigStore; also via connectConfig). */
  config?: ConfigPeer;
  /** Called when a rules file's adoption state changes (the run log's `files`). */
  onState?: (event: FilesEvent) => void;
  /** The cache of the cloud's lines (5.0): the lines taken part in go by its rules. */
  cloud?: CloudRules;
  /** The lines with a declared or registered seat or a registered source (doctor's warnings). */
  linesInUse?: () => string[];
  now?: () => Date;
  log?: (line: string) => void;
}

export class RulesStore {
  private readonly home: string;
  private readonly directory: () => SeatDirectory;
  /** The record of adopted files (shared with the configuration store and DefaultRules). */
  readonly adoption: AdoptionRecord;
  private config: ConfigPeer | null;
  private readonly onState: (event: FilesEvent) => void;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private readonly cache = new Map<string, Entry>();
  private readonly peeks = new Map<string, RulesPeek>();
  private readonly cloud: CloudRules | null;
  private readonly linesInUse: () => string[];
  /** Why a line's default rules file could not be written (DefaultRules.lastError), if known. */
  private writeError: (line: string) => string | null = () => null;
  /** The cloud lines' views, with the cache state they were judged at. */
  private readonly cloudViews = new Map<string, { key: string; view: RulesView }>();
  /** False while the files present at startup are judged: a conflict then costs the rules file. */
  private started = false;

  constructor(options: RulesStoreOptions) {
    this.home = options.home;
    this.directory = options.directory ?? (() => EMPTY_DIRECTORY);
    this.adoption = options.adoption;
    this.config = options.config ?? null;
    this.onState = options.onState ?? (() => {});
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => {});
    this.cloud = options.cloud ?? null;
    this.linesInUse = options.linesInUse ?? (() => []);
    // At startup every rules file present is judged, and adopted if valid.
    this.scan();
    this.started = true;
  }

  /** Connects the local configuration, if it was not passed at construction. */
  connectConfig(config: ConfigPeer): void {
    this.config = config;
  }

  private fileOf(line: string): string {
    return rulesFileOf(line);
  }

  /** The file's identity (changed by any edit, replacement, permission or link change), mtime. */
  private fingerprint(path: string): { key: string; mtime: bigint | null } {
    try {
      const st = lstatSync(path, { bigint: true });
      return {
        key: [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.mode, st.nlink, st.uid].join(":"),
        mtime: st.mtimeNs,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return {
        key: code === "ENOENT" || code === "ENOTDIR" ? "missing" : `error:${code}`,
        mtime: null,
      };
    }
  }

  /** The problem of `lines/` or of the line's own directory, if any (4.2: owned, not a link). */
  private dirProblem(line: string): string | null {
    try {
      if (checkOwnDir(join(this.home, LINES_DIR))) checkOwnDir(join(this.home, LINES_DIR, line));
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** Whether the line's directory is there (4.15: a line with a directory exists). */
  private dirExists(line: string): boolean {
    try {
      return lstatSync(join(this.home, LINES_DIR, line)).isDirectory();
    } catch {
      return false;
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
    // 5.0: a line taken part in on the cloud goes by the cloud's rules, cached; its rules file,
    // if any, is only a draft (4.13).
    if (this.cloud?.isJoined(line)) return this.cloudView(line);
    return this.fileView(line);
  }

  /**
   * The draft of a line taken part in on the cloud: its rules file as judged (never adopted, no
   * events), for doctor to compare with the cloud's (5.0); null for a line not on the cloud,
   * whose file is in effect (view()).
   */
  draftView(line: string): RulesView | null {
    if (!isName(line) || !this.cloud?.isJoined(line)) return null;
    return this.fileView(line);
  }

  /** The rules of `line` as its rules file gives them (4.15). */
  private fileView(line: string): RulesView {
    this.scan(line);
    return this.refresh(line);
  }

  /**
   * The rules of a line taken part in on the cloud, from the cache (5.0, 5.10): ok with the
   * cloud's rules; stale when the latest ones cannot be read (4.15: the last good ones stay);
   * invalid when none ever could; pending until they are first pulled (5.0, !198: treated as
   * invalid, never the rules file, never the defaults). Judged again only when the cache or
   * the seats change.
   */
  private cloudView(line: string): RulesView {
    // Unchanged cache, unchanged view: nothing read (every message checks the rules a few
    // times). The cloud's rules are judged alone (EMPTY_DIRECTORY): a seat declared here must
    // not make them invalid; what may register is the control plane's to say (5.0).
    const key = String(this.cloud?.revision() ?? 0);
    const memo = this.cloudViews.get(line);
    if (memo !== undefined && memo.key === key) return memo.view;
    const cached = this.cloud?.rulesOf(line) ?? null;
    const file = `cloud:${line}`;
    const directory = EMPTY_DIRECTORY;
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    // 4.15: invalid since when it became invalid, kept while it stays so (pulls in between too).
    const invalidSince =
      memo?.view.state === "invalid" ? memo.view.since : this.now().toISOString();
    let view: RulesView;
    if (cached === null || cached.pulledAt === null) {
      view = {
        file,
        state: "pending",
        since: null,
        rules: null,
        problems: [
          {
            file,
            severity: "error",
            path: "",
            message: `the rules of line ${line} are not pulled from ${upstreamIn(this.home)} yet: everything on it is refused until they are`,
          },
        ],
      };
    } else if (cached.goodRulesText === null) {
      view = {
        file,
        state: "invalid",
        since: invalidSince,
        rules: null,
        problems: [
          {
            file,
            severity: "error",
            path: "",
            message: `${upstreamIn(this.home)}'s rules of line ${line} cannot be read: ${cached.rulesProblem ?? "unknown"}`,
          },
        ],
      };
    } else {
      // A collaborator's view: an absent key is not seen, not its default (6.2).
      const checked = validateRules(
        cached.goodRulesText,
        line,
        file,
        directory,
        cached.view === "collaborator" ? { view: "collaborator" } : {},
      );
      const problems = [...checked.problems];
      if (cached.rulesProblem !== null) {
        problems.push({
          file,
          severity: "warning",
          path: "",
          message: `${upstreamIn(this.home)}'s latest rules cannot be read (${cached.rulesProblem}); the version adopted at ${iso(cached.goodAt)} is still in use`,
        });
      }
      view = {
        file,
        state: checked.rules === null ? "invalid" : cached.rulesProblem === null ? "ok" : "stale",
        since: checked.rules === null ? invalidSince : iso(cached.goodAt ?? cached.pulledAt),
        rules: checked.rules,
        problems,
      };
    }
    if (memo !== undefined && memo.view.state !== view.state) {
      this.log(`rules ${file}: ${memo.view.state} → ${view.state}`);
    }
    this.cloudViews.set(line, { key, view });
    return view;
  }

  /** Not a line name: nothing is read, cached or recorded. */
  private badLine(line: string): RulesView {
    const file = rulesFileOf(line);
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

  /** Where the warning on a line without a rules file learns why it could not be written. */
  useWriteError(fn: (line: string) => string | null): void {
    this.writeError = fn;
  }

  /** Forgets what was judged of `line`: its file was written (and adopted) behind its back. */
  invalidate(line: string): void {
    this.cache.delete(line);
    this.peeks.delete(line);
  }

  /** Refreshes every rules file present, and every line already known, except `skip`. */
  private scan(skip?: string): void {
    const lines = new Set<string>(this.cache.keys());
    for (const name of this.rulesFiles().lines) lines.add(name);
    // Lines whose adopted file is gone are judged too, also after a restart (4.15).
    for (const file of this.adoption.files()) {
      const m = /^lines\/([^/]+)\/rules\.json$/.exec(file);
      if (m !== null && isName(m[1])) lines.add(m[1] as string);
    }
    for (const l of lines) if (l !== skip) this.refresh(l);
  }

  /** The rules of `line`, refreshed if its file, the configuration's file or the seats changed. */
  private refresh(line: string): RulesView {
    const file = this.fileOf(line);
    const dirProblem = this.dirProblem(line);
    let fp =
      dirProblem === null
        ? this.fingerprint(join(this.home, file))
        : { key: `dir:${dirProblem}`, mtime: null };
    // The file missing with its directory, or the directory gone too (a retirement, 4.15).
    if (fp.key === "missing" && !this.dirExists(line)) fp = { key: "missing:dir", mtime: null };
    const peer = this.config?.peek() ?? null;
    const configKey = peer?.key ?? "";
    const revision = this.directory().revision;
    const cached = this.cache.get(line);
    // 5.0: the rules file of a line on the cloud is a draft: checked, never adopted.
    const draft = this.cloud?.isJoined(line) ?? false;
    // Judged again when its file or the configuration's file changes. When only the registered
    // seats change, an adopted version stays adopted; shelved and invalid ones are judged again.
    if (
      cached &&
      cached.draft === draft &&
      cached.key === fp.key &&
      cached.configKey === configKey &&
      (cached.state === "ok" || cached.revision === revision)
    ) {
      return cached;
    }
    const entry = this.compute(
      line,
      file,
      fp,
      revision,
      configKey,
      peer,
      dirProblem,
      cached?.lastGood ?? null,
      draft,
    );
    if (!draft && cached && cached.state !== entry.state) {
      this.log(`rules ${file}: ${cached.state} → ${entry.state}`);
    }
    const reason = draft ? null : filesReason(cached?.draft ? null : cached, entry);
    if (reason !== null) this.onState({ file, line, reason });
    this.cache.set(line, entry);
    return entry;
  }

  private compute(
    line: string,
    file: string,
    fp: { key: string; mtime: bigint | null },
    revision: number,
    configKey: string,
    peer: ReturnType<ConfigPeer["peek"]> | null,
    dirProblem: string | null,
    lastGood: Entry["lastGood"],
    draft: boolean,
  ): Entry {
    const now = this.now().toISOString();
    const base = {
      file,
      key: fp.key,
      mtime: fp.mtime,
      revision,
      configKey,
      conflict: false,
      retired: false,
      draft,
    };
    const adopted = (rules: Rules, problems: Problem[]): Entry => {
      // The same version judged again keeps the time it was adopted.
      const since = lastGood !== null && lastGood.key === fp.key ? lastGood.since : now;
      try {
        if (!draft) this.adoption.markAdopted(file);
      } catch (error) {
        this.log(`cannot record that ${file} was adopted: ${(error as Error).message}`);
      }
      return {
        ...base,
        state: "ok",
        since,
        rules,
        problems,
        lastGood: { rules, since, key: fp.key, mtime: fp.mtime },
      };
    };
    const broken = (problems: Problem[], conflict = false): Entry =>
      lastGood !== null
        ? {
            ...base,
            conflict,
            state: "stale",
            since: lastGood.since,
            rules: lastGood.rules,
            problems,
            lastGood,
          }
        : {
            ...base,
            conflict,
            state: "invalid",
            since: now,
            rules: null,
            problems,
            lastGood: null,
          };
    const problem = (message: string, path = ""): Problem[] => [
      { file, severity: "error", path, message },
    ];
    const defaults = (): Entry => ({
      ...base,
      state: "ok",
      since: null,
      rules: DEFAULT_RULES,
      problems: [],
      lastGood: null,
    });

    if (dirProblem !== null) return broken(problem(`the rules directory: ${dirProblem}`));
    if (fp.key === "missing" || fp.key === "missing:dir") {
      if (!this.adoption.wasAdopted(file)) return defaults();
      if (!this.directory().lineHasSeats(line) && !this.dirExists(line)) {
        // Retiring a line: no seats, so deleting its directory retires it (4.15).
        try {
          this.adoption.forget(file);
        } catch (error) {
          this.log(`cannot record that ${file} was retired: ${(error as Error).message}`);
        }
        if (!this.adoption.wasAdopted(file)) return { ...defaults(), retired: true };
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
    if (text === null) {
      return this.compute(
        line,
        file,
        { key: "missing", mtime: null },
        revision,
        configKey,
        peer,
        null,
        lastGood,
        draft,
      );
    }
    const directory = this.directory();
    // With the configuration connected, conflicts with declared seats are settled here by
    // which file changed later; otherwise the directory's declared seats count as before.
    const v = validateRules(
      text,
      line,
      file,
      peer === null ? directory : { ...directory, isDeclared: () => false },
      // devices only acts on the cloud: on a line only here it is pointed out (4.15).
      { localOnly: !draft },
    );
    if (v.rules === null) return broken(v.problems, v.conflictOnly);
    if (peer !== null) {
      // The rules file is not adopted when it changed later than the configuration, on a tie,
      // or at startup (4.15).
      const rulesLater =
        !this.started || peer.mtime === null || fp.mtime === null || fp.mtime >= peer.mtime;
      const conflicts = [...v.rules.sources.keys()].filter((s) => peer.isDeclared(line, s));
      if (rulesLater && conflicts.length > 0) {
        return broken(
          [
            ...v.problems,
            ...conflicts.map(
              (s): Problem => ({
                file,
                severity: "error",
                path: `/sources/${s}`,
                message:
                  "a source name must not be the name of a seat declared in the local configuration",
              }),
            ),
          ],
          true,
        );
      }
    }
    return adopted(v.rules, v.problems);
  }

  /**
   * `line`'s rules file as it is on disk now, judged without adopting it: the sources of its
   * valid current version, else of the version in effect. Asks nothing of the configuration or
   * the seat directory, so the configuration store can call it while it is being judged.
   */
  peekSources(line: string): RulesPeek {
    if (!isName(line)) return { sources: null, mtime: null, key: "" };
    // 5.0: a line on the cloud goes by the cloud's rules here too, never by its draft.
    if (this.cloud?.isJoined(line)) {
      const v = this.cloudView(line);
      return {
        sources: new Set(v.rules?.sources.keys() ?? []),
        hub: v.rules?.star?.hub ?? null,
        mtime: null,
        key: `cloud:${this.cloud.revision()}`,
      };
    }
    const file = this.fileOf(line);
    const dirProblem = this.dirProblem(line);
    const fp =
      dirProblem === null
        ? this.fingerprint(join(this.home, file))
        : { key: `dir:${dirProblem}`, mtime: null };
    const cached = this.peeks.get(line);
    if (cached && cached.key === fp.key) return cached;
    let peek: RulesPeek | null = null;
    if (dirProblem === null && fp.key !== "missing") {
      try {
        const text = readOwnFile(join(this.home, file));
        const v = text === null ? null : validateRules(text, line, file, EMPTY_DIRECTORY);
        if (v?.rules)
          peek = {
            sources: new Set(v.rules.sources.keys()),
            hub: v.rules.star?.hub ?? null,
            mtime: fp.mtime,
            key: fp.key,
          };
      } catch {
        // Unreadable: the version in effect counts.
      }
    }
    if (peek === null) {
      const good = this.cache.get(line)?.lastGood ?? null;
      peek = {
        sources: good ? new Set(good.rules.sources.keys()) : null,
        hub: good?.rules.star?.hub ?? null,
        mtime: good?.mtime ?? null,
        key: fp.key,
      };
    }
    this.peeks.set(line, peek);
    return peek;
  }

  /** The state of a line's rules, for `line.list`. */
  state(line: string): RulesState {
    const v = this.view(line);
    return { state: v.state, since: v.since };
  }

  /** `rules.forget`: forget that the line's rules file was ever adopted (4.15). */
  forget(line: string): void {
    if (!isName(line)) return;
    const file = this.fileOf(line);
    const wasAdopted = this.adoption.wasAdopted(file);
    this.adoption.forget(file);
    this.cache.delete(line);
    this.peeks.delete(line);
    if (wasAdopted) this.onState({ file, line, reason: "forgotten" });
  }

  /** The lines with a directory under lines/ (4.15: a line exists with its directory). */
  lineDirs(): string[] {
    return this.rulesFiles().lines.sort();
  }

  /** The lines that have a rules file, or had an adopted one, or were asked about. */
  lines(): string[] {
    this.scan();
    return [...this.cache.keys()].sort();
  }

  /**
   * The line directories under `lines/` (a directory with a line name is a line, with a rules
   * file or not, 4.15), and what else is there (ignored; pointed out).
   */
  private rulesFiles(): { lines: string[]; strays: string[]; links: string[] } {
    const lines: string[] = [];
    const strays: string[] = [];
    const links: string[] = [];
    try {
      const dir = join(this.home, LINES_DIR);
      if (!checkOwnDir(dir)) return { lines, strays, links };
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        if (entry.isDirectory() && isName(entry.name)) lines.push(entry.name);
        else if (entry.isSymbolicLink()) links.push(entry.name);
        else strays.push(entry.name);
      }
    } catch {
      // The view of each line reports the directory problem.
    }
    return { lines, strays, links };
  }

  /**
   * `rules.check` (4.14): every problem of every rules file, plus the state of lines whose rules
   * are not adopted as written. `ok` is false when any problem is an error.
   */
  /**
   * How `text` would be judged as `line`'s rules file if written now (4.14 rules.write): its
   * problems as view() would find them. A source named as a declared seat is an error, as the
   * file would then be the later one (4.15).
   */
  judgeText(line: string, text: string): Problem[] {
    const file = rulesFileOf(line);
    const draft = this.cloud?.isJoined(line) ?? false;
    const peer = this.config?.peek() ?? null;
    const directory = this.directory();
    const v = validateRules(
      text,
      line,
      file,
      peer === null ? directory : { ...directory, isDeclared: () => false },
      { localOnly: !draft },
    );
    if (v.rules === null || peer === null) return v.problems;
    const conflicts = [...v.rules.sources.keys()].filter((s) => peer.isDeclared(line, s));
    return [
      ...v.problems,
      ...conflicts.map(
        (s): Problem => ({
          file,
          severity: "error",
          path: `/sources/${s}`,
          message:
            "a source name must not be the name of a seat declared in the local configuration",
        }),
      ),
    ];
  }

  check(): { ok: boolean; problems: RulesProblem[] } {
    const problems: RulesProblem[] = [];
    if (this.adoption.problem !== null) {
      problems.push({ file: RECORD, severity: "error", path: "", message: this.adoption.problem });
    }
    problems.push(...this.layoutWarnings());
    for (const link of this.rulesFiles().links) {
      problems.push({
        file: `${LINES_DIR}/${link}`,
        severity: "warning",
        path: "",
        message:
          "a symbolic link: ignored, as 4.2 refuses links in the data directory (make it a directory)",
      });
    }
    for (const stray of this.rulesFiles().strays) {
      problems.push({
        file: `${LINES_DIR}/${stray}`,
        severity: "warning",
        path: "",
        message:
          "ignored: lines/ holds a directory per line, named with a valid line name, its rules in rules.json",
      });
    }
    for (const line of this.lines()) {
      // The rules file as written: for a line on the cloud, a draft (4.13).
      const v = this.fileView(line);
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
      const drift = this.cloudDrift(line, v);
      if (drift !== null) problems.push(drift);
    }
    return { ok: !problems.some((p) => p.severity === "error"), problems };
  }

  /**
   * doctor's warnings on the layout (4.15): a line with seats or sources but no rules file (the
   * default one could not be written, or it was moved away); a line with only a rules file whose
   * name is one edit from, or a prefix of at least 3 characters of, a line with seats (perhaps a
   * typo); the old rules/ directory, no longer read (0020). Lines on the cloud are left out.
   */
  private layoutWarnings(): Problem[] {
    const out: Problem[] = [];
    const local = (l: string) => isName(l) && !(this.cloud?.isJoined(l) ?? false);
    const inUse = [...new Set(this.linesInUse())].filter(local).sort();
    for (const line of inUse) {
      const file = this.fileOf(line);
      if (this.adoption.wasAdopted(file)) continue; // gone after adoption: an error already
      if (this.fingerprint(join(this.home, file)).key.startsWith("missing")) {
        const why = this.writeError(line);
        out.push({
          file,
          severity: "warning",
          path: "",
          message:
            why === null
              ? `line ${line} has seats or sources but no rules file: the defaults apply (batolin rules forget ${line} writes the default file)`
              : `line ${line} has seats or sources but no rules file, and its default file could not be written: ${why}. The defaults apply`,
        });
      }
    }
    const used = new Set(inUse);
    for (const line of this.rulesFiles().lines.filter(local).sort()) {
      if (used.has(line)) continue;
      const near = inUse.find((other) => nearName(line, other));
      if (near !== undefined) {
        out.push({
          file: this.fileOf(line),
          severity: "warning",
          path: "",
          message: `line ${line} has a rules file but no seats or sources, and its name is close to line ${near}'s: a misspelt name? Delete lines/${line}/ to retire it`,
        });
      }
    }
    if (existsSync(join(this.home, "rules"))) {
      out.push({
        file: "rules/",
        severity: "warning",
        path: "",
        message:
          "no longer read: rules files are lines/<line>/rules.json now (0020); move each one there",
      });
    }
    return out;
  }

  /**
   * On a line taken part in on the cloud, how its rules file (a draft, 4.13) differs from the
   * cloud's rules in effect (5.0: doctor points it out): a warning naming the top-level keys that
   * differ. Null when the line is not on the cloud, there is no rules file, either cannot be
   * read (or the draft does not check out), or they are the same.
   */
  private cloudDrift(line: string, draft: RulesView): RulesProblem | null {
    // A draft that does not check out reports its own errors; the last good one it keeps is no
    // longer what is on disk.
    if (!this.cloud?.isJoined(line) || draft.rules === null || draft.state !== "ok") return null;
    if (!existsSync(join(this.home, draft.file))) return null;
    // On a collaborator's device the file is no draft of anything: a view is not compared (6.2).
    if (this.cloud.rulesOf(line)?.view === "collaborator") return null;
    const text = this.cloud.rulesOf(line)?.goodRulesText ?? null;
    if (text === null) return null;
    const cloud = validateRules(text, line, `cloud:${line}`, EMPTY_DIRECTORY).rules;
    if (cloud === null) return null;
    const a = draft.rules as unknown as Record<string, unknown>;
    const b = cloud as unknown as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((k) => canonical(a[k]) !== canonical(b[k]))
      .sort();
    if (keys.length === 0) return null;
    const { draftBase, rulesVersion } = this.cloud.rulesOf(line) ?? {};
    const behind = draftBase == null || draftBase !== rulesVersion;
    const theirs = `${upstreamIn(this.home)}'s`;
    return {
      file: draft.file,
      severity: "warning",
      path: "",
      message:
        `differs from ${theirs} rules of line ${line} in ${keys.join(", ")}. ` +
        `${theirs.replace(/^t/, "T")} are in effect; this file is only a draft` +
        (behind
          ? ". It was not made from the rules there now, so it cannot be pushed: pull first, then make your changes again"
          : ""),
      drift: { line, keys, behind, at: upstreamIn(this.home) },
    };
  }

  private refusal(v: RulesView): string {
    const first = v.problems.find((p) => p.severity === "error");
    if (v.file.startsWith("cloud:")) return first?.message ?? `${v.file} is not usable`;
    const where = first ? ` (${first.path || "/"}: ${first.message})` : "";
    return `the rules file ${v.file} is invalid${where}`;
  }

  /**
   * The rules in effect on `line` (null when invalid), with the reason to give when invalid, and
   * whose the names are (6.2): every decision on these rules takes `parties`.
   */
  rules(line: string): { rules: Rules | null; refusal: string; parties: Parties } {
    const v = this.view(line);
    return {
      rules: v.rules,
      refusal: v.rules === null ? this.refusal(v) : "",
      parties: this.partiesOf(line),
    };
  }

  /**
   * Whose the names on `line` are (6.2; protocol Parties): none but on a line on the cloud, from
   * the source set with setParties (the cache: CloudNames and the declared seats).
   */
  partiesOf(line: string): Parties {
    return this.cloud?.isJoined(line) === true ? this.partiesSource(line) : NO_PARTIES;
  }

  /** Where the parties of a line on the cloud come from (set once the cloud's names are known). */
  setParties(source: (line: string) => Parties): void {
    this.partiesSource = source;
  }

  private partiesSource: (line: string) => Parties = () => NO_PARTIES;

  /** Whether `actor` may publish to `subject` on `line` (4.15; not_allowed when it may not). */
  publish(line: string, actor: Actor, subject: string): Verdict {
    const v = this.view(line);
    if (v.rules === null) return { ok: false, reason: this.refusal(v) };
    return mayPublishByRules(v.rules, actor, subject, this.partiesOf(line));
  }

  /** Whether `seat` may subscribe to `pattern` on `line` (4.15). */
  subscribe(line: string, seat: string, pattern: string): SubscribeVerdict {
    const v = this.view(line);
    if (v.rules === null) return { ok: false, code: "not_allowed", reason: this.refusal(v) };
    return maySubscribeByRules(v.rules, seat, pattern, this.partiesOf(line));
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

  /** The NamePolicy the callers ask (4.1, 4.2, 4.15). */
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

/**
 * The `files` reason for a change from `before` to `after`, or null when nothing changed that
 * the run log reports: a version adopted (a new one), a line retired, a state or its cause.
 */
export function filesReason(
  before:
    | { state: string; conflict: boolean; key?: string; lastGood: { key: string } | null }
    | undefined
    | null,
  after: {
    state: string;
    conflict: boolean;
    retired?: boolean;
    key: string;
    lastGood: { key: string } | null;
  },
): FilesEvent["reason"] | null {
  if (after.state === "ok") {
    if (after.retired) return "forgotten";
    const adoptedNow = after.lastGood !== null && after.lastGood.key === after.key;
    if (adoptedNow && before?.lastGood?.key !== after.key) return "adopted";
    return null;
  }
  if (before && before.state === after.state && before.conflict === after.conflict) return null;
  return after.conflict ? "conflict" : (after.state as "stale" | "invalid");
}

/** JSON with object keys in order (a Map as an object): equal values give equal text. */
function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_k, v: unknown) => {
    const o = v instanceof Map ? Object.fromEntries([...v]) : v;
    if (o === null || typeof o !== "object" || Array.isArray(o)) return o;
    const entries = Object.entries(o as Record<string, unknown>);
    entries.sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    return Object.fromEntries(entries);
  });
}

/**
 * Whether two line names look like one misspelt (4.15 doctor): one edit apart, or the shorter,
 * at least 3 characters, a prefix of the longer.
 */
export function nearName(a: string, b: string): boolean {
  if (a === b) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 3 && long.startsWith(short)) return true;
  if (long.length - short.length > 1) return false;
  // One substitution, insertion or deletion.
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (short.length === long.length) return short.slice(i + 1) === long.slice(i + 1);
  return short.slice(i) === long.slice(i + 1);
}
