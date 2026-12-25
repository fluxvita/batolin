import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// A LAN hub handed over to a device whose batolin is a later one (5.11, decision record 0040),
// every part a process of its own (devices.ts): refused before anything is submitted, the hub
// serving on. hub accept is not here: it takes no loopback address (../hub/accept.test.ts,
// ../hub/acceptance-chain.test.ts).

interface HubState {
  running: boolean;
  epoch: number;
  moved_away: unknown;
}

describe("a hand-over between different batolin versions, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if the hub is handed over to a device whose hub storage is another version's, or the
  // refusal does not name the device to upgrade first; if anything is left of it (a proposal, a
  // hub no longer serving, a message not getting through); or if, the versions equal again, the
  // same command does not submit and confirm the hand-over.
  it("refused, naming who upgrades; the hub serves on; equal again, it goes ahead", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    laptop.also("./newer.ts");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    const dev = await seat(box, "dev");
    const ops = await seat(laptop, "ops");

    const hub = async () => {
      const s = await box.json<HubState>(["hub", "status"]);
      return { running: s.running, epoch: s.epoch, moved_away: s.moved_away };
    };
    const serving = { running: true, epoch: 1, moved_away: null };
    /** A message each way between the two devices: the hub passes them on. */
    const passesOn = async (when: string) => {
      await all.wait("each shows the other's seat", async () =>
        (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
      );
      for (const [from, as, to, toAs, name] of [
        [box, dev, laptop, ops, "ops"],
        [laptop, ops, box, dev, "dev"],
      ] as [Device, typeof dev, Device, typeof ops, string][]) {
        const { id } = await from.json<{ id: string }>(["send", name, "-"], { ...as, input: when });
        await all.wait(`"${when}" on ${to.name}`, async () =>
          (await to.cli(["msg", "get", id, "--json"], toAs)).code === 0 ? true : null,
        );
      }
    };

    await all.step("to a later batolin: refused, box to be upgraded", async () => {
      const r = await box.cli(["hub", "handover", "laptop", "--json"]);
      assert.equal(r.code, 1, r.all);
      assert.match(r.all, /schema_mismatch/);
      assert.match(r.all, /upgrade batolin on [^:;]+ first/);
      const named = /upgrade batolin on [\\"]*([^:;"\\]+)[\\"]* first/.exec(r.all)?.[1];
      const self = (await box.json<{ name: string; self: boolean }[]>(["device", "list"])).find(
        (d) => d.self,
      );
      assert.equal(named, self?.name, "the hub's own device, whose batolin is the earlier one");
    });
    await all.step("nothing of it left: the hub serves on", async () => {
      assert.deepEqual(await hub(), serving);
      await passesOn("after the refusal");
    });

    await all.step("laptop's batolin the same as box's", async () => {
      await laptop.ok(["local", "stop"]);
      laptop.also(null);
      await localsUp(all, [laptop]);
      await connected(all, laptop);
    });
    await all.step(
      "the same command: submitted, confirmed on box, laptop's to accept",
      async () => {
        const r = await box.ok(["hub", "handover", "laptop"], { answers: CONFIRMED });
        assert.match(r.stderr, /Confirmed here\. .*: batolin hub accept/);
        assert.deepEqual(await hub(), serving, "until laptop accepts, the hub here");
        await passesOn("while laptop has not accepted");
      },
    );
    all.done();
  });
});
