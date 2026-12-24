import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { connected, hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// A computer asleep for a while, its lid closed (5.10, 5.11), every part a process of its own
// (devices.ts). Sleep is played by stopping its processes (SIGSTOP) and letting them go on: the
// clock went on without them, which is how batolin tells. What is NOT covered: the network going
// down with the computer, and a sleep so long that the other end gave the connection up.

/** Longer than batolin takes for a sleep (cloud-link.ts CHECK_MS + WAKE_GAP_MS: 12 s). */
const ASLEEP_MS = 15_000;

/** `pids` stopped while `meanwhile` runs, and for ASLEEP_MS at least. */
async function asleep(pids: number[], meanwhile: () => Promise<void>): Promise<void> {
  // Should this test be killed now, they go on all the same, and then end by themselves
  // (loopback.ts): one that is stopped could not.
  const wake = `sleep 60; kill -CONT ${pids.join(" ")} 2>/dev/null`;
  const spare = spawn("/bin/sh", ["-c", wake], { stdio: "ignore", detached: true });
  spare.unref();
  try {
    for (const pid of pids) process.kill(pid, "SIGSTOP");
    await Promise.all([meanwhile(), new Promise((r) => setTimeout(r, ASLEEP_MS))]);
  } finally {
    for (const pid of pids) process.kill(pid, "SIGCONT");
    process.kill(-(spare.pid as number), "SIGKILL");
  }
}

describe("a computer asleep for a while, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if laptop, or the hub's computer, does not come back to the hub by itself once awake; or
  // if a message sent to it or by the other computer meanwhile is refused, lost, comes twice or out
  // of order; or if one does not go each way afterwards.
  it("laptop, then the hub's computer: back by itself, each message there once", {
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
    const dev = await seat(box, "dev");
    const ops = await seat(laptop, "ops");
    await all.wait("each shows the other's seat", async () =>
      (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
    );
    const local = (d: Device) =>
      d.json<{ pid: number; cloud: { last_connected_at: string } }>(["local", "status"]);
    const hub = await box.json<{ pid: number }>(["hub", "status"]);
    const sent = { dev: [] as string[], ops: [] as string[] };
    const send = async (to: "dev" | "ops", body: string) => {
      const [from, as] = to === "ops" ? [box, dev] : [laptop, ops];
      await from.ok(["send", to, "-"], { ...as, input: body });
      sent[to].push(body);
    };
    const allThere = async () => {
      for (const [d, name] of [
        [laptop, "ops"],
        [box, "dev"],
      ] as const) {
        const last = sent[name].at(-1) as string;
        const got = await all.wait(`"${last}" for ${name}`, async () => {
          const q = await d.json<{ message: { body: string; from: { kind: string } } }[]>([
            "queue",
            name,
            "--line",
            "team",
          ]);
          const bodies = q.filter((e) => e.message.from.kind === "seat").map((e) => e.message.body);
          return bodies.includes(last) ? bodies : null;
        });
        assert.deepEqual(got, sent[name], `for ${name}: each once, in order`);
      }
    };
    /** `d` made its connection to the hub anew: it noticed that it had slept. */
    const anew = (d: Device, before: { cloud: { last_connected_at: string } }) =>
      all.wait(`${d.name} connected anew`, async () =>
        (await local(d)).cloud.last_connected_at !== before.cloud.last_connected_at ? true : null,
      );

    await all.step("laptop asleep, box sends to it", async () => {
      const before = await local(laptop);
      await asleep([before.pid], async () => {
        for (const n of [1, 2, 3]) await send("ops", `laptop asleep ${n}`);
      });
      await anew(laptop, before);
      await connected(all, laptop);
      await send("dev", "laptop awake");
      await send("ops", "laptop awake");
      await allThere();
    });
    await all.step("the hub's computer asleep, laptop sends to it", async () => {
      const before = await local(box);
      await asleep([hub.pid, before.pid], async () => {
        for (const n of [1, 2, 3]) await send("dev", `box asleep ${n}`);
      });
      await anew(box, before);
      for (const d of [box, laptop]) await connected(all, d);
      await send("ops", "box awake");
      await send("dev", "box awake");
      await allThere();
      assert.equal((await box.json<{ pid: number }>(["hub", "status"])).pid, hub.pid);
    });
    all.done();
  });
});
