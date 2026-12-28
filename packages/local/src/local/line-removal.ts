// Removing a line from this device (4.13 "清掉什么", decision 0047): the six steps in order, each
// recorded in the store once done, so that one cut short goes on from there. What the steps do to
// sessions, seats and the local configuration is given; the order, the going on and the move of
// the line's directory are here. Each step can be done twice with the same end: a stop between
// doing it and recording it does it again.

import { lstatSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { checkOwnDir, syncDirectory } from "../files.ts";
import type { configEditor } from "./accounts.ts";
import { LINES_DIR } from "./line-files.ts";
import type { RemovalResult, RemovalStep } from "./store/line-removals.ts";
import type { Store } from "./store/store.ts";

/** How long a line removed on another device stays on this one (5.0, initial value 7 days). */
export const ENDING_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** How long sessions have to take the notice that their line is gone (4.13, initial value). */
export const HAND_OVER_MS = 10_000;
/** Where the directories of removed lines go, in the data directory (4.13). */
export const REMOVED_DIR = "removed";

/** Why a removal stops after a step: what the next one could not do. */
const NOT_DONE: Record<RemovalStep, string> = {
  begun: "its sessions could not be stopped",
  let_go: "what the store has of it could not be cleared",
  cleared: "config.json cannot be changed as it is now (batolin rules check says what is wrong)",
  undeclared: "its directory under lines/ could not be moved to removed/",
  moved: "the store could not record that it is done",
};

export interface LineRemovalOptions {
  home: string;
  store: Pick<Store, "lineRemovals" | "clearLine" | "finishRemoval">;
  /**
   * Step 2: the sessions a person opened are told, the instances batolin started are stopped.
   * Settles when that is done, or HAND_OVER_MS after; it does not fail for a session that is slow.
   */
  letGo: (line: string) => Promise<void>;
  /** After step 3: the connections that were its seats and sources are those no more. */
  cleared: (line: string) => void;
  /** Step 4: its seats out of config.json, backed up; throws why not, the file as it was. */
  undeclare: (line: string) => void;
  /** Step 5: its rules file was never adopted, as far as the next one is concerned. */
  forgetRules: (line: string) => void;
  /** Step 6: it is gone; `current`, the line that is the current one since, or null. */
  finished: (line: string, current: string | null) => void;
  log: (line: string) => void;
}

export interface Removed extends RemovalResult {
  line: string;
  current: string | null;
}

export class LineRemoval {
  private readonly o: LineRemovalOptions;
  /** The removals being carried out now. */
  private readonly running = new Map<string, Promise<Removed>>();
  /** Why one stopped where it is, until it goes on. */
  private readonly stuck = new Map<string, string>();

  constructor(o: LineRemovalOptions) {
    this.o = o;
  }

  /** Whether `line` is being removed: nothing new comes to it, and nothing on it starts. */
  isRemoving(line: string): boolean {
    return this.o.store.lineRemovals.get(line) !== null;
  }

  /**
   * The removals that stopped (4.14 local.status `stopped_removals`): the last step done, and why
   * the next was not, in a sentence of batolin's own. The error itself can quote what is in a
   * file, so it goes to the log alone.
   */
  stopped(): { line: string; after: RemovalStep; why: string }[] {
    return this.o.store.lineRemovals
      .underWay()
      .flatMap(({ line, step }) =>
        this.stuck.has(line) ? [{ line, after: step, why: NOT_DONE[step] }] : [],
      );
  }

  /** Removes `line`; `use` is the current line after it. Asked again meanwhile: the same one. */
  remove(line: string, use: string | null): Promise<Removed> {
    this.o.store.lineRemovals.begin(line, use);
    return this.goOn(line);
  }

  /** Goes on with every removal cut short: at the start, and when config.json changed. */
  resume(): void {
    for (const { line } of this.o.store.lineRemovals.underWay()) {
      // Why it stopped again is kept for doctor (stuck), and logged there.
      this.goOn(line).catch(() => {});
    }
  }

  private goOn(line: string): Promise<Removed> {
    const now = this.running.get(line);
    if (now !== undefined) return now;
    const p = this.carryOut(line)
      .then((r) => {
        this.stuck.delete(line);
        return r;
      })
      .catch((err: unknown) => {
        const why = err instanceof Error ? err.message : String(err);
        if (this.stuck.get(line) !== why) this.o.log(`removing the line ${line} stopped: ${why}`);
        this.stuck.set(line, why);
        throw err;
      })
      .finally(() => this.running.delete(line));
    this.running.set(line, p);
    return p;
  }

  private async carryOut(line: string): Promise<Removed> {
    const { store } = this.o;
    for (;;) {
      const r = store.lineRemovals.get(line);
      if (r === null) throw new Error(`${line} is not being removed`);
      switch (r.step) {
        case "begun":
          await this.o.letGo(line);
          store.lineRemovals.advance(line, "let_go");
          break;
        case "let_go":
          store.clearLine(line);
          break;
        case "cleared":
          this.o.cleared(line);
          this.o.undeclare(line);
          store.lineRemovals.advance(line, "undeclared");
          break;
        case "undeclared": {
          const moved_to = this.moveAway(line, r.since);
          this.o.forgetRules(line);
          store.lineRemovals.advance(line, "moved", { moved_to });
          break;
        }
        case "moved": {
          const current = store.finishRemoval(line);
          this.o.finished(line, current);
          const { seats, sources, dropped, moved_to } = r;
          return { line, seats, sources, dropped, moved_to, current };
        }
      }
    }
  }

  /**
   * lines/<line>/ to removed/<line>-<when the removal began>: a name that is the same when it is
   * done again, so one moved already is found there. Where it is; null when there was none.
   */
  private moveAway(line: string, since: number): string | null {
    const lines = join(this.o.home, LINES_DIR);
    const from = join(lines, line);
    const into = join(this.o.home, REMOVED_DIR);
    const at = new Date(since).toISOString().replace(/[-:]/g, "").replace(".", "");
    const to = join(into, `${line}-${at}`);
    // Throws for one that is a link, or another's: not moved.
    if (!checkOwnDir(from)) return there(to) ? to : null;
    if (!checkOwnDir(into)) mkdirSync(into, { mode: 0o700 });
    if (there(to)) throw new Error(`${to} is there already: move it away`);
    renameSync(from, to);
    syncDirectory(into);
    syncDirectory(lines);
    return to;
  }
}

/**
 * Step 4: the seats declared on `line`, wildcard ones too, out of config.json; the file is backed
 * up, and as it was when it cannot be changed (configEditor's refusals). Nothing declared there:
 * not written. `dry`: whether it could be done, nothing written.
 */
export function undeclareLine(
  editDoc: ReturnType<typeof configEditor>["editDoc"],
  line: string,
  dry = false,
): void {
  const on = (s: { line?: unknown }) => (s.line ?? "default") === line;
  editDoc(
    (read) =>
      [...read.seats, ...read.wildcards].some(on)
        ? (doc) => {
            doc["seats"] = (doc["seats"] as { line?: unknown }[]).filter((s) => !on(s));
          }
        : null,
    () => null,
    undefined,
    dry,
  );
}

/**
 * What would stop the removal of `line` half way, looked at before it begins: config.json not
 * adopted as it is, or its directory not batolin's to move. Throws it.
 */
export function removalPreflight(
  home: string,
  editDoc: ReturnType<typeof configEditor>["editDoc"],
  line: string,
): void {
  undeclareLine(editDoc, line, true);
  try {
    checkOwnDir(join(home, LINES_DIR, line));
  } catch (err) {
    throw new ProtocolError("bad_request", (err as Error).message);
  }
}

function there(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}
