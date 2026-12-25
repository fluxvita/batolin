// A seat's name and description (4.14 seat.describe, decision 0057): who may change them, what is
// refused, how long they stay, and who hears of a change.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RequestContext } from "../src/local/connections.ts";
import { SESSION_HOUR_MAX, SeatDescribe } from "../src/local/describe.ts";
import { describeProblem } from "../src/protocol/description.ts";
import { assertNotRoot, type RawConn } from "./helpers.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

type Reply = Record<string, unknown>;
const code = (r: Reply) => (r["error"] as { code?: string } | undefined)?.code ?? "ok";
const stateOf = async (conn: RawConn, seat: string) =>
  (ok(await conn.request("status.get", { seat })) as unknown as Reply[])[0] as Reply;
const said = (o: Reply) => [o["title"], o["title_by"], o["about"], o["about_by"]];

describe("what a name and a description may be", () => {
  // Fails if one that breaks the line it is shown on, cannot be seen, is too long, or is empty is
  // taken, or if ordinary writing in any script is not.
  it("one line, seen, of a length", () => {
    for (const good of [
      "API work",
      "接口",
      "👩‍💻 dev",
      "می‌خواهم",
      "a".repeat(64),
      "é".repeat(64),
    ]) {
      assert.equal(describeProblem("title", good), null, good);
    }
    for (const bad of [
      "",
      "  ",
      "a\nb",
      "a\tb",
      "x\u202ey",
      "x\u200by",
      "\ud800",
      "a".repeat(65),
      // Nothing to see: joiners, a selector, the empty Braille pattern.
      ...["\u200d", "\u200c\u200c\u200c", "\ufe0f", "\u2800", " \u200d\u2800 "],
    ]) {
      assert.notEqual(describeProblem("title", bad), null, JSON.stringify(bad));
    }
    // 64 characters, and over 256 bytes.
    assert.match(
      describeProblem("title", "👩‍💻".repeat(24)) ?? "",
      /at most 64 characters and 256/,
    );
    assert.equal(describeProblem("about", "字".repeat(500)), null);
    assert.notEqual(describeProblem("about", "字".repeat(501)), null);
  });
});

describe("seat.describe", () => {
  // Fails if the person cannot set, read, change one of the two, or take one away; if who wrote it
  // last is not kept for each; or if a change is not in the run log, or its text is.
  it("the person: set, one changed, one taken away; who wrote which", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const op = await w.open();
    assert.deepEqual(said(await stateOf(op, "dev")), [null, null, null, null]);
    const set = { title: "API work", about: "Owns the public API." };
    assert.deepEqual(ok(await op.request("seat.describe", { seat: "dev", ...set })), set);
    assert.deepEqual(ok(await op.request("seat.describe", { seat: "dev" })), set);
    ok(await dev.request("seat.describe", { about: "Owns the API and its docs." }));
    assert.deepEqual(said(await stateOf(op, "dev")), [
      ...["API work", "person"],
      ...["Owns the API and its docs.", "session"],
    ]);
    ok(await op.request("seat.describe", { seat: "dev", title: null }));
    assert.deepEqual(said(await stateOf(op, "dev")).slice(0, 2), [null, null]);
    const log = w.store.events().filter((e) => e.type === "described");
    assert.deepEqual(
      log.map((e) => [e.seat, e.from?.kind, e.action]),
      [
        ["dev", "person", "title about"],
        ["dev", "seat", "about"],
        ["dev", "person", "title"],
      ],
    );
    assert.ok(!JSON.stringify(log).includes("API"));
  });

  // Fails if a session changes another seat's; if a request with one part not right changes the
  // other; or if a seat that is not there gets one.
  it("a session its own only; not right, nothing changed", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    await w.seat("ops");
    const op = await w.open();
    const other = await dev.request("seat.describe", { seat: "ops", title: "mine" });
    assert.equal(code(other), "not_allowed");
    assert.equal(code(await dev.request("seat.describe", { seat: "dev", title: "Dev" })), "ok");
    const half = { seat: "ops", title: "Ops", about: "a\nb" };
    assert.equal(code(await op.request("seat.describe", half)), "bad_request");
    assert.deepEqual(said(await stateOf(op, "ops")), [null, null, null, null]);
    assert.equal(code(await op.request("seat.describe", { title: "x" })), "bad_request");
    assert.equal(code(await op.request("seat.describe", { seat: "ghost" })), "not_found");
  });

  // Fails if a session can change its own without end, if saying the same again counts, or if the
  // person is held by it.
  it("a session ten times an hour; the same again is no change", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    for (let i = 0; i < SESSION_HOUR_MAX; i++) {
      ok(await dev.request("seat.describe", { title: `Dev ${i}` }));
      ok(await dev.request("seat.describe", { title: `Dev ${i}` }));
    }
    assert.equal(code(await dev.request("seat.describe", { title: "one more" })), "limit_reached");
    ok(await dev.request("seat.describe"));
    const op = await w.open();
    ok(await op.request("seat.describe", { seat: "dev", title: "by hand" }));
    assert.equal((await stateOf(op, "dev"))["title"], "by hand");
  });

  // Fails if one on another device is taken for one that is not there, or is described here.
  it("on another device: not_local", async (t) => {
    const w = await world(t);
    const [handler] = new SeatDescribe({
      store: w.store,
      isRemote: (_line, seat) => seat === "far",
      isHere: () => false,
    }).handlers();
    const ask = (seat: string) =>
      handler?.[1]({
        caller: { kind: "operator", line: "default" },
        request: { frame: { seat, title: "x" } },
      } as unknown as RequestContext);
    assert.throws(() => ask("far"), { code: "not_local" });
    assert.throws(() => ask("ghost"), { code: "not_found" });
    assert.equal(w.store.descriptions.get("default", "far").title, null);
  });

  // Fails if they go with the session, or stay for the next seat that gets the name.
  it("the seat's: there with a new session, gone with the name", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const op = await w.open();
    ok(await op.request("seat.describe", { seat: "dev", title: "API work" }));
    await w.seat("dev");
    assert.equal((await stateOf(op, "dev"))["title"], "API work");
    ok(await op.request("seat.unregister", { seat: "dev" }));
    await w.seat("dev");
    assert.equal((await stateOf(op, "dev"))["title"], null);
  });

  // Fails if one who follows the line does not hear of a change, or hears of it when nothing
  // changed.
  it("status.follow: one event for a change", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const [op, follower] = [await w.open(), await w.open()];
    ok(await follower.request("status.follow", {}));
    const next = async () =>
      (await follower.next((f) => f["event"] === "state"))["status"] as Reply;
    assert.equal((await next())["title"], null);
    ok(await op.request("seat.describe", { seat: "dev", title: "API work" }));
    ok(await op.request("seat.describe", { seat: "dev", title: "API work" }));
    ok(await op.request("seat.describe", { seat: "dev", title: "Docs" }));
    assert.deepEqual([(await next())["title"], (await next())["title"]], ["API work", "Docs"]);
  });
});
