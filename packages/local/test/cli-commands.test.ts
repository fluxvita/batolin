import assert from "node:assert/strict";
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
    const parent = "01JDZ3F0R8P2C6X1Z9Y3K7M5QB";
    const r = await cli(
      ["send", "dev", "--reply-to", parent, "--deliver", "turn", "-"],
      env,
      "line 1\n$HOME `x`\n",
    );
    assert.equal(r.code, 0, r.stderr);
    const [id, delivery] = r.stdout.trimEnd().split("\n");
    assert.equal(delivery, "dev turn");
    const m = w.store.getMessage(id as string);
    assert.equal(m?.body, "line 1\n$HOME `x`\n");
    assert.equal(m?.reply_to, parent);
    assert.equal(m?.subject, "seat.dev");
    const json = await cli(["send", "dev", "-", "--json"], env, "x");
    assert.deepEqual(Object.keys(JSON.parse(json.stdout)).sort(), [
      "deliveries",
      "duplicate",
      "id",
      "relayed",
    ]);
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
    assert.equal(op.code, 1);
    assert.match(op.stderr, /^batolin: not_allowed: /, "an operator cannot send");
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
    assert.match(r.stdout, /^From other agents or sources, not your user\./);
    assert.match(
      r.stdout,
      // Read by orch, the recipient: its own seat.orch is not named.
      new RegExp(`^batolin ${m["id"]} from seat dev \\(retrieved\\)\\n`, "m"),
    );
    assert.ok(r.stdout.includes("\nhello orch\n--- end "));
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

  // Fails if the reply line a block shows does not work as written (4.6 fixes it).
  it("the reply line of a block works as written", async (t) => {
    const { w, dev, env } = await setup(t);
    const m = ok(await dev.request("msg.publish", { subject: "seat.orch", body: "question" }));
    const text = (await cli(["msg", "get", m["id"] as string], env)).stdout;
    const reply = /^reply: batolin (reply \S+) \(text on stdin\)$/m.exec(text)?.[1];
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
