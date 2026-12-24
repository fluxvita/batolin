import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { AdapterDeclarations } from "../src/local/adapter-declarations.ts";
import type { Conn, RequestContext } from "../src/local/connections.ts";
import { Delivery, MAX_PENDING_BATCHES } from "../src/local/delivery.ts";
import { States } from "../src/local/states.ts";
import { ENTERED_MAX, markersIn } from "../src/markers.ts";
import { AT_ONCE, assertNotRoot, testDeclaration, until } from "./helpers.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

// Which messages entered a session, from the text the host gives its hook (4.14 "结束" `entered`,
// #613): Claude Code says "turn start" also for what goes into the middle of a turn.

describe("the markers in a text", () => {
  const block = (m: string, text: string) => `From a\n<<< ${m}\n${text}\n>>> ${m}\n`;

  // Fails if one is left out, or named twice for its refs and author sections.
  it("each message's, once, in a text with more around", () => {
    const text = `A session sent a message: [batolin] 2 messages\n\n${block("0000000a", "x")}<<< refs 0000000a\nr\n>>> 0000000a\n\n${block("0000000b", "y")}\nas from a teammate`;
    assert.deepEqual(markersIn(text), ["0000000a", "0000000b"]);
    assert.deepEqual(markersIn("just a prompt"), []);
    assert.deepEqual(markersIn(block("0000000a", "x").replaceAll("\n", "\r\n")), ["0000000a"]);
  });

  // Fails if a message's own text names markers, filling the report so that others' are left out;
  // or if a line someone typed hides the messages after it, or half a message counts.
  it("not those a message's text pretends to, nor half ones", () => {
    const fake = Array.from({ length: ENTERED_MAX + 5 }, (_, i) =>
      block((0x10000000 + i).toString(16), "z"),
    ).join("");
    assert.deepEqual(markersIn(block("0000000a", fake) + block("0000000b", "y")), [
      "0000000a",
      "0000000b",
    ]);
    assert.deepEqual(markersIn(`<<< 12345678\n${block("0000000b", "y")}`), ["0000000b"]);
    assert.deepEqual(markersIn(">>> 0000000a\n<<< 0000000a\n"), []);
    assert.equal(markersIn(fake).length, ENTERED_MAX);
  });
});

/** A Claude Code session on `dev`, its States and Delivery wired as the local process does it. */
async function rig(t: TestContext, fullMs?: number) {
  const w = await world(t);
  const instance = w.store.identities.newInstance(
    "default",
    "dev",
    "operator",
    { push: ["now", "turn"], take: ["passive"], confirms: false },
    { host: "claude-code", sessionId: "s1", hostPid: null, hostStart: null },
  );
  const orch = await w.seat("orch");
  const declarations = new AdapterDeclarations();
  declarations.record(testDeclaration("claude-code"));
  const states = new States({ store: w.store, declarations });
  const messages = w.local.messages;
  assert.ok(messages);
  const pushed: { ids: string[]; markers: string[] }[] = [];
  /** What happens while a push is being written. */
  const writing = { now: () => {} };
  const d = new Delivery({
    store: w.store,
    messages,
    gather: AT_ONCE,
    ...(fullMs === undefined ? {} : { fullMs }),
    port: {
      push: async (_line, _seat, batch) => {
        pushed.push({ ids: batch.ids, markers: markersIn(batch.text) });
        writing.now();
        return true;
      },
    },
    stateOf: (line, seat) => states.view(line, seat)?.state ?? null,
    saysEntered: (line, seat) => states.saysEntered(line, seat),
    noTurnOpen: (line, seat) => states.noTurnOpen(line, seat),
  });
  states.onChange((v) => d.stateChanged(v.line, v.seat, v.state));
  states.onReport((line, seat) => d.reported(line, seat));
  states.onEntered = (e) => d.enteredSession(e);
  messages.onQueued = (line, seats) => d.queued(line, seats);
  t.after(() => {
    d.stop();
    states.stop();
  });
  const report = states.handlers()[0]?.[1] as (ctx: RequestContext) => unknown;
  const adapter: Caller = { kind: "adapter", host: "claude-code" };
  const own: Caller = { kind: "seat", line: "default", name: "dev", instance: instance.instance };
  let seq = Date.now();
  const say = (caller: Caller, frame: Record<string, unknown>) => {
    // Each at a time of its own: of two in one millisecond, which came later is not known.
    while (Date.now() <= seq);
    seq = Date.now();
    return report({
      conn: {} as Conn,
      caller,
      request: { id: "r", op: "seat.report", frame: { seq, ...frame } },
    });
  };
  const list = (status: string) =>
    say(adapter, {
      ...{ line: "default", seat: "dev", instance: instance.instance },
      observed: { host_status: status },
    });
  /** The hook at a prompt: what is in it, or `null` for a hook that does not say. */
  const prompt = (entered: string[] | null) =>
    say(own, { observed: { turn: "start" }, ...(entered === null ? {} : { entered }) });
  const stop = (tasks = 0) => {
    say(own, { observed: { turn: "end", background_tasks: tasks } });
    list("idle");
  };
  const send = async (deliver = "now") => {
    const r = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x", deliver }));
    return r["id"] as string;
  };
  /** Sent, pushed and noted as handed over: its id and marker. */
  const out = async () => {
    const id = await send();
    await until(() => w.store.messaging.delivery(id, "dev")?.stage === "handed");
    const at = pushed.findIndex((p) => p.ids.includes(id));
    return { id, marker: pushed[at]?.markers[pushed[at]?.ids.indexOf(id) ?? 0] as string };
  };
  const row = (id: string) => w.store.messaging.delivery(id, "dev");
  const entered = (id: string) => row(id)?.turnSeen === true;
  const state = () => states.view("default", "dev")?.state;
  list("idle");
  return { w, d, own, states, pushed, writing, prompt, stop, list, send, out, row, entered, state };
}

describe("what entered, as the hook says it", () => {
  // Fails if a message pushed a moment before others go into the same turn counts as in with them
  // (#613), or the ones that did go in do not.
  it("in the middle of a turn: only what is in the text", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    const a = await r.out();
    const b = await r.out();
    r.prompt([a.marker]);
    assert.deepEqual([r.entered(a.id), r.entered(b.id)], [true, false]);
    assert.equal(r.state(), "working");
    // Nor is it guessed when this turn ends, or the next begins as the list has it.
    r.stop();
    r.list("busy");
    assert.equal(r.entered(b.id), false);
    r.prompt([b.marker]);
    assert.equal(r.entered(b.id), true);
  });

  // Fails if the hook's take, sent right after its report, counts all that was handed as in.
  it("the take that follows does not count the rest as in", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    const a = await r.out();
    r.prompt([]);
    const take = r.d.handlers().find(([op]) => op === "inbox.take")?.[1];
    await take?.({
      conn: {} as Conn,
      caller: r.own,
      request: { id: "t", op: "inbox.take", frame: { at: "turn_start" } },
    } as RequestContext);
    assert.equal(r.entered(a.id), false);
  });

  // Fails if a hook that is faster than the push's own end is not heard.
  it("said while the push is still being written: it counts", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    r.stop();
    r.writing.now = () => {
      r.writing.now = () => {};
      r.prompt(r.pushed.at(-1)?.markers ?? []);
    };
    const a = await r.out();
    assert.equal(r.entered(a.id), true);
  });

  // Fails if one that never went in keeps its place in the host's queue for good, is given up too
  // soon, or turns that only took more into a running one count.
  it("two turns begun without it: unconfirmed", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    const a = await r.out();
    for (let i = 0; i < 3; i++) r.prompt([]);
    r.stop();
    r.prompt([]);
    assert.equal(r.row(a.id)?.stage, "handed");
    r.stop();
    r.prompt([]);
    assert.equal(r.row(a.id)?.stage, "unconfirmed");
    const e = r.w.store.events().filter((x) => x.type === "unconfirmed");
    assert.deepEqual(
      e.map((x) => [x.message_id, x.reason]),
      [[a.id, "not_seen"]],
    );
    r.stop();
    r.prompt([]);
    // Said to be in after all, however late: finished. One unconfirmed for another reason stays.
    const b = await r.out();
    r.w.store.messaging.markUnconfirmed({ only: [{ messageId: b.id, seat: "dev" }] });
    r.prompt([a.marker, b.marker]);
    assert.deepEqual([r.row(a.id)?.stage, r.entered(a.id)], ["handed", true]);
    assert.equal(r.row(b.id)?.stage, "unconfirmed");
    assert.equal(r.w.store.messaging.counts("default", "dev").unconfirmed, 1);
  });

  // Fails if messages a host takes in one at a time, a turn each, are given up while they wait.
  it("a turn that took in one pushed before it: it is behind that, and waits", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    const all = [];
    for (let i = 0; i < 4; i++) all.push(await r.out());
    for (const one of all) {
      r.stop();
      r.prompt([one.marker]);
      assert.ok(all.every((x) => r.row(x.id)?.stage === "handed"));
    }
    assert.deepEqual(
      all.map((x) => r.entered(x.id)),
      [true, true, true, true],
    );
  });

  // Fails if a turn someone cut short (no end is told) makes the next one count as its middle.
  it("no end told, but seen idle since: the next is a new turn", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    const a = await r.out();
    for (let i = 0; i < 2; i++) {
      r.list("busy");
      r.list("idle");
      r.list("busy"); // the list may have the new turn before the hook
      r.prompt([]);
    }
    assert.equal(r.row(a.id)?.stage, "unconfirmed");
  });

  // Fails if a hook that does not say (an older one), also after one that did, no longer finishes
  // what it did before.
  it("a hook that does not say: the start of a turn finishes what was handed", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    const a = await r.out();
    r.prompt(null);
    assert.equal(r.entered(a.id), true);
    r.stop();
    const b = await r.out();
    r.list("busy");
    assert.equal(r.entered(b.id), true, "by the state, too");
  });

  // Fails if a session that shows busy is taken for one that took in what it was pushed while idle.
  it("busy after a push while idle: not a guess either", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    r.stop();
    const a = await r.out();
    r.list("busy");
    assert.equal(r.entered(a.id), false);
    r.prompt([a.marker]);
    assert.equal(r.entered(a.id), true);
  });

  // Fails if, once the hook is gone (a whole turn without it), nothing finishes any more.
  it("the hook is gone: guessed from the turns again", async (t) => {
    const r = await rig(t);
    r.prompt([]);
    r.list("busy");
    r.stop();
    r.list("busy"); // a whole turn the hook says nothing of
    r.list("idle");
    const a = await r.out();
    r.list("busy");
    assert.equal(r.entered(a.id), true);
  });

  // Fails if a session that lost all it may be given gets nothing more for good: no push, so no
  // turn that would tell; or if those are given up while a turn is open.
  for (const tasks of [0, 1]) {
    it(`as many as may wait, none seen, ${tasks} background tasks: given up, and the next goes`, async (t) => {
      const r = await rig(t, 100);
      r.prompt([]);
      const all: Awaited<ReturnType<typeof r.out>>[] = [];
      for (let i = 0; i < MAX_PENDING_BATCHES; i++) all.push(await r.out());
      const next = await r.send();
      await sleep(300);
      assert.ok(
        all.every((x) => r.row(x.id)?.stage === "handed"),
        "the turn is open",
      );
      assert.equal(r.row(next)?.stage, "queued");
      r.stop(tasks);
      assert.equal(r.state(), tasks === 0 ? "idle" : "running");
      assert.equal(r.row(next)?.stage, "queued", "not at once");
      await until(() => r.row(next)?.stage === "handed");
      assert.ok(all.every((x) => r.row(x.id)?.stage === "unconfirmed"));
      r.prompt([all[0]?.marker as string]);
      assert.equal(r.entered(all[0]?.id as string), true, "said to be in after all");
    });
  }

  // Fails if running counts as no turn open also when the hook has not told the turn's end: whether
  // one goes on is not known then.
  it("as many as may wait, and no end of the turn told: not given up", async (t) => {
    const r = await rig(t, 100);
    r.prompt([]);
    r.stop(); // the end told is that of the turn before
    r.prompt([]);
    r.list("busy");
    const all: Awaited<ReturnType<typeof r.out>>[] = [];
    for (let i = 0; i < MAX_PENDING_BATCHES; i++) all.push(await r.out());
    await r.send();
    r.list("idle");
    assert.equal(r.state(), "running");
    await sleep(300);
    assert.ok(all.every((x) => r.row(x.id)?.stage === "handed"));
  });

  // Fails if a turn begun in the meantime does not start the wait anew.
  it("as many as may wait, and a turn begins: not given up", async (t) => {
    const r = await rig(t, 1000);
    r.prompt([]);
    const all: Awaited<ReturnType<typeof r.out>>[] = [];
    for (let i = 0; i < MAX_PENDING_BATCHES; i++) all.push(await r.out());
    await r.send();
    r.stop();
    r.prompt([]);
    await sleep(1200);
    assert.ok(all.every((x) => r.row(x.id)?.stage === "handed"));
  });

  // Fails if a report of another shape is taken.
  it("a report that is not a list of markers: refused", async (t) => {
    const r = await rig(t);
    for (const bad of ["0000000a", [1], Array(ENTERED_MAX + 1).fill("0000000a")]) {
      assert.throws(() => r.prompt(bad as string[]), /entered must be/);
    }
  });
});
