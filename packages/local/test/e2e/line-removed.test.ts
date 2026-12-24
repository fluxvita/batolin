import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import {
  CONFIRMED,
  cloud,
  connected,
  hubUp,
  joined,
  localsUp,
  PASSPHRASE,
  seat,
  seats,
  teamShared,
} from "./steps.ts";

// batolin line remove and line keep (4.13 "删除一条 line", decision record 0047), every part a
// process of its own (devices.ts). What the command says and refuses is in
// ../cli-line-remove.test.ts; two computers in the test's own process, and a line made again under
// the name, in ../hub/line-remove-elsewhere.test.ts.

/** The person says yes to the list, and confirms it on the hub. */
const REMOVED = [
  { when: /Remove it\? \[y\/N\] $/, type: "y" },
  { when: PASSPHRASE, type: PASS },
];

const lines = async (d: Device) =>
  (await d.json<{ line: string }[]>(["line", "ls"])).map((l) => l.line).sort();
/** The rules files of the lines removed on `d`, kept (4.13). */
const setAside = (d: Device) => {
  const dir = join(d.home, "removed");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};
const ending = async (d: Device) =>
  (await d.json<{ ending_lines: { line: string; by: string }[] }>(["local", "status"]))
    .ending_lines;
/** The bodies that wait for `name` on `line`, those of a seat. */
const waiting = async (d: Device, name: string, line = "team") =>
  (
    await d.json<{ message: { body: string; from: { kind: string } } }[]>([
      "queue",
      name,
      "--line",
      line,
    ])
  )
    .filter((e) => e.message.from.kind === "seat")
    .map((e) => e.message.body);

describe("a line removed, every part a process of its own", { skip: NOT_AMONG_FEW }, () => {
  // Fails if box's list leaves out a computer that has part in it, or that tablet is off, or a no
  // to it changes something; if team is left on box; if laptop does not say who removed it, lets a
  // session remove it there, or, its person keeping it, loses its seat or a message; or if tablet,
  // off meanwhile, does not hear of it when it is on again, clears it before its time, or not then.
  it("on box: laptop keeps it, tablet, off meanwhile, clears it when its time is up", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const tablet = all.device("tablet");
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop, tablet]);
    await hubUp(all, box, port);
    for (const d of [laptop, tablet]) await joined(all, box, d, port);
    await teamShared(all, box, laptop);
    await tablet.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
    const dev = await seat(box, "dev");
    const ops = await seat(laptop, "ops");
    await seat(tablet, "docs");
    await all.wait("box shows the others' seats", async () => {
      const s = await seats(box);
      return s.has("ops") && s.has("docs") ? true : null;
    });
    await box.ok(["send", "ops", "-", "--line", "team"], { ...dev, input: "still to be read" });
    await all.wait("it waits on laptop", async () =>
      (await waiting(laptop, "ops")).length === 1 ? true : null,
    );

    await all.step("tablet off; removed on box, by its list and the passphrase", async () => {
      await tablet.ok(["local", "stop"]);
      // Answered no, it only lists what would go: until the hub has seen tablet go.
      await all.wait("the list says that tablet is off", async () => {
        const no = await box.ok(["line", "remove", "team"], {
          answers: [{ when: /Remove it\? \[y\/N\] $/, type: "n" }],
        });
        assert.match(no.stderr, /nothing changed/);
        return /^ {4}tablet \(off now\)/m.test(no.stderr) ? true : null;
      });
      assert.deepEqual((await cloud(box)).lines, ["team"], "no: nothing gone");
      assert.ok((await seats(box)).has("dev"));
      const r = await box.ok(["line", "remove", "team"], { answers: REMOVED });
      assert.match(r.stderr, /^ {4}laptop: seat ops$/m);
      assert.match(r.stderr, /^ {4}tablet \(off now\): seat docs$/m);
      assert.deepEqual(await lines(box), []);
      assert.equal(setAside(box).length, 1, "its rules file kept");
      assert.deepEqual((await cloud(box)).lines, []);
    });
    await all.step("laptop: who removed it is said; kept by its person", async () => {
      await all.wait("laptop heard", async () =>
        (await ending(laptop)).length === 1 ? true : null,
      );
      const s = await laptop.ok(["status", "team"]);
      assert.match(s.all, /line team was removed on your computer .*batolin line keep team/s);
      const bySession = await laptop.cli(["line", "remove", "team", "--yes"], ops);
      assert.notEqual(bySession.code, 0, bySession.all);
      assert.ok((await lines(laptop)).includes("team"), "a session removes no line");
      await laptop.ok(["line", "keep", "team"]);
      assert.deepEqual(await ending(laptop), []);
      assert.ok((await seats(laptop)).has("ops"));
      assert.deepEqual(await waiting(laptop, "ops"), ["still to be read"]);
    });
    await all.step("tablet on again: it hears of it, and clears it in its time", async () => {
      tablet.also("./ends-soon.ts");
      await localsUp(all, [tablet]);
      await connected(all, tablet);
      await all.wait("tablet heard", async () =>
        (await ending(tablet)).length === 1 ? true : null,
      );
      assert.ok((await seats(tablet)).has("docs"), "not cleared at once");
      await all.wait("team cleared on tablet", async () =>
        (await lines(tablet)).includes("team") ? null : true,
      );
      assert.equal(setAside(tablet).length, 1);
      assert.ok((await lines(laptop)).includes("team"), "laptop's stays");
    });
    all.done();
  });

  // Fails if a removal cut short by a kill, at any of its steps, is not gone on with when the local
  // process is up again, to the same end; or if anything of another line goes with it.
  it("killed at each step: gone on with, another line as it was", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    await localsUp(all, [box]);
    const on = async (line: string, name: string) => {
      const r = await box.json<{ credential: string }>(["seat", "register", `${line}:${name}`]);
      return { env: { BATOLIN_CREDENTIAL: r.credential } };
    };
    await box.ok(["line", "init", "kept"]);
    const a = await on("kept", "a");
    await on("kept", "b");
    await box.ok(["send", "b", "-", "--line", "kept"], { ...a, input: "on the other line" });
    const STEPS = ["begun", "let_go", "cleared", "undeclared", "moved"] as const;
    for (const [i, step] of STEPS.entries()) {
      const line = `gone-${step.replace("_", "-")}`;
      await all.step(`killed at ${step}`, async () => {
        await box.ok(["line", "init", line]);
        const from = await on(line, "a");
        await on(line, "b");
        await box.ok(["send", "b", "-", "--line", line], { ...from, input: "goes" });
        const { pid } = await box.json<{ pid: number }>(["local", "status"]);
        await box.ok(["local", "stop"]);
        box.also("./dies-removing.ts", { BL_E2E_DIES_AT: step });
        const r = await box.cli(["line", "remove", line, "--yes"]);
        assert.notEqual(r.code, 0, r.all);
        box.also(null);
        await all.wait(`${line} gone`, async () =>
          (await lines(box)).includes(line) ? null : true,
        );
        assert.notEqual((await box.json<{ pid: number }>(["local", "status"])).pid, pid);
        await all.wait("its rules file set aside, once", async () =>
          setAside(box).length === i + 1 ? true : null,
        );
        assert.equal(existsSync(join(box.home, "lines", line)), false);
        const { stopped_removals } = await box.json<{ stopped_removals?: unknown[] }>([
          "local",
          "status",
        ]);
        assert.deepEqual(stopped_removals ?? [], []);
      });
    }
    assert.deepEqual(await lines(box), ["kept"]);
    assert.deepEqual(await waiting(box, "b", "kept"), ["on the other line"]);
    all.done();
  });

  // Fails if a hub of the earlier batolin is asked for what it cannot do and something goes all the
  // same, or it is not said what to do; or if a computer of the earlier batolin, its line removed
  // on another, loses its seat or a message.
  for (const old of ["the hub's computer", "the other computer"] as const) {
    it(`${old} on v0.2.2`, { timeout: 240_000, skip: withoutTag("v0.2.2") }, async (t) => {
      const all = devices(t);
      const box = all.device("box");
      const laptop = all.device("laptop");
      const earlier = old === "the hub's computer" ? box : laptop;
      earlier.runs(released(all.root, "v0.2.2"));
      const port = await freePort("127.0.0.1");
      await localsUp(all, [box, laptop]);
      await hubUp(all, box, port);
      await joined(all, box, laptop, port);
      await teamShared(all, box, laptop);
      const dev = await seat(box, "dev");
      await seat(laptop, "ops");
      await all.wait("box shows ops", async () => ((await seats(box)).has("ops") ? true : null));
      await box.ok(["send", "ops", "-", "--line", "team"], { ...dev, input: "kept" });
      await all.wait("it waits on laptop", async () =>
        (await waiting(laptop, "ops")).length === 1 ? true : null,
      );
      if (earlier === box) {
        const r = await laptop.cli(["line", "remove", "team"]);
        assert.notEqual(r.code, 0, r.all);
        assert.match(r.all, /cannot remove a line: nothing changed/);
        assert.match(r.all, /Upgrade batolin on the hub's computer first/);
        assert.deepEqual((await cloud(laptop)).lines, ["team"]);
      } else {
        await box.ok(["line", "remove", "team"], { answers: REMOVED });
        await all.wait("laptop out of team on the hub", async () =>
          (await cloud(laptop)).lines.length === 0 ? true : null,
        );
      }
      assert.ok((await seats(laptop)).has("ops"));
      assert.deepEqual(await waiting(laptop, "ops"), ["kept"]);
      all.done();
    });
  }
});
