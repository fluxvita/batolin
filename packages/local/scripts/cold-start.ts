// Cold-start latency of a client process against a running local process: the cost every
// hook invocation pays. Usage: pnpm --filter @fluxvita/batolin bench
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOME_ENV } from "../src/home.ts";
import { stopLocalProcess } from "../src/local/stop.ts";

const RUNS = 20;
const hello = fileURLToPath(new URL("./hello.ts", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "bl-bench-"));
const env = { ...process.env, [HOME_ENV]: home };

function time(args: string[]): number {
  const start = process.hrtime.bigint();
  const r = spawnSync(process.execPath, args, { env, encoding: "utf8" });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  if (r.status !== 0) throw new Error(`node ${args.join(" ")} failed: ${r.stderr}`);
  return ms;
}

function report(label: string, samples: number[]): void {
  const s = [...samples].sort((a, b) => a - b);
  const pick = (q: number) => (s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0).toFixed(1);
  console.log(
    `${label.padEnd(24)} n=${s.length}  min=${pick(0)}  median=${pick(0.5)}  p90=${pick(0.9)}  max=${pick(1)}  (ms)`,
  );
}

try {
  time([hello]); // starts the local process
  console.log(
    `node ${process.version}, ${process.platform}/${process.arch}; wall time of spawning a client until exit`,
  );
  report(
    "hello (connect, hello)",
    Array.from({ length: RUNS }, () => time([hello])),
  );
  report(
    "node -e '' (baseline)",
    Array.from({ length: RUNS }, () => time(["-e", ""])),
  );
} finally {
  await stopLocalProcess(home);
  rmSync(home, { recursive: true, force: true });
}
