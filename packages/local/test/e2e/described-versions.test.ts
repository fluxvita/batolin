import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import { CONFIRMED, connected, hubUp, joined, localsUp, SHARED, seat } from "./steps.ts";

// Names and what things are for, of a seat (decision record 0057) and of a line (0058), while the
// hub's computer is on a released batolin that knows of neither, and once it is brought up to date.
// Every part a process of its own (devices.ts).

const OLD = "v0.3.0";

const seatOn = async (d: Device, name: string) =>
  (
    await d.json<{ seat: string; title: string | null; about: string | null }[]>(["status", "team"])
  ).find((s) => s.seat === name);
const lineOn = async (d: Device) => {
  const w = await d.json<{ title: string | null; about: string | null; pending: boolean }>([
    "line",
    "show",
    "team",
  ]);
  return [w.title, w.about, w.pending];
};

describe("names and descriptions, with an earlier batolin on the hub's computer", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if, with the earlier hub, a seat that has a name is not shown on the other computer, or
  // gets no message from there; if a line with a name cannot be shared or taken part in, or its
  // computer does not say that the others do not see the name; or if a change made on the other
  // computer is taken, or refused without saying which computer to bring up to date. Then, if one of
  // them is not there by itself once the hub's computer is.
  it(`the hub on ${OLD}: all goes on without them; brought up to date: there`, {
    timeout: 240_000,
    skip: withoutTag(OLD),
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const tablet = all.device("tablet");
    box.runs(released(all.root, OLD));
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop, tablet]);
    await hubUp(all, box, port);
    for (const d of [laptop, tablet]) await joined(all, box, d, port);

    await all.step("a line with a name, shared from laptop", async () => {
      await laptop.ok(["line", "init", "team"]);
      await laptop.ok(["line", "describe", "team", "--name", "Release", "-"], {
        input: "Ships the CLI.",
      });
      await laptop.ok(["line", "share", "team"], { answers: SHARED });
      await tablet.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      await all.wait("laptop says the others do not see it", async () =>
        (await lineOn(laptop))[2] === true ? true : null,
      );
      assert.deepEqual(await lineOn(laptop), ["Release", "Ships the CLI.", true]);
      assert.match((await laptop.ok(["line", "show", "team"])).stdout, /not on the hub yet/);
      assert.deepEqual(await lineOn(tablet), [null, null, false]);
    });
    await all.step("not changed on tablet: which computer to bring up to date", async () => {
      const r = await tablet.cli(["line", "describe", "team", "--name", "Mine"]);
      assert.notEqual(r.code, 0);
      assert.match(r.stderr, /on the hub's computer/);
    });
    await all.step("a seat with a name on laptop: on tablet without it", async () => {
      await seat(laptop, "api");
      await laptop.ok(["seat", "describe", "team:api", "--name", "API", "-"], {
        input: "Owns the public API.",
      });
      const there = await all.wait(
        "tablet shows it",
        async () => (await seatOn(tablet, "api")) ?? null,
      );
      assert.deepEqual([there.title, there.about], [null, null]);
      assert.equal((await seatOn(laptop, "api"))?.title, "API");
      const ops = await seat(tablet, "ops");
      await tablet.ok(["send", "api", "-", "--line", "team"], { ...ops, input: "over to you" });
      await all.wait("the message is on laptop", async () => {
        const q = await laptop.json<{ message: { body: string } }[]>([
          "queue",
          "api",
          "--line",
          "team",
        ]);
        return q.some((e) => e.message.body === "over to you") ? true : null;
      });
    });
    await all.step("this version's start on box", async () => {
      box.runs(null);
      box.also("./next-version.ts");
      const r = await box.cli(["start", "--yes"]);
      assert.equal(r.code, 0, r.all);
      for (const d of [box, laptop, tablet]) await connected(all, d);
    });
    await all.step("both there by themselves, on tablet too", async () => {
      for (const d of [tablet, laptop]) {
        await all.wait(`${d.name} has the line's`, async () =>
          JSON.stringify(await lineOn(d)) === '["Release","Ships the CLI.",false]' ? true : null,
        );
      }
      const there = await all.wait("tablet has the seat's", async () => {
        const s = await seatOn(tablet, "api");
        return s?.title === "API" ? s : null;
      });
      assert.equal(there.about, "Owns the public API.");
    });
    all.done();
  });
});
