// Measures the hook's cold start per UserPromptSubmit, wall clock from spawn to exit, in the cases
// that matter for a session with the hook installed but no seat:
//   - no local process (the socket does not exist; the hook does not start one),
//   - a local process that identifies the caller as an unclaimed session (`not_allowed`),
// plus a claimed seat whose take returns one batch, and bare `node` as the floor.
// Uses the stand-ins (hook-entry.ts, hook-standin.ts); by hand only.
//
//   node packages/local/scripts/hook-coldstart.ts [runs]

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startFakeLocal } from "./hook-standin.ts";

const runs = Number(process.argv[2] ?? "30");
const entry = new URL("./hook-entry.ts", import.meta.url).pathname;
const input = JSON.stringify({
  session_id: "37e39487-0594-427d-901d-fde89620dd6d",
  permission_mode: "auto",
  hook_event_name: "UserPromptSubmit",
  prompt: "hello",
});

function once(args: string[], env: Record<string, string>): Promise<{ ms: number; out: string }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, args, { env, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (c) => {
      out += String(c);
    });
    child.on("error", reject);
    child.on("exit", () => resolve({ ms: performance.now() - t0, out }));
    child.stdin.end(input);
  });
}

async function measure(name: string, args: string[], env: Record<string, string>) {
  const times: number[] = [];
  let out = "";
  for (let i = 0; i < runs; i++) {
    const r = await once(args, env);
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

const dir = mkdtempSync("/tmp/bth-");
const base = { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" };
const session = { ...base, CLAUDE_CODE_SESSION_ID: "37e39487-0594-427d-901d-fde89620dd6d" };
try {
  console.log(`node ${process.version}, ${runs} runs each`);
  await measure("node -e '' (floor)", ["-e", ""], base);
  await measure("no local process", [entry, "hook", "claude-code", "UserPromptSubmit"], {
    ...session,
    BATOLIN_SOCKET: join(dir, "absent.sock"),
  });
  const unclaimed = await startFakeLocal(join(dir, "u.sock"), { caller: "unclaimed" });
  await measure("unclaimed (not_allowed)", [entry, "hook", "claude-code", "UserPromptSubmit"], {
    ...session,
    BATOLIN_SOCKET: join(dir, "u.sock"),
  });
  await unclaimed.close();
  const batch = {
    ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
    mode: "passive",
    text: "batolin: 1 message for seat dev on line default\n\nx\n",
  };
  const seat = await startFakeLocal(join(dir, "s.sock"), {
    caller: "seat",
    takes: Array.from({ length: runs }, () => [batch]),
  });
  await measure("seat, one batch taken", [entry, "hook", "claude-code", "UserPromptSubmit"], {
    ...base,
    BATOLIN: "1",
    BATOLIN_CREDENTIAL: "probe",
    CLAUDE_CODE_SESSION_ID: "37e39487-0594-427d-901d-fde89620dd6d",
    BATOLIN_SOCKET: join(dir, "s.sock"),
  });
  await seat.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
