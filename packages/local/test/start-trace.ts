// Loaded into the local processes the tests start (root-tree.ts): each writes down when the steps
// of its start were done, and how long it waited for the disk, in a file beside its data directory.
// Sandbox prints it when the start took long (#607): by then the data directory, with the local
// process's own log, is about to be removed.
import { appendFileSync, readFileSync } from "node:fs";
import { Server } from "node:net";
import { DatabaseSync } from "node:sqlite";

/** Where the local processes of the data directory `home` write the steps of their start. */
export const traceOf = (home: string) => `${home}.starts`;

/** The last step: from then on a client gets through. */
const LISTENING = "listening";

/** The steps written for `home`, null when no local process of it began to start. */
export function startsOf(home: string): { text: string; tookMs: number; up: boolean } | null {
  let text: string;
  try {
    text = readFileSync(traceOf(home), "utf8");
  } catch {
    return null;
  }
  // The slowest start of those there; one that is not up yet counts up to now.
  const starts = new Map<string, { began: number; last: number; up: boolean }>();
  for (const line of text.trim().split("\n")) {
    const [pid, at, , ...step] = line.split(" ") as [string, string, string, ...string[]];
    const s = starts.get(pid) ?? { began: Number(at), last: 0, up: false };
    s.last = Number(at);
    s.up ||= step.join(" ").startsWith(LISTENING);
    starts.set(pid, s);
  }
  const all = [...starts.values()];
  const took = all.map((s) => (s.up ? s.last : Date.now()) - s.began);
  return { text, tookMs: Math.max(...took), up: all.every((s) => s.up) };
}

/** Writes down this process's start, as the local process of `home`. */
export function trace(home: string): void {
  const began = Math.round(performance.timeOrigin);
  // What waited for the disk since the last step: SQLite's commits.
  let commits = 0;
  let waited = 0;
  let longest = 0;
  const step = (name: string, at = Date.now()) => {
    const disk = commits === 0 ? "" : ` (${commits} commits ${ms(waited)}, longest ${ms(longest)})`;
    try {
      appendFileSync(traceOf(home), `${process.pid} ${at} +${at - began}ms ${name}${disk}\n`);
    } catch {
      // Nowhere to write it (a test of a data directory that cannot be there).
    }
    commits = waited = longest = 0;
  };
  step("process began", began);
  step("code of the local process begins to load");

  const exec = DatabaseSync.prototype.exec;
  let opened = false;
  DatabaseSync.prototype.exec = function (sql) {
    if (!opened) {
      opened = true;
      step("store opened, code loaded");
    }
    const t = performance.now();
    try {
      exec.call(this, sql);
    } finally {
      if (sql === "COMMIT") {
        const took = performance.now() - t;
        commits++;
        waited += took;
        longest = Math.max(longest, took);
      }
    }
  };
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (this: Server, ...args: unknown[]) {
    DatabaseSync.prototype.exec = exec;
    Server.prototype.listen = listen;
    step("store migrated, parts made");
    this.once("listening", () => step(LISTENING));
    return Reflect.apply(listen, this, args) as Server;
  } as typeof listen;
}

const ms = (n: number) => `${Math.round(n)}ms`;
