import assert from "node:assert/strict";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// A computer's addresses change while it is connected to its hub (5.10), every part a process of
// its own (devices.ts); laptop's network is a made-up one the test changes (own-network.ts).

/** Longer than a look at the addresses is apart (cloud-link.ts CHECK_MS), with a wide margin. */
const LOOKED_MS = 5_000;

describe("a computer's addresses change, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if laptop's open connection to the hub is dropped when an address it does not use comes,
  // changes or goes (macOS changes awdl0's every few minutes); or if it is kept, or not made again
  // by itself, when the address it goes from is gone; or if a message sent then does not arrive.
  it("another's: the connection stays; its own: made again at once", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const file = join(all.root, "laptop-network.json");
    const network = (o: Record<string, string>) => {
      // Put in place whole: half a list read by a process would be no address at all.
      writeFileSync(`${file}.new`, JSON.stringify(o));
      renameSync(`${file}.new`, file);
    };
    network({ en0: "192.168.77.2", awdl0: "fe80::1" });
    laptop.also("./own-network.ts", { BL_E2E_NETWORK: file });
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    const dev = await seat(box, "dev");
    const ops = await seat(laptop, "ops");
    await all.wait("each shows the other's seat", async () =>
      (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
    );
    const link = async () =>
      (
        await laptop.json<{ cloud: { state: string; last_connected_at: string } }>([
          "local",
          "status",
        ])
      ).cloud;
    const eachWay = async (when: string) => {
      for (const [from, as, to, name] of [
        [box, dev, laptop, "ops"],
        [laptop, ops, box, "dev"],
      ] as [Device, typeof dev, Device, string][]) {
        await from.ok(["send", name, "-"], { ...as, input: when });
        await all.wait(`"${when}" for ${name}`, async () => {
          const q = await to.json<{ message: { body: string } }[]>([
            "queue",
            name,
            "--line",
            "team",
          ]);
          return q.some((e) => e.message.body === when) ? true : null;
        });
      }
    };

    const before = await link();
    await all.step("addresses it does not use come, change and go", async () => {
      for (const others of [{ awdl0: "fe80::2" }, { awdl0: "fe80::3", utun4: "10.8.0.2" }, {}]) {
        network({ en0: "192.168.77.2", ...others });
        await new Promise((r) => setTimeout(r, LOOKED_MS));
        assert.deepEqual(await link(), before, `with ${JSON.stringify(others)}`);
      }
      await eachWay("another's changed");
    });
    await all.step("its own changes", async () => {
      network({ en0: "192.168.77.3" });
      await all.wait("connected anew", async () => {
        const now = await link();
        return now.state === "connected" && now.last_connected_at !== before.last_connected_at
          ? true
          : null;
      });
      await eachWay("its own changed");
    });
    all.done();
  });
});
