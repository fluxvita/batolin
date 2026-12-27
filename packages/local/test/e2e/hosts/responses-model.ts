// A model played in the form of OpenAI's responses, which Codex takes a provider of its settings in;
// what it says is told by the test, as real-dsh.ts's. Which tools there are is the host's to say:
//
//   command      {command}: the tool of the host's that runs one, whatever it is called there
//   apply_patch  {patch}: Codex's own way to change files
//
// One that is not offered is not called: it then says so, and the test finds nothing asked.

import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import type { Played, PlayedModel } from "../real-dsh.ts";

/** By this header the test's settings give the key: a login of the host's own is none here. */
export const KEY_HEADER = "x-played-key";

interface Tool {
  type: string;
  name?: string;
  parameters?: { properties?: Record<string, { type?: string }> };
}

/** The call as the host's own tools take it; null when it offers none for it. */
function callOf(tools: Tool[], tool: string, input: Record<string, unknown>, id: string) {
  if (tool === "apply_patch") {
    const its = tools.find((x) => x.name === "apply_patch");
    const base = { id: `f${id}`, call_id: `c${id}`, name: "apply_patch" };
    if (its?.type === "custom") return { ...base, type: "custom_tool_call", input: input["patch"] };
    if (its === undefined) return null;
    const args = JSON.stringify({ input: input["patch"] });
    return { ...base, type: "function_call", arguments: args };
  }
  for (const x of tools) {
    const props = x.parameters?.properties ?? {};
    const key = ["cmd", "command"].find((k) => k in props);
    if (x.type !== "function" || key === undefined) continue;
    const { command } = input;
    const value = props[key]?.type === "array" ? ["/bin/sh", "-c", command] : command;
    const args = JSON.stringify({ [key]: value });
    return {
      ...{ id: `f${id}`, call_id: `c${id}`, type: "function_call", name: x.name },
      arguments: args,
    };
  }
  return null;
}

/** One request without tools is beside the turn: answered, and not told of. */
export async function responsesModel(
  t: TestContext,
  answer: (messages: string, key: string) => Played | null,
): Promise<PlayedModel> {
  const heard: string[] = [];
  let n = 0;
  const server = createServer((q, a) => {
    let body = "";
    q.on("data", (d) => {
      body += d;
    });
    q.on("end", () => {
      if (!q.url?.endsWith("/responses")) {
        a.writeHead(404).end("{}");
        return;
      }
      n += 1;
      const p = JSON.parse(body || "{}") as { input?: unknown; tools?: Tool[] };
      const messages = JSON.stringify(p.input ?? []);
      const tools = p.tools ?? [];
      const played =
        tools.length === 0
          ? { text: "A title" }
          : (answer(messages, String(q.headers[KEY_HEADER] ?? "")) ?? { text: "Done." });
      if ("status" in played) {
        a.writeHead(played.status, { "content-type": "application/json" });
        // An account's limit is told with its plan, and when it is over.
        const limit = { plan_type: "plus", resets_at: 1_893_456_000 };
        const more = played.error === "usage_limit_reached" ? limit : {};
        const error = { type: played.error, code: played.error, message: played.says, ...more };
        a.end(JSON.stringify({ error }));
        return;
      }
      if (tools.length > 0) heard.push(messages);
      const say = (type: string, o: object) =>
        a.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      a.writeHead(200, { "content-type": "text/event-stream" });
      say("response.created", { response: { id: `r${n}` } });
      if ("cut" in played) {
        // Once that is out: what is cut off is an answer begun.
        setTimeout(() => a.destroy(), 100);
        return;
      }
      const call = "tool" in played ? callOf(tools, played.tool, played.input, String(n)) : null;
      const text = "text" in played ? played.text : "There is no such tool here.";
      const item = call ?? {
        ...{ type: "message", id: `m${n}`, role: "assistant" },
        content: [{ type: "output_text", text }],
      };
      say("response.output_item.done", { output_index: 0, item });
      const usage = {
        ...{ input_tokens: 5, input_tokens_details: { cached_tokens: 0 } },
        ...{ output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 10 },
      };
      say("response.completed", { response: { id: `r${n}`, usage } });
      a.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, heard };
}
