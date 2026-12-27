// A model played in the form of OpenAI's chat completions, which hosts take any provider of their own
// in; what it says is told by the test, as real-dsh.ts's.

import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import type { Played, PlayedModel } from "../real-dsh.ts";

/** One request without tools is beside the turn, for a title: answered, and not told of. */
export async function chatModel(
  t: TestContext,
  answer: (messages: string, key: string) => Played | null,
): Promise<PlayedModel> {
  const heard: string[] = [];
  let calls = 0;
  const server = createServer((q, a) => {
    let body = "";
    q.on("data", (d) => {
      body += d;
    });
    q.on("end", () => {
      if (!q.url?.endsWith("/chat/completions")) {
        a.writeHead(404).end("{}");
        return;
      }
      const p = JSON.parse(body || "{}") as Record<string, unknown>;
      const messages = JSON.stringify(p["messages"] ?? []);
      const beside = !Array.isArray(p["tools"]) || p["tools"].length === 0;
      const key = String(q.headers.authorization ?? "").replace(/^Bearer /, "");
      const played = beside ? { text: "A title" } : (answer(messages, key) ?? { text: "Done." });
      if ("status" in played) {
        a.writeHead(played.status, { "content-type": "application/json" });
        a.end(JSON.stringify({ error: { type: played.error, message: played.says } }));
        return;
      }
      if (!beside) heard.push(messages);
      calls += 1;
      const say = (delta: object, finish: string | null, more = {}) =>
        a.write(
          `data: ${JSON.stringify({
            ...{ id: `x${calls}`, object: "chat.completion.chunk", created: 0, model: p["model"] },
            ...{ choices: [{ index: 0, delta, finish_reason: finish }], ...more },
          })}\n\n`,
        );
      a.writeHead(200, { "content-type": "text/event-stream" });
      if ("cut" in played) {
        say({ role: "assistant", content: "I am" }, null);
        // Once that is out: what is cut off is an answer begun.
        setTimeout(() => a.destroy(), 100);
        return;
      }
      if ("tool" in played) {
        const its = { name: played.tool, arguments: JSON.stringify(played.input) };
        const call = { index: 0, id: `call_${calls}`, type: "function", function: its };
        say({ role: "assistant", content: null, tool_calls: [call] }, null);
      } else say({ role: "assistant", content: played.text }, null);
      const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
      say({}, "tool" in played ? "tool_calls" : "stop", { usage });
      a.end("data: [DONE]\n\n");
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
