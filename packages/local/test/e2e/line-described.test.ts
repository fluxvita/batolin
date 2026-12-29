import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, type Devices, devices, PASS } from "./devices.ts";
import { fakeCodex } from "./fake-codex.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import {
  CONFIRMED,
  cloud,
  connected,
  hubUp,
  joined,
  localsUp,
  PASSPHRASE,
  SHARED,
  seat,
  seats,
} from "./steps.ts";

// A line's name and what it is for (decision record 0058), between two computers of its owner: kept
// on the hub once the line is shared, and never those of another line that has the same name. Every
// part a process of its own (devices.ts).

interface Words {
  title: string | null;
  about: string | null;
  by: string | null;
  at: string | null;
  pending: boolean;
}

const shown = (d: Device) => d.json<Words>(["line", "show", "team"]);
const words = async (d: Device) => {
  const { title, about, pending } = await shown(d);
  return [title, about, pending];
};
const NONE = [null, null, false];

/** Waits until every one of `ds` says `want` of team. */
async function say(all: Devices, ds: Device[], want: unknown[]) {
  for (const d of ds) {
    let last: unknown = null;
    await all
      .wait(`${d.name} says it`, async () => {
        last = await words(d);
        return JSON.stringify(last) === JSON.stringify(want) ? true : null;
      })
      .catch(() => assert.deepEqual(last, want, `on ${d.name}, after 30 s`));
  }
}

const change = ["line", "describe", "team"];

describe("a line's name and description on two computers", { skip: NOT_AMONG_FEW }, () => {
  // Fails if they are not on the screen before the passphrase that shares the line, do not go with
  // it, are not on the other computer, or one of the two cannot change them for both; if one is
  // changed without the hub, or not seen without it; or if a sandboxed seat is not told them by
  // batolin's tool, or can change them.
  it("shown, then shared; changed on either; a sandboxed seat reads them", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const codexHome = join(laptop.userHome, "codex-home");
    const project = join(laptop.userHome, "project");
    mkdirSync(codexHome);
    mkdirSync(join(project, ".git"), { recursive: true });
    const did = fakeCodex(laptop, [...change, "--name", "Taken over"]);
    laptop.configure({
      adapters: { codex: { scan: [{ CODEX_HOME: codexHome }] } },
      seats: [
        {
          ...{ line: "team", name: "reader", kind: "codex", run: "on_message" },
          start: {
            ...{ argv: ["codex"], cwd: project, permission_mode: "read-only" },
            prompt: "You are reader.",
            env: { CODEX_HOME: codexHome },
          },
        },
      ],
    });
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);

    await all.step("said on box, where the line is its own; then shared", async () => {
      await box.ok(["line", "init", "team"]);
      await box.ok([...change, "--name", "发布组", "-"], { input: "Ships the CLI." });
      assert.deepEqual(await words(box), ["发布组", "Ships the CLI.", false]);
      const screen = (await box.ok(["line", "share", "team"], { answers: SHARED })).all;
      const at = [
        /name: "发布组"/,
        /about: "Ships the CLI\."/,
        /Put "team" on the hub of this computer\?/,
      ].map((re) => screen.search(re));
      assert.ok(at.every((x) => x >= 0) && at[1] !== undefined, screen);
      assert.ok(Math.max(at[0] as number, at[1]) < (at[2] as number), "before it is confirmed");
    });
    await all.step("laptop takes part: it says them too", async () => {
      await laptop.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      await say(all, [box, laptop], ["发布组", "Ships the CLI.", false]);
      const { stdout } = await laptop.ok(["status", "team"]);
      assert.match(
        stdout,
        /line team, called "发布组" by its owner, who says of it: "Ships the CLI\."/,
      );
    });
    await all.step("changed on box", async () => {
      await box.ok([...change, "--no-name"]);
      await say(all, [box, laptop], [null, "Ships the CLI.", false]);
    });
    await all.step("changed on laptop, as much its owner's", async () => {
      await laptop.ok([...change, "--name", "CLI", "--no-about"]);
      await say(all, [box, laptop], ["CLI", null, false]);
      assert.equal((await shown(box)).by, "laptop");
    });
    // On macOS alone such a seat has a way to batolin (4.11): elsewhere it is not told, and cannot ask.
    await all.step("a sandboxed seat: told by the tool, and changes nothing", async () => {
      if (process.platform !== "darwin") {
        t.diagnostic("NOT RUN here: a sandboxed seat reaches batolin on macOS only");
        return;
      }
      const dev = await seat(box, "dev");
      await all.wait("box knows reader", async () => ((await seats(box)).has("reader") ? 1 : null));
      await box.ok(["send", "reader", "-", "--line", "team"], { ...dev, input: "what is this?" });
      const [one] = await all.wait("reader's turn", async () => (did().length > 0 ? did() : null));
      assert.match(one?.status ?? "", /This session is seat reader on line team/);
      assert.match(one?.status ?? "", /line team, called "CLI" by its owner/);
      assert.notEqual(one?.code, 0);
      assert.match(one?.said ?? "", /not_allowed/);
      await say(all, [box, laptop], ["CLI", null, false]);
    });
    await all.step("without the hub: seen, not changed", async () => {
      await box.ok(["hub", "stop"]);
      for (const d of [box, laptop]) {
        await all.wait(`${d.name} offline`, async () =>
          (await cloud(d)).state === "offline" ? true : null,
        );
        const r = await d.cli([...change, "--name", "Later"]);
        assert.notEqual(r.code, 0);
        assert.match(r.stderr, /offline/);
        assert.deepEqual(await words(d), ["CLI", null, false], d.name);
      }
      await box.ok(["hub", "start", "--allow-idle-sleep"]);
      for (const d of [box, laptop]) await connected(all, d);
      await say(all, [box, laptop], ["CLI", null, false]);
    });
    all.done();
  });

  // Fails if what laptop wrote for a line of its own is shown for, or sent to, box's line of the same
  // name: also when laptop once asked to share its own, and that was rejected. Or if it is lost.
  it("another line of the same name: this computer's words stay its own", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    const own = ["Mine", "Notes of my own.", false];

    await all.step("laptop's own team, said what it is for", async () => {
      await laptop.ok(["line", "init", "team"]);
      await laptop.ok([...change, "--name", "Mine", "-"], { input: "Notes of my own." });
      assert.deepEqual(await words(laptop), own);
    });
    await all.step("laptop asks to share it, and rejects that", async () => {
      // Rules of its own, so it is confirmed. Enter alone: not now.
      writeFileSync(join(laptop.home, "lines", "team", "rules.json"), '{"version": 1}\n');
      const asked = await laptop.ok(["line", "share", "team"], {
        answers: [{ when: PASSPHRASE, type: "" }],
      });
      const id = /batolin confirm --reject (?:-- )?([A-Za-z0-9_-]{22})/.exec(asked.all)?.[1];
      assert.ok(id, asked.all);
      const r = await laptop.ok(["confirm", "--reject", "--", id], {
        answers: [
          {
            when: /on this computer, to reject it \(Enter alone: not now\): $/,
            type: PASS,
          },
        ],
      });
      assert.match(r.stdout, /rejected/);
      assert.deepEqual(await words(laptop), own);
    });
    await all.step("box shares a team of its own, of which it says nothing", async () => {
      await box.ok(["line", "init", "team"]);
      await box.ok(["line", "share", "team"], { answers: SHARED });
      await laptop.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      await say(all, [laptop, box], NONE);
      // What would be sent goes at each connection too.
      await laptop.ok(["local", "stop"]);
      await laptop.ok(["line", "ls"]);
      await connected(all, laptop);
      await new Promise((r) => setTimeout(r, 2000));
      await say(all, [laptop, box], NONE);
      assert.equal((await shown(box)).at, null, "the hub never had any");
    });
    await all.step("laptop leaves it: its own again, on it alone", async () => {
      await laptop.ok(["device", "lines", "remove", "team"]);
      await say(all, [laptop], own);
      await say(all, [box], NONE);
    });
    all.done();
  });
});
