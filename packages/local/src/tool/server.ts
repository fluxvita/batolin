// An MCP server with batolin's one tool, on standard input and output (4.13 "MCP 工具", decision
// 0056): newline-delimited JSON-RPC, tools and nothing else. It ends when its input does. What is
// written there is the host's, and still not trusted: a line and how deep its JSON goes are limited
// (guardrails), and past a limit it ends.

import type { Readable, Writable } from "node:stream";
import { type definition, GUIDE_FIRST, TOOL_NAME, type ToolAnswer } from "./tool.ts";

/** The revisions of MCP it speaks, the newest first: for what it has, they do not differ. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

export const LIMITS = { lineBytes: 1024 * 1024, depth: 64 } as const;

export interface ServerOptions {
  input: Readable;
  output: Writable;
  version: string;
  tool: ReturnType<typeof definition>;
  /** `signal`: aborted once the input has ended, when nobody waits for the answer any more. */
  call: (args: unknown, signal: AbortSignal) => Promise<ToolAnswer>;
  /** Whether this call waits for those before it that do too; every other one is done at once. */
  inOrder: (args: unknown) => boolean;
  /** Told once the host has been answered which tools there are. */
  onListed?: () => void;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Serves until the input ends: null; or a limit is passed: what. */
export async function serve(o: ServerOptions): Promise<string | null> {
  const send = (message: Json) => {
    if (o.output.writable) o.output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const fail = (id: unknown, code: number, message: string) =>
    send({ id, error: { code, message } });
  const ended = new AbortController();
  const handle = async (m: unknown) => {
    if (!isObject(m) || m["jsonrpc"] !== "2.0") return fail(null, -32600, "not a request");
    const { id, method } = m;
    // An answer, or a notification: it asks for nothing.
    if (typeof method !== "string" || id === undefined) return;
    const params = isObject(m["params"]) ? m["params"] : {};
    switch (method) {
      case "initialize": {
        const asked = PROTOCOL_VERSIONS.find((v) => v === params["protocolVersion"]);
        return send({
          id,
          result: {
            protocolVersion: asked ?? PROTOCOL_VERSIONS[0],
            capabilities: { tools: {} },
            serverInfo: { name: TOOL_NAME, title: "batolin", version: o.version },
            instructions: `${TOOL_NAME}: messages between agent sessions. ${GUIDE_FIRST}`,
          },
        });
      }
      case "ping":
        return send({ id, result: {} });
      case "tools/list":
        send({ id, result: { tools: [o.tool] } });
        o.onListed?.();
        return;
      case "tools/call": {
        if (params["name"] !== TOOL_NAME) return fail(id, -32602, "no such tool");
        const { text, isError } = await o.call(params["arguments"], ended.signal);
        return send({ id, result: { content: [{ type: "text", text }], isError } });
      }
      default:
        return fail(id, -32601, "not supported");
    }
  };

  // A session's messages go in the order it sent them; nothing else waits for them.
  let last: Promise<void> = Promise.resolve();
  let parts: Buffer[] = [];
  let size = 0;
  let over: string | null = null;
  const line = (text: string) => {
    if (text.trim() === "") return;
    if (tooDeep(text, LIMITS.depth)) {
      over = "its JSON is nested too deep";
      return;
    }
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      fail(null, -32700, "not JSON");
      return;
    }
    const params = isObject(m) && m["method"] === "tools/call" ? m["params"] : null;
    if (isObject(params) && o.inOrder(params["arguments"])) last = last.then(() => handle(m));
    else void handle(m);
  };
  reading: for await (const chunk of o.input) {
    let rest = Buffer.from(chunk as Buffer);
    for (;;) {
      const nl = rest.indexOf(10);
      const part = nl < 0 ? rest : rest.subarray(0, nl);
      size += part.length;
      if (size > LIMITS.lineBytes) over = "a line is too long";
      if (over !== null) break reading;
      parts.push(part);
      if (nl < 0) break;
      line(Buffer.concat(parts).toString("utf8"));
      parts = [];
      size = 0;
      rest = rest.subarray(nl + 1);
    }
  }
  // The session is gone: what still waits is given up, or this would stay without it.
  ended.abort();
  return over;
}

/** Whether JSON text is nested deeper than `max`; told before it is parsed. */
function tooDeep(text: string, max: number): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") {
      if (++depth > max) return true;
    } else if (c === "}" || c === "]") depth--;
  }
  return false;
}
