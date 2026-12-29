import assert from "node:assert/strict";
import { it } from "node:test";
import { MIGRATIONS } from "../../src/local/store/schema.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { LATEST, released, withoutTag } from "./release.ts";
import {
  CONFIRMED,
  cloud,
  connected,
  hubUp,
  joined,
  localsUp,
  SHARED,
  seat,
  seats,
  teamShared,
} from "./steps.ts";

// What a device keeps of its hub, taken over from a released batolin (#529: it is kept by hub from
// 0.5.0 on, for every device, also one in a single hub). The released version itself makes it, run
// from its tag; the hub on the other computer stays the released one's all along.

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

// The release before this; and v0.4.2, the last to keep it for one hub alone.
for (const tag of [...new Set([LATEST, "v0.4.2"])]) {
  // Fails if a message written while the hub was away, and not sent before the update, is lost by it
  // or goes twice; if the line, the seats of either computer or who this is are; or if a line this
  // computer had left, or one removed for all, is taken part in again.
  // Or if the released version, put back after that, does more with a store it does not know than
  // say so: what was there has to be there still for the version that does. With no step to the
  // store since, it is one it knows: it goes on with it, all of it there.
  it(`from ${tag}: what waited for the hub goes once, a line left stays left; and back`, {
    skip: NOT_AMONG_FEW || withoutTag(tag),
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    const old = released(all.root, tag);
    for (const d of [box, laptop]) d.runs(old);
    const lines = async () => (await cloud(laptop)).lines.toSorted();

    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    const dev = await seat(box, "dev");
    const ops = await seat(laptop, "ops");
    await all.step("two more lines: one left by laptop, one removed for all", async () => {
      for (const line of ["left", "gone"]) {
        await box.ok(["line", "init", line]);
        await box.ok(["line", "share", line], { answers: SHARED });
        await laptop.ok(["device", "lines", "add", line], { answers: CONFIRMED });
      }
      await laptop.ok(["device", "lines", "remove", "left"]);
      await box.ok(["line", "remove", "gone", "--yes"], { answers: CONFIRMED });
      await all.wait("laptop in team alone", async () =>
        (await lines()).join() === "team" ? true : null,
      );
      await all.wait("laptop sees dev", async () => ((await seats(laptop)).has("dev") ? 1 : null));
    });

    await all.step("the hub away: a message waits on laptop", async () => {
      await box.ok(["hub", "stop"]);
      await all.wait("laptop offline", async () =>
        (await cloud(laptop)).state === "connected" ? null : true,
      );
      await laptop.ok(["send", "dev", "-"], { ...ops, input: "written while it was away" });
      assert.deepEqual(await queued(box, "dev"), []);
    });

    await all.step("this version on laptop, the hub still away", async () => {
      await laptop.ok(["local", "stop"]);
      laptop.runs(null);
      await laptop.ok(["line", "ls"]);
      assert.deepEqual(await lines(), ["team"]);
      const there = await seats(laptop);
      assert.deepEqual([...there.keys()].sort(), ["dev", "ops"]);
      await laptop.ok(["send", "dev", "-"], { ...ops, input: "written after the update" });
    });

    await all.step("the hub back: both there, once, in order", async () => {
      await box.ok(["hub", "start", "--allow-idle-sleep"]);
      for (const d of [box, laptop]) await connected(all, d);
      const wanted = ["written while it was away", "written after the update"];
      await all.wait("both for dev", async () =>
        (await queued(box, "dev")).length >= 2 ? true : null,
      );
      await box.ok(["send", "ops", "-"], { ...dev, input: "and back" });
      await all.wait("one for ops", async () =>
        (await queued(laptop, "ops")).length > 0 ? 1 : null,
      );
      assert.deepEqual(await queued(box, "dev"), wanted);
      assert.deepEqual(await queued(laptop, "ops"), ["and back"]);
      assert.deepEqual(await lines(), ["team"], "none taken part in again");
    });

    const then = (await import(`${old}local/store/schema.ts`)) as { MIGRATIONS: readonly string[] };
    const knows = then.MIGRATIONS.length === MIGRATIONS.length;
    const does = knows ? "goes on with it" : "says what is wrong, and leaves it";
    await all.step(`${tag} again on laptop: ${does}`, async () => {
      await laptop.ok(["local", "stop"]);
      laptop.runs(old);
      const r = await laptop.cli(["status", "team"]);
      if (knows) {
        assert.equal(r.code, 0, r.all);
        await connected(all, laptop);
        assert.deepEqual(await lines(), ["team"]);
        assert.deepEqual(await queued(laptop, "ops"), ["and back"]);
        await laptop.ok(["local", "stop"]);
      } else {
        assert.notEqual(r.code, 0, r.all);
        assert.match(r.all, /newer/, r.all);
      }
      laptop.runs(null);
      await laptop.ok(["line", "ls"]);
      await connected(all, laptop);
      assert.deepEqual(await lines(), ["team"]);
      assert.deepEqual(await queued(laptop, "ops"), ["and back"]);
    });
    all.done();
  });
}
