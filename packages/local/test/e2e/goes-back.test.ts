import assert from "node:assert/strict";
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { bindable, freePort } from "../hub/ports.ts";
import { type Device, type Devices, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { OLDER_DATA, released, withoutTag } from "./release.ts";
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

// Going back to the release before (4.13 `batolin local go-back`, decision 0066), every part a
// process of its own (devices.ts) on the network of one-lan.ts: that release itself, run from its
// tag, is up on every computer; box, the hub's, is brought up to this version, used, and goes back
// by the commands it is given, that release restoring the hub. The others stay with theirs.

const LAN = "192.168.77.1";
const MINE = [{ when: PASSPHRASE, type: PASS }];
const NEW_PASS = [
  { when: /New batolin passphrase for this computer: $/, type: PASS },
  { when: /New batolin passphrase for this computer, again: $/, type: PASS },
];
const GO_BACK = { when: /Go back\?[^◇]*$/, type: "y" };
/** What next-version.ts has this version say. */
const NEXT = "99.0.0";

interface Going {
  state: string;
  from: string;
  commands: string[];
  aside: string;
}
interface Listed {
  name: string;
  revoked: boolean;
}

/** box, the hub's computer, and the others, all with the release before. */
async function before(t: TestContext, names: string[]) {
  const all = devices(t);
  const old = released(all.root, OLDER_DATA);
  const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
  const port = await freePort("127.0.0.1", on);
  const network = { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(port) };
  const [box, ...others] = ["box", ...names].map((n) => all.device(n)) as [Device, ...Device[]];
  for (const d of [box, ...others]) {
    d.runs(old);
    d.also("./one-lan.ts", network);
  }
  await localsUp(all, [box, ...others]);
  await hubUp(all, box, port, LAN);
  const next = (d = box) => {
    d.runs(null);
    d.also("./next-on-one-lan.ts", network);
  };
  const version = async () =>
    (await box.json<{ version?: string | null }>(["hub", "status"])).version;
  return {
    ...{ all, box, others, old, port, network, version, next },
    upgrade: (more: string[] = []) =>
      all.step("this version's start on box", async () => {
        next();
        const r = await box.ok(["start", "--yes", ...more], { ms: 90_000 });
        const keeps = !more.includes("--no-copy");
        assert.equal(/kept until .*batolin local go-back/.test(r.all), keeps, r.all);
        assert.equal(await version(), NEXT);
        assert.equal(existsSync(join(box.home, "before-upgrade", "hub", "control.db")), keeps);
        for (const d of [box, ...others]) await connected(all, d);
      }),
    /** The commands go-back gave, run as they are, the first (npm's) by the release put in place. */
    follow: (commands: string[]) =>
      all.step("the commands run in turn", async () => {
        const [install, start, restore, more] = commands;
        assert.equal(install, `npm install --global @fluxvita/batolin@${OLDER_DATA.slice(1)}`);
        assert.equal(start, "batolin start");
        assert.equal(more, undefined);
        box.runs(old);
        box.also("./one-lan.ts", network);
        const started = await box.cli(["start", "--yes"], { ms: 90_000 });
        const argv = (restore as string).split(" ").slice(1);
        assert.deepEqual(argv.slice(0, 2), ["hub", "restore"]);
        const back = await box.ok([...argv, "--same-user"], { answers: [], ms: 90_000 });
        assert.equal(await version(), OLDER_DATA.slice(1));
        await connected(all, box);
        return { started, back };
      }),
  };
}

/** The account made on box, and its first computer `d` joined with the pairing code. */
async function person(all: Devices, box: Device, d: Device, name: string, port: number) {
  await all.step(`${name} let in, with ${d.name}`, async () => {
    const { stdout } = await box.ok(["hub", "user", "add", name], { answers: MINE });
    const code = /\n {2}([0-9A-Z-]{92})\n/.exec(stdout)?.[1] ?? "";
    await d.ok(["device", "join", "--lan", `${LAN}:${port}`, "--pair", "-", "--name", d.name], {
      answers: [{ when: /not shown\): $/, type: code }, ...NEW_PASS],
    });
    await connected(all, d);
    await box.ok(["invite", "create", "team", "--to", name], { answers: MINE });
    await all.wait(`${name} sees the invitation`, async () =>
      (await d.ok(["status"])).stdout.includes("invite accept team") ? true : null,
    );
    await d.ok(["invite", "accept", "team"], { answers: MINE });
  });
}

/** team's rules as `change` makes them, put in force from box. */
async function rules(box: Device, change: (r: Record<string, unknown>) => void): Promise<void> {
  await box.ok(["rules", "pull", "team"]);
  const draft = join(box.home, "lines", "team", "rules.json");
  const r = JSON.parse(readFileSync(draft, "utf8")) as Record<string, unknown>;
  change(r);
  writeFileSync(draft, JSON.stringify(r));
  await box.ok(["rules", "push", "team"], { answers: MINE });
}

const goBack = async (box: Device, answers = [GO_BACK]) => {
  const r = await box.ok(["local", "go-back", "--json"], { answers, ms: 60_000 });
  return { said: r.stderr, going: JSON.parse(r.stdout) as Going };
};

describe("back to the release before, which restores the hub itself", {
  skip: NOT_AMONG_FEW || withoutTag(OLDER_DATA),
}, () => {
  // Fails if the release before cannot start on the data, or restore the hub it is given; if laptop
  // does not come back by itself; or if anybody put out since the upgrade is in again: spare, a
  // computer revoked; bob, off the line; alice, let in to dev then, by the rules no more, or
  // with the passphrase she had then. And if what was not closed is: alice's own place on the line.
  it("used since: whoever was put out stays out, the others come by themselves", {
    timeout: 400_000,
  }, async (t) => {
    const b = await before(t, ["laptop", "spare", "alices", "bobs"]);
    const { all, box, port } = b;
    const [laptop, spare, alices, bobs] = b.others as [Device, Device, Device, Device];
    await joined(all, box, laptop, port, LAN);
    await joined(all, box, spare, port, LAN);
    await teamShared(all, box, laptop);
    await person(all, box, alices, "alice", port);
    await person(all, box, bobs, "bob", port);
    await seat(box, "dev");
    // A line of hers, which she removes for good once the hub is upgraded.
    await alices.ok(["line", "init", "own"]);
    await alices.ok(["line", "share", "own"], { answers: CONFIRMED });
    // From before the upgrade: of a seat the restored hub does not know, that release drops what waits.
    const qa = await seat(box, "qa");
    const hers = await all.wait("a seat of hers", async () => {
      const r = await alices.cli(["seat", "register", "team:alice-qa", "--json"]);
      if (r.code !== 0) return null;
      return { env: { BATOLIN_CREDENTIAL: JSON.parse(r.stdout)["credential"] as string } };
    });
    await rules(box, (r) => {
      const from = { user: "lan:alice", match: [{ prefix: "alice-" }] };
      Object.assign(r, {
        version: 3,
        open: [{ from, to: { match: ["dev"] }, deliver: "passive" }],
      });
    });
    /** What dev has from alice's seat. */
    const queue = async () => (await box.ok(["queue", "dev", "--line", "team", "--json"])).stdout;
    const writes = (body: string) =>
      alices.cli(["send", "dev", "-", "--line", "team"], { ...hers, input: body });
    await all.wait("alice writes to dev", async () => {
      await writes("as it was open");
      return (await queue()).includes("as it was open") ? true : null;
    });

    await b.upgrade();
    await all.step("used: people and computers put out, the opening closed", async () => {
      await rules(box, (r) => {
        r["open"] = [];
      });
      await box.ok(["device", "revoke", "spare"], { answers: CONFIRMED });
      const hers = await alices.ok(["line", "remove", "own"], {
        answers: [{ when: /Remove (?:it|line [a-z0-9-]+)\?[^◇]*$/, type: "y" }, ...MINE],
      });
      assert.doesNotMatch(hers.all, /from before the upgrade/, "it is not hers, and stays");
      await box.ok(["collaborator", "rm", "team", "lan:bob"], { answers: MINE });
      const { stdout } = await box.ok(["hub", "user", "reset", "alice"], { answers: MINE });
      const code = /\n {2}([0-9A-Z-]{92})\n/.exec(stdout)?.[1] ?? "";
      await alices.ok(["device", "confirm-key", "reset", "--code", "-"], {
        answers: [
          { when: /reset code \(what you paste is not shown\): $/, type: code },
          ...NEW_PASS,
        ],
      });
      await box.ok(["hub", "user", "add", "carol"], { answers: MINE });
      const late = await seat(box, "late");
      const on = async (to: string, by: typeof qa, input: string) => {
        await box.ok(["send", to, "-", "--line", "team"], { ...by, input });
      };
      await on("dev", qa, "written since, on box");
      await on("dev", late, "from a seat of since");
      await on("late", qa, "to a seat of since");
    });

    const { said, going } = await goBack(box);
    assert.equal(going.from, OLDER_DATA.slice(1));
    assert.match(said, /computers you revoked: "?spare"?/);
    assert.match(said, /people taken off a line: bob \(team\)/);
    assert.match(said, /lines that were removed: own/);
    assert.match(said, /have to be invited again[^\n]*: carol/);
    assert.match(said, /on team, what was open then[^\n]* is closed/);
    assert.match(said, /passphrase reset since then[^\n]*: alice/);
    await all.step("this version does not start meanwhile, and says what to do", async () => {
      const no = await box.cli(["start", "--yes"]);
      assert.notEqual(no.code, 0, no.all);
      assert.match(no.all, /go-back --undo/);
    });
    await b.follow(going.commands);

    await connected(all, laptop, 120_000);
    await connected(all, alices, 120_000);
    await all.step("who was put out is out", async () => {
      const there = await box.json<Listed[]>(["device", "list"]);
      assert.equal(there.find((d) => d.name === "spare")?.revoked, true);
      const people = await box.json<{ name: string }[]>(["hub", "user", "ls"]);
      assert.deepEqual(people.map((p) => p.name).sort(), ["alice", "bob", "joseph"]);
      await spare.cli(["device", "connect"]);
      assert.notEqual((await cloud(spare)).state, "connected");
      await connected(all, bobs, 120_000);
      const on = await box.ok(["collaborator", "ls", "team", "--json"]);
      assert.ok(on.stdout.includes("alice") && !on.stdout.includes("bob"), on.stdout);
      const his = await bobs.cli(["device", "lines", "add", "team"]);
      assert.match(his.stderr, /neither owns nor collaborates on the line team/);
      const { stdout } = await box.ok(["rules", "show", "team"]);
      assert.doesNotMatch(stdout, /lan:alice/);
      // The key she set since is not one the hub of then knows; the one before, put back, is not taken.
      const shares = async () => {
        await alices.ok(["line", "init", "hers"]);
        return alices.cli(["line", "share", "hers"], { answers: CONFIRMED });
      };
      assert.match((await shares()).stderr, /no confirm key in force/);
      const [then = ""] = readdirSync(alices.home).filter((f) =>
        f.startsWith("confirm-key.replaced-"),
      );
      copyFileSync(join(alices.home, then), join(alices.home, "confirm-key.json"));
      assert.match((await shares()).stderr, /no confirm key in force/);
    });
    await all.step("what was not closed goes on, and alice's message is not among it", async () => {
      const ops = await seat(laptop, "ops");
      const lines = await alices.json<{ lines: string[] }>(["device", "lines"]);
      assert.deepEqual(lines.lines, ["team"]);
      await writes("closed since");
      await laptop.ok(["send", "dev", "-", "--line", "team"], { ...ops, input: "from joseph" });
      const has = await all.wait("what ops wrote arrives", async () => {
        const q = await queue();
        return q.includes("from joseph") ? q : null;
      });
      assert.doesNotMatch(has, /closed since/);
      assert.ok(has.includes("written since, on box"), "this computer's own data stays");
      // Of seats registered since, that release drops what waits or not, by which comes first: this
      // computer with their names, or the hub's rules. The person is told that it may (hub_messages);
      // and never without a word: what is dropped, the seat it was for is told of. One was alice's.
      const dropped = (queue: string) =>
        [...queue.matchAll(/(\d+) queued messages? (?:was|were) dropped/g)].reduce(
          (n, m) => n + Number(m[1]),
          0,
        );
      assert.equal(dropped(has), has.includes("from a seat of since") ? 1 : 2, has);
      const its = await box.ok(["queue", "late", "--line", "team", "--json"]);
      assert.equal(dropped(its.stdout), its.stdout.includes("to a seat of since") ? 0 : 1, its.all);
      await box.ok(["line", "init", "more"]);
      await box.ok(["line", "share", "more"], { answers: CONFIRMED });
    });
    all.done();
  });

  // Fails if --undo does not leave this version's hub as it was, laptop with it; or, with a new
  // certificate since, it is not said that everybody has to join again, or --yes is enough for that;
  // or laptop cannot join again by what its person is told.
  it("--undo; then, the certificate changed since, laptop joins again", {
    timeout: 400_000,
  }, async (t) => {
    const b = await before(t, ["laptop"]);
    const { all, box, port } = b;
    const [laptop] = b.others as [Device];
    await joined(all, box, laptop, port, LAN);
    await teamShared(all, box, laptop);
    await b.upgrade();
    await goBack(box);
    await all.step("not after all", async () => {
      await box.ok(["local", "go-back", "--undo"], { ms: 60_000 });
      await box.ok(["start", "--yes"], { ms: 90_000 });
      assert.equal(await b.version(), NEXT);
      for (const d of [box, laptop]) await connected(all, d, 120_000);
      const none = await box.cli(["local", "go-back", "--undo"]);
      assert.notEqual(none.code, 0);
    });
    await all.step("a new certificate", async () => {
      await box.ok(["hub", "rekey"], { answers: CONFIRMED, ms: 90_000 });
      for (const d of [box, laptop]) await connected(all, d, 120_000);
    });
    const no = await box.cli(["local", "go-back", "--yes"]);
    assert.notEqual(no.code, 0);
    assert.match(no.stderr, /every other computer has to join again/);
    const { going } = await goBack(box, [
      { when: /all 1 have to join again\. Go back all the same\?[^◇]*$/, type: "y" },
      GO_BACK,
    ]);
    await b.follow(going.commands);
    assert.notEqual((await cloud(laptop)).state, "connected");
    await box.ok(["device", "rejoin", "laptop"], { answers: CONFIRMED });
    await joined(all, box, laptop, port, LAN, true);
    await seat(laptop, "ops");
    await all.wait("its seat there", async () => ((await seats(box)).has("ops") ? true : null));
    all.done();
  });

  // Fails if a hub the release before restored, and its person removed there, is one that was never
  // restored to this version: it would not start, or --undo bring back the hub of before.
  it("restored, removed there, and upgraded again: it is over", { timeout: 300_000 }, async (t) => {
    const b = await before(t, []);
    const { all, box } = b;
    await b.upgrade();
    const epoch = () =>
      (JSON.parse(readFileSync(join(box.home, "cloud.json"), "utf8")) as { epoch: number }).epoch;
    const was = epoch();
    const { going } = await goBack(box);
    await b.follow(going.commands);
    assert.ok(epoch() > was, "a restore gives it a later epoch");
    await all.step("the hub removed, with the release before", async () => {
      await box.ok(["hub", "stop"]);
      const { network_id } = JSON.parse(
        readFileSync(join(box.home, "hub", "hub.json"), "utf8"),
      ) as { network_id: string };
      const r = await box.ok(["hub", "remove"], {
        answers: [{ when: /to remove it: $/, type: network_id.slice(0, 8) }],
      });
      assert.equal(existsSync(join(box.home, "hub", "hub.json")), false, r.all);
    });
    await all.step("this version again", async () => {
      b.next();
      const r = await box.cli(["start", "--yes"], { ms: 90_000 });
      assert.doesNotMatch(r.all, /go-back --undo|hub restore/);
      assert.equal((await box.json<{ version: string }>(["local", "status"])).version, NEXT);
      const no = await box.cli(["local", "go-back", "--undo"]);
      assert.match(no.stderr, /nothing to undo/);
      assert.equal(existsSync(join(box.home, "hub", "hub.json")), false);
      assert.ok(existsSync(going.aside), "until its time is over");
    });
    all.done();
  });

  // Fails if whoever upgraded box and then handed its hub to laptop is sent back into the dead end of
  // #1226: the copy, with the key in it, still there; go-back begun, or giving a command that makes a
  // second hub; start or doctor naming it; or if box, the release before installed again as it says,
  // is not with laptop's hub.
  it("upgraded, then handed over: nothing to go back to, and none is made", {
    timeout: 300_000,
  }, async (t) => {
    const b = await before(t, ["laptop"]);
    const { all, box, port } = b;
    const [laptop] = b.others as [Device];
    await joined(all, box, laptop, port, LAN);
    await b.upgrade();
    const to = await freePort("127.0.0.1");
    await all.step("laptop upgraded too; the hub handed over to it", async () => {
      b.next(laptop);
      await laptop.ok(["start", "--yes"], { ms: 90_000 });
      for (const d of [box, laptop]) await connected(all, d);
      await box.ok(["hub", "handover", "laptop"], { answers: CONFIRMED });
      await laptop.ok(["hub", "accept", "--listen", `${LAN}:${to}`, "--same-user"], {
        answers: CONFIRMED.slice(1),
        ms: 60_000,
      });
    });
    const follows = () =>
      all.wait("box at laptop's hub", async () => {
        const { cloud } = await box.json<{ cloud: { origin: string } }>(["local", "status"]);
        return cloud.origin.endsWith(`:${to}`) ? true : null;
      });
    await follows();
    await connected(all, box);
    const copy = join(box.home, "before-upgrade", "hub");
    await all.wait("the copy gone", async () => (existsSync(copy) ? null : true));
    const r = await box.ok(["local", "go-back", "--yes"]);
    assert.match(r.stdout, /handed over to laptop and goes on there.*npm install --global/);
    assert.doesNotMatch(r.all, /hub restore|--stale/);
    for (const command of [["start", "--yes"], ["doctor"]]) {
      assert.doesNotMatch((await box.cli(command, { ms: 90_000 })).all, /go-back/);
    }
    await all.step("the release before installed on box", async () => {
      box.runs(b.old);
      box.also("./one-lan.ts", b.network);
      await box.cli(["start", "--yes"], { ms: 90_000 });
      await follows();
      await connected(all, box);
      // The old one only points the way.
      assert.notEqual(
        (await box.json<{ moved_away: unknown }>(["hub", "status"])).moved_away,
        null,
      );
    });
    all.done();
  });

  // Fails if what a person removed for good stays in the copy, or they are not told before that the
  // way back goes with it; if --no-copy keeps one; or, with none, going back changes anything.
  for (const [what, gone] of [
    ["an account removed", ["hub", "user", "remove", "carol"]],
    ["a line removed", ["line", "remove", "docs"]],
    ["--no-copy", null],
  ] as const) {
    it(`${what}: no copy, no way back`, { timeout: 240_000 }, async (t) => {
      const b = await before(t, []);
      const { all, box } = b;
      await box.ok(["hub", "user", "add", "carol"], { answers: MINE });
      await box.ok(["line", "init", "docs"]);
      await box.ok(["line", "share", "docs"], { answers: CONFIRMED });
      const copy = join(box.home, "before-upgrade");
      if (gone === null) {
        await b.upgrade(["--no-copy"]);
      } else {
        await b.upgrade();
        const yes = { when: /Remove (?:it|line [a-z0-9-]+)\?[^◇]*$/, type: "y" };
        const r = await box.ok([...gone], { answers: gone[0] === "line" ? [yes, ...MINE] : MINE });
        const told = r.all.indexOf(`there is no going back to ${OLDER_DATA.slice(1)}`);
        const asked = r.all.search(
          /Remove (?:it|line [a-z0-9-]+)\?|passphrase on this computer, to confirm/,
        );
        assert.ok(told >= 0 && told < asked, r.all);
        await all.wait("the copy gone", async () => (existsSync(copy) ? null : true));
      }
      assert.equal(existsSync(copy), false);
      // No release reads the data but this one (where one does: cli-go-back.test.ts, #1254).
      const no = await box.cli(["local", "go-back", "--yes"]);
      assert.notEqual(no.code, 0);
      assert.match(no.stderr, /There is no data from before an upgrade/);
      assert.equal(await b.version(), NEXT);
      all.done();
    });
  }
});
