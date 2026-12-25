import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { Cleanup } from "../src/local/cleanup.ts";
import { notice } from "../src/local/format.ts";
import type { Store } from "../src/local/store/store.ts";
import { assertNotRoot, sleep, until } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// A sender told not to send a message again yet, as it is tried once more (4.14 "停下时告诉发件方"),
// hears how it ended whatever way that is, once; and a seat unregistered with messages waiting.

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;

/** Stopped, its sender told; tried once more since (`again` 2) or owed that (1). */
const OWED = "stage = 'failed', attempts = 3, told = 1, again = 1";
const TRIED = "stage = 'handed', told = 1, again = 2, awaits_ack = 1";

async function setup(t: TestContext) {
  const w = await world(t);
  const dev = await w.seat("dev");
  const orch = await w.seat("orch");
  const op = await w.open();
  const send = async (sql = "", subject = "seat.dev") => {
    const r = ok(await orch.request("msg.publish", { subject, body: "x" }));
    const id = r["id"] as string;
    if (sql !== "")
      raw(w.store).prepare(`UPDATE deliveries SET ${sql} WHERE message_id = ?`).run(id);
    return id;
  };
  /** What orch was told, in order. */
  const told = () =>
    w.store.messaging
      .queueOf("default", "orch", ["queued"])
      .map((x) => w.store.getMessage(x.messageId)?.body ?? "");
  return { w, dev, orch, op, send, told };
}

const unknown = (id: string) =>
  new RegExp(`^it is not known whether message ${id}, .* reached seat dev; decide yourself`);
const refused = (id: string, why: string) =>
  new RegExp(
    why === "unregistered"
      ? `^message ${id} was not delivered: seat dev is no longer there \\(unregistered\\)`
      : `^message ${id} was refused for seat dev \\(${why}\\)`,
  );

describe("a sender told to wait hears how it ended", () => {
  // Fails if nothing is said once it is not known whether it arrived, it is said twice, or said to
  // a sender that was not told to wait.
  it("not known whether it arrived: once, and only to one told to wait", async (t) => {
    const s = await setup(t);
    const id = await s.send(TRIED);
    await s.send("stage = 'handed', awaits_ack = 1");
    s.w.store.messaging.markUnconfirmed({ line: "default", seat: "dev" });
    await until(() => s.told().length > 0);
    s.w.store.messaging.onUnconfirmed();
    await sleep(30);
    assert.equal(s.told().length, 1);
    assert.match(s.told()[0] ?? "", unknown(id));
    // Read by its recipient after all: twice was enough.
    s.w.store.messaging.setStage(id, "dev", "confirmed");
    s.w.local.delivery?.read("default", "dev", id);
    assert.equal(s.told().length, 1);
  });

  // Fails if an earlier process stopped before saying it, and the next one does not.
  it("said by the next local process when this one did not get to it", async (t) => {
    const s = await setup(t);
    const id = await s.send(TRIED.replace("handed", "unconfirmed"));
    s.w.local.delivery?.restarted();
    await until(() => s.told().length > 0);
    assert.match(s.told()[0] ?? "", unknown(id));
  });

  // Fails if one that waited too long goes without a word to its sender, is said to be dropped when
  // it may have arrived, or a sender not told to wait hears of it.
  it("expired: dropped, or not known when it was handed over", async (t) => {
    const s = await setup(t);
    const [waits, handed] = [await s.send(OWED), await s.send(TRIED)];
    await s.send();
    await s.send("stage = 'failed', told = 1, again = 0");
    const messages = s.w.local.messages;
    assert.ok(messages);
    const later = Date.now() + 15 * 24 * 60 * 60 * 1000;
    new Cleanup({ store: s.w.store, messages, now: () => later }).run();
    assert.equal(s.told().length, 2);
    const about = (id: string) => s.told().find((b) => b.includes(id)) ?? "";
    assert.match(about(waits), / could not be delivered to seat dev in time and was dropped/);
    assert.match(about(handed), unknown(handed));
  });
});

describe("the rules drop messages that wait (4.4)", () => {
  // Fails if their sender is not told, whether it was told to wait or not, is told once for each
  // message, or of one it knows already will not be delivered; or if the notice grows without end.
  it("one notice for each sender, naming them", async (t) => {
    const s = await setup(t);
    ok(await s.dev.request("sub.add", { subject: "t.team.a" }));
    const ids = [await s.send(OWED, "t.team.a"), await s.send("", "t.team.a")];
    await s.send("stage = 'failed', told = 1, again = 0", "t.team.a");
    const kept = await s.send();
    s.w.writeRules({ version: 1, seats: [{ match: ["dev"], subscribe: { deny: ["t.team.>"] } }] });
    s.w.local.messages?.sync("default");
    const named = ids.map((id) => `${id} to seat dev`).join(", ");
    assert.deepEqual(s.told(), [
      `the rules no longer let through what you sent, and it was dropped before it was delivered: ${named}\n`,
    ]);
    assert.equal(s.w.store.messaging.delivery(kept, "dev")?.stage, "queued");
    const many = Array.from({ length: 23 }, () => ({ id: kept, recipient: "dev" }));
    assert.match(
      notice({ kind: "sent_dropped", seat: "orch", messages: many }).body,
      / to seat dev, and 3 more\n$/,
    );
  });
});

describe("a seat unregistered with messages to it", () => {
  // Fails if the sender of one never handed over is not told (nothing was said, against 4.14), one
  // that may be in the session is said to be refused, one whose sender knows already is said
  // again, or a wait after it does not end with delivery_failed.
  it("its senders told; a wait ends", async (t) => {
    const s = await setup(t);
    const [queued, waits] = [await s.send(), await s.send(OWED)];
    const tried = await s.send(TRIED);
    await s.send("stage = 'handed', awaits_ack = 1");
    await s.send("stage = 'failed', told = 1, again = 0");
    await s.send("stage = 'failed', told = 2, again = 2");
    // Last: the next message to the seat would tell of it before the seat goes.
    const arrived = await s.send("stage = 'handed', told = 1, again = 2, turn_seen = 1");
    const wait = s.orch.request("seat.wait", {
      ...{ seat: "dev", until: ["idle"], after: queued, timeout_ms: 5000 },
    });
    await sleep(100);
    ok(await s.op.request("seat.unregister", { seat: "dev" }));
    assert.equal(code(await wait), "delivery_failed");
    assert.equal(s.told().length, 4, s.told().join("; "));
    const about = (id: string) => s.told().find((b) => b.includes(id)) ?? "";
    assert.match(about(queued), refused(queued, "unregistered"));
    assert.match(about(waits), refused(waits, "unregistered"));
    assert.match(about(tried), unknown(tried));
    assert.match(about(arrived), / has now reached seat dev/);
  });

  // Fails if a seat let go here (the hub refused its name, 5.0) goes without a word to its senders,
  // or a wait after a message to it does not end.
  it("a seat let go: the same", async (t) => {
    const s = await setup(t);
    const id = await s.send();
    const wait = s.orch.request("seat.wait", {
      ...{ seat: "dev", until: ["idle"], after: id, timeout_ms: 5000 },
    });
    await sleep(100);
    s.w.local.callers.retireName("default", "dev");
    assert.equal(code(await wait), "delivery_failed");
    assert.equal(s.told().length, 1, s.told().join("; "));
    assert.match(s.told()[0] ?? "", refused(id, "unregistered"));
  });
});
