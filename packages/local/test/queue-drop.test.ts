import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_RULES, type Rules } from "@fluxvita/batolin-protocol/rules.ts";
import { EXIT } from "../src/cli/command.ts";
import { type Entry, queuePage } from "../src/cli/commands/queue.ts";
import { goingText, result, whyKept } from "../src/cli/commands/queue-drop.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import type { From } from "../src/cli/text.ts";
import { queueWords } from "../src/cli/words/queue.ts";
import { CountedUsage } from "../src/local/usage.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { assertNotRoot } from "./helpers.ts";
import { code, GH, ok, world } from "./world.ts";

assertNotRoot();
// The samples have times of day.
process.env["TZ"] = "UTC";

// `batolin queue drop` and queue.drop (4.13, 4.14; #951): a person takes out what waits for a seat and has
// not gone to its session.

const LIMITS_ONE: Rules = { ...DEFAULT_RULES, limits: { sender_seat_hour: 1 } };
const TAKES: Capabilities = { push: [], take: ["now", "turn", "passive"], confirms: false };

async function setup(t: TestContext) {
  const w = await world(t, { version: 1, sources: GH });
  const dev = await w.seat("dev", TAKES);
  const orch = await w.seat("orch", TAKES);
  const op = await w.open();
  const send = async (body: string, more: object = {}) =>
    ok(await orch.request("msg.publish", { subject: "seat.dev", body, ...more }))["id"] as string;
  const drop = async (ids: string[], seat = "dev") =>
    ok(await op.request("queue.drop", { seat, message_ids: ids })) as {
      dropped: { id: string; sender: string | null; told: boolean }[];
      kept: { id: string; stage: string }[];
    };
  /** What batolin told orch, each notice's text. */
  const told = () =>
    w.store.messaging
      .queueOf("default", "orch", ["queued"])
      .map((d) => w.store.getMessage(d.messageId)?.body ?? "");
  const stage = (id: string) => w.store.messaging.delivery(id, "dev")?.stage;
  const reserved = (w.local.delivery as unknown as { reserved: Set<string> }).reserved;
  return { w, dev, orch, op, send, drop, told, stage, reserved };
}

describe("what is to be taken out, of a queue too large to be given whole (#1152)", () => {
  // Fails if a message of which nothing was given looks as if there were nothing in it.
  it("a body left out is said to be", () => {
    const entry = (body: string, cut?: true): Entry => ({
      message: {
        id: "01HZZZZZZZZZZZZZZZZZ000001",
        ts: "2026-12-29T00:00:00.000Z",
        subject: "x",
        body,
      },
      ...{ stage: "queued", mode: "turn", ...(cut ? { cut } : {}) },
    });
    const text = (e: Entry) => goingText([e], "dev", Date.parse(e.message.ts), "en").split("\n")[1];
    assert.match(text(entry("", true)) ?? "", /"…"$/);
    assert.match(text(entry("have a look", true)) ?? "", /"have a look"$/);
    assert.match(text(entry("")) ?? "", /""$/);
  });
});

describe("queue.drop (4.14)", () => {
  // Fails if the message stays, or goes from the record; if the session gets it later; if its sender is
  // not told, or in other words; or if the log says it waited too long.
  it("one that waits: gone from the queue, the sender told, the message kept", async (t) => {
    const s = await setup(t);
    const [a, b] = [await s.send("first"), await s.send("second")];
    assert.deepEqual(await s.drop([a]), {
      dropped: [{ id: a, sender: "orch", told: true }],
      kept: [],
    });
    assert.deepEqual(s.told(), [
      `message ${a} was not delivered to seat dev: your user took it out of its queue\n`,
    ]);
    assert.equal(s.w.store.getMessage(a)?.body, "first");
    const its = s.w.store.events().filter((e) => e.type === "expired");
    assert.deepEqual(
      its.map((e) => [e.message_id, e.seat, e.reason]),
      [[a, "dev", "dropped"]],
    );
    const got = ok(await s.dev.request("inbox.take", { at: "turn_start" })) as {
      batches: { ids: string[] }[];
    };
    assert.deepEqual(
      got.batches.flatMap((x) => x.ids),
      [b],
    );
  });

  // Fails if one that is in the session, may be, or is on its way there this moment is said to be
  // taken out, or is changed; or if it keeps the others of the request from going.
  it("one the session has, or is being given: stays, and is said to", async (t) => {
    const s = await setup(t);
    const ids = [];
    for (const body of ["handed", "unconfirmed", "failed", "leaving", "waits"])
      ids.push(await s.send(body));
    const [handed, unconfirmed, failed, leaving, waits] = ids as [
      string,
      string,
      string,
      string,
      string,
    ];
    for (const [id, stage] of [
      [handed, "handed"],
      [unconfirmed, "unconfirmed"],
      [failed, "failed"],
    ] as const)
      s.w.store.messaging.setStage(id, "dev", stage);
    s.reserved.add(`${leaving}\u0000dev`);
    const none = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const r = await s.drop([...ids, none]);
    s.reserved.clear();
    assert.deepEqual(
      r.dropped.map((d) => d.id),
      [failed, waits],
    );
    assert.deepEqual(r.kept, [
      { id: handed, stage: "handed" },
      { id: unconfirmed, stage: "unconfirmed" },
      { id: leaving, stage: "handed" },
      { id: none, stage: "gone" },
    ]);
    assert.deepEqual([handed, unconfirmed, leaving, failed, waits].map(s.stage), [
      "handed",
      "unconfirmed",
      "queued",
      undefined,
      undefined,
    ]);
    assert.deepEqual((await s.drop([waits])).kept, [{ id: waits, stage: "gone" }], "not twice");
  });

  // Fails if one sent with notify is told of twice, or as something else; if who waits for the
  // answer goes on waiting; or if a person's own message is said to have told a seat.
  it("who waits for it: told once, and waits no more", async (t) => {
    const s = await setup(t);
    const id = await s.send("build", { notify: true });
    const waiting = s.orch.request("seat.wait", {
      seat: "dev",
      until: ["idle"],
      after: id,
      timeout_ms: 5000,
    });
    await s.drop([id]);
    assert.equal(code(await waiting), "delivery_failed");
    assert.equal(s.told().filter((x) => x.includes(id)).length, 1, JSON.stringify(s.told()));
    assert.match(s.told().join(""), /your user took it out of its queue/);
    const mine = ok(await s.op.request("msg.publish", { subject: "seat.dev", body: "x" }))["id"];
    assert.deepEqual((await s.drop([mine as string])).dropped, [
      { id: mine, sender: null, told: false },
    ]);
  });

  // Fails if a session, the seat's own too, can take anything out; or ids of no message's form pass.
  it("for a person only", async (t) => {
    const s = await setup(t);
    const id = await s.send("x");
    const asks = { seat: "dev", message_ids: [id] };
    const none = await s.w.open({ session_hint: { host: "claude-code", session_id: "u1" } });
    for (const who of [s.dev, s.orch, none])
      assert.equal(code(await who.request("queue.drop", asks)), "not_allowed");
    assert.equal(s.stage(id), "queued");
    for (const message_ids of [[], [id.slice(-6)], id, Array(201).fill(id)])
      assert.equal(
        code(await s.op.request("queue.drop", { seat: "dev", message_ids })),
        "bad_request",
      );
  });

  // Fails if a message that waits for the seat of the same name on another line can be taken out
  // from this one.
  it("another line's: not in this queue, and left as it is", async (t) => {
    const s = await setup(t);
    const none = { host: null, sessionId: null, hostPid: null, hostStart: null };
    s.w.store.identities.newInstance("team", "dev", "operator", TAKES, none);
    const there = await s.w.open({ line: "team" });
    const id = ok(await there.request("msg.publish", { subject: "seat.dev", body: "x" }))[
      "id"
    ] as string;
    assert.equal(s.w.store.messaging.delivery(id, "dev")?.line, "team");
    assert.deepEqual(await s.drop([id]), { dropped: [], kept: [{ id, stage: "gone" }] });
    assert.equal(s.stage(id), "queued");
  });

  // Fails if the figures count what a person took out as expired, or not at all.
  it("log.stats: apart from what expired", async (t) => {
    const s = await setup(t);
    await s.drop([await s.send("a"), await s.send("b")]);
    const from = new Date(Date.now() - 3_600_000).toISOString();
    const r = ok(await s.op.request("log.stats", { from }));
    assert.deepEqual(r["not_delivered"], {
      ...{ rejected: 0, expired: 0, dropped: 2, not_sent: 0, failed: 0 },
    });
  });
});

const at = (minutes: number) =>
  new Date(Date.UTC(2027, 0, 15, 12) - minutes * 60_000).toISOString();
const entry = (n: number, stage: Entry["stage"], more: object): Entry => ({
  message: {
    id: `01KH0000000000000000000A${n}0`,
    ts: at(n * 7),
    subject: "seat.fe",
    from: { kind: "seat", name: "review", instance: "2.1" } as From,
    ...more,
  },
  stage,
  mode: stage === "hold" ? "hold" : "turn",
});
const held = (n: number, limited_by: string, max: number, minutes: number, more = {}): Entry => ({
  ...entry(n, "queued", { body: "x", ...more }),
  ...{ limited_by, max, resets_at: at(-minutes) },
});
/** One of each limit; two of one sender's; two of a limit of 0; and one not known here. */
const LIMITED: Entry[] = [
  held(1, "sender_seat_hour", 10, 32),
  held(2, "sender_seat_hour", 10, 32, { from: { kind: "seat", name: "review", instance: "2.2" } }),
  held(3, "sender_seat_hour", 10, 40, { from: { kind: "source", name: "ci" } }),
  held(4, "person_seat_hour", 30, 5, { from: { kind: "person", user: null } }),
  held(5, "seat_hour", 30, 12, { from: { kind: "seat", name: "ops" } }),
  held(6, "line_day", 1000, 20 * 60),
  held(7, "line_external_day", 200, 3 * 60),
  { ...held(8, "sender_seat_hour", 0, 0), resets_at: null },
  {
    ...held(9, "sender_seat_hour", 0, 0, { from: { kind: "seat", name: "ops" } }),
    resets_at: null,
  },
  held(10, "of_a_later_version", 1, 1),
  entry(11, "queued", { body: "not held" }),
];
const WAITING: Entry[] = [
  entry(1, "handed", { body: "look at the build again" }),
  entry(2, "unconfirmed", { body: "and the docs" }),
  entry(3, "failed", { body: "把登录页的字改大一点，现在太小了\n第二行" }),
  entry(4, "queued", { from: { kind: "person", user: null }, body: `long ${"word ".repeat(20)}` }),
  entry(5, "hold", {
    ...{ from: { kind: "source", name: "ci" }, subject: "build.done", body: "red" },
  }),
];

// Fails if what is seen of a queue, and of taking out of it, changes in one language unseen: read
// the samples in test/fixtures. After a change that is meant: BATOLIN_TEST_WRITE=1.
it("the screens, whole, in both languages", () => {
  for (const language of ["en", "zh"] as const) {
    const say = queueWords(language);
    const [handed, unconfirmed, ...rest] = WAITING.map((e) => e.message.id) as [string, string];
    const going = WAITING.slice(2);
    const text = [
      queuePage(WAITING, "fe", language).trimEnd(),
      queuePage([], "fe", language),
      queuePage(LIMITED, "fe", language, Date.parse(at(0))).trimEnd(),
      [
        whyKept({ id: handed, stage: "handed" }, "fe", say),
        whyKept({ id: unconfirmed, stage: "unconfirmed" }, "fe", say),
        whyKept({ id: "ABCD", stage: "gone" }, "fe", say),
        goingText(going, "fe", Date.parse(at(0)), language),
        say("sure"),
      ].join("\n"),
      result(
        (rest as string[]).map((id, i) => ({
          id,
          sender: [null, "review", "far"][i] ?? null,
          told: i === 1,
        })),
        say,
      ),
      say("nothing", { seat: "fe" }),
    ].join("\n\n");
    const file = new URL(`./fixtures/queue.${language}.txt`, import.meta.url);
    if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, `${text}\n`);
    assert.equal(`${text}\n`, readFileSync(file, "utf8"));
  }
});

// Fails if the time said is that of the first in the list though another of the same limit goes in
// sooner, or none is said because one of them has none.
it("several held by one limit: the time is that of the soonest", () => {
  const source = { from: { kind: "source", name: "gh" } };
  const soonest = (...its: Entry[]) =>
    / from (\S+)$/m.exec(queuePage(its, "fe", "en", Date.parse(at(0))))?.[1];
  const [later, sooner] = [held(1, "seat_hour", 30, 180, source), held(2, "seat_hour", 30, 12)];
  assert.equal(soonest(later, sooner), "12:12");
  assert.equal(soonest(sooner, later), "12:12");
  assert.equal(soonest({ ...later, resets_at: null }, sooner), "12:12");
});

/** The command as a person runs it at a terminal, `answer` typed to its question. */
async function atTerminal(
  argv: string[],
  home: string,
  o: {
    answer?: string;
    language?: string;
    session?: boolean;
    tty?: boolean;
    asked?: () => void;
  } = {},
) {
  const text = { out: "", err: "" };
  const stream = (to: "out" | "err") => {
    const s = Object.assign(new PassThrough(), { isTTY: o.tty ?? true });
    s.on("data", (d: Buffer) => {
      text[to] += d.toString();
    });
    return s;
  };
  // Read only once the question stands: what happens in between is `asked`.
  const typed = Readable.from(
    (async function* () {
      o.asked?.();
      yield Buffer.from(`${o.answer ?? ""}\n`);
    })(),
  );
  const status = await main(
    argv,
    {
      env: { BATOLIN_HOME: home, BATOLIN_LANG: o.language ?? "en", NO_COLOR: "1" },
      stdin: Object.assign(typed, { isTTY: o.tty ?? true }),
      stdout: stream("out"),
      stderr: stream("err"),
      inHostSession: async () => o.session === true,
    },
    COMMANDS,
  );
  await new Promise((resolve) => setImmediate(resolve));
  return { code: status, ...text };
}

describe("batolin queue, a limit used up (#999)", () => {
  // Fails if a message a limit holds back is shown as any other that waits, or one that no limit
  // holds is said to be; or if what is said is not of the seat and the sender it is about.
  it("said of the messages held back, and of those alone", async (t) => {
    const w = await world(
      t,
      { version: 1, sources: GH, limits: { sender_seat_hour: 1 } },
      (store) => ({
        usage: new CountedUsage({
          store,
          rules: { rules: () => ({ rules: LIMITS_ONE, refusal: "" }) },
        }),
      }),
    );
    await w.seat("dev", TAKES);
    const orch = await w.seat("orch", TAKES);
    const pal = await w.seat("pal", TAKES);
    const send = async (from: typeof orch, body: string) =>
      ok(await from.request("msg.publish", { subject: "seat.dev", body }))["id"] as string;
    const op = await w.open();
    const list = async () =>
      ok(await op.request("queue.list", { seat: "dev" })) as unknown as (Entry & {
        resets_at?: string;
      })[];
    const a = await send(orch, "a");
    assert.deepEqual(
      (await list()).map((e) => "limited_by" in e),
      [false],
    );
    w.store.usage.record("default", "dev", ["seat:orch"], false);
    const b = await send(pal, "b");
    const [ofOrch, ofPal] = await list();
    assert.equal(ofOrch?.message.id, a);
    assert.deepEqual([ofOrch?.limited_by, ofOrch?.max], ["sender_seat_hour", 1]);
    const left = Date.parse(ofOrch?.resets_at ?? "") - Date.now();
    assert.ok(left > 59 * 60_000 && left <= 60 * 60_000, String(left));
    assert.deepEqual([ofPal?.message.id, ofPal?.limited_by], [b, undefined]);
    const shown = await atTerminal(["queue", "dev"], w.sb.home);
    assert.match(
      shown.out,
      /^1 message waits because of a limit: seat orch has woken dev 1 times within the hour \(sender_seat_hour\); the next goes in from (?:\d{4}-\d\d-\d\d )?\d\d:\d\d$/m,
    );
  });
});

describe("batolin queue drop", () => {
  // Fails if it takes out without a yes, does not say which or from whom, takes a part of an id for
  // none, or says something else of how it went.
  it("asks, saying which; a no changes nothing", async (t) => {
    const s = await setup(t);
    const id = await s.send(`fix the login${"x".repeat(80)}\nmore`);
    const home = s.w.sb.home;
    const no = await atTerminal(["queue", "drop", "dev", id.slice(-6).toLowerCase()], home, {
      answer: "",
    });
    assert.deepEqual([no.code, no.out], [EXIT.ok, ""], no.err);
    assert.match(no.err, /^1 message is not to go to dev any more:\n/);
    assert.match(
      no.err,
      new RegExp(`\\n {2}${id} {2}[\\d.]+ s ago {2}seat orch \\S+ {2}"fix the loginx+…"\\n`),
    );
    assert.match(no.err, /Take them out\? \[y\/N\] .*nothing changed\n$/s);
    assert.equal(s.stage(id), "queued");
    const yes = await atTerminal(["queue", "drop", `default:dev`, id], home, { answer: "y" });
    assert.deepEqual(
      [yes.code, yes.out],
      [EXIT.ok, "taken out: 1\nthe senders are told\n"],
      yes.err,
    );
    assert.equal(s.stage(id), undefined);
  });

  // Fails if one that went to the session while the question stood is said to be taken out.
  it("one that goes to the session while it asks: said so, not taken out", async (t) => {
    const s = await setup(t);
    const [a, b] = [await s.send("a"), await s.send("b")];
    const r = await atTerminal(["queue", "drop", "dev", a, b], s.w.sb.home, {
      answer: "y",
      asked: () => s.w.store.messaging.setStage(a, "dev", "handed"),
    });
    assert.deepEqual([r.code, r.out], [EXIT.error, "taken out: 1\nthe senders are told\n"], r.err);
    assert.match(r.err, new RegExp(`${a} is in the session already: it cannot be taken out\n$`));
    assert.deepEqual([s.stage(a), s.stage(b)], ["handed", undefined]);
    const again = await atTerminal(["queue", "drop", "dev", a], s.w.sb.home);
    assert.deepEqual(
      [again.code, again.out, again.err],
      [EXIT.error, "", `${a} is in the session already: it cannot be taken out\n`],
    );
  });

  // Fails if what somebody else wrote can act on the terminal, right above the question.
  it("a message's text cannot move or clear what is on the screen", async (t) => {
    const s = await setup(t);
    await s.send("ok\u001b[2J\u001b[1A\rTake nothing\u0007\u202e out");
    const r = await atTerminal(["queue", "drop", "dev", "--all"], s.w.sb.home, { answer: "n" });
    assert.match(r.err, /"ok.*Take nothing.* out"\n/);
    const said = r.err.slice(0, r.err.indexOf("Take them out?"));
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is looked for
    assert.doesNotMatch(said, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/);
  });

  // Fails if part of what it says at a Chinese terminal is English.
  it("in Chinese, with the queue itself", async (t) => {
    const s = await setup(t);
    const id = await s.send("修一下登录");
    const zh = { language: "zh" };
    const home = s.w.sb.home;
    const list = await atTerminal(["queue", "dev"], home, zh);
    assert.match(list.out, /^line default\nID +阶段 +方式 +发件方 +主题 +时间\n/);
    assert.match(list.out, new RegExp(`\n${id} +\\S+ +\\S+ +席位 orch `));
    assert.match(list.out, /\n(?:queued|hold)：/);
    const r = await atTerminal(["queue", "drop", "dev", "--all"], home, { ...zh, answer: "y" });
    assert.deepEqual([r.code, r.out], [EXIT.ok, "去掉了 1 条\n已告诉发件方\n"], r.err);
    assert.match(
      r.err,
      /^这 1 条不再送给 dev：\n {2}\S+ {2}[\d.]+ 秒前 {2}席位 orch \S+ {2}"修一下登录"\n去掉吗？/,
    );
    const none = await atTerminal(["queue", "drop", "dev", "--all"], home, zh);
    assert.deepEqual([none.code, none.out], [EXIT.ok, "dev 的队列里没有能去掉的\n"]);
    const nobody = await atTerminal(["queue", "drop", "web", id], home, zh);
    assert.equal(nobody.code, EXIT.error);
    assert.match(nobody.err, /line default 上没有席位 "web"。有哪些，看 batolin status default/);
  });

  // Fails if a session gets through at the command, it goes ahead unasked where nobody can be
  // asked, or --json is anything but what was done.
  it("a session, no terminal, --json", async (t) => {
    const s = await setup(t);
    const id = await s.send("x");
    const home = s.w.sb.home;
    const session = await atTerminal(["queue", "drop", "dev", id, "--yes"], home, {
      session: true,
    });
    assert.deepEqual([session.code, session.out], [EXIT.error, ""]);
    assert.match(session.err, /not_allowed: a session takes nothing out of a queue/);
    const unasked = await atTerminal(["queue", "drop", "dev", id], home, { tty: false });
    assert.equal(unasked.code, EXIT.usage);
    assert.match(unasked.err, /needs --yes/);
    for (const args of [["dev"], ["dev", id, "--all"], []])
      assert.equal((await atTerminal(["queue", "drop", ...args], home)).code, EXIT.usage);
    assert.equal(s.stage(id), "queued");
    const json = await atTerminal(["queue", "drop", "dev", id, "--yes", "--json"], home);
    assert.deepEqual(JSON.parse(json.out), {
      dropped: [{ id, sender: "orch", told: true }],
      kept: [],
    });
  });
});
