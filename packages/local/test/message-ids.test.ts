import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { AMBIGUOUS_MAX, resolveMessageId } from "../src/local/message-ids.ts";
import { MSG_GET_ID } from "../src/local/queries.ts";
import type { Store } from "../src/local/store/store.ts";
import { assertNotRoot } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// Short ids (4.6 "短 id", 4.14 `ambiguous`; decision record 0037): the text gives a message id as
// the shortest suffix of at least 4 characters unique among the line's messages; whatever takes a
// message id takes the whole id, or a prefix or suffix of it (any case) unique among the messages
// the caller sees.

// Two ids ending alike: ABCD (4) is both; 1ABCD and AABCD (5) tell them apart.
const A = "01JDZ3K8Q2V7W5M9T4N6B1ABCD";
const B = "01JDZ3M1AAAAAAAAAAAAAAABCD";

const thrown = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ProtocolError, String(err));
    return { code: err.code, extra: err.extra };
  }
  assert.fail("not thrown");
};

describe("resolveMessageId", () => {
  const ids = [A, B];
  const find = (part: string, limit: number) =>
    ids.filter((id) => id.startsWith(part) || id.endsWith(part)).slice(0, limit);
  const all = () => true;

  // Fails if a whole id is not taken as it is (any case), a unique prefix or suffix (any case) is
  // not resolved, a part that is more than one is not ambiguous with the whole ids as its
  // candidates, or one the caller does not see counts.
  it("whole, prefix, suffix; ambiguous; only what the caller sees", () => {
    assert.equal(resolveMessageId(A.toLowerCase(), find, all), A);
    assert.equal(resolveMessageId("1abcd", find, all), A);
    assert.equal(resolveMessageId("01JDZ3K8", find, all), A);
    assert.deepEqual(
      thrown(() => resolveMessageId("abcd", find, all)),
      { code: "ambiguous", extra: { candidates: [A, B] } },
    );
    // Caught, so a refusal fails the comparison rather than the test.
    const seen = (() => {
      try {
        return resolveMessageId("abcd", find, (id) => id === B);
      } catch (err) {
        return String(err);
      }
    })();
    assert.equal(seen, B, "A not seen");
    assert.equal(thrown(() => resolveMessageId("ZZZZ", find, all)).code, "not_found");
    assert.equal(thrown(() => resolveMessageId("abcd", find, () => false)).code, "not_found");
    // Under 4 characters, or not base32: as given (the caller's own lookup refuses it).
    assert.equal(resolveMessageId("BCD", find, all), "BCD");
    assert.equal(resolveMessageId("ab-d", find, all), "ab-d");
    // 26 characters that are not a valid id: as given, not looked for.
    assert.equal(resolveMessageId(`8${A.slice(1)}`, find, all), `8${A.slice(1)}`);
  });

  // Fails if an ambiguous refusal lists more than AMBIGUOUS_MAX candidates.
  it("at most AMBIGUOUS_MAX candidates", () => {
    const many = Array.from(
      { length: 30 },
      (_, i) => `01JDZ3K8Q2V7W5M9T4N6B${String(i).padStart(2, "0")}ABC`,
    );
    const r = thrown(() =>
      resolveMessageId(
        "abc0",
        () => many,
        () => true,
      ),
    );
    // The finder stands for the store: all 30 match, all are seen; 10 of them are listed.
    assert.equal(r.code, "ambiguous");
    assert.equal((r.extra["candidates"] as string[]).length, AMBIGUOUS_MAX);
  });
});

/** Gives the stored message `from` the id `to` (its deliveries too): ids made to end alike. */
function renumber(store: Store, from: string, to: string): void {
  const db = (store as unknown as { db: DatabaseSync }).db;
  db.prepare("UPDATE messages SET id = ? WHERE id = ?").run(to, from);
  db.prepare("UPDATE deliveries SET message_id = ? WHERE message_id = ?").run(to, from);
}

describe("short ids end to end (0037)", () => {
  // Fails if the short id is not the shortest unique suffix of at least 4 (lengthened on a
  // clash), msg.get does not take it or a prefix, a part that is two of the caller's messages is
  // not ambiguous with both, or the text's reply line is not the short id.
  it("shortest unique suffix; msg.get takes it; ambiguous otherwise", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const orch = await w.seat("orch");
    const m1 = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "one" }));
    const m2 = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "two" }));
    renumber(w.store, m1["id"] as string, A);
    renumber(w.store, m2["id"] as string, B);
    assert.equal(w.store.shortId("default", A), "1ABCD");
    assert.equal(w.store.shortId("default", B), "AABCD");
    const get = (id: string) => dev.request("msg.get", { [MSG_GET_ID]: id, mark_read: false });
    assert.equal(ok(await get("1abcd"))["id"], A);
    assert.equal(ok(await get("01JDZ3M1"))["id"], B);
    const r = await get("ABCD");
    assert.equal(code(r), "ambiguous");
    assert.deepEqual((r["error"] as Record<string, unknown>)["candidates"], [B, A]);
    const text = String(ok(await dev.request("msg.get", { [MSG_GET_ID]: A, as: "text" }))["text"]);
    assert.match(text, /^From orch · reply: batolin reply 1ABCD \(retrieved\)$/m);
  });

  // Fails if a reply's re: is not the short id of the message it answers, or does not say
  // `your` when that message is the recipient's own; or msg.publish does not take a short
  // reply_to (stored whole).
  it("re: [your ]<short id>; a short reply_to stored whole", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const orch = await w.seat("orch");
    const asked = ok(await dev.request("msg.publish", { subject: "seat.orch", body: "q" }));
    renumber(w.store, asked["id"] as string, A);
    const answer = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "a", reply_to: "abcd" }),
    );
    assert.equal(w.store.getMessage(answer["id"] as string)?.reply_to, A, "stored whole");
    const text = String(
      ok(await dev.request("msg.get", { [MSG_GET_ID]: answer["id"], as: "text" }))["text"],
    );
    assert.match(text, /^From orch · re: your ABCD · reply: batolin reply [0-9A-Z]{4,26} /m);
    // Read by orch (the sender of the reply, not of the question): not its own.
    const theirs = String(
      ok(await orch.request("msg.get", { [MSG_GET_ID]: answer["id"], as: "text" }))["text"],
    );
    assert.match(theirs, /^From orch on seat\.dev · re: ABCD · /m);
  });
});
