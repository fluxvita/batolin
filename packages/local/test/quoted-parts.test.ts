// What a person's message quotes and sends along, from msg.publish to the seat (4.14, 0059).

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { parseEnvelope } from "@fluxvita/batolin-protocol/message.ts";
import type { Part } from "@fluxvita/batolin-protocol/parts.ts";
import { DEFAULT_RULES } from "@fluxvita/batolin-protocol/rules.ts";
import { envelopeOf } from "../src/cloud/outbox.ts";
import { wholeParts } from "../src/local/quoted.ts";
import { messageBytes, type StoredMessage } from "../src/local/store/store.ts";
import { CountedUsage } from "../src/local/usage.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { assertNotRoot } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

const TAKES: Capabilities = { push: [], take: ["turn", "passive"], confirms: false };

const FILE = { kind: "file", name: "build.log", text: "one\ntwo" };

async function rig(t: TestContext) {
  const w = await world(t, undefined, (store) => ({
    usage: new CountedUsage({
      store,
      rules: { rules: () => ({ rules: DEFAULT_RULES, refusal: "" }) },
    }),
  }));
  const dev = await w.seat("dev", TAKES);
  const api = await w.seat("api");
  const op = await w.open();
  const write = (more: object = {}) =>
    op.request("msg.publish", { subject: "seat.dev", body: "Is this right?", ...more });
  const said = async (body: string) =>
    ok(await api.request("msg.publish", { subject: "seat.dev", body }))["id"] as string;
  const kept = (r: Record<string, unknown>) => w.store.getMessage(ok(r)["id"] as string);
  return { w, dev, api, op, write, said, kept };
}

describe("msg.publish with parts (0059)", () => {
  // Fails if the words or the sender of a quoted message are the asker's to say, or its own
  // spelling of the id is kept.
  it("a quoted message is looked up here, by a short id too", async (t) => {
    const { write, said, kept } = await rig(t);
    const id = await said("Done. I turned the check off.");
    const m = kept(await write({ parts: [{ kind: "quote", message_id: id.slice(-6) }, FILE] }));
    assert.deepEqual(m?.parts, [
      {
        kind: "quote",
        from: { kind: "seat", name: "api" },
        message_id: id,
        text: "Done. I turned the check off.",
      },
      FILE,
    ]);
    const quote = { kind: "quote", message_id: id };
    assert.equal(code(await write({ parts: [{ ...quote, text: "other" }] })), "bad_request");
    const none = { kind: "quote", message_id: "01JF0000000000000000000000" };
    assert.equal(code(await write({ parts: [none] })), "not_found");
  });

  it("goes into the session, each part apart, the body empty or not", async (t) => {
    const { dev, write } = await rig(t);
    ok(await write({ body: "", parts: [FILE], also_to: ["qa"] }));
    const { batches } = ok(await dev.request("inbox.take", { at: "turn_start" })) as {
      batches: { text: string }[];
    };
    const text = batches.map((b) => b.text).join("\n");
    assert.match(
      text,
      /\nalso addressed to: qa\nyour user wrote nothing of their own with this:\n/,
    );
    assert.match(
      text,
      /\nfile "build.log", sent along by your user; .*\n<<< \w{8}\none\ntwo\n>>> /,
    );
  });

  // Fails if a session's own message may carry them: its quotes would pass for a person's.
  it("a person's only; several seats neither now nor urgent", async (t) => {
    const { api, write } = await rig(t);
    const seat = { subject: "seat.dev", body: "x" };
    for (const more of [{ parts: [FILE] }, { also_to: ["qa"] }])
      assert.equal(code(await api.request("msg.publish", { ...seat, ...more })), "bad_request");
    for (const more of [{ urgent: true }, { deliver: "now" }, { urgent: true, deliver: "turn" }])
      assert.equal(code(await write({ also_to: ["qa"], ...more })), "bad_request");
    ok(await write({ also_to: ["qa"] }));
    ok(await write({ parts: [FILE], urgent: true }));
  });

  it("from a session's record: a seat on this computer", async (t) => {
    const { write, kept } = await rig(t);
    const quote = (seat: string) => write({ parts: [{ kind: "quote", seat, text: " It works." }] });
    assert.deepEqual(kept(await quote("api"))?.parts, [
      { kind: "quote", from: { kind: "seat", name: "api" }, text: "It works." },
    ]);
    assert.equal(code(await quote("nobody")), "unknown_name");
  });

  // Fails if `next` is counted in the body alone: a session would never be given the rest.
  it("retrieved in parts, through the body and the file", async (t) => {
    const { dev, write } = await rig(t);
    const id = ok(await write({ body: "Look.", parts: [FILE] }))["id"] as string;
    const get = async (offset: number) =>
      ok(await dev.request("msg.get", { message_id: id, as: "text", offset, max_bytes: 8 }));
    const first = await get(0);
    assert.equal(first["next"], 8);
    const last = await get(8);
    assert.equal(last["next"], undefined);
    assert.match(
      String(last["text"]),
      /was given before:\nfile "build.log", .*: \(goes on from before\)\n<<< \w{8}\n\ntwo\n>>> /,
    );
    assert.equal(
      code(await dev.request("msg.get", { message_id: id, max_bytes: 8 })),
      "bad_request",
    );
  });

  // Fails if files go past the queue's limit in bytes (4.10).
  it("the parts count in the seat's queue", async (t) => {
    const { w, write } = await rig(t);
    const id = ok(await write({ body: "好", parts: [FILE] }))["id"] as string;
    assert.equal(w.store.messaging.delivery(id, "dev")?.bytes, 3 + 7);
    assert.equal(messageBytes(w.store.getMessage(id) as StoredMessage), 10);
  });
});

describe("the parts as they are sent", () => {
  const message = (over: Partial<StoredMessage> = {}): StoredMessage => ({
    id: "01JDZ3K8Q2V7W5M9T4N6B1C0XA",
    line: "ops",
    ts: "2026-12-25T00:00:00.000Z",
    subject: "seat.dev",
    from: { kind: "seat", name: "api", instance: "1.1" },
    origin: "session",
    deliver: "turn",
    reply_to: null,
    refs: [],
    body: "Done.",
    sig: null,
    ...over,
  });
  const quoted = (m: Partial<StoredMessage>, user: string | null = "corp:alice") =>
    wholeParts([{ kind: "quote", message_id: "x" }], "", {
      message: () => message(m),
      user,
      here: () => true,
    })?.[0] as Extract<Part, { kind: "quote" }>;
  const refused = { code: "bad_request" };

  // Fails if another user's words are said to be this one's: batolin's word for them (4.6).
  it("whose words: a person's only their own, never batolin's", () => {
    const person = (user: string | null) => ({ from: { kind: "person" as const, user } });
    assert.deepEqual(quoted(person("corp:alice")).from, { kind: "person" });
    assert.deepEqual(quoted(person(null)).from, { kind: "person" });
    // The line was on a hub when it was written, and is only here again.
    assert.deepEqual(quoted(person("corp:alice"), null).from, { kind: "person" });
    assert.throws(() => quoted(person("corp:bob")), {
      ...refused,
      message: "a message written under another account cannot be quoted",
    });
    assert.throws(() => quoted({ from: { kind: "system" } }), refused);
    assert.deepEqual(quoted({ from: { kind: "source", name: "github" } }).from, {
      kind: "source",
      name: "github",
    });
  });

  // Fails if a kept body the relay would refuse as a part goes out: the person would hear "not
  // sent" for what they only quoted.
  it("a quoted body is made fit to send; one without words is refused at once", () => {
    assert.equal(quoted({ body: "a\0b\ud800c" }).text, "ab\ufffdc");
    const late = quoted({ body: `${"\n".repeat(3000)}Done.` });
    assert.deepEqual([late.text, late.cut], ["Done.", undefined]);
    assert.equal(quoted({ body: "x".repeat(3000) }).cut, true);
    for (const body of ["", " \n\t", "\0"]) assert.throws(() => quoted({ body }), refused);
  });

  // Fails if what one device sends is not what the relay and the other device read.
  it("an envelope holds them whole", () => {
    const parts = [quoted({}), FILE as Part];
    const m = message({
      from: { kind: "person", user: "corp:alice" },
      origin: "person",
      parts,
      also_to: ["qa"],
    });
    const read = parseEnvelope(JSON.parse(JSON.stringify(envelopeOf(m))));
    assert.deepEqual([read.parts, read.also_to], [parts, ["qa"]]);
    const seat = { ...envelopeOf(message()), parts };
    assert.throws(() => parseEnvelope(seat), refused);
    assert.throws(() => parseEnvelope({ ...envelopeOf(m), parts: [{ kind: "image" }] }), refused);
  });
});
