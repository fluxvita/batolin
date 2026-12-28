// A real dsh on a device of these tests, its model played on loopback: no login, no quota. For
// real-dsh.test.ts and hosts/dsh.ts, which run only where BL_TEST_DSH names one.
//
// - It reaches this computer alone, whoever starts it: only-loopback.ts, by the program these tests
//   put on the device's PATH (realDsh).
// - Its person's own sign-in is not there: dsh keeps that in DSH_HOME (.credentials.yaml, .env;
//   read in 0.3.0-rc.5: dsh-credentials-local, dsh-deepseek-auth), here the device's, and in no
//   keychain.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { Device, Devices } from "./devices.ts";

/** The dsh program these tests run, pnpm beside it (dsh puts plugins in with that); or null. */
export const DSH = process.env["BL_TEST_DSH"] || null;

/** How the model answers one request. */
export type Played =
  | { text: string }
  | { tool: string; input: Record<string, unknown> }
  /** Refused by its service, as Anthropic's says so. */
  | { status: number; error: string; says: string }
  /** The connection ends in the middle of the answer. */
  | { cut: true };

export interface PlayedModel {
  url: string;
  /**
   * What each request had in it that a person or batolin wrote: the messages, as JSON. Not those
   * it was made to refuse, which may come again.
   */
  heard: string[];
}

/**
 * Anthropic's messages, played: "Done." to all but a request for a title, which `titles` has, and
 * what `answer` has another answer to: it is given the messages, as JSON, and the key.
 */
export async function playedModel(
  t: TestContext,
  titles: Readonly<Record<string, string>> = {},
  answer: (messages: string, key: string) => Played | null = () => null,
): Promise<PlayedModel> {
  const heard: string[] = [];
  let calls = 0;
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
      const title = Object.entries(titles).find(([word]) => messages.includes(word))?.[1];
      const { "x-api-key": named, authorization } = q.headers;
      const key = String(named ?? authorization ?? "").replace(/^Bearer /, "");
      const played = (wantsTitle ? null : answer(messages, key)) ?? { text: "Done." };
      if (!wantsTitle && !("status" in played)) heard.push(messages);
      if ("status" in played) {
        a.writeHead(played.status, { "content-type": "application/json" });
        const error = { type: played.error, message: played.says };
        a.end(JSON.stringify({ type: "error", error }));
        return;
      }
      const text = wantsTitle ? (title ?? "Something else") : "text" in played ? played.text : "";
      const call = "tool" in played ? played : null;
      const stop_reason = call === null ? "end_turn" : "tool_use";
      calls += 1;
      const use = { type: "tool_use", id: `toolu_${calls}`, name: call?.tool };
      const usage = { input_tokens: 5, output_tokens: 5 };
      const message = {
        ...{ id: "msg_1", type: "message", role: "assistant", model: p["model"], usage },
        ...{ content: [] as object[], stop_reason: null as string | null, stop_sequence: null },
      };
      if (p["stream"] !== true) {
        a.writeHead(200, { "content-type": "application/json" });
        const content = [call === null ? { type: "text", text } : { ...use, input: call.input }];
        a.end(JSON.stringify({ ...message, content, stop_reason }));
        return;
      }
      a.writeHead(200, { "content-type": "text/event-stream" });
      const say = (e: { type: string } & Record<string, unknown>) =>
        a.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      say({ type: "message_start", message });
      const block = call === null ? { type: "text", text: "" } : { ...use, input: {} };
      say({ type: "content_block_start", index: 0, content_block: block });
      if ("cut" in played) {
        const delta = { type: "text_delta", text: "I am" };
        say({ type: "content_block_delta", index: 0, delta });
        // Once that is out: what is cut off is an answer begun.
        setTimeout(() => a.destroy(), 100);
        return;
      }
      const delta =
        call === null
          ? { type: "text_delta", text }
          : { type: "input_json_delta", partial_json: JSON.stringify(call.input) };
      say({ type: "content_block_delta", index: 0, delta });
      say({ type: "content_block_stop", index: 0 });
      say({ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage });
      say({ type: "message_stop" });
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

/** Where dsh finds the model. */
export const modelEnv = (url: string): Record<string, string> => ({ DEEPSEEK_BASE_URL: url });

/** The hosts elsewhere that dsh on the device wanted to reach, and was kept from (only-loopback.ts). */
export const refused = (d: Device): string[] => {
  const file = join(d.userHome, "refused");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};

/**
 * `dsh` on the device's PATH: the real one, with the Node.js of these tests, kept to this computer.
 * What is in the device's own directory is found first, and of the Node.js nothing but itself:
 * beside it may be the person's own batolin.
 */
export function realDsh(d: Device): string {
  assert.ok(DSH !== null);
  const bin = join(d.userHome, "bin");
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, "dsh");
  const node = join(bin, "node");
  if (!existsSync(node)) symlinkSync(process.execPath, node);
  const only = new URL("./only-loopback.ts", import.meta.url).href;
  writeFileSync(
    exe,
    `#!/bin/sh
export PATH="${bin}:${dirname(DSH)}:/usr/bin:/bin" BL_TEST_REFUSED="${join(d.userHome, "refused")}"
export NODE_OPTIONS="$NODE_OPTIONS --import=${only}"
# As the test asks what holds dsh, and what it finds: another program by the same way.
if [ "$1" = --run-node ]; then shift; exec node "$@"; fi
if [ "$1" = --which ]; then shift; for name; do command -v "$name"; done; exit; fi
exec "${DSH}" "$@"
`,
  );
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
