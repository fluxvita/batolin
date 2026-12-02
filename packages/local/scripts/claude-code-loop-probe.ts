// Runs the adapter's main loop with the real host (execHost) against an in-memory stand-in of the
// local process. By hand only; spends usage (haiku). Same rules as the other probes: one
// background session it starts itself, named `batolin-probe-adapter-…`, written to only by this
// script, stopped and removed at the end.
//
//   node packages/local/scripts/claude-code-loop-probe.ts <trusted directory>

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ClaudeCodeAdapter } from "../src/adapters/claude-code/adapter.ts";
import { execCommand, execHost } from "../src/adapters/claude-code/host.ts";
import type { AdapterEvent, AdapterLink } from "../src/adapters/claude-code/link.ts";

const cwd = process.argv[2];
if (!cwd) {
  console.error("usage: claude-code-loop-probe.ts <trusted directory>");
  process.exit(2);
}
const base: Record<string, string> = {};
for (const name of ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "TERM", "TMPDIR"]) {
  const value = process.env[name];
  if (value !== undefined) base[name] = value;
}
let failures = 0;
function check(ok: boolean, what: string): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const requests: { op: string; params: Record<string, unknown>; at: number }[] = [];
let handler: ((e: AdapterEvent) => Promise<void>) | null = null;
let closeLink: () => void = () => {};
const link: AdapterLink = {
  async request(op, params) {
    requests.push({ op, params, at: Date.now() });
    if (op === "adapter.started") return { instance: "1.1" };
    if (op === "adapter.claim") throw Object.assign(new Error("taken"), { code: "taken" });
    return null;
  },
  async attach(onEvent) {
    handler = onEvent;
  },
  closed: new Promise<void>((r) => {
    closeLink = r;
  }),
  close: () => closeLink(),
};
async function waitFor(pred: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

const home = mkdtempSync("/tmp/btl-");
const defaultHome = join(base["HOME"] ?? "", ".batolin");
const defaultHomeBefore = existsSync(defaultHome);
const line = `batolin-probe-adapter-${process.pid}`;
const logs: string[] = [];
const adapter = new ClaudeCodeAdapter({
  connect: async () => link,
  host: execHost({ timeoutMs: 60_000 }),
  writeSettings: async (path, content) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, content, { mode: 0o600 });
  },
  home,
  // The real hook entry point. The session's environment has no BATOLIN_HOME, so the hook looks
  // for the default data directory; it must neither create it nor affect the session.
  batolinArgv: [
    process.execPath,
    new URL("../src/adapters/claude-code/hook-main.ts", import.meta.url).pathname,
  ],
  env: base,
  version: "0.0.0",
  pid: process.pid,
  scanIntervalMs: 1_000,
  log: (l) => logs.push(l),
});
const running = adapter.run();
let session: { id: string; pid: number } | null = null;
try {
  await waitFor(() => handler !== null, 10_000, "attach");
  const emit = (e: AdapterEvent) => (handler as (e: AdapterEvent) => Promise<void>)(e);
  await emit({ event: "instances", instances: [] });
  await emit({
    event: "launch",
    launch: "L1",
    line,
    seat: "dev",
    start: {
      argv: ["claude", "--model", "haiku"],
      cwd,
      permission_mode: "auto",
      prompt: "Reply with the single word READY. Do not use any tools.",
      env: base,
    },
    resume: null,
  });
  const started = requests.find((r) => r.op === "adapter.started");
  check(started !== undefined, `adapter.started ${JSON.stringify(started?.params)}`);
  if (!started) throw new Error("not started");
  session = { id: String(started.params["session_id"]), pid: Number(started.params["pid"]) };
  const reports = () =>
    requests.filter((r) => r.op === "seat.report").map((r) => JSON.stringify(r.params["observed"]));
  await waitFor(() => reports().some((r) => r.includes('"idle"')), 90_000, "idle report");
  check(true, `status reports after start: ${reports().join(" → ")}`);
  const n = reports().length;
  await emit({
    event: "deliver",
    line,
    seat: "dev",
    instance: "1.1",
    session_id: session.id,
    pid: session.pid,
    mode: "now",
    ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
    text: "Reply with the single word RECEIVED. Do not use any tools.",
  });
  check(!requests.some((r) => r.op === "inbox.ack"), "deliver written: no ack");
  await waitFor(
    () =>
      reports()
        .slice(n)
        .some((r) => r.includes('"busy"')),
    60_000,
    "busy",
  );
  await waitFor(
    () =>
      reports()
        .slice(n)
        .some((r) => r.includes('"busy"')) && reports().at(-1)?.includes('"idle"') === true,
    90_000,
    "idle again",
  );
  check(true, `status reports after deliver: ${reports().slice(n).join(" → ")}`);
  check(
    requests.filter((r) => r.op === "adapter.claim").length === 0,
    "the launched session was never claimed",
  );
  await emit({
    event: "stop",
    line,
    seat: "dev",
    instance: "1.1",
    session_id: session.id,
    pid: session.pid,
  });
  await waitFor(() => requests.some((r) => r.op === "adapter.exited"), 30_000, "exited");
  check(true, "adapter.exited after stop");
  check(
    existsSync(defaultHome) === defaultHomeBefore,
    `the hook did not create ${defaultHome} (existed before: ${defaultHomeBefore})`,
  );
} catch (e) {
  check(false, `probe aborted: ${(e as Error).message}`);
} finally {
  adapter.stop();
  await running;
  if (session) {
    const short = session.id.slice(0, 8);
    const all = JSON.parse(
      await execCommand(
        { exe: "claude", args: ["agents", "--json", "--all"], cwd: "/", env: base },
        30_000,
      ),
    ) as { id?: string; sessionId?: string; name?: string }[];
    const hits = all.filter(
      (x) =>
        x.id === short || (x.sessionId ?? "").startsWith(short) || (x.name ?? "").includes(short),
    );
    if (hits.length === 1 && hits[0]?.sessionId === session.id) {
      await execCommand(
        { exe: "claude", args: ["stop", short], cwd: "/", env: base },
        30_000,
      ).catch(() => {});
      await execCommand({ exe: "claude", args: ["rm", short], cwd: "/", env: base }, 30_000).catch(
        () => {},
      );
    } else console.log(`not removing ${short}: ${hits.length} entries match`);
    const after = JSON.parse(
      await execCommand(
        { exe: "claude", args: ["agents", "--json", "--all"], cwd: "/", env: base },
        30_000,
      ),
    ) as { sessionId?: string }[];
    check(!after.some((x) => x.sessionId === session?.id), "the probe's session is gone (--all)");
  }
  rmSync(home, { recursive: true, force: true });
  if (logs.length > 0) console.log(`adapter log:\n  ${logs.join("\n  ")}`);
}
console.log(failures === 0 ? "all checks passed" : `${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
