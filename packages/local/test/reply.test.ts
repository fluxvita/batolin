import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { reply } from "../src/cli/commands/reply.ts";
import { RequestError } from "../src/client.ts";

// batolin reply <id> (4.6, 4.13) against a stand-in local process: to the sending seat with
// reply_to, the body from standard input; refused for a source's or system's message; not_found
// and the rules' refusal passed on.

const ID = "01JDZ3K8Q2V7W5M9T4N6B1C0XA";

function rig(answers: Record<string, unknown>) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const out: unknown[] = [];
  const ctx = {
    env: {},
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
    readStdin: async () => "the answer",
    connect: async () => ({
      caller: { kind: "seat", line: "default", name: "dev", instance: "1.1" },
      request: async (op: string, params: Record<string, unknown> = {}) => {
        asked.push({ op, params });
        const a = answers[op];
        if (a instanceof Error) throw a;
        return a ?? {};
      },
      close: () => {},
    }),
    emit: (r: unknown) => out.push(r),
  } as unknown as CommandContext;
  return { ctx, asked, out };
}

const run = (ctx: CommandContext, id = ID) =>
  reply.run(ctx, { values: {}, positionals: [id] }) as Promise<unknown>;

const refused = (code: string, re?: RegExp) => (e: unknown) =>
  e instanceof RequestError && e.code === code && (re?.test(e.message) ?? true);

describe("batolin reply", () => {
  // Fails if the reply does not go to seat.<sender> with reply_to and the body from standard
  // input, or a message on a Thread is answered on the Thread instead of to its sender.
  it("to the sending seat, also for a Thread message", async () => {
    const r = rig({
      "msg.get": { id: ID, subject: "t.ci.build", from: { kind: "seat", name: "orch" } },
      "msg.publish": { id: "01JDZ3M1AAAAAAAAAAAAAAAAAA", duplicate: false, deliveries: [] },
    });
    await run(r.ctx);
    assert.deepEqual(r.asked[0], {
      op: "msg.get",
      params: { message_id: ID, as: "object", mark_read: false },
    });
    assert.deepEqual(r.asked[1]?.params, {
      subject: "seat.orch",
      body: "the answer",
      reply_to: ID,
    });
  });

  // Fails if a source's or system's message may be replied to (they cannot receive), or
  // anything is published then.
  it("a source or system: not_allowed, nothing sent", async () => {
    for (const from of [{ kind: "source", name: "ci" }, { kind: "system" }]) {
      const r = rig({ "msg.get": { id: ID, subject: "seat.dev", from } });
      await assert.rejects(run(r.ctx), refused("not_allowed", /cannot receive messages/));
      assert.equal(r.asked.length, 1, JSON.stringify(from));
    }
  });

  // Fails if a message not found (gone, or not visible: another seat's included) is answered
  // otherwise than not_found or names its subject, or the rules' refusal does not name the way
  // still open.
  it("not_found passed on; the rules' refusal with its fallback", async () => {
    const gone = rig({ "msg.get": new RequestError({ code: "not_found", message: "no message" }) });
    await assert.rejects(run(gone.ctx), refused("not_found"));
    // Another seat's message (msg.get: not_allowed, naming its subject): not_found, no subject.
    const foreign = rig({
      "msg.get": new RequestError({
        code: "not_allowed",
        message: "seat.boss is another seat's; only its own can read it",
      }),
    });
    await assert.rejects(
      run(foreign.ctx),
      (e: unknown) => refused("not_found")(e) && !/seat\.boss/.test((e as Error).message),
    );
    assert.equal(foreign.asked.length, 1);
    const denied = rig({
      "msg.get": { id: ID, subject: "seat.dev", from: { kind: "seat", name: "boss" } },
      "msg.publish": new RequestError({ code: "not_allowed", message: "seat.boss is not allowed" }),
    });
    await assert.rejects(
      run(denied.ctx),
      refused("not_allowed", new RegExp(`batolin send <seat> --reply-to ${ID} -`)),
    );
  });
});
