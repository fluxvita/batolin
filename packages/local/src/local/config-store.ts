// The local configuration of the data directory, `config.json` (specification 4.15): read
// through the data-directory checks (4.2), cached by file identity, the three file states, the
// record of adopted files (shared with the rules store), the last valid version kept in memory
// when the file breaks while running, and the cross-file conflict with the rules. It provides
// the declared-seat part of the SeatDirectory the rules store and the callers use.
//
// Cross-file conflicts (a seat named like a source in the rules of its line) are settled by
// which file was modified later; on a tie, and at startup, the rules file is the one not adopted
// (4.15). Each store judges its own file against the other file as it is on disk now (its valid
// current version, else the version in effect), so both reach the same verdict whichever is
// asked first. Neither asks the other to adopt anything while it is being judged.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Problem } from "@fluxvita/batolin-protocol/rules.ts";
import { readOwnFile } from "../files.ts";
import {
  type Config,
  type DeclaredSeat,
  defaultConfig,
  validateConfig,
} from "../protocol/config.ts";
import {
  type AdoptionRecord,
  type ConfigPeer,
  type FilesEvent,
  filesReason,
  type RulesPeek,
} from "./rules-store.ts";

const FILE = "config.json";

/** The declared-seat part of the SeatDirectory (rules.ts in @fluxvita/batolin-protocol). */
export interface DeclaredPart {
  state: "ok" | "invalid";
  /** Changes whenever the declared seats in effect, or the state, change. In memory. */
  revision: number;
  isDeclared(line: string, name: string): boolean;
  /** Whether any seat is declared on the line (4.15 "撤掉一个 line"). */
  lineHasSeats(line: string): boolean;
}

export interface ConfigView {
  state: "ok" | "stale" | "invalid";
  since: string | null;
  /** The configuration in effect; null when invalid. */
  config: Config | null;
  problems: Problem[];
}

/** What the configuration store needs of the rules store (RulesStore). */
export interface RulesPeer {
  peekSources(line: string): RulesPeek;
}

export interface ConfigStoreOptions {
  /** The data directory, already checked (4.2). */
  home: string;
  /** The record of adopted files, required: the rules store must share the same one. */
  adoption: AdoptionRecord;
  /** The rules (RulesStore), for cross-file conflicts; also via connectRules. */
  rules?: RulesPeer;
  /** Called when the file's adoption state changes (the run log's `files`, without a line). */
  onState?: (event: FilesEvent) => void;
  now?: () => Date;
  log?: (line: string) => void;
  /**
   * The seats wildcard seats made of names (4.8), given the configuration in effect: added to
   * its `seats` in the view, as seats declared (a name declared plainly is left out: the plain
   * declaration wins). Asked again after derivedChanged().
   */
  derived?: (config: Config) => DeclaredSeat[];
}

interface Entry extends ConfigView {
  /** Not adopted only because of cross-file conflicts. */
  conflict: boolean;
  key: string;
  mtime: bigint | null;
  /** The identities of the rules files of the declared lines when this was computed. */
  rulesStamp: string;
  lastGood: { config: Config; since: string; key: string; mtime: bigint | null } | null;
}

interface Peek {
  key: string;
  seats: ReadonlySet<string>;
  lines: readonly string[];
  mtime: bigint | null;
}

const seatKey = (line: string, name: string) => `${line}\u0000${name}`;

export class ConfigStore implements ConfigPeer {
  private readonly home: string;
  private readonly adoption: AdoptionRecord;
  private rules: RulesPeer | null;
  private readonly onState: (event: FilesEvent) => void;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private entry: Entry | null = null;
  private peeked: Peek | null = null;
  private declaredRevision = 0;
  /** The declared seats of the version in effect changed (called from within view()). */
  onDeclared: (() => void) | null = null;
  private declaredSignature = "";
  private readonly derived: ((config: Config) => DeclaredSeat[]) | null;
  /** Set while the derived seats are being made (withDerived). */
  private deriving = false;
  /** Bumped by derivedChanged(): the derived seats are asked again. */
  private derivedVersion = 0;
  /** The view with the derived seats, for the entry and derived version it was made of. */
  private shown: { entry: Entry; version: number; view: ConfigView } | null = null;
  /**
   * False while the file present at startup is judged, before the rules and without the cross-file
   * check.
   */
  private started = false;

  constructor(options: ConfigStoreOptions) {
    this.home = options.home;
    this.adoption = options.adoption;
    this.rules = options.rules ?? null;
    this.onState = options.onState ?? (() => {});
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => {});
    this.derived = options.derived ?? null;
    // At startup the configuration is judged first, without the cross-file check: when both
    // files are present and conflict, the rules file is the one not adopted (4.15).
    this.view();
    this.started = true;
  }

  /** Connects the rules store once it exists (it is created after this one). */
  connectRules(rules: RulesPeer): void {
    this.rules = rules;
    // What was decided before the rules were connected (at startup) stands: only a later change
    // of a rules file makes the configuration be judged again.
    if (this.entry !== null) this.entry.rulesStamp = this.rulesStamp();
  }

  private fingerprint(): { key: string; mtime: bigint | null } {
    try {
      const st = lstatSync(join(this.home, FILE), { bigint: true });
      return {
        key: [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.mode, st.nlink, st.uid].join(":"),
        mtime: st.mtimeNs,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { key: code === "ENOENT" ? "missing" : `error:${code}`, mtime: null };
    }
  }

  /** The file as it is on disk now: its valid current version, else the version in effect. */
  private peekNow(): Peek {
    const fp = this.fingerprint();
    if (this.peeked !== null && this.peeked.key === fp.key) return this.peeked;
    let peek: Peek | null = null;
    const of = (config: Config, mtime: bigint | null): Peek => ({
      key: fp.key,
      seats: new Set(config.seats.map((s) => seatKey(s.line, s.name))),
      // The lines of its wildcard seats too: their rules' star hub is checked against them.
      lines: [...new Set([...config.seats, ...config.wildcards].map((s) => s.line))].sort(),
      mtime,
    });
    if (fp.key !== "missing") {
      try {
        const text = readOwnFile(join(this.home, FILE));
        const v = text === null ? null : validateConfig(text, FILE);
        if (v?.config) peek = of(v.config, fp.mtime);
      } catch {
        // Unreadable: the version in effect counts.
      }
    }
    if (peek === null) {
      const good = this.entry?.lastGood ?? null;
      peek = good
        ? of(good.config, good.mtime)
        : { key: fp.key, seats: new Set(), lines: [], mtime: null };
    }
    this.peeked = peek;
    return peek;
  }

  /**
   * The declared seats as the file is on disk now, with that version's modification time, for
   * the rules store's conflict check (ConfigPeer). Asks nothing of the rules.
   */
  peek(): { isDeclared(line: string, name: string): boolean; mtime: bigint | null; key: string } {
    const p = this.peekNow();
    return {
      key: p.key,
      mtime: p.mtime,
      isDeclared: (line, name) => p.seats.has(seatKey(line, name)),
    };
  }

  /** The identities of the rules files of the lines the file declares seats on. */
  private rulesStamp(): string {
    const rules = this.rules;
    if (rules === null) return "";
    return this.peekNow()
      .lines.map((l) => `${l}=${rules.peekSources(l).key}`)
      .join(";");
  }

  /**
   * The configuration as it is now, refreshed if its file changed, or a rules file of a line it
   * declares seats on (so a version set aside over a conflict is adopted as soon as the rules
   * stop conflicting, whoever is asked first).
   */
  view(): ConfigView {
    const fp = this.fingerprint();
    const stamp = this.rulesStamp();
    const cached = this.entry;
    if (cached && cached.key === fp.key && cached.rulesStamp === stamp)
      return this.withDerived(cached);
    const entry = this.compute(fp, stamp, cached?.lastGood ?? null);
    if (cached && cached.state !== entry.state)
      this.log(`${FILE}: ${cached.state} → ${entry.state}`);
    // Kept before the listener hears of it: it plans again at once, and that reads this view,
    // which must find the new version adopted rather than adopt (and record) it a second time.
    this.entry = entry;
    const view = this.withDerived(entry);
    const reason = filesReason(cached, entry);
    if (reason !== null) this.onState({ file: FILE, reason });
    return view;
  }

  /** The names wildcard seats made seats of changed (4.8): the view asks for them again. */
  derivedChanged(): void {
    this.derivedVersion++;
    this.view();
  }

  /**
   * `entry` with the seats wildcard seats made added to its configuration's (4.8), the declared
   * revision moved when they change. Made once per entry and derived version.
   */
  private withDerived(entry: Entry): ConfigView {
    const had = this.shown;
    if (had !== null && had.entry === entry && had.version === this.derivedVersion) return had.view;
    // Asked again while the derived seats are being made (the rules they are judged by read the
    // declared seats): the view as the file has it, not cached.
    if (this.deriving) return entry;
    let view: ConfigView = entry;
    if (this.derived !== null && entry.config !== null) {
      const config = entry.config;
      const plain = new Set(config.seats.map((s) => seatKey(s.line, s.name)));
      let made: DeclaredSeat[];
      this.deriving = true;
      try {
        made = this.derived(config);
      } finally {
        this.deriving = false;
      }
      const extra = made.filter((s) => !plain.has(seatKey(s.line, s.name)));
      if (extra.length > 0)
        view = { ...entry, config: { ...config, seats: [...config.seats, ...extra] } };
    }
    this.shown = { entry, version: this.derivedVersion, view };
    this.updateDeclared(view);
    return view;
  }

  private compute(
    fp: { key: string; mtime: bigint | null },
    rulesStamp: string,
    lastGood: Entry["lastGood"],
  ): Entry {
    const now = this.now().toISOString();
    const base = { key: fp.key, mtime: fp.mtime, rulesStamp, conflict: false };
    const broken = (problems: Problem[], conflict = false): Entry =>
      lastGood !== null
        ? {
            ...base,
            conflict,
            state: "stale",
            since: lastGood.since,
            config: lastGood.config,
            problems,
            lastGood,
          }
        : {
            ...base,
            conflict,
            state: "invalid",
            since: now,
            config: null,
            problems,
            lastGood: null,
          };
    const problem = (message: string): Problem[] => [
      { file: FILE, severity: "error", path: "", message },
    ];

    if (fp.key === "missing") {
      if (!this.adoption.wasAdopted(FILE)) {
        return {
          ...base,
          state: "ok",
          since: null,
          config: defaultConfig(),
          problems: [],
          lastGood: null,
        };
      }
      return broken(
        problem(
          'the file was adopted before and is gone; write {"version": 1} to return to the defaults',
        ),
      );
    }
    let text: string | null;
    try {
      text = readOwnFile(join(this.home, FILE));
    } catch (error) {
      return broken(problem(`cannot be read: ${(error as Error).message}`));
    }
    if (text === null) return this.compute({ key: "missing", mtime: null }, rulesStamp, lastGood);
    const v = validateConfig(text, FILE);
    if (v.config === null) return broken(v.problems);
    if (this.started && this.rules !== null) {
      // Not adopted when modified strictly later than a rules file whose source it collides
      // with; on a tie the rules file is the one not adopted (4.15).
      const conflicts: Problem[] = [];
      for (const [i, seat] of v.config.seats.entries()) {
        const r = this.rules.peekSources(seat.line);
        if (!r.sources?.has(seat.name)) continue;
        if (fp.mtime === null || r.mtime === null || fp.mtime <= r.mtime) continue;
        conflicts.push({
          file: FILE,
          severity: "error",
          path: `/seats/${i}/name`,
          message: `${seat.name} is a source in the rules of line ${seat.line}; a seat cannot share its name`,
        });
      }
      // A wildcard seat whose prefix matches the line's star hub (4.8): never adopted, whichever
      // file changed later (the hub's name would be the wildcard seat's to start).
      for (const w of v.config.wildcards) {
        const hub = this.rules.peekSources(w.line).hub ?? null;
        if (hub !== null && hub.length > w.prefix.length && hub.startsWith(w.prefix)) {
          conflicts.push({
            file: FILE,
            severity: "error",
            path: `/seats/${w.index}/name/prefix`,
            message: `matches ${hub}, the star hub of line ${w.line}: a wildcard seat cannot take it`,
          });
        }
      }
      if (conflicts.length > 0) return broken([...v.problems, ...conflicts], true);
    }
    try {
      this.adoption.markAdopted(FILE);
    } catch (error) {
      this.log(`cannot record that ${FILE} was adopted: ${(error as Error).message}`);
    }
    // The same version judged again keeps the time it was adopted.
    const since = lastGood !== null && lastGood.key === fp.key ? lastGood.since : now;
    return {
      ...base,
      state: "ok",
      since,
      config: v.config,
      problems: v.problems,
      lastGood: { config: v.config, since, key: fp.key, mtime: fp.mtime },
    };
  }

  private updateDeclared(entry: ConfigView): void {
    const signature =
      entry.config === null
        ? "invalid"
        : entry.config.seats
            .map((s) => seatKey(s.line, s.name))
            .sort()
            .join("\u0001");
    if (signature !== this.declaredSignature) {
      this.declaredSignature = signature;
      this.declaredRevision++;
      this.onDeclared?.();
    }
  }

  /** The declared-seat part of the SeatDirectory (4.2, 4.15). */
  declared(): DeclaredPart {
    const v = this.view();
    const list = v.config?.seats ?? [];
    const seats = new Set(list.map((s) => seatKey(s.line, s.name)));
    const lines = new Set(list.map((s) => s.line));
    return {
      state: v.config === null ? "invalid" : "ok",
      revision: this.declaredRevision,
      isDeclared: (line, name) => seats.has(seatKey(line, name)),
      lineHasSeats: (line) => lines.has(line),
    };
  }

  /** Whether the local configuration is invalid (no valid version in effect). */
  configInvalid(): boolean {
    return this.view().config === null;
  }

  /** The problems of the file as it is now, plus its state when not adopted as written. */
  check(): { ok: boolean; problems: Problem[] } {
    const v = this.view();
    const problems = [...v.problems];
    if (this.adoption.problem !== null) {
      problems.push({
        file: "adopted.json",
        severity: "error",
        path: "",
        message: this.adoption.problem,
      });
    }
    if (v.state === "stale") {
      problems.push({
        file: FILE,
        severity: "error",
        path: "",
        message: `not adopted: the version adopted at ${v.since} is still in use`,
      });
    } else if (v.state === "invalid") {
      problems.push({
        file: FILE,
        severity: "error",
        path: "",
        message:
          "no valid version: the launcher starts nothing, and sessions' registrations and adapters' claims by convention are refused",
      });
    }
    return { ok: !problems.some((p) => p.severity === "error"), problems };
  }
}
