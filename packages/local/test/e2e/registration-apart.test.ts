import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Answer, type Device, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { cloud, connected, hubUp, joined, localsUp, seat, teamShared } from "./steps.ts";

// Two devices whose registration is in a directory of its own (registration-apart.ts), used as a
// person uses them: cloud.json, the keys and leaving.json are read, made, replaced and taken away
// there, and never in the data directory (decision 0043). Where each file is looked for by hand it
// is easy to miss one; here whatever is missed fails, or leaves a file where none may be.

const FILES = ["cloud.json", "device-key.json", "confirm-key.json", "leaving.json"];

/** Nothing of a registration in the data directory: not a file, not an earlier one kept. */
const nothingInHome = (d: Device) =>
  assert.deepEqual(
    readdirSync(d.home).filter((f) => /^(cloud|device-key|confirm-key|leaving)\b/.test(f)),
    [],
    `${d.name}'s data directory`,
  );
const apart = (d: Device) => readdirSync(join(d.home, "clouds", "2")).sort();

describe("a registration in a directory of its own", { skip: NOT_AMONG_FEW }, () => {
  // Fails if any of these reads or makes a registration's file anywhere but in its directory: the
  // hub started, a device joined and approved, a line shared, a passphrase changed and used, a line
  // left with the hub off, a confirm key made anew, the device's key replaced.
  it("everything a person does with it stays there", { timeout: 300_000 }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    for (const d of [box, laptop]) d.also("./registration-apart.ts");
    const port = await freePort("127.0.0.1");
    const both = () => {
      for (const d of [box, laptop]) nothingInHome(d);
    };

    // Whose this computer is (4.14 `user`): of the registration there is, and of none before.
    const user = async (d: Device) => (await d.json<{ user: unknown }>(["local", "status"])).user;

    await localsUp(all, [box, laptop]);
    assert.equal(await user(laptop), null);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    both();
    for (const d of [box, laptop]) {
      assert.deepEqual(apart(d), ["cloud.json", "confirm-key.json", "device-key.json"], d.name);
    }
    await teamShared(all, box, laptop);
    await seat(laptop, "ops");
    both();

    const next = "another battery staple horse";
    const file = (d: Device, name: string, text: string) => {
      const path = join(d.userHome, name);
      writeFileSync(path, text, { mode: 0o600 });
      return path;
    };
    const old = file(laptop, "old", PASS);
    const fresh = file(laptop, "fresh", next);
    await all.step("the passphrase changed, and the new one confirms", async () => {
      await laptop.ok([
        ...["device", "passphrase", "--passphrase-file", old],
        ...["--new-passphrase-file", fresh],
      ]);
      await laptop.ok(["line", "init", "own"]);
      await laptop.ok(["line", "share", "own", "--passphrase-file", fresh]);
      both();
    });

    await all.step("a line left with the hub off, told once it is on again", async () => {
      await box.ok(["hub", "stop"]);
      assert.equal(await user(laptop), "lan:joseph", "as last told, the hub off");
      await laptop.ok(["device", "lines", "remove", "own"]);
      assert.ok(existsSync(join(laptop.home, "clouds", "2", "leaving.json")));
      both();
      await box.ok(["hub", "start", "--allow-idle-sleep"]);
      await connected(all, laptop);
    });

    await all.step("the device's key replaced: it is registered no more", async () => {
      const before = (await cloud(laptop)) as { device_id?: string };
      const yes: Answer = {
        when: /Confirm it now with this device's confirm key\?[^◇]*$/,
        type: "y",
      };
      await laptop.ok(["device", "reset-key", "--passphrase-file", fresh], { answers: [yes] });
      both();
      const left = apart(laptop);
      assert.ok(!left.includes("cloud.json") && !left.includes("confirm-key.json"), left.join());
      assert.ok(left.includes("device-key.json"));
      await all.wait("it is nobody's on a hub now", async () =>
        (await user(laptop)) === null ? true : null,
      );
      const shown = await laptop.ok(["device", "show"]);
      assert.match(shown.stdout, /device key: [A-Za-z0-9_-]{43}\n/, "it finds the new one");
      assert.ok(before.device_id !== undefined && !shown.stdout.includes(before.device_id));
      both();
    });

    await all.step("a confirm key made anew, the old one kept beside it", async () => {
      const pass = file(box, "fresh", next);
      await box.ok([
        "device",
        "confirm-key",
        "reset",
        "--local",
        "--yes",
        "--passphrase-file",
        pass,
      ]);
      assert.equal(
        apart(box).filter((f) => f.startsWith("confirm-key")).length,
        3,
        apart(box).join(),
      );
      both();
      for (const f of FILES) assert.ok(!existsSync(join(box.home, f)), f);
    });
  });
});
