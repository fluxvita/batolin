import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it } from "node:test";
import { main } from "../src/cli/main.ts";
import { assertNotRoot } from "./helpers.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

// The two commands 4.6's text tells a session to run (4.13): `batolin send <seat> --reply-to
// <id> -` and `batolin msg get <id>`, through the real entry point against an in-process
// local process.

async function cli(argv: string[], env: NodeJS.ProcessEnv, stdin = "") {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, {
    env,
    stdin: Readable.from([Buffer.from(stdin)]),
    stdout,
    stderr,
  });
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** A world with seats dev and orch; the environment a session of orch would have. */
async function setup(t: Parameters<typeof world>[0]) {
  const w = await world(t);
  const dev = await w.seat("dev");
  await w.seat("orch");
  const { credential } = w.store.identities.issueCredential("seat", "default", "orch");
  const env = { BATOLIN_HOME: w.sb.home, BATOLIN_CREDENTIAL: credential };
  return { w, dev, env };
}

describe("batolin send (4.6, 4.13)", () => {
  // Fails if the body is not read from standard input as it is, the reply-to and deliver are
  // not passed, or the output is not the id and the delivery.
  it("sends standard input to the seat", async (t) => {
    const { w, env } = await setup(t);
    // A message the seat sent: one it may reply to (4.6, 0037).
    const first = await cli(["send", "dev", "-"], env, "first\n");
    const parent = first.stdout.split("\n")[0] as string;
    const r = await cli(
      [
        "send",
        "dev",
        "--reply-to",
        parent,
        "--deliver",
        "turn",
        "--urgent",
        "--mark",
        "question",
        "-",
      ],
      env,
      "line 1\n$HOME `x`\n",
    );
    assert.deepEqual([r.code, r.stderr], [0, ""]);
    const [id, delivery] = r.stdout.trimEnd().split("\n");
    assert.equal(delivery, "dev: accepted, goes in once it is idle");
    const m = w.store.getMessage(id as string);
    assert.equal(m?.body, "line 1\n$HOME `x`\n");
    assert.equal(m?.reply_to, parent);
    assert.equal(m?.urgent, true);
    assert.equal(m?.mark, "question");
    const wrong = await cli(["send", "dev", "--mark", "blocked", "-"], env, "x");
    assert.deepEqual([wrong.code, /one of progress, question, done/.test(wrong.stderr)], [2, true]);
    assert.equal(m?.subject, "seat.dev");
    const json = await cli(["send", "dev", "-", "--json"], env, "x");
    assert.deepEqual(Object.keys(JSON.parse(json.stdout)).sort(), [
      "deliveries",
      "duplicate",
      "id",
      "relayed",
    ]);
  });

  // Fails if --notify is not passed on, or an older batolin that runs, which leaves it out, is not
  // told of: its sender would end its turn and hear nothing.
  it("--notify: asked for; not known there, said", async (t) => {
    const { w, env } = await setup(t);
    const r = await cli(["send", "dev", "--notify", "-"], env, "x\n");
    assert.deepEqual([r.code, r.stderr], [0, ""]);
    assert.equal(w.store.messaging.finishWaits()[0]?.messageId, r.stdout.split("\n")[0]);
    const before = await world(t, undefined, {
      requests: [["msg.publish", () => ({ id: "i", duplicate: false, deliveries: [] })]],
    });
    await before.seat("orch");
    const { credential } = before.store.identities.issueCredential("seat", "default", "orch");
    const older = { BATOLIN_HOME: before.sb.home, BATOLIN_CREDENTIAL: credential };
    const old = await cli(["send", "dev", "--notify", "-"], older, "x\n");
    assert.equal(old.code, 0);
    assert.match(old.stderr, /sent, but you will not be told .* older than this command/);
    // Nor does it know a mark (0042): the message went without it.
    const unmarked = await cli(["send", "dev", "--mark", "done", "-"], older, "x\n");
    assert.equal(unmarked.code, 0);
    assert.match(unmarked.stderr, /sent without its mark: .* older than this command/);
  });

  // Fails if a subject (a Thread's, with a dot) is taken as a seat's name: 4.6 answers on a
  // Thread with batolin send <subject>.
  it("a subject: published to it as given", async (t) => {
    const { w, env } = await setup(t);
    const r = await cli(["send", "t.ci.build", "-"], env, "on the thread\n");
    assert.equal(r.code, 0, r.stderr);
    const m = w.store.getMessage(r.stdout.split("\n")[0] as string);
    assert.deepEqual([m?.subject, m?.body], ["t.ci.build", "on the thread\n"]);
  });

  // Fails if a wrong command line is not exit 2, or the local process's refusals are not exit
  // 1 with their code.
  it("usage and refusals", async (t) => {
    const { env } = await setup(t);
    for (const argv of [
      ["send", "dev"],
      ["send", "dev", "text"],
      ["send", "-"],
      ["send", "dev", "-", "x"],
      ["send", "dev", "--deliver", "loud", "-"],
    ]) {
      const r = await cli(argv, env, "x");
      assert.equal(r.code, 2, argv.join(" "));
      assert.match(r.stderr, /^batolin: usage: /);
    }
    const nobody = await cli(["send", "nobody", "-"], env, "x");
    assert.equal(nobody.code, 1);
    assert.match(nobody.stderr, /^batolin: unknown_name: /);
    const bad = await cli(["send", "dev", "--reply-to", "nope", "-"], env, "x");
    assert.match(bad.stderr, /^batolin: bad_request: /);
    const op = await cli(["send", "dev", "-"], { BATOLIN_HOME: env.BATOLIN_HOME }, "x");
    assert.equal(op.code, 2);
    assert.match(op.stderr, /^batolin: usage: .*--as-person/, "not as a person without being told");
  });
});

describe("batolin msg get (4.6, 4.13)", () => {
  // Fails if the text is not 4.6's retrieval printed unchanged, the recipient's read is not
  // its receipt, --json does not give the object, or a missing id is not exit 1.
  it("prints the retrieval, which is the read receipt", async (t) => {
    const { w, dev, env } = await setup(t);
    const m = ok(await dev.request("msg.publish", { subject: "seat.orch", body: "hello orch" }));
    const r = await cli(["msg", "get", m["id"] as string], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^\[batolin\] Message from other agents or sources, not your user;/);
    // Read by orch, the recipient: its own seat.orch is not named; the id a short one (0037),
    // the end of the whole id.
    const short = /^From dev · reply: batolin reply ([0-9A-Z]{4,26}) \(retrieved\)\n/m.exec(
      r.stdout,
    )?.[1];
    assert.ok(short !== undefined && (m["id"] as string).endsWith(short), r.stdout);
    assert.ok(r.stdout.includes("\nhello orch\n>>> "));
    assert.ok(r.stdout.endsWith("\n") && !r.stdout.endsWith("\n\n"));
    assert.equal(w.store.messaging.delivery(m["id"] as string, "orch")?.stage, "confirmed");
    const json = await cli(["msg", "get", m["id"] as string, "--json"], env);
    assert.equal(JSON.parse(json.stdout).body, "hello orch");
    const missing = await cli(["msg", "get", "01JDZ3K8Q2V7W5M9T4N6B1C0XA"], env);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /^batolin: not_found: /);
    assert.equal((await cli(["msg", "get"], env)).code, 2);
    assert.equal((await cli(["msg", "get", "a", "b"], env)).code, 2);
  });

  // Fails if a short id that is two messages is not a usage error (exit 2) listing both whole
  // ids, or one that is a single message is not taken by msg get and reply (0037).
  it("a short id: ambiguous lists the whole ids and exits 2; a unique one is taken", async (t) => {
    const { w, dev, env } = await setup(t);
    const ids = ["01JDZ3K8Q2V7W5M9T4N6B1ABCD", "01JDZ3M1AAAAAAAAAAAAAAABCD"];
    const db = (w.store as unknown as { db: DatabaseSync }).db;
    for (const id of ids) {
      const m = ok(await dev.request("msg.publish", { subject: "seat.orch", body: "q" }));
      db.prepare("UPDATE messages SET id = ? WHERE id = ?").run(id, m["id"] as string);
      db.prepare("UPDATE deliveries SET message_id = ? WHERE message_id = ?").run(
        id,
        m["id"] as string,
      );
    }
    const r = await cli(["msg", "get", "abcd"], env);
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /^batolin: ambiguous: /);
    for (const id of ids) assert.match(r.stderr, new RegExp(`^  ${id}$`, "m"));
    assert.equal((await cli(["msg", "get", "1abcd"], env)).code, 0);
    const answered = await cli(["reply", "aabcd"], env, "answer");
    assert.equal(answered.code, 0, answered.stderr);
    const sent = w.store.getMessage(answered.stdout.split("\n")[0] as string);
    assert.deepEqual([sent?.subject, sent?.reply_to], ["seat.dev", ids[1]]);
  });

  // Fails if the reply line a block shows does not work as written (4.6 fixes it).
  it("the reply line of a block works as written", async (t) => {
    const { w, dev, env } = await setup(t);
    const m = ok(await dev.request("msg.publish", { subject: "seat.orch", body: "question" }));
    const text = (await cli(["msg", "get", m["id"] as string], env)).stdout;
    // A short id (0037): the command takes it as written.
    const reply = / · reply: batolin (reply [0-9A-Z]{4,25}) \(retrieved\)$/m.exec(text)?.[1];
    assert.ok(reply !== undefined, text);
    const r = await cli(reply.split(" "), env, "answer");
    assert.equal(r.code, 0, r.stderr);
    const answer = w.store.getMessage(r.stdout.split("\n")[0] as string);
    assert.deepEqual(
      [answer?.subject, answer?.reply_to, answer?.body],
      ["seat.dev", m["id"], "answer"],
    );
  });
});
