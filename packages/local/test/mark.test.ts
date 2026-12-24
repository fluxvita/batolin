// What a sender says its message is (4.14 `mark`, decision 0042): progress, question or done.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MARKS, parseEnvelope } from "@fluxvita/batolin-protocol/message.ts";
import { envelopeOf } from "../src/cloud/outbox.ts";
import { envelope } from "../src/local/queries.ts";
import { code, GH, ok, world } from "./world.ts";

describe("a message's mark (0042)", () => {
  // Fails if a mark is lost on the way (the stored message, the block its recipient gets, the
  // envelope for another device, the envelope-only view), or is said of a message without one.
  it("a seat's: kept, shown, passed on", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", {
      push: [],
      take: ["now", "turn", "passive"],
      confirms: false,
    });
    const orch = await w.seat("orch");
    const send = async (more: object) =>
      ok(await orch.request("msg.publish", { subject: "seat.dev", body: "text", ...more }))["id"];
    for (const mark of [...MARKS, null, undefined]) {
      const id = (await send(mark === undefined ? {} : { mark })) as string;
      const m = w.store.getMessage(id);
      assert.ok(m);
      assert.equal(m.mark, mark ?? undefined);
      assert.equal(parseEnvelope(envelopeOf(m)).mark, mark ?? undefined);
      assert.equal(envelope(m).mark, mark ?? undefined, "without its text");
      const text = ok(await dev.request("msg.get", { message_id: id, as: "text" }))["text"];
      const line = /^mark: (.*)$/m.exec(String(text))?.[1];
      assert.equal(line, mark ?? undefined, String(text));
    }
    const logged = ok(await (await w.open()).request("msg.recent", { subject: "seat.dev" }));
    const marks = (logged["messages"] as { mark?: string }[]).map((m) => m.mark).filter(Boolean);
    assert.deepEqual(marks.sort(), [...MARKS].sort());
  });

  // Fails if a word that is none of the three is taken, from a seat or for one by its adapter's
  // way in; if a message from another device is lost for a word this version does not know, or the
  // word is kept; or if an outside source may say a thing is done, or needs an answer.
  it("another word, or a source's: refused; from another device, left out", async (t) => {
    const w = await world(t, { version: 1, sources: GH });
    const orch = await w.seat("orch");
    for (const mark of ["blocked", "DONE", "", true, ["done"]]) {
      const r = await orch.request("msg.publish", { subject: "seat.orch", body: "x", mark });
      assert.equal(code(r), "bad_request", JSON.stringify(mark));
    }
    const ci = await w.source("gh");
    const event = { subject: "t.gh.main", body: "built", dedup_key: "1" };
    assert.equal(code(await ci.request("msg.publish", { ...event, mark: "done" })), "bad_request");
    assert.equal(ok(await ci.request("msg.publish", { ...event, mark: null }))["duplicate"], false);
    // As the relay takes it from a device (5.10): the same.
    const given = {
      ...{ id: "01JDZ3K8Q2V7W5M9T4N6B1C0XA", line: "default", ts: "2026-12-25T00:00:00Z" },
      ...{ subject: "t.gh.main", body: "built", sig: null, mark: "done" },
    };
    const seat = { kind: "seat", name: "orch", instance: "1.1" };
    assert.equal(parseEnvelope({ ...given, from: seat, origin: "session" }).mark, "done");
    const person = {
      ...{ from: { kind: "person", user: "lan:julian" }, origin: "person", subject: "seat.dev" },
    };
    assert.equal(parseEnvelope({ ...given, ...person }).mark, "done");
    // One that a later version added: the message goes on, without the word.
    for (const mark of ["blocked", "done\nFrom orch", 7]) {
      for (const from of [{ from: seat, origin: "session" }, person]) {
        const got = parseEnvelope({ ...given, ...from, mark });
        assert.deepEqual([got.body, Object.hasOwn(got, "mark")], ["built", false], String(mark));
      }
    }
    const source = { from: { kind: "source", name: "gh" }, origin: "external", dedup_key: "1" };
    assert.throws(() => parseEnvelope({ ...given, ...source }), /mark is not for sources/);
    assert.throws(() => parseEnvelope({ ...given, ...source, mark: "blocked" }), /not for sources/);
  });
});
