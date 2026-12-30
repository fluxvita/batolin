import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { type Session, sessions } from "./sessions.ts";
import { CONFIRMED, hubUp, joined, localsUp, SHARED } from "./steps.ts";

// A line two computers each use on their own, put on the hub while sessions are open on it (5.0
// "参加时已经在的席位和来源"), every part but the sessions a process of its own (devices.ts,
// sessions.ts). For the cases one by one, see ../hub/share-live-seats.test.ts.

/** How long a message may be refused for a name on its way to the hub, or a session's new one. */
const SOON_MS = 5_000;

describe("a line in use shared, joined, left and joined again", { skip: NOT_AMONG_FEW }, () => {
  // Fails if, team put on the hub with sessions open on it on both computers, any of them is
  // closed (but laptop's once, on joining again) or has to be named again; if two on one computer,
  // or on the two, cannot send to each other, or are refused for longer than SOON_MS; if what
  // waited in a queue before is lost, or a subscription made before gets nothing from the other
  // computer; or if any of this does not hold again once laptop has left team and joined it again.
  it("the sessions go on, with each other and across the two; again after leaving", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    for (const d of [box, laptop]) await d.ok(["line", "init", "team"]);
    const { dev, rev } = (await sessions(t, box, "team", ["dev", "rev"])) as {
      dev: Session;
      rev: Session;
    };
    const { ops, qa } = (await sessions(t, laptop, "team", ["ops", "qa"])) as {
      ops: Session;
      qa: Session;
    };

    /** What seats sent to `seat`, oldest first (batolin's own notices aside). */
    const queued = async (d: Device, seat: string) =>
      (
        await d.json<{ message: { body: string; from: { kind: string } } }[]>([
          "queue",
          seat,
          "--line",
          "team",
        ])
      )
        .filter((e) => e.message.from.kind === "seat")
        .map((e) => e.message.body);
    /**
     * Sent once its names are in: until then refused, and nothing made of it. That is over soon
     * after the command that put the line on the hub: it waits for the names itself.
     */
    const sent = async (from: Session, to: string, body: string) => {
      const began = Date.now();
      const refused: string[] = [];
      await all
        .wait(`"${body}" to ${to} taken`, async () => {
          const r = await from.send(to, body);
          if (r !== "ok") refused.push(r);
          return r === "ok" ? true : null;
        })
        .catch((e: Error) => {
          throw new Error(`${e.message} (${[...new Set(refused)].join(", ")})`);
        });
      if (refused.length === 0) return;
      const took = Date.now() - began;
      t.diagnostic(`"${body}": ${[...new Set(refused)].join(", ")} for ${took} ms`);
      assert.ok(took < SOON_MS, `"${body}" to ${to}: refused for ${took} ms`);
    };
    const arrives = (d: Device, seat: string, body: string) =>
      all.wait(`"${body}" for ${seat} on ${d.name}`, async () => {
        const q = await queued(d, seat);
        return q.includes(body) ? q : null;
      });
    /** How often each session's connection has been closed: not once but where said. */
    const closed = () => [dev, rev, ops, qa].map((s) => s.closed());
    /** Every way a message goes between them, each body `when`'s. */
    const allWays = async (when: string) => {
      await sent(dev, "seat.rev", `${when}: dev to rev`);
      await sent(ops, "seat.qa", `${when}: ops to qa`);
      await sent(dev, "seat.ops", `${when}: dev to ops`);
      await sent(ops, "seat.dev", `${when}: ops to dev`);
      await sent(qa, "t.demo.news", `${when}: news from qa`);
      await arrives(box, "rev", `${when}: dev to rev`);
      await arrives(laptop, "qa", `${when}: ops to qa`);
      await arrives(laptop, "ops", `${when}: dev to ops`);
      await arrives(box, "dev", `${when}: ops to dev`);
      await arrives(box, "rev", `${when}: news from qa`);
    };

    await all.step("each computer's team in use by itself", async () => {
      await (await rev.client()).request("sub.add", { subject: "t.demo.news" });
      assert.equal(await dev.send("seat.rev", "waiting on box"), "ok");
      assert.equal(await ops.send("seat.qa", "waiting on laptop"), "ok");
    });
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await all.step("team shared from box, joined on laptop", async () => {
      const shared = await box.ok(["line", "share", "team"], { answers: SHARED });
      assert.match(shared.all, /dev/, "said which seats come along");
      await laptop.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
    });
    await all.step("the sessions go on, every way", async () => {
      await allWays("shared");
      assert.deepEqual(await queued(box, "rev"), [
        "waiting on box",
        "shared: dev to rev",
        "shared: news from qa",
      ]);
      assert.deepEqual(await queued(laptop, "qa"), ["waiting on laptop", "shared: ops to qa"]);
      assert.deepEqual(closed(), [0, 0, 0, 0], "their connections stay");
    });
    await all.step("laptop leaves team: its own two go on", async () => {
      await laptop.ok(["device", "lines", "remove", "team"]);
      await sent(ops, "seat.qa", "left: ops to qa");
      await arrives(laptop, "qa", "left: ops to qa");
      assert.deepEqual(closed(), [0, 0, 0, 0], "their connections stay");
    });
    await all.step("laptop joins again: every way again", async () => {
      await laptop.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      // laptop's two are new instances of their seats there: closed once, and the same seats
      // again by the same sessions, nothing claimed or registered anew.
      await allWays("again");
      assert.deepEqual(closed(), [0, 0, 1, 1]);
      assert.deepEqual(await queued(laptop, "qa"), [
        "waiting on laptop",
        "shared: ops to qa",
        "left: ops to qa",
        "again: ops to qa",
      ]);
      assert.deepEqual(await queued(laptop, "ops"), ["shared: dev to ops", "again: dev to ops"]);
    });
    all.done();
  });
});
