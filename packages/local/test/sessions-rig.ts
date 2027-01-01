// Three sessions of a made-up process table, with their adapter, and a command in each (join.test.ts,
// cleared.test.ts).

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import type { TestContext } from "node:test";
import { declaration as claude } from "../src/adapters/claude-code/declaration.ts";
import { main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox } from "./helpers.ts";
import { ok } from "./world.ts";

const EUID = process.geteuid?.() ?? 0;
export const T = "Wed Dec 23 10:00:00 2026";
export const LATER = "Wed Dec 23 11:00:00 2026";
const row = (pid: number, ppid: number, comm: string, args: string, start = T) =>
  `${pid} ${ppid} ${EUID} ${start} ${comm} ${args}`;
const ENV = { CLAUDE_CONFIG_DIR: "" };
export type Frame = Record<string, unknown>;

/** All that a line's removal clears of its seats and sessions (4.13 "清掉什么", step 3). */
export function clearLine(store: Store, line: string): void {
  const { db } = store as unknown as { db: DatabaseSync };
  for (const table of ["instances", "seats", "joins", "departures"]) {
    db.prepare(`DELETE FROM ${table} WHERE line = ?`).run(line);
  }
}

/**
 * A local process whose processes are sessions a (200), b (400) and c (600), and this test's own
 * under the one `inside` names (null: a terminal's), for the commands.
 */
export async function sessionsRig(
  t: TestContext,
  enabled: object = {},
  /** `newly`: with a store this version made (4.2). */
  { newly = false } = {},
) {
  const sb = new Sandbox(t);
  sb.storeAsMade = newly;
  for (const line of ["default", "team", "ops"]) {
    mkdirSync(path(sb.home, "lines", line), { recursive: true, mode: 0o700 });
  }
  writeFileSync(path(sb.home, "config.json"), JSON.stringify({ version: 1, adapters: enabled }), {
    mode: 0o600,
  });
  const state = { inside: 200 as number | null, start: T, clock: 0, unread: 0 };
  const table = () =>
    [
      row(200, 1, "claude", "claude", state.start),
      row(300, 200, "node", "node batolin"),
      // Claude Code started by a command in a, and its hook.
      row(350, 200, "claude", "claude"),
      row(370, 350, "node", "node batolin"),
      row(400, 1, "claude", "claude"),
      row(500, 400, "node", "node batolin"),
      row(600, 1, "claude", "claude"),
      row(700, 600, "node", "node batolin"),
      row(800, 1, "zsh", "-zsh"),
      row(900, 1, "dsh", "dsh --profile web"),
      row(950, 900, "node", "node batolin"),
      row(process.pid, state.inside ?? 800, "node", "node batolin"),
    ].join("\n");
  const snapshots = new ProcessSnapshots({
    now: () => {
      state.clock += 5000;
      return state.clock;
    },
    read: async () => table(),
    // Their command lines, but that of `unread`.
    readCommands: async (pids) =>
      table()
        .split("\n")
        .filter((r) => pids.includes(Number.parseInt(r, 10)))
        .filter((r) => Number.parseInt(r, 10) !== state.unread)
        .join("\n"),
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots,
  }));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Frame) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  const own = state.inside;
  state.inside = null;
  const a = await open({ client: { kind: "adapter", version: "1" }, adapter: claude(null) });
  state.inside = own;
  ok(await a.request("adapter.attach"));
  const session = (id: string, pid: number, name: string | null = id) => ({
    ...{ session_id: id, pid, name, status: "idle", state: null, host_env: ENV },
  });
  const sessions = { a: session("a", 200), b: session("b", 400), c: session("c", 600) };
  const list = async (...these: object[]) =>
    ok(await a.request("adapter.sessions", { listed: [ENV], sessions: these }));
  /** Two lists: what is not in them has exited. */
  const only = async (...these: object[]) => {
    await list(...these);
    await list(...these);
  };
  await list(...Object.values(sessions));
  /** A request from a command in that session, on a connection of its own. */
  const PID = { a: 300, b: 500, c: 700, terminal: 800, dsh: 950 };
  const from = async (who: keyof typeof PID, op: string, params: Frame = {}, more: Frame = {}) =>
    (await open({ pid: PID[who], ...more })).request(op, params);
  const join = (who: keyof typeof PID, to: string, params: Frame = {}, more: Frame = {}) => {
    const [line, name] = to.split(":");
    return from(who, "session.join", { line, name, ...params }, more);
  };
  const claim = (id: string, pid: number, seat: string) =>
    a.request("adapter.claim", {
      ...{ line: "team", seat, session_id: id, pid, host_env: ENV },
      capabilities: { push: ["now", "turn"], confirms: false },
    });
  const held = (to: string) => {
    const [line, seat] = to.split(":") as [string, string];
    const i = store.identities.seat(line, seat)?.instance ?? null;
    return i === null || i.ended !== null ? null : i.sessionId;
  };
  const records = () =>
    store.joins.ofHost("claude-code").map((r) => `${r.sessionId} ${r.line}:${r.seat}`);
  /** A command of this test's process: in the session `state.inside` names. */
  const cli = async (argv: string[], env: NodeJS.ProcessEnv = {}) => {
    const [out, err] = [new PassThrough(), new PassThrough()];
    const [text, errors]: [string[], string[]] = [[], []];
    out.on("data", (d: Buffer) => text.push(d.toString()));
    err.on("data", (d: Buffer) => errors.push(d.toString()));
    const exit = await main(argv, {
      ...{ env: { BATOLIN_HOME: sb.home, ...env }, stdin: Readable.from([]) },
      ...{ stdout: out, stderr: err },
    });
    return { code: exit, stdout: text.join(""), stderr: errors.join("") };
  };
  const conn = { a, open, raw: () => sb.raw() };
  const { adapters, lineGone } = local;
  return {
    sb,
    store,
    adapters,
    lineGone,
    state,
    sessions,
    conn,
    list,
    only,
    from,
    join,
    claim,
    held,
    records,
    cli,
  };
}
