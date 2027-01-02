import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { bindable, freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, joined, localsUp, seat, teamShared } from "./steps.ts";

// A LAN hub handed over from one computer to another (5.11 "移交中枢"), every part a process of its
// own (devices.ts), on a local network made up for it (one-lan.ts): hub accept takes no loopback
// address. All computers have the network's one address there, each hub a port of its own. Not
// here: a computer that finds the hub at another address by itself (no mDNS in these tests).

const LAN = "192.168.77.1";

interface Hub {
  running: boolean;
  pid: number | null;
  epoch: number;
  listen: string[];
  fingerprint: string;
  network_id: string;
  moved_away: { device_name?: string } | null;
}

describe("a hub handed over, every part a process of its own", { skip: NOT_AMONG_FEW }, () => {
  // Fails if the hub does not run on laptop after it was handed over and accepted: the same
  // network, a new certificate, the epoch one later; if box, or tablet, which was off all along,
  // does not follow it by itself; if a message to tablet sent while it was off, or one tablet sent
  // before it found where the hub went, is lost or comes twice; or if one does not go from each of
  // the three to the next afterwards.
  it("box's to laptop: all follow, the one that was off too, no message lost", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop, tablet] = ["box", "laptop", "tablet"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
    const ports = [await freePort("127.0.0.1", on), await freePort("127.0.0.1", on)] as const;
    for (const d of [box, laptop, tablet]) {
      d.also("./one-lan.ts", { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(ports[0]) });
    }
    await localsUp(all, [box, laptop, tablet]);
    await hubUp(all, box, ports[0], LAN);
    for (const d of [laptop, tablet]) await joined(all, box, d, ports[0], LAN);
    await teamShared(all, box, laptop);
    await tablet.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
    const on3 = { box, laptop, tablet };
    const as = {
      box: await seat(box, "dev"),
      laptop: await seat(laptop, "ops"),
      tablet: await seat(tablet, "docs"),
    };
    const NAMES = { box: "dev", laptop: "ops", tablet: "docs" } as const;
    type Who = keyof typeof NAMES;
    const hub = (d: Device) => d.json<Hub>(["hub", "status"]);
    const got = async (who: Who) =>
      (
        await on3[who].json<{ message: { body: string; from: { kind: string } } }[]>([
          "queue",
          NAMES[who],
          "--line",
          "team",
        ])
      )
        .filter((e) => e.message.from.kind === "seat")
        .map((e) => e.message.body);
    const sent = (from: Who, to: Who, body: string) =>
      all.wait(`"${body}" from ${from} taken`, async () => {
        const r = await on3[from].cli(["send", NAMES[to], "-", "--line", "team"], {
          ...as[from],
          input: body,
        });
        return r.code === 0 ? true : null;
      });
    const everyWay = async (when: string) => {
      const pairs: [Who, Who][] = [
        ["box", "laptop"],
        ["laptop", "tablet"],
        ["tablet", "box"],
      ];
      for (const [from, to] of pairs) {
        const body = `${when}, ${from} to ${to}`;
        await sent(from, to, body);
        await all.wait(`"${body}" there`, async () =>
          (await got(to)).includes(body) ? true : null,
        );
      }
    };
    await everyWay("before");
    const before = await hub(box);

    await all.step("tablet off; handed over on box, accepted on laptop", async () => {
      await tablet.ok(["local", "stop"]);
      await sent("box", "tablet", "while tablet was off");
      await box.ok(["hub", "handover", "laptop"], { answers: CONFIRMED });
      await laptop.ok(["hub", "accept", "--listen", `${LAN}:${ports[1]}`, "--same-user"], {
        answers: CONFIRMED.slice(1),
        ms: 60_000,
      });
    });
    await all.step("laptop's is the network's hub, box points there", async () => {
      const now = await hub(laptop);
      assert.deepEqual(
        [now.running, now.epoch, now.network_id, now.listen],
        [
          true,
          before.epoch + 1,
          before.network_id,
          [`127.0.0.1:${ports[1]}`, `${LAN}:${ports[1]}`],
        ],
      );
      assert.notEqual(now.fingerprint, before.fingerprint, "a certificate of its own");
      const old = await hub(box);
      assert.notEqual(old.moved_away, null);
      assert.ok(existsSync(join(laptop.home, "hub", "hub.json")));
    });
    const follows = async (d: Device) => {
      await connected(all, d);
      await all.wait(`${d.name} at laptop's`, async () => {
        const { cloud } = await d.json<{ cloud: { origin: string } }>(["local", "status"]);
        return cloud.origin.endsWith(`:${ports[1]}`) ? true : null;
      });
    };
    // Fails if a person on box, whose hub went to laptop, is told that the network ends there.
    await all.step(
      "box: uninstall says that the network goes on, and a no changes nothing",
      async () => {
        const no = await box.ok(["uninstall", "--purge", "--purge-hub"], {
          answers: [{ when: /Go on\?[^◇]*$/, type: "n" }],
        });
        assert.match(no.all, /handed over to "laptop": the network goes on there\./);
        assert.match(
          no.all,
          /The network goes on with the hub on "laptop"\. A computer that has not/,
        );
        assert.doesNotMatch(no.all, /the network ends|hub handover <device>/);
        assert.ok(existsSync(join(box.home, "hub", "hub.json")));
      },
    );
    await all.step("box follows; tablet, back with no hub in reach, writes", async () => {
      await follows(box);
      await box.ok(["hub", "stop"]);
      await localsUp(all, [tablet]);
      await sent("tablet", "laptop", "before tablet found the hub");
      const { cloud } = await tablet.json<{ cloud: { state: string; origin: string } }>([
        "local",
        "status",
      ]);
      assert.notEqual(cloud.state, "connected");
      assert.ok(cloud.origin.endsWith(`:${ports[0]}`), cloud.origin);
      await box.ok(["hub", "start", "--allow-idle-sleep"]);
    });
    await all.step("tablet follows by itself; what it wrote arrives once", async () => {
      for (const d of [box, laptop, tablet]) await follows(d);
      await everyWay("after");
      assert.deepEqual(
        (await got("tablet")).filter((b) => b === "while tablet was off"),
        ["while tablet was off"],
      );
      // "after" went from laptop to tablet and from tablet to box later: all of it was sent by now.
      assert.deepEqual(
        (await got("laptop")).filter((b) => b.startsWith("before tablet")),
        ["before tablet found the hub"],
      );
      // Its sender is not told that it was not sent, as it was when the message was dropped here.
      const docs = await tablet.json<{ message: { body: string; from: { kind: string } } }[]>([
        "queue",
        "docs",
        "--line",
        "team",
      ]);
      const told = docs.map((e) => e.message).filter((m) => m.from.kind === "system");
      assert.deepEqual(
        told.map((m) => m.body).filter((b) => /not.sent|left/i.test(b)),
        [],
      );
    });
    all.done();
  });
});
