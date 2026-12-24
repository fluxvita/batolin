import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { devices } from "./devices.ts";
import { fakeDsh } from "./fake-dsh.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// A dsh seat on laptop, started by a message from box (4.8, 4.11 "dsh"), every part a process of
// its own (devices.ts), the dsh adapter that comes with batolin included. dsh itself is a
// stand-in (fake-dsh.ts): what a real one or a model does is not covered here.

describe("a dsh seat on another device, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if a message from box does not start laptop's dsh seat (its declaration not registered
  // on the hub, the launch or its first batch failing); if the message does not reach dsh, or the
  // seat's credential does not let what dsh runs reply; if the reply does not reach box; if the
  // next message does not go to the same dsh session; or if box never sees the seat idle again.
  it("a message starts it, its reply comes back; the next goes to the same session", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const port = await freePort("127.0.0.1");
    const record = fakeDsh(laptop);
    const dshHome = join(laptop.userHome, ".dsh");
    mkdirSync(dshHome);
    laptop.configure({
      // The account taken in, as batolin account add leaves it: only then is the adapter started.
      adapters: { dsh: { claim: "launched", env: { DSH_HOME: dshHome } } },
      seats: [
        {
          line: "team",
          name: "helper",
          kind: "dsh",
          run: "on_message",
          start: {
            argv: ["dsh", "--profile", "batolin"],
            cwd: laptop.userHome,
            // The stand-in is below its working directory, and all of this in a temporary one: a
            // seat whose sandbox writes there does not find it on PATH (4.11).
            permission_mode: "danger-full-access",
            options: { provider: "example", model: "example-model" },
          },
        },
      ],
    });
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    const dev = await seat(box, "dev");
    await all.wait("box knows helper", async () =>
      (await seats(box)).has("helper") ? true : null,
    );

    const did = (): Record<string, unknown>[] =>
      existsSync(record)
        ? readFileSync(record, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l) as Record<string, unknown>)
        : [];
    const queued = async () =>
      (
        await box.json<{ message: { body: string; from: { name: string } } }[]>([
          "queue",
          "dev",
          "--line",
          "team",
        ])
      ).map((e) => `${e.message.from.name}: ${e.message.body.trim()}`);
    const asks = async (body: string) => {
      await box.ok(["send", "helper", "-"], { ...dev, input: body });
      return all.wait(`helper's reply to "${body}" (dsh: ${JSON.stringify(did())})`, async () => {
        const q = await queued();
        return q.includes(`helper: done: ${body}`) ? q : null;
      });
    };
    const idle = () =>
      all.wait("helper idle, as box sees it", async () => {
        const s = (await box.json<{ seat: string; state: string }[]>(["status", "team"])).find(
          (x) => x.seat === "helper",
        );
        return s?.state === "idle" ? true : null;
      });

    await all.step("the first message starts it", async () => {
      await asks("count the files");
      const first = did().find((x) => "argv" in x);
      assert.deepEqual(first?.["argv"], ["--profile", "batolin"]);
      await idle();
    });
    await all.step("the next goes to the same session", async () => {
      assert.deepEqual(await asks("count them again"), [
        "helper: done: count the files",
        "helper: done: count them again",
      ]);
      const sessions = new Set(did().flatMap((x) => ("session" in x ? [x["session"]] : [])));
      assert.equal(sessions.size, 1, [...sessions].join(", "));
      await idle();
    });
    // Fails if a passive message, a system notice as well, is held for ever (dsh has no hook that
    // takes them, #566), wakes the seat by itself, or does not come with what wakes it next.
    await all.step("passive ones: they wake nothing, and come with the next", async () => {
      const prompts = () => did().filter((x) => "prompt" in x).length;
      const before = prompts();
      await box.ok(["send", "helper", "--deliver", "passive", "-"], {
        ...dev,
        input: "by the way",
      });
      await all.wait("by the way at helper's", async () => {
        const s = (
          await laptop.json<{ seat: string; undelivered: number }[]>(["status", "team"])
        ).find((x) => x.seat === "helper");
        return s !== undefined && s.undelivered > 0 ? true : null;
      });
      await new Promise((r) => setTimeout(r, 2000));
      assert.equal(prompts(), before, "nothing ran for it");
      await asks("and once more");
      const last = JSON.stringify(
        did()
          .filter((x) => "prompt" in x)
          .at(-1),
      );
      assert.match(last, /by the way/);
      assert.match(last, /and once more/);
      await idle();
    });
    all.done();
  });
});
