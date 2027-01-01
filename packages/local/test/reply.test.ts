import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { type CommandContext, UsageError } from "../src/cli/command.ts";
import { reply } from "../src/cli/commands/reply.ts";
import { send } from "../src/cli/commands/send.ts";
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

const run = (ctx: CommandContext, id = ID, values: Record<string, boolean | string> = {}) =>
  reply.run(ctx, { values, positionals: [id] }) as Promise<unknown>;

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
    await run(r.ctx, ID, { urgent: true });
    assert.equal(r.asked.at(-1)?.params["urgent"], true);
    assert.equal(Object.hasOwn(r.asked.at(-1)?.params ?? {}, "mark"), false);
    await run(r.ctx, ID, { mark: "done" });
    assert.equal(r.asked.at(-1)?.params["mark"], "done");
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

describe("a text given as an argument (#776)", () => {
  const TEXT = "It asks $(id) 50 times a day.";
  const told = async (
    go: (r: ReturnType<typeof rig>) => Promise<unknown>,
    globals: { line?: string; json?: boolean } = {},
  ) => {
    const r = rig({});
    Object.assign(r.ctx, { json: false, ...globals });
    let said = "";
    await assert.rejects(go(r), (e: unknown) => {
      said = (e as Error).message;
      return e instanceof UsageError;
    });
    assert.deepEqual(r.asked, [], "nothing is asked of batolin");
    // Not repeated: it may be another's words, for the shell to run.
    assert.ok(!said.includes("50 times") && !said.includes("$("), said);
    return said;
  };

  // Fails if a session that has not read the guide is not told how to answer, with its own id.
  it("reply and send say how it is given, with what else was written", async () => {
    const replied = await told((r) =>
      reply.run(r.ctx, { values: { mark: "done" }, positionals: ["K7QD", TEXT] }),
    );
    assert.equal(
      replied,
      "the answer is read from standard input, not given as an argument; nothing was sent. Write:\nbatolin reply K7QD --mark done <<'E'\nyour answer\nE",
    );
    const values = { notify: true, "reply-to": "ABCD", deliver: "turn" };
    for (const positionals of [
      ["orch", TEXT],
      ["orch", "-", TEXT],
      ["orch", "It", "asks"],
      ["orch"],
    ])
      assert.match(
        await told((r) => send.run(r.ctx, { values, positionals })),
        /^the message is .*\nbatolin send orch --notify --reply-to ABCD --deliver turn - <<'E'\nyour message\nE$/,
      );
  });

  // Fails if the line is dropped: copied, the text goes to the seat of that name on the session's
  // own line, and nothing says so.
  it("the line it was for is in it, and an option left out is named", async () => {
    const go = (values: Record<string, string | boolean>) => (r: ReturnType<typeof rig>) =>
      send.run(r.ctx, { values, positionals: ["orch", TEXT] }) as Promise<unknown>;
    assert.match(
      await told(go({}), { line: "team", json: true }),
      / Write:\nbatolin send orch --line team --json - <<'E'\n/,
    );
    const answer = (r: ReturnType<typeof rig>) =>
      reply.run(r.ctx, { values: {}, positionals: ["K7QD", TEXT] }) as Promise<unknown>;
    assert.match(await told(answer, { line: "team" }), /\nbatolin reply K7QD --line team <<'E'\n/);
    assert.match(
      await told(go({ mark: "$(id)", notify: true }), { line: "a b" }),
      / Write \(left out: --mark, --line\):\nbatolin send orch --notify - <<'E'\n/,
    );
  });

  // Fails if words that are no id, a seat's name or an option's value get into a line to copy.
  it("only what looks like an id or a name is in the line", async () => {
    for (const id of ["$(id)", "a b", "`x`", "a;b", "-x", "x'y", "a\nb"]) {
      const values = { mark: "$(id)" };
      const said = await told((r) => reply.run(r.ctx, { values, positionals: [id, TEXT] }));
      assert.ok(said.includes("\nbatolin reply <id> <<'E'\n"), said);
      const sent = await told((r) => send.run(r.ctx, { values, positionals: [id, TEXT] }));
      assert.ok(sent.includes("\nbatolin send <seat> - <<'E'\n"), sent);
    }
  });
});

describe("batolin reply <id> - (#1239)", () => {
  // Fails if the dash that send wants is refused here, or changes what is sent; or if the answer given
  // as an argument is taken for one.
  it("as without the dash; anything else after the id: nothing is sent", async () => {
    const answers = () => ({
      "msg.get": { id: ID, subject: "seat.dev", from: { kind: "seat", name: "orch" } },
      "msg.publish": { id: ID, duplicate: false, deliveries: [] },
    });
    const [plain, dash] = [rig(answers()), rig(answers())];
    await run(plain.ctx);
    await reply.run(dash.ctx, { values: {}, positionals: [ID, "-"] });
    assert.ok(dash.asked.some((a) => a.op === "msg.publish"));
    assert.deepEqual(dash.asked, plain.asked);
    for (const more of [["done"], ["-", "done"], ["-", "-"]]) {
      const r = rig(answers());
      await assert.rejects(
        reply.run(r.ctx, { values: {}, positionals: [ID, ...more] }) as Promise<unknown>,
        /read from standard input, not given as an argument/,
      );
      assert.deepEqual(r.asked, [], more.join(" "));
    }
  });
});

describe("an empty body (4.6)", () => {
  // Fails if send or reply sends a message whose body on standard input is empty (no bytes, or
  // white space only: a command that went wrong in the shell), instead of a usage error that says
  // so; or refuses a body with anything in it.
  it("send and reply: a usage error, nothing published", async () => {
    for (const empty of ["", "   ", "\n", "\t\r\n  \n"]) {
      const r = rig({
        "msg.get": { id: ID, subject: "seat.dev", from: { kind: "seat", name: "orch" } },
      });
      (r.ctx as { readStdin: () => Promise<string> }).readStdin = async () => empty;
      for (const go of [
        () => run(r.ctx),
        () => send.run(r.ctx, { values: {}, positionals: ["orch", "-"] }) as Promise<unknown>,
      ]) {
        await assert.rejects(
          go(),
          (e: unknown) =>
            e instanceof UsageError &&
            /the message body on standard input is empty/.test(e.message),
          JSON.stringify(empty),
        );
      }
      assert.ok(!r.asked.some((a) => a.op === "msg.publish"), "nothing published");
    }
    const ok = rig({ "msg.publish": { id: ID, duplicate: false, deliveries: [] } });
    (ok.ctx as { readStdin: () => Promise<string> }).readStdin = async () => " x ";
    await send.run(ok.ctx, { values: {}, positionals: ["orch", "-"] });
    assert.equal(ok.asked.at(-1)?.params["body"], " x ", "sent as it is");
  });
});
