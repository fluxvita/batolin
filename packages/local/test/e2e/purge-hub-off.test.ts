import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, it } from "node:test";
import { alive } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// batolin uninstall --purge on a device whose hub cannot be reached (4.13, decision record 0035),
// every part a process of its own (devices.ts): its data goes all the same, what is left on the
// hub is said and taken away from another device, and the computer joins again as a new device.

/** What the person has in their Claude settings beside batolin's hooks. */
const OWN = {
  model: "example-model",
  hooks: { Stop: [{ hooks: [{ type: "command", command: "/usr/bin/true" }] }] },
};

interface Listed {
  name: string;
  check_code: string;
  revoked: boolean;
}
const listed = async (d: Device) =>
  (await d.json<Listed[]>(["device", "list"])).filter((x) => x.name === "laptop");

describe("uninstall --purge with the hub off, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if, the hub off, laptop's data directory is kept, its local process runs on, batolin's
  // hooks stay in the settings or the person's own settings go with them, or it is not said (nor
  // told by the exit code) that the device stays registered and how to revoke it; if box cannot
  // revoke it then, or its seat stays on the line; or if the computer cannot join again under the
  // same name, as a new device with the seat's name free.
  it("the data goes; revoked from box; joined again as a new device", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    const claude = join(laptop.userHome, ".claude");
    const settings = join(claude, "settings.json");

    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    await all.step("laptop: a seat on team, batolin's hooks in a Claude account", async () => {
      await seat(laptop, "ops");
      await all.wait("box shows ops", async () => ((await seats(box)).has("ops") ? true : null));
      mkdirSync(claude, { mode: 0o700 });
      writeFileSync(settings, JSON.stringify(OWN, null, 2), { mode: 0o600 });
      await laptop.ok(["hook", "install", "--config-dir", claude, "--yes"]);
      assert.notDeepEqual(JSON.parse(readFileSync(settings, "utf8")), OWN, "hooks put in");
    });

    await all.step("the hub off: uninstall --purge on laptop", async () => {
      await box.ok(["hub", "stop"]);
      const { pid } = await laptop.json<{ pid: number }>(["local", "status"]);
      const r = await laptop.cli(["uninstall", "--purge"], {
        answers: [
          {
            when: /batolin uninstall will:\n([\s\S]*)Go on\? \[y\/N\] $/,
            type: (m) => {
              // Nothing outside this test's own directory, looked at before anything is deleted.
              const paths = (m[1] as string).match(/\/\S+/g)?.filter((x) => x !== "/") ?? [];
              assert.ok(paths.includes(laptop.home), `the data directory: ${paths.join(", ")}`);
              for (const p of paths.filter((x) => existsSync(x))) {
                assert.ok(p.startsWith(`${all.root}${sep}`), `${p} is not this test's`);
              }
              return "y";
            },
          },
        ],
      });
      assert.equal(r.code, 1, `something is left for the person to do\n${r.all}`);
      assert.match(r.stderr, /this device is not revoked\. It stays registered on/);
      assert.match(
        r.stdout.trimEnd().split("\n").at(-1) as string,
        /not revoked yet: run on another device of yours: batolin device revoke laptop$/,
      );
      assert.equal(existsSync(laptop.home), false, "the data directory deleted");
      assert.equal(alive(pid), false, "the local process stopped");
      assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), OWN, "the person's own kept");
    });

    await all.step("the hub on again: laptop still registered; revoked from box", async () => {
      await box.ok(["hub", "start", "--allow-idle-sleep"]);
      await connected(all, box);
      assert.deepEqual(
        (await listed(box)).map((x) => x.revoked),
        [false],
      );
      assert.ok((await seats(box)).has("ops"), "its seat's name still taken");
      await box.ok(["device", "revoke", "laptop"], { answers: CONFIRMED });
      assert.deepEqual(
        (await listed(box)).map((x) => x.revoked),
        [true],
      );
      await all.wait("ops gone from team", async () =>
        (await seats(box)).has("ops") ? null : true,
      );
    });

    await all.step("laptop set up anew", async () => {
      laptop.renew();
      await localsUp(all, [laptop]);
    });
    await joined(all, box, laptop, port);
    await all.step("a new device, the seat's name free", async () => {
      const both = await listed(box);
      assert.deepEqual(both.map((x) => x.revoked).sort(), [false, true]);
      assert.equal(new Set(both.map((x) => x.check_code)).size, 2, "another key");
      await laptop.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      await seat(laptop, "ops");
      await all.wait("box shows ops on laptop", async () =>
        (await seats(box)).get("ops") === "laptop" ? true : null,
      );
    });
    all.done();
  });
});
