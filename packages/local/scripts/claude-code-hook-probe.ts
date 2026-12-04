// Runs the hook modules inside a real Claude Code session, against a fake local process. By hand
// only; spends usage (haiku). Follows the same rules as claude-code-probe.ts: one background
// session it starts itself, named `batolin-probe-adapter-…`, hooks passed with `--settings` to it
// only, writes only to its socket, stopped and removed at the end.
//
//   node packages/local/scripts/claude-code-hook-probe.ts <trusted directory>
//
// Checks: the hook's hello carries the credential and the session id; UserPromptSubmit reports the
// turn start with the permission mode and takes at turn start; the taken batches reach the session
// as context, including one of about 9,400 characters (under the host's 10,000-character cap);
// Stop reports the turn end with the background tasks still running.

import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hookCommand } from "../src/adapters/claude-code/hook/command.ts";
import { writeInbox } from "../src/adapters/claude-code/inbox.ts";
import {
  buildLaunchCommand,
  findStarted,
  type HostCommand,
  parseBackgroundOutput,
  planStop,
  sessionSettings,
  stillRunning,
} from "../src/adapters/claude-code/launch.ts";
import { type HostSession, listSessions, runHost } from "../src/adapters/claude-code/sessions.ts";
import { startFakeLocal } from "./hook-standin.ts";

const cwd = process.argv[2];
if (!cwd) {
  console.error("usage: claude-code-hook-probe.ts <trusted directory>");
  process.exit(2);
}

const base: Record<string, string> = {};
for (const name of ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "TERM", "TMPDIR"]) {
  const value = process.env[name];
  if (value !== undefined) base[name] = value;
}
const host = { exe: "claude", env: base };
let failures = 0;
function check(ok: boolean, what: string): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function run(cmd: HostCommand): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd.exe, cmd.args, { cwd: cmd.cwd, env: cmd.env, timeout: 60_000 }, (e, out, err) => {
      if (e) reject(new Error(`${cmd.args.join(" ")}: ${String(err) || e.message}`));
      else resolve(`${String(out)}${String(err)}`);
    });
  });
}
async function until(
  pred: (s: HostSession[]) => boolean,
  timeoutMs: number,
): Promise<HostSession[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const sessions = await listSessions(host);
    if (pred(sessions)) return sessions;
    if (Date.now() > deadline) throw new Error("timed out");
    await sleep(300);
  }
}
const idle = (id: string) => (ss: HostSession[]) =>
  ss.some((s) => s.sessionId === id && s.status === "idle" && s.state === "done");
function transcript(sessionId: string): string {
  const root = join(base["HOME"] ?? "", ".claude", "projects");
  for (const dir of readdirSync(root)) {
    try {
      return readFileSync(join(root, dir, `${sessionId}.jsonl`), "utf8");
    } catch {}
  }
  return "";
}

const tag = `${process.pid}`;
const m1 = `BATOLINMARKONE${tag}`;
const m2 = `BATOLINMARKTWO${tag}`;
const batch = (text: string) => ({
  ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
  mode: "passive",
  text: `batolin: 1 message for seat dev on line batolin-probe-adapter\n\n${text}\n`,
});
const filler = "lorem ipsum dolor sit amet ".repeat(345); // about 9,300 characters
const dir = mkdtempSync("/tmp/bth-");
const socket = join(dir, "l.sock");
const fake = await startFakeLocal(socket, {
  caller: "seat",
  takes: [[batch(`first marker ${m1}`)], [batch(`${filler}second marker ${m2}`)]],
});
const settingsPath = join(dir, "settings.json");
const entry = new URL("./hook-entry.ts", import.meta.url).pathname;
const line = `batolin-probe-adapter-${tag}`;
const env = {
  ...base,
  BATOLIN: "1",
  BATOLIN_LINE: line,
  BATOLIN_SEAT: "dev",
  BATOLIN_SOCKET: socket,
  BATOLIN_CREDENTIAL: "probe-credential",
};
// The session's settings: its hooks and its environment, as the adapter writes them (4.11).
writeFileSync(settingsPath, sessionSettings(hookCommand([process.execPath, entry]), env));

let started: { session_id: string; pid: number; short: string } | null = null;
try {
  const out = await run(
    buildLaunchCommand(
      {
        launch: "L1",
        line,
        seat: "dev",
        start: {
          argv: ["claude", "--model", "haiku"],
          cwd,
          permission_mode: "auto",
          prompt: "Reply with the single word READY. Do not use any tools.",
          env,
        },
        resume: null,
        first_launch: "L1",
      },
      settingsPath,
    ),
  );
  const short = parseBackgroundOutput(out);
  if (short === null) throw new Error(`no short id: ${out}`);
  const found = findStarted(await until((ss) => findStarted(ss, short) !== null, 30_000), short);
  if (!found) throw new Error("not found");
  started = { ...found, short };
  await until(idle(found.session_id), 90_000);
  await sleep(500);

  const hellos = fake.frames.filter((f) => f["op"] === "hello");
  const h = hellos[0] as
    | { credential?: string; session_hint?: { session_id: string }; client?: { kind: string } }
    | undefined;
  check(
    h?.credential === "probe-credential" && h.client?.kind === "hook",
    "hello carries the credential, client kind hook",
  );
  check(
    h?.session_hint?.session_id === found.session_id,
    "hello carries the session id as session_hint",
  );
  const reports = () =>
    fake.frames.filter((f) => f["op"] === "seat.report") as {
      observed: Record<string, unknown>;
      seq: number;
    }[];
  const r1 = reports();
  check(
    r1[0]?.observed["turn"] === "start" && r1[0]?.observed["permission_mode"] === "auto",
    `turn 1 start reported with the permission mode ${JSON.stringify(r1[0]?.observed)}`,
  );
  check(
    fake.frames.some((f) => f["op"] === "inbox.take" && f["at"] === "turn_start"),
    "inbox.take at turn_start",
  );
  check(
    r1[1]?.observed["turn"] === "end" && r1[1]?.observed["background_tasks"] === 0,
    `turn 1 end reported, no background tasks ${JSON.stringify(r1[1]?.observed)}`,
  );
  check((r1[1]?.seq ?? 0) > (r1[0]?.seq ?? 0), "seq of the end is later than the start");
  check(
    transcript(found.session_id).includes(m1),
    "the first batch reached the session as context",
  );

  // Turn 2: a background task, and a batch close to the context cap.
  const w = await writeInbox({
    pid: found.pid,
    mode: "now",
    text: "Run the shell command `sleep 20` in the background (run_in_background: true), then end your turn immediately without waiting for it.",
    turnSupported: false,
  });
  check(w.status === "written", "turn 2 prompt written to the socket");
  await until(
    (ss) => ss.some((s) => s.sessionId === found.session_id && s.status === "busy"),
    30_000,
  );
  // Wait for the background task to end and the notification turn to finish.
  await until(idle(found.session_id), 120_000);
  await sleep(500);
  const r2 = reports().slice(2);
  console.log(`turn 2 and after: ${r2.map((r) => JSON.stringify(r.observed)).join(" ")}`);
  const endWithTask = r2.find(
    (r) => r.observed["turn"] === "end" && Number(r.observed["background_tasks"]) >= 1,
  );
  check(endWithTask !== undefined, "a turn end reported a background task still running");
  check(
    r2.at(-1)?.observed["turn"] === "end" && r2.at(-1)?.observed["background_tasks"] === 0,
    "the last turn end reports none",
  );
  const t = transcript(found.session_id);
  check(
    t.includes(m2),
    "the ~9,400-character batch reached the session whole (its end marker is there)",
  );
} catch (e) {
  check(false, `probe aborted: ${(e as Error).message}`);
} finally {
  if (started) {
    const s = started;
    const plan = planStop(await listSessions(host), s, "claude", base, cwd);
    if (plan.ok) await run(plan.command).catch(() => {});
    await until((ss) => !stillRunning(ss, s.session_id), 30_000).catch(() => {});
    const all = JSON.parse(await runHost(["agents", "--json", "--all"], host)) as {
      id?: string;
      sessionId?: string;
      name?: string;
    }[];
    const hits = all.filter(
      (x) =>
        x.id === s.short ||
        (x.sessionId ?? "").startsWith(s.short) ||
        (x.name ?? "").includes(s.short),
    );
    if (hits.length === 1 && hits[0]?.sessionId === s.session_id)
      await run({ exe: "claude", args: ["rm", s.short], cwd, env: base }).catch(() => {});
    else console.log(`not removing ${s.short}: ${hits.length} entries match`);
    const after = JSON.parse(await runHost(["agents", "--json", "--all"], host)) as {
      sessionId?: string;
    }[];
    check(!after.some((x) => x.sessionId === s.session_id), "the probe's session is gone (--all)");
  }
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures === 0 ? "all checks passed" : `${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
