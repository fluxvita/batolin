// Loaded into the local processes the tests start (root-tree.ts): each writes down when the steps
// of its start were done, and how long it waited for the disk, in a file beside its data directory.
// Sandbox prints it when the start took long (#607): by then the data directory, with the local
// process's own log, is about to be removed.
import fs, { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Server } from "node:net";
import { DatabaseSync, StatementSync } from "node:sqlite";

/** Where the local processes of the data directory `home` write the steps of their start. */
export const traceOf = (home: string) => `${home}.starts`;

/** The last step: from then on a client gets through. */
const LISTENING = "listening";

/** The last step of one that does not serve: it gave way to another, or refused to start. */
const EXITED = "exited";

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
    s.up ||= [LISTENING, EXITED].includes(step[0] ?? "");
    starts.set(pid, s);
  }
  const all = [...starts.values()];
  const took = all.map((s) => (s.up ? s.last : Date.now()) - s.began);
  return { text, tookMs: Math.max(...took), up: all.every((s) => s.up) };
}

/** Writes down this process's start, as the local process of `home`. */
export function trace(home: string): void {
  const began = Math.round(performance.timeOrigin);
  // What may wait for the disk, since the last step, and which of it took longest.
  let waits: { name: string; took: number }[] = [];
  const step = (name: string, at = Date.now()) => {
    const all = waits.reduce((sum, w) => sum + w.took, 0);
    const longest = [...waits].sort((a, b) => b.took - a.took).slice(0, 3);
    const disk =
      waits.length === 0
        ? ""
        : ` (${waits.length} waits for the disk ${ms(all)}: ${longest.map((w) => `${w.name} ${ms(w.took)}`).join(", ")})`;
    waits = [];
    try {
      appendFileSync(traceOf(home), `${process.pid} ${at} +${at - began}ms ${name}${disk}\n`);
    } catch {
      // Nowhere to write it (a test of a data directory that cannot be there).
    }
  };
  step("process began", began);
  step("code of the local process begins to load");

  const timed = <T>(name: string, run: () => T): T => {
    const from = performance.now();
    try {
      return run();
    } finally {
      waits.push({ name, took: performance.now() - from });
    }
  };
  const { exec } = DatabaseSync.prototype;
  const { run } = StatementSync.prototype;
  const { fsyncSync } = fs;
  let opened = false;
  DatabaseSync.prototype.exec = function (sql) {
    if (!opened) {
      opened = true;
      step("store opened, code loaded");
    }
    if (sql !== "COMMIT" && !sql.startsWith("PRAGMA journal_mode")) return exec.call(this, sql);
    return timed(sql, () => exec.call(this, sql));
  };
  // Outside a transaction each write is a commit of its own.
  StatementSync.prototype.run = function (this: StatementSync, ...args: unknown[]) {
    const name = this.sourceSQL.trim().split(/\s+/).slice(0, 3).join(" ");
    return timed(name, () => Reflect.apply(run, this, args));
  } as typeof run;
  fs.fsyncSync = (fd) => timed("a file", () => fsyncSync(fd));
  syncBuiltinESMExports();
  const gone = () => step(EXITED);
  process.once("exit", gone);

  const listen = Server.prototype.listen;
  Server.prototype.listen = function (this: Server, ...args: unknown[]) {
    DatabaseSync.prototype.exec = exec;
    StatementSync.prototype.run = run;
    fs.fsyncSync = fsyncSync;
    syncBuiltinESMExports();
    Server.prototype.listen = listen;
    step("store migrated, parts made");
    this.once("listening", () => {
      process.off("exit", gone);
      step(LISTENING);
    });
    return Reflect.apply(listen, this, args) as Server;
  } as typeof listen;
}

const ms = (n: number) => `${Math.round(n)}ms`;
