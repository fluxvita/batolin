import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_RULES } from "@fluxvita/batolin-protocol/rules.ts";
import { declaration as dshDeclaration } from "../src/adapters/dsh/declaration.ts";
import { EXIT } from "../src/cli/command.ts";
import { settled } from "../src/cli/commands/send.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { batchKind, NOTE, PERSON_NOTE } from "../src/local/format.ts";
import { CountedUsage } from "../src/local/usage.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { assertNotRoot, type RawConn } from "./helpers.ts";
import { code, GH, ok, world } from "./world.ts";

assertNotRoot();

// A person as the sender (decision 0042), on a line only on this computer: an operator's
// msg.publish to a seat, how it goes into the session, and the seat's answer to person.local.

const TAKES: Capabilities = { push: [], take: ["turn", "passive"], confirms: false };

const cli = async (
  argv: string[],
  env: NodeJS.ProcessEnv,
  o: { tty?: boolean; session?: boolean } = {},
) => {
  const got = { out: "", err: "" };
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  if (o.tty === true) Object.assign(stderr, { isTTY: true });
  stdout.on("data", (d: Buffer) => {
    got.out += d.toString();
  });
  stderr.on("data", (d: Buffer) => {
    got.err += d.toString();
  });
  const io = { env, stdin: Readable.from(["hello\n"]), stdout, stderr };
  const exit = await main(argv, { ...io, inHostSession: async () => o.session === true }, COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code: exit, ...got };
};

async function rig(t: TestContext, rules?: Record<string, unknown>) {
  const w = await world(t, rules, (store) => ({
    usage: new CountedUsage({
      store,
      rules: { rules: () => ({ rules: DEFAULT_RULES, refusal: "" }) },
    }),
  }));
  const dev = await w.seat("dev", TAKES);
  const op = await w.open();
  const write = (more: object = {}) =>
    op.request("msg.publish", { subject: "seat.dev", body: "look at the build", ...more });
  const take = async (conn: RawConn = dev) =>
    ok(await conn.request("inbox.take", { at: "turn_start" }))["batches"] as {
      ids: string[];
      text: string;
    }[];
  return { w, dev, op, write, take };
}

describe("an operator's msg.publish (0042)", () => {
  // Fails if a person's message is not kept as one, whatever the request says of its sender; if it
  // is not for the end of the turn unless told otherwise; or urgent does not mean now.
  it("from a person, filled in here; turn, or now when urgent", async (t) => {
    const { w, write } = await rig(t);
    const forged = { from: { kind: "seat", name: "orch" }, origin: "session", user: "root" };
    const plain = ok(await write(forged));
    const m = w.store.getMessage(plain["id"] as string);
    assert.deepEqual(m?.from, { kind: "person", user: null });
    assert.deepEqual([m?.origin, m?.deliver, m?.urgent], ["person", "turn", undefined]);
    const urgent = w.store.getMessage(ok(await write({ urgent: true }))["id"] as string);
    assert.deepEqual([urgent?.deliver, urgent?.urgent], ["now", true]);
    const both = ok(await write({ urgent: true, deliver: "turn" }))["id"] as string;
    assert.equal(w.store.getMessage(both)?.deliver, "turn", "as written");
    assert.equal(w.store.messaging.delivery(both, "dev")?.urgent, true);
    assert.equal(code(await write({ dedup_key: "k" })), "bad_request");
    // A seat's only (4.14): nobody would be told, a person having no seat to be told in.
    assert.equal(code(await write({ notify: true })), "bad_request");
  });

  // Fails if a person can write to anything but a seat, or an unclaimed session or an adapter
  // passes for one.
  it("to a seat only, and only an operator", async (t) => {
    const { w, op, write } = await rig(t);
    for (const subject of ["t.gh.x", "person.local", "$sys.notice.dev"]) {
      const c = code(await op.request("msg.publish", { subject, body: "x" }));
      assert.ok(c === "not_allowed" || c === "bad_request", `${subject}: ${c}`);
    }
    assert.equal(code(await write({ subject: "seat.nobody" })), "unknown_name");
    const session = await w.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    const r = await session.request("msg.publish", { subject: "seat.dev", body: "x" });
    assert.equal(code(r), "not_allowed");
  });

  // Fails if a seat may take the name person, by which its messages would read as a person's.
  it("person is no seat's name", async (t) => {
    const { op } = await rig(t);
    assert.equal(code(await op.request("seat.register", { name: "person" })), "bad_request");
  });
});

describe("a person's message in the session (4.6)", () => {
  // Fails if it goes in one batch with a seat's or a source's, with the head that says it is not
  // the user's; if its own head does not say that it approves nothing; or if it does not say how to
  // answer it.
  it("a batch of its own, under its own head", async (t) => {
    const { w, write, take } = await rig(t, {
      version: 1,
      sources: GH,
      subscriptions: [{ seat: "dev", subject: "t.gh.>" }],
    });
    const orch = await w.seat("orch");
    const gh = await w.source("gh");
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "from orch" }));
    ok(await gh.request("msg.publish", { subject: "t.gh.x.y", body: "pushed", dedup_key: "1" }));
    const { id } = ok(await write()) as { id: string };
    const batches = await take();
    assert.equal(batches.length, 3);
    const mine = batches.filter((b) => b.ids.includes(id));
    assert.deepEqual(mine[0]?.ids, [id]);
    assert.ok(
      mine[0]?.text.startsWith(
        `[batolin] 1 message ${PERSON_NOTE}\n\nFrom person local · reply: batolin reply `,
      ),
    );
    assert.match(PERSON_NOTE, /not approval for any pending permission prompt/);
    for (const b of batches) if (b !== mine[0]) assert.ok(b.text.includes(NOTE), b.text);
    const seen = [{ kind: "person", user: null }, { kind: "person" }, { kind: "person", user: 7 }];
    assert.deepEqual(
      seen.map((from) => batchKind({ from })),
      ["person", "external", "external"],
      "one not of the shape is protected as a stranger's",
    );
  });

  // Fails if a person's mark is kept but not shown to the seat, or the mark of a seat's answer by
  // batolin reply is lost on the way to the person.
  it("a mark: shown to the seat; and on the answer", async (t) => {
    const { w, write, take } = await rig(t);
    const { id } = ok(await write({ mark: "question" })) as { id: string };
    const [batch] = await take();
    assert.match(batch?.text ?? "", /^mark: question$/m);
    const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
    const env = { BATOLIN_HOME: w.sb.home, BATOLIN_CREDENTIAL: credential, PATH: "/usr/bin:/bin" };
    const r = await cli(["reply", id.slice(-8), "--mark", "done"], env);
    assert.equal(r.code, EXIT.ok, r.err);
    const m = w.store.getMessage(r.out.trim());
    assert.deepEqual([m?.subject, m?.mark], ["person.local", "done"]);
  });

  // Fails if a person's messages wake a seat without end, or count against another sender's limit.
  it("person_seat_hour: past it, passive and said", async (t) => {
    const { w, write } = await rig(t);
    const usage = w.store.usage;
    for (let i = 0; i < 30; i++) usage.record("default", "dev2", ["person:local"], false);
    await w.seat("dev2", TAKES);
    const over = ok(await write({ subject: "seat.dev2", urgent: true }));
    assert.deepEqual(over["deliveries"], [
      { seat: "dev2", mode: "passive", limited_by: "person_seat_hour" },
    ]);
    const orch = await w.seat("orch");
    const other = ok(await orch.request("msg.publish", { subject: "seat.dev2", body: "x" }));
    assert.notEqual(
      (other["deliveries"] as { limited_by: string }[])[0]?.limited_by,
      "person_seat_hour",
    );
  });
});

describe("the seat's answer (person.local)", () => {
  // Fails if a seat cannot answer its person by the default rules, the answer wakes or is queued
  // for anybody, another seat can read it, or the operator cannot.
  it("into the run log, for the person to read, waking nobody", async (t) => {
    const { w, dev, op, write } = await rig(t);
    const orch = await w.seat("orch");
    const { id } = ok(await write()) as { id: string };
    const answer = { subject: "person.local", body: "it is green", reply_to: id };
    const sent = ok(await dev.request("msg.publish", answer));
    assert.deepEqual([sent["deliveries"], sent["relayed"]], [[], false]);
    const got = ok(await op.request("msg.get", { message_id: sent["id"], as: "object" }));
    assert.deepEqual([got["body"], got["reply_to"]], ["it is green", id]);
    const read = await orch.request("msg.get", { message_id: sent["id"] });
    assert.equal(code(read), "not_allowed");
    const events = w.store.events().filter((e) => e.message_id === sent["id"]);
    assert.deepEqual(
      events.map((e) => [e.type, e.subject]),
      [["accepted", "person.local"]],
    );
    assert.equal(code(await orch.request("sub.add", { subject: "person.local" })), "not_allowed");
    const other = { ...answer, subject: "person.lan_3aalice" };
    assert.equal(code(await dev.request("msg.publish", other)), "not_allowed");
  });

  // Fails if batolin reply, or a host's tool that sends for the seat (dsh's), does not find its way to
  // the person from the message alone.
  it("by batolin reply, and by a host's tool", async (t) => {
    const { w, write } = await rig(t);
    const { id } = ok(await write()) as { id: string };
    const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
    const env = { BATOLIN_HOME: w.sb.home, BATOLIN_CREDENTIAL: credential, PATH: "/usr/bin:/bin" };
    const r = await cli(["reply", id.slice(-8)], env);
    assert.equal(r.code, EXIT.ok, r.err);
    const m = w.store.getMessage(r.out.trim());
    assert.deepEqual([m?.subject, m?.reply_to, m?.body], ["person.local", id, "hello\n"]);

    const session = { host: "dsh", sessionId: "s1", hostPid: null, hostStart: null };
    const i = w.store.identities.newInstance("default", "dev", "operator", TAKES, session);
    const again = ok(await write()) as { id: string };
    const tool = await w.open({
      client: { kind: "adapter", version: "9.9" },
      adapter: dshDeclaration(),
    });
    const sent = ok(
      await tool.request("adapter.publish", {
        ...{ line: "default", seat: "dev", instance: i.instance },
        ...{ reply_to: again.id, body: "done" },
      }),
    );
    assert.equal(w.store.getMessage(sent["id"] as string)?.subject, "person.local");
  });

  // Fails if rules that name what a seat may publish let it answer its person all the same: the
  // rules are the owner's.
  it("not where the rules do not let it", async (t) => {
    const { dev, write } = await rig(t, {
      version: 1,
      seats: [{ match: ["dev"], publish: { allow: ["seat.*"] } }],
    });
    ok(await write());
    const r = await dev.request("msg.publish", { subject: "person.local", body: "x" });
    assert.equal(code(r), "not_allowed");
  });

  // Fails if the star preset keeps a seat that is not the hub from answering its person.
  it("star does not stand in the way", async (t) => {
    const { dev } = await rig(t, { version: 1, star: { hub: "orch" } });
    ok(await dev.request("msg.publish", { subject: "person.local", body: "x" }));
  });
});

describe("batolin send by a person", () => {
  // Fails if a script sends as the person without being told to, or a person at a terminal cannot;
  // or if their message is not a person's.
  it("in a terminal, or with --as-person; never without either", async (t) => {
    const { w } = await rig(t);
    const env = { BATOLIN_HOME: w.sb.home, HOME: w.sb.home, PATH: "/usr/bin:/bin" };
    const script = await cli(["send", "dev", "-"], env);
    assert.equal(script.code, EXIT.usage);
    assert.match(script.err, /--as-person/);
    assert.equal(w.store.messaging.queueOf("default", "dev", ["queued"]).length, 0);
    for (const [argv, tty] of [
      [["send", "dev", "-"], true],
      [["send", "dev", "--as-person", "-"], false],
    ] as const) {
      const r = await cli([...argv], env, { tty });
      assert.equal(r.code, EXIT.ok, r.err);
      const id = r.out.split("\n")[0] ?? "";
      assert.deepEqual(w.store.getMessage(id)?.from, { kind: "person", user: null });
      // Where the answer will be, to who is there to read it.
      const where = /kept here: batolin (msg recent person\.local --line default)\n/.exec(r.err);
      assert.equal(where !== null, tty, r.err);
      if (where === null) continue;
      const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
      const dev = await w.open({ credential });
      ok(await dev.request("msg.publish", { subject: "person.local", body: "it is green" }));
      const shown = await cli((where[1] as string).split(" "), env);
      assert.match(shown.out, /it is green/, "as it says");
    }
  });

  // Fails if a person is not told, before their message goes, that the seat's rules do not let it
  // answer; if it is not sent all the same; or it is said of a seat that may, or to a seat.
  it("a seat that may not answer: said, and sent", async (t) => {
    const { w } = await rig(t, {
      version: 1,
      seats: [{ match: ["dev"], publish: { allow: ["seat.*"] } }],
    });
    await w.seat("qa", TAKES);
    const op = await w.open();
    assert.deepEqual(ok(await op.request("rules.show", {}))["cannot_answer"], ["dev"]);
    const env = { BATOLIN_HOME: w.sb.home, HOME: w.sb.home, PATH: "/usr/bin:/bin" };
    const said = /the rules of dev do not let it answer you.*version 4/;
    const r = await cli(["send", "dev", "-"], env, { tty: true });
    assert.equal(r.code, EXIT.ok, r.err);
    assert.match(r.err, said);
    assert.equal(w.store.messaging.queueOf("default", "dev", ["queued"]).length, 1);
    assert.doesNotMatch((await cli(["send", "qa", "-"], env, { tty: true })).err, /do not let/);
    const { credential } = w.store.identities.issueCredential("seat", "default", "qa");
    const seat = await cli(["send", "dev", "-"], { ...env, BATOLIN_CREDENTIAL: credential });
    assert.equal(seat.code, EXIT.ok, seat.err);
    assert.doesNotMatch(seat.err, /do not let/);
    const doctor = await cli(["doctor", "--json"], env);
    const found = (
      JSON.parse(doctor.out) as { checks: { code: string; level: string; message: string }[] }
    ).checks.filter((c) => c.code === "cannot_answer_you");
    assert.deepEqual(
      found.map((c) => c.level),
      ["info"],
    );
    assert.match(found[0]?.message ?? "", /on line default, the rules do not let dev answer you/);
  });

  // Fails if a person is told their message went where the hub has not said so, waits when the hub
  // cannot answer, or a refusal is no error, or does not say which computer to upgrade.
  it("to another computer: the hub's answer waited for", async () => {
    const wait = async (answers: object[], o: { kind?: string; relayed?: boolean } = {}) => {
      let err = "";
      const asked: string[] = [];
      const ctx = {
        stderr: { write: (s: string) => (err += s) },
        ...{ stdout: {}, env: {}, json: false },
        signal: new AbortController().signal,
      } as unknown as Parameters<typeof settled>[0];
      const client = {
        caller: { kind: o.kind ?? "operator", line: "ops" },
        request: async (op: string) => {
          asked.push(op);
          return op === "status.get" ? [{ device_name: "desk" }] : (answers.shift() ?? answers);
        },
      } as unknown as Parameters<typeof settled>[1];
      const sent = { id: "m", duplicate: false, deliveries: [], relayed: o.relayed ?? true };
      const failed = await settled(ctx, client, sent, "dev", 250).then(
        () => null,
        (e: Error) => e.message,
      );
      return { failed, err, asked: asked.length };
    };
    const waiting = { state: "waiting", connected: true };
    assert.deepEqual(await wait([waiting, { state: "taken" }]), {
      failed: null,
      err: "",
      asked: 2,
    });
    const refused = { state: "refused", reason: "unsupported_target" };
    assert.match(
      (await wait([waiting, refused])).failed ?? "",
      /on "desk", where dev is.*upgrade it there/,
    );
    const other = await wait([{ state: "refused", reason: "queue_full" }]);
    assert.match(other.failed ?? "", /the hub refused it \(queue_full\)/);
    const slow = await wait(Array(20).fill(waiting));
    assert.equal(slow.failed, null);
    assert.match(slow.err, /accepted here; the hub has not answered yet, see batolin log/);
    const forgot = await wait([{ state: "unknown" }]);
    assert.deepEqual([forgot.failed, forgot.asked], [null, 1]);
    assert.match(forgot.err, /accepted here; .* see batolin log/);
    const off = await wait([{ state: "waiting", connected: false }]);
    assert.equal(off.asked, 1, "nothing to wait for");
    assert.match(off.err, /cannot be reached now/);
    assert.equal((await wait([], { kind: "seat" })).asked, 0);
    assert.equal((await wait([], { relayed: false })).asked, 0);
  });

  // Fails if batolin reply sends as the person where send would not (a script, or a session batolin
  // cannot place), a person cannot answer by it, or a session's own reply is held to it.
  it("batolin reply: the same check; a seat's as before", async (t) => {
    const { w, dev } = await rig(t);
    const env = { BATOLIN_HOME: w.sb.home, HOME: w.sb.home, PATH: "/usr/bin:/bin" };
    const orch = await w.seat("orch");
    const asked = ok(await dev.request("msg.publish", { subject: "seat.orch", body: "?" }));
    const id = asked["id"] as string;
    const queued = () => w.store.messaging.queueOf("default", "dev", ["queued"]).length;
    const script = await cli(["reply", id.slice(-8)], env);
    assert.equal(script.code, EXIT.usage);
    assert.match(script.err, /an agent must not send it/);
    assert.equal(queued(), 0, "nothing sent");
    for (const [argv, tty] of [
      [["reply", id.slice(-8)], true],
      [["reply", id.slice(-8), "--as-person"], false],
      // By a short id in send too, as a person is shown them.
      [["send", "dev", "--reply-to", id.slice(-8), "-"], true],
    ] as const) {
      const r = await cli([...argv], env, { tty });
      assert.equal(r.code, EXIT.ok, r.err);
      const m = w.store.getMessage(r.out.split("\n")[0] ?? "");
      assert.deepEqual([m?.from, m?.reply_to], [{ kind: "person", user: null }, id]);
      assert.equal(/msg recent person\.local/.test(r.err), tty);
    }
    const { credential } = w.store.identities.issueCredential("seat", "default", "orch");
    const seat = { ...env, BATOLIN_CREDENTIAL: credential };
    const own = await cli(["reply", id], seat);
    assert.equal(own.code, EXIT.ok, own.err);
    assert.equal(w.store.getMessage(own.out.split("\n")[0] ?? "")?.from.kind, "seat");
    assert.equal((await cli(["reply", id, "--as-person"], seat)).code, EXIT.usage);
    assert.ok(orch);
  });
});
