import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import { CONFIRMED, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// A person writing to their seats on a line of several computers (decision record 0042), one of
// them on a released batolin that knows no people as senders. Every part a process of its own
// (devices.ts); who may write to whom is in packages/cloud's relay-person.test.ts.

const OLD = "v0.2.4";
const ME = "person.lan_3ajulian";

interface Message {
  id: string;
  body: string;
  subject: string;
  reply_to: string | null;
  from: { kind: string; user?: string | null };
}
/** What waits for `name` on team: each message's text and what kind of sender it is from. */
const waiting = async (d: Device, name: string) =>
  (await d.json<{ message: Message }[]>(["queue", name, "--line", "team"])).map(
    ({ message: m }) => [m.body, m.from.kind],
  );
/** The run log's refusals on team: the subject and why. */
const refusals = async (d: Device) =>
  (
    await d.json<{ events: { type: string; subject?: string; reason?: string }[] }>([
      "log",
      "--line",
      "team",
    ])
  ).events
    .filter((e) => e.type === "rejected")
    .map((e) => [e.subject, e.reason]);
const answers = async (d: Device) =>
  (await d.json<{ messages: Message[] }>(["msg", "recent", ME, "--line", "team"])).messages.map(
    (m) => m.body,
  );

const asPerson = (to: string) => ["send", to, "--as-person", "-", "--line", "team"];

describe("a person's messages, with a computer that knows none", { skip: NOT_AMONG_FEW }, () => {
  // Fails if a seat on an earlier batolin is given a person's message, or the person cannot see that
  // it was not; if one on this version does not get it, or its answer is not on the user's other
  // computer of this version; or if the earlier one stops taking what it does know.
  it(`a seat's computer on ${OLD}`, { timeout: 240_000, skip: withoutTag(OLD) }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const tablet = all.device("tablet");
    laptop.runs(released(all.root, OLD));
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop, tablet]);
    await hubUp(all, box, port);
    for (const d of [laptop, tablet]) await joined(all, box, d, port);
    await teamShared(all, box, laptop);
    await tablet.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
    const orch = await seat(box, "orch");
    await seat(laptop, "old");
    const newer = await seat(tablet, "new");
    await all.wait("box shows both seats", async () => {
      const s = await seats(box);
      return s.has("old") && s.has("new") ? true : null;
    });
    const refused = await box.cli(asPerson("old"), { input: "for old" });
    assert.notEqual(refused.code, 0, "not said to be sent");
    assert.match(refused.stderr, /the batolin on "laptop", where old is, .*upgrade it there/);
    await box.ok(asPerson("new"), { input: "for new" });
    await all.wait("the person's message is on tablet", async () =>
      (await waiting(tablet, "new")).some(([b, k]) => b === "for new" && k === "person")
        ? true
        : null,
    );
    await all.wait("box says old was not written to", async () =>
      (await refusals(box)).some(
        ([s, why]) => s === "seat.old" && /unsupported_target/.test(why ?? ""),
      )
        ? true
        : null,
    );
    await tablet.ok(["send", ME, "-", "--line", "team"], { ...newer, input: "it is green" });
    await all.wait("the answer is on box", async () =>
      (await answers(box)).includes("it is green") ? true : null,
    );
    // The queue to the earlier one goes on: a seat's message after, and nothing of the person's.
    await box.ok(["send", "old", "-", "--line", "team"], { ...orch, input: "from orch" });
    const got = await all.wait("orch's message is on laptop", async () => {
      const w = await waiting(laptop, "old");
      return w.length > 0 ? w : null;
    });
    assert.deepEqual(got, [["from orch", "seat"]]);
    all.done();
  });

  // Fails if, with an earlier batolin on the hub's computer, a person is told their message to a seat
  // elsewhere was taken; one to a seat on their own computer needs the hub; or its answer is lost.
  it(`the hub's computer on ${OLD}`, { timeout: 240_000, skip: withoutTag(OLD) }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    box.runs(released(all.root, OLD));
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    await seat(box, "far");
    const near = await seat(laptop, "near");
    await all.wait("laptop shows both seats", async () => {
      const s = await seats(laptop);
      return s.has("far") && s.has("near") ? true : null;
    });
    const refused = await laptop.cli(asPerson("far"), { input: "x" });
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /upgrade batolin there/);
    await laptop.ok(asPerson("near"), { input: "for near" });
    assert.deepEqual(await waiting(laptop, "near"), [["for near", "person"]]);
    const asked = (
      await laptop.json<{ message: Message }[]>(["queue", "near", "--line", "team"])
    )[0];
    const answered = await laptop.ok(["reply", asked?.message.id ?? ""], {
      ...near,
      input: "done",
    });
    assert.match(answered.stderr, /kept on this computer only/);
    assert.deepEqual(await answers(laptop), ["done"]);
    assert.deepEqual(await refusals(laptop), [], "nothing sent for the hub to throw away");
    all.done();
  });
});
