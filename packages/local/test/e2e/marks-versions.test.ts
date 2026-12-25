import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import { CONFIRMED, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// What a sender says its message is (4.14 `mark`, decision record 0042), between this version and a
// released one that knows no marks: the message arrives, the mark does not. Every part a process of
// its own (devices.ts); what a mark may be, and who may give one, is in ../mark.test.ts.

const OLD = "v0.2.4";

interface Waiting {
  message: { body: string; mark?: string | null; from: { kind: string } };
}
/** What waits for `name` on team, of a seat: each message's text and its mark, if it has one. */
const waiting = async (d: Device, name: string) =>
  (await d.json<Waiting[]>(["queue", name, "--line", "team"]))
    .filter((e) => e.message.from.kind === "seat")
    .map(({ message }) => [message.body, message.mark ?? null]);

describe("a mark, with a computer that knows none", { skip: NOT_AMONG_FEW }, () => {
  // Fails if a message with a mark does not arrive where the computer it goes to, or the hub it goes
  // through, is an earlier batolin; or if, between two of this version, the mark does not come along.
  for (const old of ["the computer it goes to", "the hub's computer"] as const) {
    it(`${old} on ${OLD}`, { timeout: 240_000, skip: withoutTag(OLD) }, async (t) => {
      const all = devices(t);
      const box = all.device("box");
      const laptop = all.device("laptop");
      const tablet = all.device("tablet");
      const [earlier, sender] = old === "the hub's computer" ? [box, laptop] : [laptop, box];
      earlier.runs(released(all.root, OLD));
      const port = await freePort("127.0.0.1");
      await localsUp(all, [box, laptop, tablet]);
      await hubUp(all, box, port);
      for (const d of [laptop, tablet]) await joined(all, box, d, port);
      await teamShared(all, box, laptop);
      await tablet.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      const from = await seat(sender, "orch");
      await seat(earlier, "old");
      await seat(tablet, "new");
      await all.wait("the sender's computer shows both seats", async () => {
        const s = await seats(sender);
        return s.has("old") && s.has("new") ? true : null;
      });
      for (const to of ["old", "new"]) {
        await sender.ok(["send", to, "--mark", "question", "-", "--line", "team"], {
          ...from,
          input: `for ${to}`,
        });
      }
      const arrived = (d: Device, name: string) =>
        all.wait(`the message is on ${d.name}`, async () => {
          const got = await waiting(d, name);
          return got.length > 0 ? got : null;
        });
      assert.deepEqual(await arrived(earlier, "old"), [["for old", null]]);
      // Through a hub of this version the mark comes along; an earlier one leaves it out.
      const mark = earlier === box ? null : "question";
      assert.deepEqual(await arrived(tablet, "new"), [["for new", mark]]);
      all.done();
    });
  }
});
