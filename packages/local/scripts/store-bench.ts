// Cost of accept (one committed transaction per message) with macOS fullfsync on and off.
// Usage: node scripts/store-bench.ts [count]. Uses a temporary directory only.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";

const count = Number(process.argv[2] ?? 300);

function run(fullfsync: boolean): number[] {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-bench-")));
  try {
    const store = Store.open(join(dir, "local.db"), { fullfsync });
    const samples: number[] = [];
    for (let n = 0; n < count; n++) {
      const start = process.hrtime.bigint();
      store.accept({
        id: ulid(),
        line: "default",
        ts: new Date().toISOString(),
        subject: "seat.dev",
        from: { kind: "seat", name: "orch", instance: "1.1" },
        origin: "session",
        deliver: "now",
        reply_to: null,
        refs: [],
        sig: null,
        body: "x".repeat(512),
      });
      samples.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    store.close();
    return samples;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function report(label: string, samples: number[]): void {
  const s = [...samples].sort((a, b) => a - b);
  const pick = (q: number) => (s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0).toFixed(2);
  console.log(
    `${label.padEnd(16)} n=${s.length}  p50=${pick(0.5)}  p90=${pick(0.9)}  p99=${pick(0.99)}  max=${pick(1)}  (ms)`,
  );
}

console.log(
  `node ${process.version}, ${process.platform}/${process.arch}; accept of a 512-byte message`,
);
if (process.platform !== "darwin")
  console.log("(fullfsync only exists on macOS; both rows are the same setting here)");
report("fullfsync on", run(true));
report("fullfsync off", run(false));
