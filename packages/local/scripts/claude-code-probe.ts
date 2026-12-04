// Runs the Claude Code adapter's host-facing modules against a real Claude Code. By hand only; not
// part of `pnpm check` or CI. It spends usage (haiku).
//
//   node packages/local/scripts/claude-code-probe.ts <trusted directory> [runs]
//
// It follows the rules for probing on a machine where other sessions are working:
// - only background sessions it starts itself, `--model haiku`, named `batolin-probe-adapter-…`;
// - it writes only to the sockets of those sessions;
// - hooks are passed with `--settings` to those sessions only;
// - it stops and removes them, and checks that the session list is back to how it was.
// The directory must already be trusted by Claude Code (a fresh one is refused, research §5a).

import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declaration } from "../src/adapters/claude-code/declaration.ts";
import { parseSeatName, reconcile } from "../src/adapters/claude-code/discover.ts";
import { writeInbox } from "../src/adapters/claude-code/inbox.ts";
import {
  buildLaunchCommand,
  findStarted,
  type HostCommand,
  parseBackgroundOutput,
  planStop,
  resumeOutcome,
  sessionSettings,
  stillRunning,
} from "../src/adapters/claude-code/launch.ts";
import {
  type HostSession,
  listSessions,
  readHostVersion,
  runHost,
} from "../src/adapters/claude-code/sessions.ts";
import type { InstanceRef, LaunchEvent } from "../src/adapters/claude-code/types.ts";
import { supportsTurn } from "../src/adapters/claude-code/version.ts";

const cwd = process.argv[2];
const runs = Number(process.argv[3] ?? "1");
if (!cwd) {
  console.error("usage: claude-code-probe.ts <trusted directory> [runs]");
  process.exit(2);
}

// The base variables an instance gets (specification 4.11); nothing from this session.
const env: Record<string, string> = {};
for (const name of ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "TERM", "TMPDIR"]) {
  const value = process.env[name];
  if (value !== undefined) env[name] = value;
}
const host = { exe: "claude", env };

function run(cmd: HostCommand): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd.exe, cmd.args, { cwd: cmd.cwd, env: cmd.env, timeout: 60_000 }, (e, out, err) => {
      if (e) reject(new Error(`${cmd.args.join(" ")}: ${String(err) || e.message}`));
      else resolve(`${String(out)}${String(err)}`);
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function check(ok: boolean, what: string): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
}
let failures = 0;

/** Polls the session list until `pred` holds; returns the list and the statuses seen. */
async function until(
  pred: (s: HostSession[]) => boolean,
  timeoutMs: number,
  watch?: string,
): Promise<{ sessions: HostSession[]; seen: string[] }> {
  const seen: string[] = [];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const sessions = await listSessions(host);
    if (watch) {
      const s = sessions.find((x) => x.sessionId === watch);
      const v = s ? `${s.status}/${s.state}` : "absent";
      if (seen.at(-1) !== v) seen.push(v);
    }
    if (pred(sessions)) return { sessions, seen };
    if (Date.now() > deadline) throw new Error(`timed out; statuses seen: ${seen.join(" → ")}`);
    await sleep(300);
  }
}

const idle = (id: string) => (ss: HostSession[]) =>
  ss.some((s) => s.sessionId === id && s.status === "idle" && s.state !== "working");

/** Writes one batch and waits until the session has run a turn because of it. */
async function deliverAndWatch(id: string, pid: number, mode: "now" | "turn", turn: boolean) {
  const result = await writeInbox({
    pid,
    mode,
    text: `Reply with the single word ${mode.toUpperCase()}-OK. Do not use any tools.`,
    turnSupported: turn,
  });
  check(
    result.status === "written",
    `${mode}: every byte accepted by the socket ${JSON.stringify(result)}`,
  );
  const { seen } = await until(
    (ss) => {
      const s = ss.find((x) => x.sessionId === id);
      return s !== undefined && s.status === "idle" && s.state === "done";
    },
    90_000,
    id,
  );
  // A turn ran if the session was seen busy after the write.
  check(
    seen.some((v) => v.startsWith("busy")),
    `${mode}: the session ran a turn (${seen.join(" → ")})`,
  );
}

const version = await readHostVersion(host);
const turn = supportsTurn(version);
console.log(`claude ${version}; turn ${turn ? "offered" : "not offered"}`);
console.log(`declaration ${JSON.stringify(declaration(version))}`);

const before = new Set((await listSessions(host)).map((s) => s.sessionId));
const scratch = mkdtempSync(join(tmpdir(), "batolin-probe-adapter-"));
const hookLog = join(scratch, "hooks.log");
const settingsPath = join(scratch, "settings.json");
writeFileSync(
  settingsPath,
  sessionSettings(["sh", "-c", `cat >/dev/null; echo "$0" >> ${hookLog}`], env),
);

const started: { id: string; short: string }[] = [];

/** Every entry of `claude agents --json --all`, exited ones included (they have no pid). */
async function listAllRaw(): Promise<{ id?: string; sessionId: string; name?: string }[]> {
  const doc = JSON.parse(await runHost(["agents", "--json", "--all"], host)) as {
    id?: string;
    sessionId?: string;
    name?: string;
  }[];
  return doc.flatMap((e) =>
    typeof e.sessionId === "string" ? [{ ...e, sessionId: e.sessionId }] : [],
  );
}

/** Stops one instance through planStop, against the current list. */
async function stopInstance(instance: { session_id: string; pid: number }): Promise<void> {
  const plan = planStop(await listSessions(host), instance, "claude", env, cwd as string);
  check(plan.ok, `stop planned (${plan.ok ? plan.command.args.join(" ") : plan.reason})`);
  if (plan.ok) await run(plan.command);
}
try {
  for (let i = 1; i <= runs; i++) {
    console.log(`--- run ${i}`);
    const line = `batolin-probe-adapter-${process.pid}-${i}`;
    const event: LaunchEvent = {
      launch: `L${i}`,
      line,
      seat: "dev",
      start: {
        argv: ["claude", "--model", "haiku"],
        cwd,
        permission_mode: "auto",
        prompt: "Reply with the single word READY and then stop. Do not use any tools.",
        env,
      },
      resume: null,
      first_launch: `L${i}`,
    };

    // Launch.
    const out = await run(buildLaunchCommand(event, settingsPath));
    const short = parseBackgroundOutput(out);
    check(short !== null, `launch printed a short id (${out.trim()})`);
    if (short === null) break;
    const { sessions } = await until((ss) => findStarted(ss, short) !== null, 30_000);
    const found = findStarted(sessions, short);
    if (!found) break;
    started.push({ id: found.session_id, short });
    const entry = sessions.find((s) => s.sessionId === found.session_id);
    check(entry?.name === `${line}:dev`, `session name is ${line}:dev (got ${entry?.name})`);
    check(
      entry?.shortId === short && found.session_id.startsWith(short),
      "short id is the first 8 characters of the session id",
    );
    check(
      JSON.stringify(parseSeatName(entry?.name ?? null)) === JSON.stringify({ line, seat: "dev" }),
      "the name parses as <line>:<seat>",
    );
    const rec = reconcile([], sessions);
    check(
      rec.candidates.some((c) => c.session_id === found.session_id),
      "an unowned instance is a claim candidate",
    );
    await until(idle(found.session_id), 90_000, found.session_id);

    // Deliver.
    await deliverAndWatch(found.session_id, found.pid, "now", turn);
    if (turn) await deliverAndWatch(found.session_id, found.pid, "turn", turn);
    else
      check(
        (await writeInbox({ pid: found.pid, mode: "turn", text: "x", turnSupported: false }))
          .status === "failed",
        "turn refused on an unprobed version",
      );

    // Stop.
    const instance: InstanceRef = { line, seat: "dev", instance: "1.1", ...found };
    // The host does not take the full session id; the adapter uses the listed short id.
    const byFull = await run({ exe: "claude", args: ["stop", found.session_id], cwd, env }).then(
      () => "accepted",
      (e: Error) => e.message.trim(),
    );
    const stillThere = stillRunning(await listSessions(host), found.session_id);
    check(stillThere, `claude stop <full session id> does not stop it (${byFull})`);
    await stopInstance(found);
    const afterStop = await until((ss) => !stillRunning(ss, found.session_id), 30_000);
    check(
      reconcile([instance], afterStop.sessions).exited.length === 1,
      "a stopped instance is reported exited",
    );
    const gone = await writeInbox({ pid: found.pid, mode: "now", text: "x", turnSupported: turn });
    check(
      gone.status === "failed",
      `writing to a stopped session fails (${gone.status !== "written" ? gone.reason : ""})`,
    );

    // Resume.
    const resumed = await run(
      buildLaunchCommand({ ...event, resume: found.session_id }, settingsPath),
    );
    const rshort = parseBackgroundOutput(resumed);
    const back = await until(
      (ss) => resumeOutcome(ss, found.session_id, rshort) !== "not_listed",
      30_000,
    );
    check(
      resumeOutcome(back.sessions, found.session_id, rshort) === "same",
      `resume kept the session id (${resumed.trim()})`,
    );
    const again = back.sessions.find((s) => s.sessionId === found.session_id);
    check(
      again !== undefined && again.pid !== found.pid,
      `resume runs under a new pid (${found.pid} → ${again?.pid})`,
    );
    check(again?.name === `${line}:dev`, "resume kept the name");
    const rec2 = reconcile([instance], back.sessions);
    check(
      rec2.exited.length === 1 && rec2.candidates.some((c) => c.pid === again?.pid),
      "the resumed run is a new instance",
    );
    await until(idle(found.session_id), 90_000, found.session_id);
    if (again) await stopInstance({ session_id: again.sessionId, pid: again.pid });
    await until((ss) => !stillRunning(ss, found.session_id), 30_000);
  }
  const log = readFileSync(hookLog, "utf8");
  for (const ev of ["SessionStart", "UserPromptSubmit", "Stop"]) {
    check(log.includes(ev), `hook settings took effect: ${ev} fired`);
  }
} finally {
  // Remove only a session whose short id names exactly that session. Exited sessions in `--all`
  // have no pid, so this reads the raw entries rather than parseSessionList (which skips them).
  for (const { id, short } of started) {
    const all = await listAllRaw();
    const hits = all.filter(
      (s) => s.id === short || s.sessionId.startsWith(short) || (s.name ?? "").includes(short),
    );
    if (hits.length !== 1 || hits[0]?.sessionId !== id) {
      console.log(`not removing ${short}: ${hits.length} entries match`);
      continue;
    }
    await run({ exe: "claude", args: ["stop", short], cwd, env }).catch(() => {});
    await run({ exe: "claude", args: ["rm", short], cwd, env }).catch((e) =>
      console.log(`rm: ${e.message}`),
    );
  }
  rmSync(scratch, { recursive: true, force: true });
  // Other people's sessions may come and go meanwhile, so the check is on this script's own:
  // none of them is left, not even among the exited ones (`--all`).
  const all = await listAllRaw();
  check(
    !all.some((s) => started.some((x) => x.id === s.sessionId)),
    "none of the probe's sessions is left (--all)",
  );
  const after = new Set((await listSessions(host)).map((s) => s.sessionId));
  const added = [...after].filter((id) => !before.has(id)).length;
  const removed = [...before].filter((id) => !after.has(id)).length;
  console.log(`session list: ${added} added, ${removed} removed by others meanwhile`);
}
console.log(failures === 0 ? "all checks passed" : `${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
