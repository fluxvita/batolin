import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { removeTree } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices, ENTRY, NODE_OPTIONS } from "./devices.ts";
import { E2E_MARKER, E2E_PREFIX, E2E_ROOT_ENV } from "./root.ts";
import { cloud, connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// Two devices on a LAN hub, set up and used as a person does it (5.11, 4.13, decision record
// 0035), every command, local process and hub a process of its own (devices.ts). What
// ../hub/acceptance-chain.test.ts does in the test's own process is here for the processes and
// the questions: the check code compared in what each side printed, the passphrases typed; then a
// line left while the hub is off.

const leaving = (d: Device): string[] => {
  const file = join(d.home, "leaving.json");
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { lines: string[] }).lines
    : [];
};

describe("two devices on a LAN hub, every part a process of its own", () => {
  // Fails if a step a person takes breaks between real processes: the check codes of join and
  // approve not the same, a question not asked; the line not on both after share and add; a
  // message or its reply not reaching the other device, or not in both logs; the line left with
  // the hub off not left at once, back after a restart of the local process (the hub off, or on
  // again), or the hub never told (box still showing laptop's seat).
  it("set up, joined, a line shared; a message and its reply; the line left with the hub off", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");

    await localsUp(all, [box, laptop]);

    await all.step("no LAN address to be had: the real network is out of reach", async () => {
      // Without loopback.ts this would set up a hub on the computer's own LAN address: not one
      // answer is given to it, so that it stops at its first question even then.
      const r = await box.cli(["hub", "start", "--same-user"]);
      assert.equal(r.code, 1, r.all);
      assert.match(r.stderr, /no private IPv4 address/);
    });

    await hubUp(all, box, port);

    await joined(all, box, laptop, port);

    await teamShared(all, box, laptop);

    await all.step("a message from box to laptop, and its reply", async () => {
      const dev = await seat(box, "dev");
      const ops = await seat(laptop, "ops");
      await all.wait("box and laptop each show both seats", async () => {
        const [a, b] = [await seats(box), await seats(laptop)];
        return a.get("ops") === "laptop" && b.has("dev") && b.has("ops") ? true : null;
      });
      const sent = await box.json<{ id: string }>(["send", "ops", "-"], {
        ...dev,
        input: "is the build green?\n",
      });
      type Message = { id: string; body: string; reply_to?: string | null };
      /** The message `id` as the seat gets it, once it has come. */
      const arrived = (d: Device, as: typeof dev, id: string) =>
        all.wait(`${id} on ${d.name}`, async () => {
          const r = await d.cli(["msg", "get", id, "--json"], as);
          return r.code === 0 ? (JSON.parse(r.stdout) as Message) : null;
        });
      assert.equal((await arrived(laptop, ops, sent.id)).body.trim(), "is the build green?");
      const answered = await laptop.json<{ id: string }>(["reply", sent.id], {
        ...ops,
        input: "green\n",
      });
      const back = await arrived(box, dev, answered.id);
      assert.deepEqual([back.body.trim(), back.reply_to], ["green", sent.id]);
      for (const d of [box, laptop]) {
        const log = await d.ok(["log", "--line", "team", "--json"]);
        for (const id of [sent.id, answered.id]) {
          assert.ok(log.stdout.includes(id), `${id} in ${d.name}'s log`);
        }
      }
    });

    await all.step("the hub off: laptop leaves team at once", async () => {
      await box.ok(["hub", "stop"]);
      await all.wait("laptop offline", async () =>
        (await cloud(laptop)).state === "offline" ? true : null,
      );
      const left = await laptop.json<{ told: boolean }>(["device", "lines", "remove", "team"]);
      assert.equal(left.told, false);
      assert.deepEqual((await cloud(laptop)).lines, []);
      assert.deepEqual(leaving(laptop), ["team"]);
    });

    /** laptop's local process stopped; the next command starts a new one. */
    const restart = async () => {
      const pid = async () => (await laptop.json<{ pid: number }>(["local", "status"])).pid;
      const before = await pid();
      await laptop.ok(["local", "stop"]);
      await laptop.ok(["line", "ls"]);
      assert.notEqual(await pid(), before, "a new local process");
    };
    await all.step("laptop restarted, the hub still off: not back in team", async () => {
      await restart();
      assert.deepEqual((await cloud(laptop)).lines, []);
      assert.deepEqual(leaving(laptop), ["team"], "still to be told");
    });

    await all.step("the hub on again: told, laptop's seat gone from team", async () => {
      await box.ok(["hub", "start", "--allow-idle-sleep"]);
      await connected(all, laptop);
      await all.wait("the hub told", async () => (leaving(laptop).length === 0 ? true : null));
      await all.wait("box no longer shows ops", async () => {
        const s = await seats(box);
        return s.has("dev") && !s.has("ops") ? true : null;
      });
      assert.deepEqual((await cloud(laptop)).lines, []);
    });

    await all.step("laptop restarted, the hub on: not back in team", async () => {
      await restart();
      await connected(all, laptop);
      // Asked of the hub, so after its hello has been taken.
      await laptop.ok(["device", "list"]);
      assert.deepEqual((await cloud(laptop)).lines, []);
      assert.deepEqual((await box.json<{ lines: string[] }>(["device", "lines"])).lines, ["team"]);
    });
    all.done();
  });
});

describe("the entry these tests run the command line through", () => {
  // Fails if it runs with a data directory or a HOME that is not there or is outside the test's own
  // temporary directory (through a link too), or without such a directory, or without loopback.ts.
  // --version alone is asked for: it reads and writes nothing, should the refusal be broken.
  it("refuses a data directory or HOME that is not the test's", (t) => {
    const made = (marker: boolean) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), E2E_PREFIX)));
      t.after(() => removeTree(dir));
      if (marker) writeFileSync(join(dir, E2E_MARKER), "");
      mkdirSync(join(dir, "d"));
      return dir;
    };
    const root = made(true);
    const elsewhere = made(false);
    symlinkSync(elsewhere, join(root, "link"));
    const inside = {
      [E2E_ROOT_ENV]: root,
      HOME: join(root, "d"),
      BATOLIN_HOME: join(root, "d"),
      NODE_OPTIONS,
    };
    const run = (env: Record<string, string | undefined>) =>
      spawnSync(process.execPath, [ENTRY, "--version"], {
        env: { PATH: "/usr/bin:/bin", TMPDIR: tmpdir(), ...env },
        encoding: "utf8",
      });
    const good = run(inside);
    assert.equal(good.status, 0, good.stderr);
    for (const bad of [
      { [E2E_ROOT_ENV]: undefined },
      { [E2E_ROOT_ENV]: elsewhere, HOME: join(elsewhere, "d"), BATOLIN_HOME: join(elsewhere, "d") },
      { BATOLIN_HOME: undefined },
      { BATOLIN_HOME: join(elsewhere, "d") },
      { BATOLIN_HOME: join(root, "link") },
      { BATOLIN_HOME: join(root, "absent") },
      { HOME: undefined },
      { NODE_OPTIONS: undefined },
      { HOME: join(elsewhere, "d") },
      { BATOLIN_SOCKET: join(elsewhere, "batolin.sock") },
    ]) {
      const r = run({ ...inside, ...bad });
      assert.equal(r.status, 97, `${JSON.stringify(bad)}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /refusing to run/);
    }
  });
});
