import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { VERSION } from "../../src/version.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { hasTag, released } from "./release.ts";
import { hubUp, joined, localsUp, seat, seats, teamShared } from "./steps.ts";

// A device and a LAN hub of different versions of batolin (5.10 hello), every part a process of
// its own (devices.ts): the earlier one is 0.2.0 itself, run from its tag (release.ts). Joining, a shared
// line, and messages both ways work as between equal ones; what only the later has is left out.

const TAG = "v0.2.0";
/** Set where the tag must be there (CI): without it the tests fail instead of being skipped. */
const REQUIRED = process.env["BATOLIN_E2E_TAGS"] === "1";
const skip =
  hasTag(TAG) || REQUIRED
    ? false
    : `NOT RUN: no tag ${TAG} in this clone: git fetch --depth=1 origin tag ${TAG}`;

describe("batolin 0.2.0 on one end, this version on the other", { skip }, () => {
  // Fails if this version's hub does not take 0.2.0's hello, or this version's device does not
  // take 0.2.0's reply to its own (either would end the connection, or keep it from being ready);
  // if a request the hub does not know breaks the connection or keeps messages from passing; or
  // if a hand-over between the two is not refused with the earlier one named to upgrade.
  for (const earlier of ["laptop", "box"] as const) {
    const what = earlier === "box" ? "an earlier hub" : "an earlier device";
    it(`${what}: joined, a line shared, a message and its reply`, {
      timeout: 240_000,
    }, async (t) => {
      const all = devices(t);
      const box = all.device("box");
      const laptop = all.device("laptop");
      const port = await freePort("127.0.0.1");
      const old = earlier === "box" ? box : laptop;
      old.runs(released(all.root, TAG));
      await localsUp(all, [box, laptop]);
      await all.step("the versions they run", async () => {
        const version = async (d: Device) =>
          (await d.json<{ version: string }>(["local", "status"])).version;
        assert.equal(await version(old), TAG.slice(1));
        assert.equal(await version(old === box ? laptop : box), VERSION);
      });
      await hubUp(all, box, port);
      await joined(all, box, laptop, port);
      await teamShared(all, box, laptop);

      await all.step("a message and its reply", async () => {
        const dev = await seat(box, "dev");
        const ops = await seat(laptop, "ops");
        await all.wait("each shows the other's seat, and where it is", async () => {
          const [a, b] = [await seats(box), await seats(laptop)];
          return a.get("ops") === "laptop" && b.has("dev") ? true : null;
        });
        const body = async (d: Device, as: typeof dev, id: string) =>
          all.wait(`${id} on ${d.name}`, async () => {
            const r = await d.cli(["msg", "get", id, "--json"], as);
            return r.code === 0 ? (JSON.parse(r.stdout) as { body: string }).body.trim() : null;
          });
        const sent = await box.json<{ id: string }>(["send", "ops", "-"], {
          ...dev,
          input: "ping",
        });
        assert.equal(await body(laptop, ops, sent.id), "ping");
        const back = await laptop.json<{ id: string }>(["reply", sent.id], {
          ...ops,
          input: "pong",
        });
        assert.equal(await body(box, dev, back.id), "pong");
      });

      await all.step("one connection all along, on each", async () => {
        for (const d of [box, laptop]) {
          const log = readFileSync(join(d.home, "local.log"), "utf8");
          assert.equal(log.match(/cloud: connected$/gm)?.length, 1, `${d.name}:\n${log}`);
          if (d === laptop && earlier === "box") {
            assert.match(log, /account\.report: not known to this cloud \(an earlier version\)/);
          }
        }
      });

      if (earlier === "laptop") {
        await all.step("a hand-over to it: refused, laptop to be upgraded", async () => {
          const r = await box.cli(["hub", "handover", "laptop"]);
          assert.equal(r.code, 1, r.all);
          assert.match(r.all, /upgrade batolin on laptop first/);
          assert.match(r.all, /the target: "laptop" \([^)]*hub storage not reported\)/);
        });
      }
      all.done();
    });
  }
});
