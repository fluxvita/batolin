import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { alive } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import { cloud, connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// batolin updated on the hub's computer (4.13 start, 5.11 "升级"), every part a process of its own
// (devices.ts): released versions themselves, run from their tags (release.ts), are up on both
// computers; then this version's start on box.

/** What next-version.ts has the new batolin say (its own NEXT: loading it here would hook this). */
const NEXT = "99.0.0";

interface Hub {
  running: boolean;
  pid: number;
  version?: string | null;
  listen: string[];
  fingerprint: string;
  network_id: string;
  epoch: number;
}

describe("this version's start on the hub's computer, over a released one running", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if start leaves the earlier hub or local process running, or the hub it starts is not
  // this version's, or is another network, address or certificate; if laptop, its batolin still
  // the earlier one, does not connect again by itself; or if a message taken from either computer
  // while all this went on is lost, arrives twice or out of order, or laptop's were refused.
  // `stuck`: a third computer is gone just as the hub ends its connection, which keeps a hub before
  // 0.7.2 for good (#1249). Then it fails too if the old hub is not ended, once it has had its time.
  for (const [tag, stuck] of [
    ["v0.7.1", true],
    ["v0.6.1", true],
    "v0.7.3",
    "v0.7.2",
    "v0.7.1",
    "v0.7.0",
    "v0.6.0",
    "v0.6.1",
    "v0.5.1",
    "v0.5.0",
    "v0.4.2",
    "v0.4.1",
    "v0.4.0",
    "v0.3.0",
    "v0.2.4",
    "v0.2.3",
    "v0.2.2",
    "v0.2.1",
    "v0.2.0",
  ].map((o) => (typeof o === "string" ? [o, false] : o) as [string, boolean])) {
    const kept = stuck ? ", which waits for a device that is gone" : "";
    it(`over ${tag}${kept}: the hub replaced, the other computer back, no message lost`, {
      timeout: 240_000,
      skip: withoutTag(tag),
    }, async (t) => {
      const all = devices(t);
      const box = all.device("box");
      const laptop = all.device("laptop");
      const port = await freePort("127.0.0.1");
      const old = released(all.root, tag);
      for (const d of [box, laptop]) d.runs(old);
      const local = async (d: Device) =>
        d.json<{ pid: number; version: string }>(["local", "status"]);
      const hub = async () => box.json<Hub>(["hub", "status"]);

      await localsUp(all, [box, laptop]);
      await hubUp(all, box, port);
      await joined(all, box, laptop, port);
      await teamShared(all, box, laptop);
      if (stuck) {
        const gone = all.device("gone");
        gone.runs(old);
        gone.also("./never-ends.ts");
        await localsUp(all, [gone]);
        await joined(all, box, gone, port);
      }
      const dev = await seat(box, "dev");
      const ops = await seat(laptop, "ops");
      await all.wait("each shows the other's seat", async () =>
        (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
      );
      const before = await all.step(`${tag} running on both`, async () => {
        const was = { hub: await hub(), box: await local(box), laptop: await local(laptop) };
        assert.deepEqual([was.box.version, was.laptop.version], [tag.slice(1), tag.slice(1)]);
        return was;
      });

      /** What `from` sent and was told is taken, one after the other until `stop`. */
      const sending = (from: Device, as: typeof dev, to: string, stop: () => boolean) => {
        const taken: string[] = [];
        const refused: string[] = [];
        const done = (async () => {
          for (let n = 0; !stop() || n < 3; n++) {
            const body = `${from.name} ${n}`;
            const r = await from.cli(["send", to, "-"], { ...as, input: body });
            if (r.code === 0) taken.push(body);
            else refused.push(`${body}: ${r.all.trim()}`);
          }
        })();
        return { taken, refused, done };
      };
      let started = false;
      const fromBox = sending(box, dev, "ops", () => started);
      const fromLaptop = sending(laptop, ops, "dev", () => started);

      box.runs(null);
      box.also("./next-version.ts");
      await all.step("this version's start on box", async () => {
        const at = Date.now();
        const r = await box.cli(["start", "--yes", "--line", "team"], { ms: 120_000 });
        started = true;
        t.diagnostic(`start took ${Math.round((Date.now() - at) / 1000)} s`);
        const ended = /^hub: the old one \(pid \d+\) did not stop by itself and was ended/m;
        assert.equal(ended.test(r.all), stuck, r.all);
        await Promise.all([fromBox.done, fromLaptop.done]);
        assert.equal(r.code, 0, `start:\n${r.all}`);
        assert.doesNotMatch(r.all, /^(claude|agy|dsh): \//m, "no program of the user's hosts run");
        const now = await hub();
        assert.equal(now.running, true);
        assert.equal(now.version, NEXT, "the hub is this version's");
        assert.notEqual(now.pid, before.hub.pid);
        assert.equal(alive(before.hub.pid), false, "the earlier hub gone");
        for (const k of ["listen", "fingerprint", "network_id", "epoch"] as const) {
          assert.deepEqual(now[k], before.hub[k], k);
        }
        assert.equal((await local(box)).version, NEXT);
        assert.equal(alive(before.box.pid), false, "the earlier local process gone");
      });

      await all.step("laptop back by itself, its batolin as it was", async () => {
        await connected(all, box);
        await connected(all, laptop);
        assert.deepEqual(await local(laptop).then((s) => [s.pid, s.version]), [
          before.laptop.pid,
          tag.slice(1),
        ]);
        assert.deepEqual((await cloud(laptop)).lines, ["team"]);
      });

      await all.step("each message taken there once, in order", async () => {
        const last = "the last one";
        await box.ok(["send", "ops", "-"], { ...dev, input: last });
        await laptop.ok(["send", "dev", "-"], { ...ops, input: last });
        const queued = async (d: Device, to: string) =>
          (
            await d.json<{ message: { body: string; from: { kind: string } } }[]>([
              "queue",
              to,
              "--line",
              "team",
            ])
          )
            .filter((e) => e.message.from.kind === "seat")
            .map((e) => e.message.body);
        for (const [d, to, s] of [
          [laptop, "ops", fromBox],
          [box, "dev", fromLaptop],
        ] as const) {
          const got = await all.wait(`the last one for ${to}`, async () => {
            const q = await queued(d, to);
            return q.includes(last) ? q : null;
          });
          assert.deepEqual(got, [...s.taken, last], `for ${to}; refused: ${s.refused.join("\n")}`);
        }
        // laptop's own batolin did not change: it takes every message, the hub there or not.
        assert.deepEqual(fromLaptop.refused, []);
        t.diagnostic(
          `sent meanwhile: ${fromBox.taken.length} from box (${fromBox.refused.length} refused), ${fromLaptop.taken.length} from laptop`,
        );
        for (const r of fromBox.refused) t.diagnostic(`refused on box: ${r}`);
      });
      all.done();
    });
  }
});
