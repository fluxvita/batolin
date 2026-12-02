// Measures the hook's cold start per UserPromptSubmit, wall clock from spawn to exit, as the hook
// settings run it (`node <cli> hook claude-code UserPromptSubmit`), with the real protocol client:
//   - no local process (the socket does not exist; the hook does not start one),
//   - a real local process that identifies the caller as an unclaimed session,
//   - a seat batolin started, nothing queued (the common turn),
// plus bare `node` as the floor. By hand only:
//
//   node packages/local/scripts/hook-coldstart.ts [runs] [entry]
//
// `entry` defaults to the CLI (src/cli/main.ts); any script that takes `hook claude-code <Event>`
// can be compared.

import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { runLocalProcess } from "../src/local/process.ts";

const runs = Number(process.argv[2] ?? "30");
const entry = process.argv[3] ?? new URL("../src/cli/main.ts", import.meta.url).pathname;
const SESSION = "37e39487-0594-427d-901d-fde89620dd6d";
const input = JSON.stringify({
  session_id: SESSION,
  permission_mode: "default",
  hook_event_name: "UserPromptSubmit",
  prompt: "hello",
});
const args = [entry, "hook", "claude-code", "UserPromptSubmit"];

function once(argv: string[], env: Record<string, string>): Promise<{ ms: number; out: string }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, argv, { env, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (c) => {
      out += String(c);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) reject(new Error(`exit ${code}`));
      else resolve({ ms: performance.now() - t0, out });
    });
    child.stdin.end(input);
  });
}

async function measure(name: string, argv: string[], env: Record<string, string>) {
  const times: number[] = [];
  let out = "";
  for (let i = 0; i < runs; i++) {
    const r = await once(argv, env);
    times.push(r.ms);
    out = r.out;
  }
  times.sort((a, b) => a - b);
  const q = (p: number) =>
    times[Math.min(times.length - 1, Math.floor(p * times.length))]?.toFixed(0);
  console.log(
    `${name.padEnd(28)} median ${q(0.5)} ms  p90 ${q(0.9)} ms  max ${q(1)} ms  output ${out.length} bytes`,
  );
}

// A short path: a socket path has a length limit.
const home = realpathSync(mkdtempSync("/tmp/bth-"));
chmodSync(home, 0o700);
const base = { PATH: process.env["PATH"] ?? "", HOME: home, BATOLIN_HOME: home };
const session = { ...base, CLAUDE_CODE_SESSION_ID: SESSION };
try {
  console.log(`node ${process.version}, ${runs} runs each, entry ${entry}`);
  await measure("node -e '' (floor)", ["-e", ""], base);
  await measure("no local process", args, session);
  const local = await runLocalProcess(home);
  if (local === null || local.store === null) throw new Error("no local process");
  try {
    await measure("unclaimed session", args, session);
    const ids = local.store.identities;
    const { credential, launch } = ids.issueLaunchCredential("default", "dev", null);
    ids.bindStarted(launch, { host: "claude-code", sessionId: SESSION, pid: process.pid });
    await measure("seat, nothing queued", args, {
      ...session,
      BATOLIN: "1",
      BATOLIN_CREDENTIAL: credential ?? "",
    });
  } finally {
    local.stop();
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
