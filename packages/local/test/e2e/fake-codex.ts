// A stand-in for `codex exec` (4.11 "Codex") that does, in place of a model, what a sandboxed seat
// can: it calls batolin's tool as an MCP host does (`batolin mcp`), and runs one command of
// batolin's, both over the seat's own endpoint, which is all it is given. It is in no sandbox
// itself. How the real one takes its options is ../fake-codex.ts's.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Device, ENTRY } from "./devices.ts";

export interface CodexDid {
  /** What the tool's `status` said. */
  status: string;
  /** What the command said, and its exit code. */
  code: number | null;
  said: string;
}

/** `codex` made on `d`'s PATH, which runs `batolin <argv>` in each batch; what it did, each. */
export function fakeCodex(d: Device, argv: string[]): () => CodexDid[] {
  const bin = join(d.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, "codex");
  const record = join(d.userHome, "codex.jsonl");
  writeFileSync(
    exe,
    `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const { spawn, spawnSync } = require("node:child_process");
if (process.argv[2] === "--version") {
  console.log("codex-cli 0.179.0");
  process.exit(0);
}
readFileSync(0);
const emit = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
const socket = process.env.BATOLIN_SOCKET ?? "";
const env = { ...${JSON.stringify(d.environment())}, BATOLIN_SOCKET: socket };
const entry = ${JSON.stringify(ENTRY)};
emit({ type: "thread.started", thread_id: "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c" });
emit({ type: "turn.started" });
const mcp = spawn(process.execPath, [entry, "mcp", "--seat-socket", socket], {
  env,
  stdio: ["pipe", "pipe", "pipe"],
});
const params = { name: "batolin", arguments: { action: "status" } };
mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }) + "\\n");
let out = "";
let err = "";
mcp.stderr.on("data", (chunk) => (err += chunk));
mcp.stdout.on("data", (chunk) => {
  out += chunk;
  if (!out.includes("\\n")) return;
  mcp.stdin.end();
});
mcp.on("close", () => {
  const status = out === "" ? err : (JSON.parse(out).result?.content?.[0]?.text ?? out);
  const r = spawnSync(process.execPath, [entry, ...${JSON.stringify(argv)}], { env, input: "" });
  const said = String(r.stdout) + String(r.stderr);
  appendFileSync(${JSON.stringify(record)}, JSON.stringify({ status, code: r.status, said }) + "\\n");
  emit({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "done" } });
  emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
});
`,
  );
  chmodSync(exe, 0o755);
  return () =>
    existsSync(record)
      ? readFileSync(record, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as CodexDid)
      : [];
}
