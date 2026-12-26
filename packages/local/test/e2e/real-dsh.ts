// A real dsh on a device of these tests, its model played on loopback: no login, no quota. For
// real-dsh.test.ts alone, which runs only where BL_TEST_DSH names one.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { Device, Devices } from "./devices.ts";

/** The dsh program these tests run, pnpm beside it (dsh puts plugins in with that); or null. */
export const DSH = process.env["BL_TEST_DSH"] || null;

export interface PlayedModel {
  url: string;
  /** What each request had in it that a person or batolin wrote: the messages, as JSON. */
  heard: string[];
}

/** Anthropic's messages, played: "Done." to all but a request for a title, which `titles` has. */
export async function playedModel(
  t: TestContext,
  titles: Readonly<Record<string, string>> = {},
): Promise<PlayedModel> {
  const heard: string[] = [];
  const server = createServer((q, a) => {
    let body = "";
    q.on("data", (d) => {
      body += d;
    });
    q.on("end", () => {
      const p = JSON.parse(body || "{}") as Record<string, unknown>;
      const messages = JSON.stringify(p["messages"] ?? []);
      const wantsTitle =
        /title/i.test(JSON.stringify(p["system"] ?? "")) &&
        !(Array.isArray(p["tools"]) && p["tools"].length > 0);
      if (!wantsTitle) heard.push(messages);
      const title = Object.entries(titles).find(([word]) => messages.includes(word))?.[1];
      const text = wantsTitle ? (title ?? "Something else") : "Done.";
      const usage = { input_tokens: 5, output_tokens: 5 };
      const message = {
        ...{ id: "msg_1", type: "message", role: "assistant", model: p["model"], usage },
        ...{ content: [] as object[], stop_reason: null as string | null, stop_sequence: null },
      };
      if (p["stream"] !== true) {
        a.writeHead(200, { "content-type": "application/json" });
        const content = [{ type: "text", text }];
        a.end(JSON.stringify({ ...message, content, stop_reason: "end_turn" }));
        return;
      }
      a.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of [
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
        { type: "message_stop" },
      ])
        a.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      a.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, heard };
}

/** Where dsh finds the model, and nothing else: what it would send elsewhere goes to a dead port. */
export const modelEnv = (url: string): Record<string, string> => ({
  DEEPSEEK_BASE_URL: url,
  HTTPS_PROXY: "http://127.0.0.1:9",
  HTTP_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
});

/** `dsh` on the device's PATH: the real one, with the Node.js of these tests. */
export function realDsh(d: Device): string {
  assert.ok(DSH !== null);
  const bin = join(d.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, "dsh");
  const path = `${dirname(DSH)}:${dirname(process.execPath)}`;
  writeFileSync(exe, `#!/bin/sh\nPATH="${path}:$PATH" exec "${DSH}" "$@"\n`);
  chmodSync(exe, 0o700);
  return exe;
}

/** Runs dsh itself on the device, as its person does. */
export async function dsh(d: Device, args: string[], env: Record<string, string> = {}) {
  const run = promisify(execFile)(realDsh(d), args, {
    ...{ env: { ...d.environment(), ...env }, cwd: d.userHome, timeout: 90_000 },
  });
  run.child.stdin?.end();
  d.started(run.child);
  return run;
}

export interface DshWeb {
  /** One of dsh's own requests, as its page makes them. */
  call(name: string, request: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** `dsh web` open on the device, on loopback, signed in to by the address it prints. */
export async function dshWeb(
  all: Devices,
  d: Device,
  env: Record<string, string>,
): Promise<DshWeb> {
  const args = ["--profile", "web", "--no-open", "--host", "127.0.0.1", "--port", "0"];
  const child = spawn(realDsh(d), args, {
    ...{ env: { ...d.environment(), ...env }, cwd: d.userHome },
    stdio: ["ignore", "pipe", "pipe"],
  });
  d.started(child);
  let said = "";
  for (const s of [child.stdout, child.stderr])
    s.on("data", (x) => {
      said += x;
    });
  const url = await all.wait("dsh web's address", async () => {
    return /http:\/\/127\.0\.0\.1:\d+\/\S*/.exec(said)?.[0] ?? null;
  });
  const first = await fetch(url, { redirect: "manual" });
  const cookie = first.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  let n = 0;
  return {
    call: async (name, request) => {
      n += 1;
      const r = await fetch(`${new URL(url).origin}/api/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          ...{ type: "client-request", rpcId: `r${n}`, method: name },
          payload: { args: { request } },
        }),
      });
      const text = await r.text();
      assert.ok(r.ok, `${name}: ${r.status} ${text.slice(0, 300)}`);
      const { result } = JSON.parse(text) as {
        result: { ok: boolean; value?: Record<string, unknown> };
      };
      assert.equal(result.ok, true, `${name}: ${text.slice(0, 300)}`);
      return result.value ?? {};
    },
  };
}
