import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { bindable, freePort } from "../hub/ports.ts";
import { type Device, type Devices, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, joined, localsUp, seat, teamShared } from "./steps.ts";

// A LAN hub handed over from box to laptop and back the same day (5.11 "移回来"), every part a
// process of its own (devices.ts), on the network of one-lan.ts, as in hub-moves.test.ts; mDNS is
// stood in for (finds-hub.ts). What is on the disk at each step is in ../hub/hand-back.test.ts and
// ../hub/hand-back-fails.test.ts.

const LAN = "192.168.77.1";

interface Hub {
  running: boolean;
  epoch: number;
  network_id: string;
  fingerprint: string;
  moved_away: { device_name?: string } | null;
}
const hub = (d: Device) => d.json<Hub>(["hub", "status"]);

/** Every file under `dir`, with what is in it. */
function* files(dir: string): Generator<[string, Buffer]> {
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) yield [join(e.parentPath, e.name), readFileSync(join(e.parentPath, e.name))];
  }
}

/** box a hub at ports[0], `others` joined to it, team shared; a seat on each. */
async function rig<N extends string>(all: Devices, others: readonly N[]) {
  const box = all.device("box");
  const rest = others.map((n) => all.device(n));
  const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
  const ports = [await freePort("127.0.0.1", on), await freePort("127.0.0.1", on)] as const;
  const lan = { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(ports[0]) };
  for (const d of [box, ...rest]) d.also("./one-lan.ts", lan);
  await localsUp(all, [box, ...rest]);
  await hubUp(all, box, ports[0], LAN);
  for (const d of rest) await joined(all, box, d, ports[0], LAN);
  await teamShared(all, box, rest[0] as Device);
  for (const d of rest.slice(1)) {
    await d.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
  }
  const as = new Map<Device, Awaited<ReturnType<typeof seat>>>();
  for (const d of [box, ...rest]) as.set(d, await seat(d, `on-${d.name}`));
  const self = (await box.json<{ name: string; self: boolean }[]>(["device", "list"])).find(
    (d) => d.self,
  );
  assert.ok(self !== undefined);

  const got = async (d: Device) =>
    (
      await d.json<{ message: { body: string; from: { kind: string } } }[]>([
        "queue",
        `on-${d.name}`,
        "--line",
        "team",
      ])
    )
      .filter((e) => e.message.from.kind === "seat")
      .map((e) => e.message.body);
  const sent = (from: Device, to: Device, body: string) =>
    all.wait(`"${body}" from ${from.name} taken`, async () => {
      const r = await from.cli(["send", `on-${to.name}`, "-", "--line", "team"], {
        ...as.get(from),
        input: body,
      });
      return r.code === 0 ? true : null;
    });
  /** One message from each of `ds` to the next, all of them there. */
  const passesOn = async (when: string, ds: Device[]) => {
    for (const [i, from] of ds.entries()) {
      const to = ds[(i + 1) % ds.length] as Device;
      const body = `${when}, ${from.name} to ${to.name}`;
      await sent(from, to, body);
      await all.wait(`"${body}" there`, async () => ((await got(to)).includes(body) ? true : null));
    }
  };
  /** hub accept; `again`: gone on with, confirmed already, so that nothing is asked. */
  const accept = (d: Device, port: number, again = false) =>
    d.cli(["hub", "accept", "--listen", `${LAN}:${port}`, "--same-user"], {
      answers: again ? [] : CONFIRMED.slice(1),
      ms: 60_000,
    });
  /** `d` connected to the hub at `port`. */
  const at = async (d: Device, port: number) => {
    await connected(all, d);
    await all.wait(`${d.name} at the hub on ${port}`, async () => {
      const { cloud } = await d.json<{ cloud: { origin: string } }>(["local", "status"]);
      return cloud.origin.endsWith(`:${port}`) ? true : null;
    });
  };
  return { box, rest, ports, lan, boxName: self.name, got, sent, passesOn, accept, at };
}

describe("a hub handed over and back, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if box is refused its own network back; if the epoch is not one later each time, or box
  // comes back with its first certificate; if the first hub's key, or the hub set aside, is left
  // on box; if accept does not name tablet as yet to come; if tablet, off through both hand-overs,
  // does not come back by itself, or a message sent to it before or between them is lost or comes
  // twice; or if one does not go from each of the three to the next afterwards.
  it("the same day, a device off all along: it comes back too, no message lost", {
    timeout: 300_000,
  }, async (t) => {
    const all = devices(t);
    const r = await rig(all, ["laptop", "tablet"]);
    const [laptop, tablet] = r.rest as [Device, Device];
    const { box, ports } = r;
    await r.passesOn("before", [box, laptop, tablet]);
    const first = await hub(box);
    const key = readFileSync(join(box.home, "hub", "key.pem"));

    await all.step("tablet off; box's hub to laptop", async () => {
      await tablet.ok(["local", "stop"]);
      await r.sent(box, tablet, "before the first");
      await box.ok(["hub", "handover", "laptop"], { answers: CONFIRMED });
      const a = await r.accept(laptop, ports[1]);
      assert.equal(a.code, 0, a.all);
      await r.at(box, ports[1]);
      await r.at(laptop, ports[1]);
      await r.sent(laptop, tablet, "between the two");
    });
    await all.step("and back to box, at the address it had", async () => {
      await laptop.ok(["hub", "handover", r.boxName], { answers: CONFIRMED });
      const a = await r.accept(box, ports[0]);
      assert.equal(a.code, 0, a.all);
      assert.match(a.stdout, /not seen since the hub went from here: tablet\./);
    });
    await all.step("box's is the network's hub, nothing of its first one left", async () => {
      const now = await hub(box);
      assert.deepEqual(
        [now.running, now.epoch, now.network_id, now.moved_away],
        [true, first.epoch + 2, first.network_id, null],
      );
      assert.notEqual(now.fingerprint, first.fingerprint, "a new certificate");
      assert.notEqual((await hub(laptop)).moved_away, null, "laptop's points there");
      assert.equal(existsSync(join(box.home, "hub.handed-over")), false);
      const kept = [...files(box.home)].filter(([, b]) => b.includes(key)).map(([f]) => f);
      assert.deepEqual(kept, [], "the first hub's key");
    });
    await all.step("tablet on again: it follows by itself", async () => {
      // Its certificate another one, a device looks for the hub by mDNS, at the same address too.
      tablet.also("./finds-hub.ts", { ...r.lan, BL_E2E_HUB_FOUND: join(box.home, "hub") });
      await localsUp(all, [tablet]);
      for (const d of [box, laptop, tablet]) await r.at(d, ports[0]);
      await r.passesOn("after", [box, laptop, tablet]);
      assert.deepEqual(
        (await r.got(tablet)).filter((b) => /^be(fore the|tween)/.test(b)),
        ["before the first", "between the two"],
      );
    });
    all.done();
  });

  // Fails if, box's local process killed just as it records that it sends the commit, or that the
  // commit came through, two hubs serve the network at once, or none can be made to; if the same
  // command again does not finish it; if the first hub's key or the hub set aside is left then; or
  // if a message does not go each way afterwards.
  for (const stage of ["committing", "committed"] as const) {
    it(`box killed at ${stage}: one hub in the end, the old key gone`, {
      timeout: 300_000,
    }, async (t) => {
      const all = devices(t);
      const r = await rig(all, ["laptop"]);
      const [laptop] = r.rest as [Device];
      const { box, ports } = r;
      const key = readFileSync(join(box.home, "hub", "key.pem"));
      const first = await hub(box);
      /** Which of the two have a hub that serves the network. */
      const serving = async () => {
        const on: string[] = [];
        for (const d of [box, laptop]) {
          const h = await hub(d).catch(() => null);
          if (h?.running === true && h.moved_away === null) on.push(d.name);
        }
        return on;
      };
      await all.step("box's hub to laptop, and offered back", async () => {
        await box.ok(["hub", "handover", "laptop"], { answers: CONFIRMED });
        const a = await r.accept(laptop, ports[1]);
        assert.equal(a.code, 0, a.all);
        await r.at(box, ports[1]);
        await laptop.ok(["hub", "handover", r.boxName], { answers: CONFIRMED });
      });
      await all.step(`box takes it, and is killed at ${stage}`, async () => {
        await box.ok(["local", "stop"]);
        box.also("./dies-accepting.ts", { ...r.lan, BL_E2E_DIES_AT: stage });
        await localsUp(all, [box]);
        await connected(all, box);
        const a = await r.accept(box, ports[0]);
        assert.notEqual(a.code, 0, a.all);
        const record = JSON.parse(readFileSync(join(box.home, "hub", "handover.json"), "utf8")) as {
          stage: string;
        };
        assert.equal(record.stage, stage, "killed there, and nowhere else");
      });
      await all.step("box on again, the same command: one hub, at box", async () => {
        box.also("./one-lan.ts", r.lan);
        await localsUp(all, [box]);
        const on = await serving();
        assert.ok(on.length <= 1, `both serve: ${on.join(", ")}`);
        await all.wait("box's hub serves", async () => {
          if ((await serving()).join() === "box") return true;
          await r.accept(box, ports[0], true);
          return null;
        });
        assert.deepEqual((await hub(box)).epoch, first.epoch + 2);
        await all.wait("the hub set aside gone", async () =>
          existsSync(join(box.home, "hub.handed-over")) ? null : true,
        );
        const kept = [...files(box.home)].filter(([, b]) => b.includes(key)).map(([f]) => f);
        assert.deepEqual(kept, [], "the first hub's key");
      });
      await all.step("messages each way", async () => {
        for (const d of [box, laptop]) await r.at(d, ports[0]);
        await r.passesOn("after", [box, laptop]);
      });
      all.done();
    });
  }
});
