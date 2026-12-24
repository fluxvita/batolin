import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { cloud, connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// A device away for a while, then the hub (5.10 "离线时", 5.11 "中枢不在线"), every part a process
// of its own (devices.ts): what was sent meanwhile, either way, arrives once when they are back,
// and seats on one computer go on between themselves without the hub.

describe("away and back, every part a process of its own", { skip: NOT_AMONG_FEW }, () => {
  // Fails if a message sent to a device whose local process is stopped does not reach it once
  // it runs again; if one sent without the hub, from either device, is refused, lost, or arrives
  // twice once the hub is back; if without the hub a message between two seats of one computer
  // does not arrive at once; or if either device does not connect again by itself.
  it("what was sent meanwhile arrives, once; one computer's own seats go on", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    const as = {
      dev: await seat(box, "dev"),
      dev2: await seat(box, "dev2"),
      ops: await seat(laptop, "ops"),
      ops2: await seat(laptop, "ops2"),
    };
    await all.wait("each shows the four seats", async () =>
      (await seats(box)).size === 4 && (await seats(laptop)).size === 4 ? true : null,
    );

    const send = async (d: Device, from: keyof typeof as, to: string, body: string) =>
      (await d.json<{ id: string }>(["send", to, "-"], { ...as[from], input: body })).id;
    /** The bodies queued for `to` on `d`, oldest first. */
    const queued = async (d: Device, to: string) =>
      (await d.json<{ message: { body: string } }[]>(["queue", to, "--line", "team"])).map((e) =>
        e.message.body.trim(),
      );
    const arrives = (d: Device, to: string, body: string) =>
      all.wait(`"${body}" for ${to} on ${d.name}`, async () => {
        const q = await queued(d, to);
        return q.includes(body) ? q : null;
      });

    await all.step(
      "laptop's local process stopped; a message to it waits, then arrives",
      async () => {
        await laptop.ok(["local", "stop"]);
        await send(box, "dev", "ops", "while laptop is off");
        await localsUp(all, [laptop]);
        await arrives(laptop, "ops", "while laptop is off");
      },
    );

    await all.step("the hub stopped: each computer's own seats go on", async () => {
      await connected(all, laptop);
      await box.ok(["hub", "stop"]);
      for (const d of [box, laptop]) {
        await all.wait(`${d.name} offline`, async () =>
          (await cloud(d)).state === "offline" ? true : null,
        );
      }
      await send(box, "dev", "dev2", "on box");
      await send(laptop, "ops", "ops2", "on laptop");
      assert.deepEqual(await queued(box, "dev2"), ["on box"]);
      assert.deepEqual(await queued(laptop, "ops2"), ["on laptop"]);
    });
    await all.step("sent to the other computer meanwhile: taken, not there yet", async () => {
      await send(laptop, "ops", "dev", "from laptop, no hub");
      await send(box, "dev", "ops", "from box, no hub");
      assert.deepEqual(await queued(box, "dev"), []);
      assert.deepEqual(await queued(laptop, "ops"), ["while laptop is off"]);
    });

    await all.step(
      "the hub on again: both back by themselves, each message there once",
      async () => {
        await box.ok(["hub", "start", "--allow-idle-sleep"]);
        await arrives(box, "dev", "from laptop, no hub");
        await arrives(laptop, "ops", "from box, no hub");
        // One more each way, behind the others: whatever was to come again has by then.
        await send(laptop, "ops", "dev", "last, from laptop");
        await send(box, "dev", "ops", "last, from box");
        assert.deepEqual(await arrives(box, "dev", "last, from laptop"), [
          "from laptop, no hub",
          "last, from laptop",
        ]);
        assert.deepEqual(await arrives(laptop, "ops", "last, from box"), [
          "while laptop is off",
          "from box, no hub",
          "last, from box",
        ]);
        assert.deepEqual(await queued(box, "dev2"), ["on box"]);
        assert.deepEqual(await queued(laptop, "ops2"), ["on laptop"]);
      },
    );
    all.done();
  });
});
