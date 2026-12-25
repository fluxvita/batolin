import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { connected, hubUp, joined, localsUp, seat, teamShared } from "./steps.ts";

// A seat's name and what it is for (decision record 0057), from the computer the seat is on to the
// same person's other one. Every part a process of its own (devices.ts). That a collaborator is
// given neither is in packages/cloud's control-plane.test.ts: a LAN hub takes no invitation, so
// there is no second user here to ask as.

const KEYS = ["title", "title_by", "about", "about_by"] as const;

/** What `d` says of `name` on team: its name, who wrote it, the description, who wrote that. */
async function said(d: Device, name: string) {
  const all = await d.json<({ seat: string } & Record<string, unknown>)[]>(["status", "team"]);
  const s = all.find((x) => x.seat === name);
  return s === undefined ? null : KEYS.map((k) => s[k]);
}

describe("a seat's name and description on another computer", { skip: NOT_AMONG_FEW }, () => {
  // Fails if the other computer is not given them, one that is changed or taken away stays there as
  // it was or takes the other with it, one changed while that computer was away is not there once
  // it is back, or they can be changed from a computer the seat is not on.
  it("given, changed, taken away, and changed while it was away", {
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
    /** Both computers say `want` of dev. */
    const both = async (want: unknown[]) => {
      assert.deepEqual(await said(box, "dev"), want, "on box, where it is");
      let last: unknown = null;
      await all
        .wait("laptop says the same", async () => {
          last = await said(laptop, "dev");
          return JSON.stringify(last) === JSON.stringify(want) ? true : null;
        })
        .catch(() => assert.deepEqual(last, want, "on laptop, after 30 s"));
    };
    const change = ["seat", "describe", "team:dev"];

    await all.step("none at first", () => both([null, null, null, null]));
    await all.step("the person names it and says what it is for", async () => {
      await box.ok([...change, "--name", "API 工作", "-"], { input: "Owns the public API.\n" });
      await both(["API 工作", "person", "Owns the public API.", "person"]);
    });
    await all.step("its session changes the description, the name stays", async () => {
      await box.ok(["seat", "describe", "-"], { ...dev, input: "Owns the API and its docs." });
      await both(["API 工作", "person", "Owns the API and its docs.", "session"]);
    });
    await all.step("not from laptop, where the seat is not", async () => {
      const r = await laptop.cli([...change, "--name", "Mine"]);
      assert.notEqual(r.code, 0);
      assert.match(r.stderr, /not_local/);
      await both(["API 工作", "person", "Owns the API and its docs.", "session"]);
    });
    await all.step("the name taken away, the description stays", async () => {
      await box.ok([...change, "--no-name"]);
      await both([null, null, "Owns the API and its docs.", "session"]);
    });
    await all.step("changed while laptop is away: there once it is back", async () => {
      await laptop.ok(["local", "stop"]);
      await box.ok([...change, "--name", "Public API", "--no-about"]);
      await laptop.ok(["line", "ls"]);
      await connected(all, laptop);
      await both(["Public API", "person", null, null]);
    });
    await all.step("all of it taken away", async () => {
      await box.ok([...change, "--no-name"]);
      await both([null, null, null, null]);
    });
    all.done();
  });
});
