// A stand-in for dsh 0.3 (4.11 "dsh"): a program that speaks its sdk app's JSON-RPC on standard
// input and output, as batolin's dsh adapter drives it, one process for each batch. In place of a
// model it answers each message of the batch the way the message's block says to: it runs that
// very command, with the environment batolin gave it. Real dsh is never run in the tests.

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Device, ENTRY } from "./devices.ts";

/** `dsh` made on `d`'s PATH: the file with a line for each thing it did. */
export function fakeDsh(d: Device): string {
  const bin = join(d.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, "dsh");
  const record = join(d.userHome, "dsh.jsonl");
  // batolin's own command here is the tests' entry, with what it needs; the seat's credential
  // and its data directory are what batolin gave.
  writeFileSync(
    exe,
    `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const base = ${JSON.stringify(d.environment())};
const rec = (o) => appendFileSync(${JSON.stringify(record)}, JSON.stringify(o) + "\\n");
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const event = (type, data = {}) =>
  send({ method: "session.event", params: { event: { type, data } } });
const batolin = (args, input) => {
  const env = { ...base, BATOLIN_CREDENTIAL: process.env.BATOLIN_CREDENTIAL ?? "" };
  const r = spawnSync(process.execPath, [${JSON.stringify(ENTRY)}, ...args], { env, input });
  rec({ ran: args, code: r.status, out: String(r.stdout), err: String(r.stderr) });
};
rec({ argv: process.argv.slice(2), home: process.env.BATOLIN_HOME ?? null });
let batch = "";
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  for (let nl = buf.indexOf("\\n"); nl >= 0; nl = buf.indexOf("\\n")) {
    const m = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    const ok = (result) => send({ id: m.id, result });
    if (m.method === "initialize") ok({ serverInfo: {} });
    else if (m.method === "session/query") ok({ kind: "command" });
    else if (m.method === "session/resume") ok({});
    else if (m.method === "session/prompt") {
      batch = m.params.contentBlocks.map((b) => b.text).join("");
      rec({ session: m.params.sessionId, prompt: batch });
      ok({ messageId: "m1" });
      event("turn/start");
    } else if (m.method === "session/wait") {
      for (const [, id] of batch.matchAll(/reply: batolin reply ([0-9A-Z]+)/g)) {
        const body = /<<< (\\S+)\\n([\\s\\S]*?)\\n>>> \\1/.exec(batch.slice(batch.indexOf(id)));
        batolin(["reply", id], "done: " + (body ? body[2].trim() : "?"));
      }
      event("turn/end", { turn: 1, reason: { kind: "completed" } });
      ok({});
    } else if (m.method === "shutdown") {
      ok({});
      setTimeout(() => process.exit(0), 5);
    }
  }
});
`,
  );
  chmodSync(exe, 0o700);
  return record;
}
