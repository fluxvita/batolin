import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { GUIDE } from "../src/cli/commands/guide.ts";
import { forYouLine } from "../src/cli/for-you.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { ALL_HOUR_MAX, SEAT_HOUR_MAX } from "../src/local/store/for-person.ts";
import type { StoredMessage } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { ulid } from "../src/ulid.ts";
import { assertNotRoot, type RawConn } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// A session writing to its own user of itself (decision 0055): person.me, how often, and what the
// command line says of it.

const TAKES: Capabilities = { push: [], take: ["turn", "passive"], confirms: false };
const message = (f: Record<string, unknown>) =>
  String((f["error"] as { message?: unknown } | undefined)?.message);

async function rig(t: TestContext) {
  const w = await world(t);
  const op = await w.open();
  const dev = await w.seat("dev", TAKES);
  const say = (conn: RawConn, more: Record<string, unknown> = {}) =>
    conn.request("msg.publish", { subject: "person.me", body: "the build is green", ...more });
  /** The user's message to `seat`, by its id. */
  const asks = async (seat: string) =>
    ok(await op.request("msg.publish", { subject: `seat.${seat}`, body: "how is it?" }))[
      "id"
    ] as string;
  const cli = async (argv: string[], o: { credential?: string; tty?: boolean } = {}) => {
    const got = { out: "", err: "" };
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    if (o.tty !== false) for (const s of [stdout, stderr]) Object.assign(s, { isTTY: true });
    stdout.on("data", (d: Buffer) => {
      got.out += d.toString();
    });
    stderr.on("data", (d: Buffer) => {
      got.err += d.toString();
    });
    const env = {
      ...{ BATOLIN_HOME: w.sb.home, HOME: w.sb.home, PATH: "/usr/bin:/bin" },
      ...(o.credential === undefined ? {} : { BATOLIN_CREDENTIAL: o.credential }),
    };
    const io = { env, stdin: Readable.from(["the build is green\n"]), stdout, stderr };
    const exit = await main(argv, { ...io, inHostSession: async () => false }, COMMANDS);
    await new Promise((r) => setImmediate(r));
    return { code: exit, ...got };
  };
  const forYou = async () => ok(await op.request("local.status", {}))["for_you"];
  return { w, op, dev, say, asks, cli, forYou };
}

describe("person.me", () => {
  // Fails if it does not reach the seat's own user, or the word itself is anywhere: in what is kept,
  // in the run log, or in what is said back.
  it("the seat's own user, and the word itself nowhere", async (t) => {
    const r = await rig(t);
    const id = ok(await r.say(r.dev, { mark: "done" }))["id"] as string;
    const m = r.w.store.getMessage(id);
    assert.deepEqual([m?.subject, m?.mark], ["person.local", "done"]);
    r.w.store.cloudLines.claim("net-1", "D1");
    r.w.store.cloudLines.setSelfUser("lan:julian");
    const log = r.w.store.queryEvents({ line: "default", limit: 100 });
    assert.ok(log.some(({ event }) => event.message_id === id));
    assert.ok(!JSON.stringify([m, log]).includes("person.me"));
  });

  // Fails if a seat called me is written to, or the user is, when either could be meant.
  it("a seat of theirs called me: refused, both forms said", async (t) => {
    const r = await rig(t);
    await r.w.seat("me", TAKES);
    const no = await r.say(r.dev);
    assert.equal(code(no), "bad_request");
    assert.match(message(no), /nothing was sent.* seat\.me; for your user, to person\.local/);
    assert.deepEqual(await r.forYou(), { unread: 0, questions: 0 });
    ok(await r.say(r.dev, { subject: "seat.me" }));
    ok(await r.say(r.dev, { subject: "person.local" }));
    assert.deepEqual(await r.forYou(), { unread: 1, questions: 0 });
  });

  // Fails if anybody but a seat writes to it: it is nobody's then.
  it("a seat's only", async (t) => {
    const r = await rig(t);
    assert.equal(code(await r.say(r.op)), "bad_request");
    assert.deepEqual(await r.forYou(), { unread: 0, questions: 0 });
  });

  // Fails if a line's rules may name it, where it would allow or forbid nothing.
  it("not in rules", () => {
    const problems = (publish: object) =>
      JSON.stringify(
        validateRules(
          JSON.stringify({ version: 4, seats: [{ match: ["dev"], publish }] }),
          "default",
          "rules.json",
        ).problems,
      );
    for (const list of ["allow", "deny"]) {
      assert.match(problems({ [list]: ["person.me"] }), /"error".*person\.me is no address/);
    }
    assert.equal(problems({ allow: ["person.*", "person.local"] }), "[]");
  });
});

describe("how often (4.10)", () => {
  // Fails if a seat writes to its user more often than it may; what is refused is kept, or not on
  // record; or it is not said when the next can go.
  it("a seat: 20 an hour, then refused with when", async (t) => {
    const r = await rig(t);
    const from = Date.now();
    for (let i = 0; i < SEAT_HOUR_MAX; i++) ok(await r.say(r.dev));
    const no = await r.say(r.dev);
    assert.equal(code(no), "limit_reached");
    // As a clock here shows it: an hour after the first.
    const says = /The next can go at (\d\d:\d\d)( tomorrow)?: put/.exec(message(no));
    const hours = [from, Date.now()].map((ms) => new Date(ms + 3600_000));
    assert.ok(
      hours.some((d) => d.toTimeString().startsWith(says?.[1] ?? "none")),
      message(no),
    );
    assert.equal(
      says?.[2] !== undefined,
      hours.every((d) => d.toDateString() !== new Date().toDateString()),
    );
    assert.deepEqual(await r.forYou(), { unread: SEAT_HOUR_MAX, questions: 0 });
    const [last] = r.w.store.queryEvents({ line: "default", limit: 1 });
    assert.deepEqual([last?.event.type, last?.event.subject], ["rejected", "person.local"]);
    // To a seat it may write all the same.
    ok(await r.say(r.dev, { subject: "seat.dev" }));
  });

  // Fails if another name is another allowance without end: a session joined anew, or many seats.
  it("all the seats here: 60 an hour", async (t) => {
    const r = await rig(t);
    for (const name of ["a", "b", "c"]) {
      const seat = await r.w.seat(name, TAKES);
      for (let i = 0; i < ALL_HOUR_MAX / 3; i++) ok(await r.say(seat));
    }
    const no = await r.say(r.dev);
    assert.equal(code(no), "limit_reached");
    assert.match(
      message(no),
      /not sent: the seats on this computer write to their user 60 times an hour at most, all together\. The next/,
    );
  });

  // Fails if a seat cannot answer its user for having written much; answers more than once for one
  // message; or passes another's message, or one between seats, for its user's to it.
  it("its first answer to each message of its user's is free, and only that", async (t) => {
    const r = await rig(t);
    const other = await r.w.seat("other", TAKES);
    const early = await r.asks("dev");
    ok(await r.say(r.dev, { reply_to: early }));
    for (let i = 0; i < SEAT_HOUR_MAX; i++) ok(await r.say(r.dev));
    assert.equal(code(await r.say(r.dev, { reply_to: early })), "limit_reached", "answered before");
    const [late, two, theirs] = [await r.asks("dev"), await r.asks("dev"), await r.asks("other")];
    const both = await Promise.all([1, 2].map(() => r.say(r.dev, { reply_to: late })));
    assert.deepEqual(both.map((f) => code(f)).sort(), [undefined, "limit_reached"].sort());
    ok(await r.say(r.dev, { reply_to: two }));
    const seats = ok(await other.request("msg.publish", { subject: "seat.dev", body: "x" }))["id"];
    assert.equal(code(await r.say(r.dev, { reply_to: seats })), "limit_reached");
    // One it was never given is not found at all; nor would it be free.
    assert.equal(code(await r.say(r.dev, { reply_to: theirs })), "not_found");
    const [mine, asked] = [late, theirs].map((id) => r.w.store.getMessage(id) as StoredMessage);
    const from = { kind: "seat" as const, name: "dev", instance: "1.1" };
    const answer = { ...(mine as StoredMessage), from, subject: "person.local", reply_to: theirs };
    assert.equal(
      r.w.store.forPerson.charge(answer, asked as StoredMessage, Date.now())?.whose,
      "seat",
    );
  });

  // Fails if what other computers' seats wrote counts for the seats here.
  it("what came by the hub does not count", async (t) => {
    const r = await rig(t);
    for (let i = 0; i < ALL_HOUR_MAX; i++) {
      r.w.store.accept({
        ...{ id: ulid(Date.now() + i), line: "default", ts: new Date().toISOString() },
        ...{ subject: "person.local", from: { kind: "seat", name: "dev", instance: "1.1" } },
        ...{ origin: "session", deliver: "turn", reply_to: null, refs: [], body: "x", sig: null },
      } as StoredMessage);
    }
    ok(await r.say(r.dev));
  });

  // Fails if an hour later there is still no room.
  it("room again after the hour", async (t) => {
    const r = await rig(t);
    for (let i = 0; i < SEAT_HOUR_MAX; i++) ok(await r.say(r.dev));
    const m = r.w.store.getMessage(ok(await r.say(r.dev, { subject: "seat.dev" }))["id"] as string);
    const mine = { ...(m as StoredMessage), subject: "person.local" };
    const at = (ms: number) => r.w.store.forPerson.charge(mine, null, Date.now() + ms)?.whose;
    assert.deepEqual([at(0), at(3590_000), at(3601_000)], ["seat", "seat", undefined]);
  });
});

describe("the command line", () => {
  // Fails if send me in a session does not go to its user; or, for a person, not to the seat.
  it("send me: a session's user; a person's seat called me", async (t) => {
    const r = await rig(t);
    const { credential } = r.w.store.identities.issueCredential("seat", "default", "dev");
    const sent = await r.cli(["send", "me", "--mark", "question", "-"], { credential });
    assert.equal(sent.code, 0, sent.err);
    assert.deepEqual(await r.forYou(), { unread: 1, questions: 1 });
    const person = await r.cli(["send", "me", "-"]);
    assert.match(person.err, /unknown_name.*no seat me/);
  });

  // Fails if status does not say it first to the person; says who wrote or what; or says it to a
  // session.
  it("status: how many, to the person only", async (t) => {
    const r = await rig(t);
    ok(await r.say(r.dev, { mark: "question", body: "drop the table?" }));
    ok(await r.say(r.dev));
    const mine = await r.cli(["status"]);
    const first = "2 messages from your sessions not read, 1 waits for your answer: batolin ui";
    assert.equal(
      mine.out.split("\n").find((l) => l.includes("from your sessions")),
      first,
    );
    assert.ok(mine.out.indexOf(first) < mine.out.indexOf("SEAT"));
    assert.ok(!mine.out.includes("drop the table"));
    const { credential } = r.w.store.identities.issueCredential("seat", "default", "dev");
    assert.ok(!(await r.cli(["status"], { credential })).out.includes("from your sessions"));
    const line = (unread: number, questions: number) => forYouLine({ unread, questions }, "en");
    assert.equal(line(1, 0), "1 message from your sessions not read: batolin ui");
    assert.equal(line(0, 2), "2 messages from your sessions wait for your answer: batolin ui");
    assert.equal(line(0, 1), "1 message from your sessions waits for your answer: batolin ui");
    for (const none of [undefined, null, {}, { unread: 0, questions: 0 }, { unread: "9" }]) {
      assert.equal(forYouLine(none, "en"), null);
    }
  });

  // Fails if what a person has read at a terminal is still said to be unread; or is noted so for a
  // script, or for a session that looked.
  it("read at a terminal: noted", async (t) => {
    const r = await rig(t);
    const id = ok(await r.say(r.dev, { mark: "question" }))["id"] as string;
    const { credential } = r.w.store.identities.issueCredential("seat", "default", "dev");
    await r.cli(["msg", "recent", "person.local"], { tty: false });
    await r.cli(["msg", "recent", "person.local", "--json"]);
    await r.cli(["msg", "get", id], { credential });
    assert.deepEqual(await r.forYou(), { unread: 1, questions: 1 });
    await r.cli(["msg", "get", id.slice(-8)]);
    assert.deepEqual(await r.forYou(), { unread: 0, questions: 1 });
    ok(await r.say(r.dev));
    await r.cli(["msg", "recent", "person.local"]);
    assert.deepEqual(await r.forYou(), { unread: 0, questions: 1 });
  });

  // Fails if the guide does not say how and when, with the shell kept off the text.
  it("the guide", () => {
    const [, section = ""] = GUIDE.split("\nWrite to your user\n");
    assert.match(section, /\n {2}batolin send me --mark question - <<'E'\n/);
    assert.match(section, /without being asked to, before your turn ends/);
    assert.match(section, /no progress and no thanks/);
  });
});
