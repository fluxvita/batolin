import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { type DshWindow, dshWindow, fakeDsh } from "./fake-dsh.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { type HostSession, host } from "./host.ts";
import {
  CONFIRMED,
  cloud,
  connected,
  hubUp,
  joined,
  localsUp,
  seat,
  seats,
  teamShared,
} from "./steps.ts";

// Sessions that join a seat explicitly (4.2 "加入记录", 4.13 "加入", 0045), every part a process of
// its own: batolin's (devices.ts), and each session of a stand-in host (host.ts), which runs the
// commands itself, so that whose they are is told as it is in use, by process. The sessions' names
// are plain titles: nothing here is a seat by its name.
//
// The seats of a released batolin, taken over by this one: upgrade-seats.test.ts.

interface Seat {
  seat: string;
  instance: string | null;
  session_id: string | null;
  same_name: { session_id: string }[];
}

async function oneComputer(t: TestContext, also?: string) {
  const all = devices(t);
  const box = all.device("box");
  if (also !== undefined) box.also(also);
  await box.ok(["line", "init", "team"]);
  const h = await host(t, box);
  const seat = async (name: string) =>
    (await box.json<Seat[]>(["status", "team"])).find((s) => s.seat === name);
  /** The session that is the seat now, once it is `id` (null: none). */
  const held = (name: string, id: string | null) =>
    all.wait(`${name} held by ${id ?? "nobody"}`, async () => {
      const s = await seat(name);
      return s !== undefined && s.session_id === id ? s : null;
    });
  /** Two more lists of its sessions told and judged: what would have come of them has. */
  const listed = async () => {
    for (let i = 0; i < 2; i++) await h.list();
  };
  return { all, box, h, seat, held, listed };
}

const bodies = async (d: Device, name: string) =>
  (
    await d.json<{ message: { body: string; from: { kind: string } } }[]>([
      "queue",
      name,
      "--line",
      "team",
    ])
  )
    .filter((e) => e.message.from.kind === "seat")
    .map((e) => e.message.body);

describe("a session that joined a seat, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  const register = (s: HostSession, name: string) => s.ok(["seat", "register", `team:${name}`]);

  // Fails if the session, closed and resumed by its id, is not its seat again by itself; if what
  // was sent to it meanwhile is not there; or if any of this fails once batolin itself was stopped
  // and started again while it was closed.
  it("closed and resumed: its seat again, what came meanwhile there; batolin restarted too", {
    timeout: 120_000,
  }, async (t) => {
    const { all, box, h, held } = await oneComputer(t);
    const ops = await h.open("s-ops", "running the tests");
    await register(ops, "ops");
    let dev = await h.open("s-dev", "fixing the login");
    await register(dev, "dev");
    let last = (await held("dev", "s-dev")).instance;
    for (const [n, restarted] of [false, true].entries()) {
      await all.step(
        restarted ? "closed, batolin restarted, resumed" : "closed, resumed",
        async () => {
          await dev.close();
          await held("dev", null);
          await ops.ok(["send", "dev", "-"], `while closed ${n}`);
          if (restarted) {
            await box.ok(["local", "stop"]);
            await box.ok(["line", "ls"]);
            await h.attach();
            await held("ops", "s-ops");
          }
          dev = await h.open("s-dev", "fixing the login");
          const now = await held("dev", "s-dev");
          assert.notEqual(now.instance, last, "a new instance of it");
          last = now.instance;
          assert.ok((await bodies(box, "dev")).includes(`while closed ${n}`));
          // As the seat: what it sends is from dev.
          await dev.ok(["send", "ops", "-"], `back ${n}`);
          assert.ok((await bodies(box, "ops")).includes(`back ${n}`));
        },
      );
    }
    all.done();
  });

  // Fails if a copy of the session (another id and process, the same name) gets its seat, while it
  // is open or once it is closed.
  it("a copy of it does not take its seat along", { timeout: 120_000 }, async (t) => {
    const { all, h, held, listed } = await oneComputer(t);
    const dev = await h.open("s-dev", "fixing the login");
    await register(dev, "dev");
    const was = await held("dev", "s-dev");
    await h.open("s-copy", "fixing the login");
    await listed();
    assert.equal((await held("dev", "s-dev")).instance, was.instance);
    await dev.close();
    await listed();
    await held("dev", null);
    await h.open("s-dev", "fixing the login");
    await held("dev", "s-dev");
    all.done();
  });

  // Fails if a session closed long since, its seat another's by now, gets the seat back when it is
  // opened again: from the other, or once the other is closed.
  it("another took the seat meanwhile: opened again, it is not that seat", {
    timeout: 120_000,
  }, async (t) => {
    const { all, h, held, listed } = await oneComputer(t, "./settled-soon.ts");
    const dev = await h.open("s-dev", "fixing the login");
    await register(dev, "dev");
    await dev.close();
    await held("dev", null);
    const other = await h.open("s-other", "the login, once more");
    await register(other, "dev");
    await listed();
    await h.open("s-dev", "fixing the login");
    await listed();
    await held("dev", "s-other");
    await other.close();
    await listed();
    await held("dev", null);
    all.done();
  });
});

describe("a session that joined a seat of a shared line", { skip: NOT_AMONG_FEW }, () => {
  // Fails if laptop's session, closed and resumed while the hub is off, is not its seat again; if a
  // message then does not go each way once the hub is back; or if, laptop out of the line while the
  // session was closed, it is that seat when opened again: then, or once laptop is in it again.
  it("resumed with the hub off, then each way; not once its computer left the line", {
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
    const [onBox, onLaptop] = [await host(t, box), await host(t, laptop)];
    const dev = await onBox.open("s-dev", "fixing the login");
    await dev.ok(["seat", "register", "team:dev"]);
    let ops = await onLaptop.open("s-ops", "running the tests");
    await ops.ok(["seat", "register", "team:ops"]);
    const holder = async () =>
      (await laptop.json<Seat[]>(["status", "team"])).find((s) => s.seat === "ops")?.session_id ??
      null;
    const reach = (d: Device, name: string, body: string) =>
      all.wait(`"${body}" for ${name}`, async () =>
        (await bodies(d, name)).includes(body) ? true : null,
      );

    await all.step("closed; the hub stopped; resumed", async () => {
      await all.wait("each shows the other's seat", async () =>
        (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
      );
      await ops.close();
      await all.wait("ops held by nobody", async () => ((await holder()) === null ? true : null));
      await box.ok(["hub", "stop"]);
      await all.wait("laptop offline", async () =>
        (await cloud(laptop)).state !== "connected" ? true : null,
      );
      ops = await onLaptop.open("s-ops", "running the tests");
      await all.wait("ops held again", async () => ((await holder()) === "s-ops" ? true : null));
    });
    await all.step("the hub back: a message each way", async () => {
      await box.ok(["hub", "start"]);
      for (const d of [box, laptop]) await connected(all, d);
      await ops.ok(["send", "dev", "-"], "from ops");
      await reach(box, "dev", "from ops");
      await dev.ok(["send", "ops", "-"], "from dev");
      await reach(laptop, "ops", "from dev");
    });
    await all.step("laptop out of the line while it is closed, and in again", async () => {
      await ops.close();
      await laptop.ok(["device", "lines", "remove", "team"]);
      await onLaptop.open("s-ops", "running the tests");
      for (let i = 0; i < 2; i++) await onLaptop.list();
      assert.equal(await holder(), null, "laptop out of the line");
      await laptop.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      for (let i = 0; i < 2; i++) await onLaptop.list();
      await dev.ok(["status"]);
      assert.equal(await holder(), null, "laptop in it again");
    });
    all.done();
  });
});

describe("batolin join and leave, in a session of its own process", { skip: NOT_AMONG_FEW }, () => {
  const join = (s: HostSession, name: string) => s.ok(["join", `team:${name}`]);

  // Fails if join does not make the session the seat, or prints a credential into the
  // conversation; if a line mistyped is made, or the one meant is not said; or if it does
  // anything in a terminal, where no session runs it.
  it("joined; a mistyped line is not made; not for a terminal", { timeout: 120_000 }, async (t) => {
    const { all, box, h, held } = await oneComputer(t);
    const s = await h.open("s-dev", "fixing the login");
    const wrong = await s.cli(["join", "taem:dev"]);
    assert.notEqual(wrong.code, 0, wrong.all);
    assert.match(wrong.all, /\bteam\b/, "the line meant is said");
    const lines = async () =>
      (await box.json<{ line: string }[]>(["line", "ls"])).map((l) => l.line);
    assert.ok(!(await lines()).includes("taem"));
    assert.doesNotMatch(await join(s, "dev"), /\bbt1\./, "no credential");
    await held("dev", "s-dev");
    const person = await box.cli(["join", "team:rev"]);
    assert.equal(person.code, 2, person.all);
    await s.ok(["join", "fresh:dev", "--new-line"]);
    assert.ok((await lines()).includes("fresh"));
    all.done();
  });

  // Fails if a session that joins a seat another has is not told so and left waiting (exit 0), if
  // those waiting do not take the seat in the order they came, once it is closed; or if one that
  // left the queue takes it all the same.
  it("the seat another's: waits its turn, first come first; one that leaves the queue does not", {
    timeout: 120_000,
  }, async (t) => {
    const { all, h, seat, held, listed } = await oneComputer(t);
    const [a, b, c, d] = [
      await h.open("s-a", "one"),
      await h.open("s-b", "two"),
      await h.open("s-c", "three"),
      await h.open("s-d", "four"),
    ];
    await join(a, "dev");
    for (const s of [b, c, d]) await join(s, "dev");
    assert.equal((await held("dev", "s-a")).session_id, "s-a");
    assert.deepEqual(
      (await seat("dev"))?.same_name.map((s) => s.session_id),
      ["s-b", "s-c", "s-d"],
    );
    await b.ok(["leave"]);
    await a.close();
    await held("dev", "s-c");
    await c.close();
    await held("dev", "s-d");
    await d.close();
    await listed();
    await held("dev", null);
    all.done();
  });

  // Fails if leave does not end the session's seat, or loses what waits in its queue; if the
  // session is that seat again without joining: at the next list, or closed and resumed; or if
  // joining again does not make it so.
  it("left: not that seat again until it joins, closed and resumed too; the queue stays", {
    timeout: 120_000,
  }, async (t) => {
    const { all, box, h, held, listed } = await oneComputer(t);
    const ops = await h.open("s-ops", "running the tests");
    await join(ops, "ops");
    let dev = await h.open("s-dev", "fixing the login");
    await join(dev, "dev");
    await dev.ok(["leave"]);
    await held("dev", null);
    await ops.ok(["send", "dev", "-"], "after it left");
    await listed();
    await held("dev", null);
    await dev.close();
    dev = await h.open("s-dev", "fixing the login");
    await listed();
    await held("dev", null);
    await join(dev, "dev");
    await held("dev", "s-dev");
    assert.deepEqual(await bodies(box, "dev"), ["after it left"]);
    all.done();
  });

  // Fails if a seat a person unregisters comes back by itself while its session is open: by the
  // session's name, at one of the next lists, or once batolin was stopped and started, or the
  // session closed and resumed (it did, 2026-12-26). Or if it stays gone for good: joined, or named
  // anew, the session is a seat again.
  it("unregistered: not a seat again by its name, by itself", { timeout: 120_000 }, async (t) => {
    const { all, box, h, seat, held, listed } = await oneComputer(t);
    let fe = await h.open("s-fe", "team:fe");
    await held("fe", "s-fe");
    const dev = await h.open("s-dev", "fixing the login");
    await join(dev, "dev");
    const said = await box.ok(["seat", "unregister", "fe", "--line", "team"]);
    assert.equal(
      said.stdout,
      "unregistered seat fe; its session “team:fe” is no seat any more, and its name does not make it one again. To have it back as fe, run in it: batolin join team:fe. It keeps its name: give it another title there to tell the two apart\n",
    );
    await box.ok(["seat", "unregister", "dev", "--line", "team"]);
    const gone = async (when: string) => {
      for (let i = 0; i < 3; i++) await listed();
      assert.equal(await seat("fe"), undefined, `fe, ${when}`);
      assert.equal(await seat("dev"), undefined, `dev, ${when}`);
    };
    await gone("at the next lists");
    // Said beside the seats, as it is: the person removed it, the session did not leave.
    const status = await box.ok(["status", "team"]);
    assert.match(
      status.stdout,
      /session “team:fe” is named like a seat, and is none: the seat was removed on \d+ \w+, and what waited for it is gone: batolin join team:fe in it makes the seat anew/,
    );
    await box.ok(["local", "stop"]);
    await box.ok(["line", "ls"]);
    await h.attach();
    await gone("batolin started again");
    await fe.close();
    fe = await h.open("s-fe", "team:fe");
    await gone("closed and resumed");
    await fe.rename("team:web");
    await held("web", "s-fe");
    await join(dev, "dev");
    await held("dev", "s-dev");
    all.done();
  });

  // Fails if a session that is named for a seat and is none is not told apart, for each way it can
  // come to that, after it was closed and resumed and batolin started again; if a person's no does
  // not last so long; if it goes on once the session is that seat again, or named otherwise. Or if
  // one that was only closed is told apart, or asked: it is its seat again, with nothing said.
  it("named for a seat it is not: left, removed, given away; not one only closed", {
    timeout: 180_000,
  }, async (t) => {
    const { all, box, h, held, listed } = await oneComputer(t);
    const was = async (id: string) => {
      const r = await box.json<{ sessions: { session_id: string; was_seat?: object }[] }>([
        "session",
        "ls",
      ]);
      const it = r.sessions.find((x) => x.session_id === id);
      assert.ok(it !== undefined, `${id} is listed`);
      return (it.was_seat ?? null) as Record<string, unknown> | null;
    };
    const names = ["left", "gone", "given", "kept"] as const;
    const open = new Map<string, HostSession>();
    for (const n of names) {
      open.set(n, await h.open(`s-${n}`, `team:${n}`));
      await held(n, `s-${n}`);
    }
    const it = (n: (typeof names)[number]) => open.get(n) as HostSession;
    const other = await h.open("s-other", "running the tests");
    await it("left").ok(["leave"]);
    await other.ok(["join", "team:ops"]);
    await other.ok(["send", "left", "-"], "after it left");
    await box.ok(["seat", "unregister", "gone", "--line", "team"]);
    await h.open("s-new", "writing the notes");
    await box.ok(["seat", "rebind", "given", "s-new", "--line", "team"]);
    const again = async (restart: boolean) => {
      for (const n of names) await it(n).close();
      if (restart) {
        await box.ok(["local", "stop"]);
        await box.ok(["line", "ls"]);
        await h.attach();
      }
      for (const n of names) open.set(n, await h.open(`s-${n}`, `team:${n}`));
      await listed();
    };
    for (const restart of [false, true]) {
      await again(restart);
      const at = restart ? "batolin started again" : "closed and resumed";
      const told = await Promise.all(names.map((n) => was(`s-${n}`)));
      assert.deepEqual(
        told.map((w) => w && [w["seat"], w["reason"], w["held"], w["waiting"]]),
        [
          ["left", "left", false, 1],
          ["gone", "unregistered", false, null],
          ["given", "rebound", true, 0],
          null,
        ],
        at,
      );
      await held("kept", "s-kept");
      await held("left", null);
    }
    const status = (await box.ok(["status", "team"])).stdout;
    assert.match(status, /“team:left” is named like a seat, and is none: it left on /);
    assert.doesNotMatch(status, /“team:kept”/);
    // No: not asked again, over the same. The seat is still to be had.
    const no = await it("gone").ok(["leave"]);
    assert.match(no, /stays no seat, and is not asked again/);
    await again(true);
    assert.equal((await was("s-gone"))?.["asked_no_more"], true);
    assert.equal((await was("s-left"))?.["asked_no_more"], false);
    // Yes: the seat, and what waited for it.
    await it("left").ok(["join", "team:left"]);
    await held("left", "s-left");
    assert.equal(await was("s-left"), null);
    assert.deepEqual(await bodies(box, "left"), ["after it left"]);
    await it("gone").rename("notes");
    assert.equal(await was("s-gone"), null, "named otherwise");
    all.done();
  });

  // Fails if the seat is there again once its session is opened, by any way it came to be the seat and
  // whether its window was open as the seat was removed; if that does not last over batolin started
  // again; or if the session is not told why.
  it("a seat removed stays removed: joined or named so, open or closed, given away while closed", {
    timeout: 180_000,
  }, async (t) => {
    const { all, box, h, seat, held, listed } = await oneComputer(t);
    const names = ["joined-open", "joined-closed", "named-open", "named-closed", "given"] as const;
    const open = new Map<string, HostSession>();
    const it = (n: string) => open.get(n) as HostSession;
    for (const n of names) {
      const joins = n.startsWith("joined") || n === "given";
      // One that joins is named for the seat only after: its own word made it that.
      open.set(n, await h.open(`s-${n}`, joins ? "notes" : `team:${n}`));
      if (joins) {
        await it(n).ok(["join", `team:${n}`]);
        await it(n).rename(`team:${n}`);
      }
      await held(n, `s-${n}`);
    }
    for (const n of ["joined-closed", "named-closed", "given"]) {
      await it(n).close();
      open.delete(n);
    }
    await listed();
    await h.open("s-other", "writing the notes");
    await box.ok(["seat", "rebind", "given", "s-other", "--line", "team"]);
    for (const n of names) await box.ok(["seat", "unregister", n, "--line", "team"]);
    for (const restart of [false, true]) {
      for (const s of open.values()) await s.close();
      if (restart) {
        await box.ok(["local", "stop"]);
        await box.ok(["line", "ls"]);
        await h.attach();
      }
      for (const n of names) open.set(n, await h.open(`s-${n}`, `team:${n}`));
      await listed();
      const at = restart ? "batolin started again" : "opened again";
      const { sessions } = await box.json<{
        sessions: { session_id: string; seat: unknown; was_seat?: { reason: string } }[];
      }>(["session", "ls"]);
      for (const n of names) {
        assert.equal(await seat(n), undefined, `${n}, ${at}`);
        const s = sessions.find((x) => x.session_id === `s-${n}`);
        assert.deepEqual([s?.seat, s?.was_seat?.reason], [null, "unregistered"], `${n}, ${at}`);
      }
    }
    // Asked for, it is there again.
    await it("joined-closed").ok(["join", "team:joined-closed"]);
    await held("joined-closed", "s-joined-closed");
    all.done();
  });

  // Fails if the session is not its seat all along when its conversation is cleared, whether the
  // host lists the new id before or after the session tells it: free for one that waits, or what is
  // sent then lost; or if it is not that seat, closed and resumed by its new id, or is by the old.
  it("its conversation cleared: the seat goes on under the new id", {
    timeout: 120_000,
  }, async (t) => {
    const { all, box, h, held, listed } = await oneComputer(t);
    const ops = await h.open("s-ops", "running the tests");
    await join(ops, "ops");
    let dev = await h.open("s-1", "fixing the login");
    await join(dev, "dev");
    const waits = await h.open("s-waits", "next in turn");
    await join(waits, "dev");
    for (const [to, first] of [
      ["s-2", "told"],
      ["s-3", "listed"],
    ] as const) {
      await dev.clear(to, first);
      await listed();
      await held("dev", to);
      await ops.ok(["send", "dev", "-"], `to ${to}`);
      await dev.ok(["send", "ops", "-"], `from ${to}`);
      assert.ok((await bodies(box, "ops")).includes(`from ${to}`), "sent as dev");
    }
    assert.deepEqual(await bodies(box, "dev"), ["to s-2", "to s-3"]);
    await waits.ok(["leave"]);
    await dev.close();
    await held("dev", null);
    await h.open("s-1", "fixing the login");
    await listed();
    await held("dev", null);
    dev = await h.open("s-3", "fixing the login");
    await held("dev", "s-3");
    all.done();
  });

  // Fails if a session that joined a seat goes to another it is named for since, open or closed at
  // that time (0057); or if it leaves its seat for a name that is only a title.
  it("named for another seat, or a plain title: the seat it joined", {
    timeout: 120_000,
  }, async (t) => {
    const { all, h, seat, held, listed } = await oneComputer(t);
    let dev = await h.open("s-dev", "fixing the login");
    await join(dev, "dev");
    for (const name of ["team:docs", "the login, still"]) {
      await dev.rename(name);
      await listed();
      await held("dev", "s-dev");
      assert.equal(await seat("docs"), undefined);
    }
    await dev.close();
    await held("dev", null);
    dev = await h.open("s-dev", "team:qa");
    await held("dev", "s-dev");
    assert.equal(await seat("qa"), undefined);
    // Joining is what moves it.
    await join(dev, "qa");
    await held("qa", "s-dev");
    await held("dev", null);
    all.done();
  });

  // Fails if a session that is a seat and joins another keeps the first, or loses it for one it
  // cannot have now; or if, closed and resumed, it is the first again.
  it("another seat joined: the first one free; one that is taken: nothing changed", {
    timeout: 120_000,
  }, async (t) => {
    const { all, h, held } = await oneComputer(t);
    const other = await h.open("s-other", "reviews");
    await join(other, "rev");
    let dev = await h.open("s-dev", "fixing the login");
    await join(dev, "dev");
    const no = await dev.cli(["join", "team:rev"]);
    assert.notEqual(no.code, 0, no.all);
    await held("dev", "s-dev");
    await held("rev", "s-other");
    await join(dev, "docs");
    await held("docs", "s-dev");
    await held("dev", null);
    await dev.close();
    dev = await h.open("s-dev", "fixing the login");
    await held("docs", "s-dev");
    await held("dev", null);
    all.done();
  });
});

/** A computer with a dsh taken in, batolin's plugin in its profile `web`. */
async function dshComputer(t: TestContext) {
  const all = devices(t);
  const box = all.device("box");
  fakeDsh(box);
  const dshHome = path(box.userHome, ".dsh");
  mkdirSync(path(dshHome, "profiles", "web"), { recursive: true });
  writeFileSync(path(dshHome, "profiles", "web", "package.json"), "{}");
  box.configure({ adapters: { dsh: {} } });
  await box.ok(["line", "init", "team"]);
  await all.step("the plugin put into the profile", () =>
    box.ok(["account", "add", dshHome, "--host", "dsh", "--profile", "web", "--yes"]),
  );
  const held = (id: string | null) =>
    all.wait(`dev held by ${id ?? "nobody"}`, async () => {
      const s = (await box.json<Seat[]>(["status", "team"])).find((x) => x.seat === "dev");
      return s !== undefined && s.session_id === id ? s : null;
    });
  /** Once the plugin has reached batolin, which it does by itself. */
  const tool = (w: DshWindow, session: string, args: Record<string, unknown>) =>
    all.wait(`${JSON.stringify(args)} by ${session}`, async () => {
      const r = await w.tool(session, args);
      return /not reachable/.test(r.summary) ? null : r;
    });
  return { all, box, dshHome, held, tool };
}

describe("a dsh session joins a seat, batolin's plugin in it", { skip: NOT_AMONG_FEW }, () => {
  // Fails if the plugin, put in by batolin account add, does not make the session that calls its
  // tool the seat, or tells the model otherwise than it is; if what is sent to it does not come
  // into it; if, closed while another waits, dsh and batolin started again, it is not the seat
  // still, or what was sent meanwhile is lost; if the other does not take it once it is left; or
  // if one closed for long keeps it from who joins it, or has it back when opened again.
  it("joined; kept over dsh and batolin started again; left to who waits; closed for long", {
    timeout: 120_000,
  }, async (t) => {
    const { all, box, dshHome, held, tool } = await dshComputer(t);
    const [A, B] = [1, 2].map((n) => `session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7${n}`) as [
      string,
      string,
    ];
    const ops = await seat(box, "ops");
    let w = await dshWindow(box, dshHome, "web");
    const arrives = (session: string, body: string) =>
      all.wait(`"${body}" in ${session}`, async () =>
        (await w.got(session)).some((x) => x.includes(body)) ? true : null,
      );
    await all.step("one joins, another waits for it", async () => {
      await w.open(A, "fixing the login");
      await w.open(B, "reviews");
      const joined = await tool(w, A, { action: "join", seat: "team:dev" });
      assert.deepEqual(
        [joined.ok, /is now seat dev on line team/.test(joined.summary)],
        [true, true],
        joined.summary,
      );
      await held(A);
      const waits = await tool(w, B, { action: "join", seat: "team:dev" });
      assert.match(waits.summary, /waits for it/);
      await box.ok(["send", "dev", "-"], { ...ops, input: "a task for dev" });
      await arrives(A, "a task for dev");
    });
    // Fails if the end of a turn, which the plugin says, is not what the next message goes by: it
    // would then come with the adapter's full report only, a minute later (arrives waits half).
    await all.step("the next ones: each once the turn before is over", async () => {
      for (const body of ["a second task", "a third"]) {
        await box.ok(["send", "dev", "-"], { ...ops, input: body });
        await arrives(A, body);
      }
    });
    /** batolin and dsh ended, dsh first, and started again: no session open yet. */
    const again = async () => {
      await w.quit();
      await box.ok(["send", "dev", "-"], { ...ops, input: "while closed" });
      await box.ok(["local", "stop"]);
      await box.ok(["line", "ls"]);
      w = await dshWindow(box, dshHome, "web");
    };
    await all.step(
      "dsh and batolin started again: still its seat, the other still waits",
      async () => {
        await again();
        await w.open(B, "reviews");
        assert.match(
          (await tool(w, B, { action: "join", seat: "team:dev" })).summary,
          /waits for it/,
        );
        await held(A);
        await w.open(A, "fixing the login");
        await arrives(A, "while closed");
      },
    );
    await all.step("batolin alone started again, dsh open all along", async () => {
      await box.ok(["local", "stop"]);
      await box.ok(["send", "dev", "-"], { ...ops, input: "dsh was open" });
      await arrives(A, "dsh was open");
      await held(A);
    });
    await all.step("left: the one that waits has it", async () => {
      assert.match((await tool(w, A, { action: "leave" })).summary, /left team:dev/);
      await held(B);
    });
    await all.step("closed for long: who joins it has it, for good", async () => {
      box.also("./closed-soon.ts");
      await again();
      await w.open(A, "fixing the login");
      await tool(w, A, { action: "join", seat: "team:dev" });
      await held(A);
      await w.open(B, "reviews");
      const status = await tool(w, B, { action: "status" });
      assert.equal(status.ok, false, status.summary);
      await held(A);
    });
    all.done();
  });

  // Fails if a session that waits for a seat, open all along, loses its place because batolin comes
  // back before its plugin tries again (it does so after 1, 2, 4, 8 … s), or because another dsh of
  // the account is connected first (#574): the seat is then nobody's once it is left.
  it("waiting, batolin away for a while, or its dsh connected late: its place kept", {
    timeout: 180_000,
  }, async (t) => {
    const { all, box, dshHome, held, tool } = await dshComputer(t);
    const [A, B] = [1, 2].map((n) => `session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7${n}`) as [
      string,
      string,
    ];
    const [w1, w2] = [
      await dshWindow(box, dshHome, "web"),
      await dshWindow(box, dshHome, "web"),
    ] as const;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const waits = async (session: string) =>
      (await box.json<Seat[]>(["status", "team"]))
        .find((s) => s.seat === "dev")
        ?.same_name.some((x) => x.session_id === session) === true;
    await all.step("one the seat, the other waiting, each in a dsh of its own", async () => {
      await w1.open(A, "fixing the login");
      await w2.open(B, "reviews");
      await tool(w1, A, { action: "join", seat: "team:dev" });
      await held(A);
      await tool(w2, B, { action: "join", seat: "team:dev" });
      await all.wait("B waits", async () => ((await waits(B)) ? true : null));
    });
    await all.step("batolin away for 9 s, longer than between two tries", async () => {
      await box.ok(["local", "stop"]);
      await sleep(9_000);
      await box.ok(["line", "ls"]);
      await tool(w2, B, { action: "status" });
      await sleep(6_000);
      await all.wait("B still waits", async () => ((await waits(B)) ? true : null));
      await tool(w1, A, { action: "leave" });
      await held(B);
    });
    await all.step("its dsh connected after the other's", async () => {
      await tool(w1, A, { action: "join", seat: "team:dev" });
      await all.wait("A waits", async () => ((await waits(A)) ? true : null));
      w1.freeze();
      await box.ok(["local", "stop"]);
      await box.ok(["line", "ls"]);
      await tool(w2, B, { action: "status" });
      await sleep(6_000);
      w1.thaw();
      await tool(w1, A, { action: "status" });
      await all.wait("A still waits", async () => ((await waits(A)) ? true : null));
      await tool(w2, B, { action: "leave" });
      await held(A);
    });
    all.done();
  });
});
