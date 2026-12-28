import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { HUB_LOOK_MS, HUB_WAIT_MS, hubWaitHooks, viaHub } from "../src/cli/hub-connection.ts";
import { type Client, RequestError } from "../src/client.ts";

// A command's request to the hub while the connection is down (4.13): waited for and sent once
// more only when it had not gone out, and only when waiting can help.

const offline = (sent: boolean) =>
  new RequestError({ code: "offline", message: "the hub cannot be reached now", sent });

/** viaHub over a local process that answers `replies` in turn, its link in `states` in turn. */
async function ask(
  t: TestContext,
  o: { replies: unknown[]; states: string[]; connect?: Error; waitMs?: number },
) {
  hubWaitHooks.waitMs = o.waitMs ?? 60_000;
  hubWaitHooks.lookMs = 20;
  t.after(() => Object.assign(hubWaitHooks, { waitMs: HUB_WAIT_MS, lookMs: HUB_LOOK_MS }));
  const asked: string[] = [];
  const next = <T>(list: T[]) => (list.length > 1 ? list.shift() : list[0]) as T;
  const client = {
    request: async (op: string) => {
      asked.push(op);
      if (op === "local.status") return { cloud: { state: next(o.states) } };
      if (op === "device.connect") {
        if (o.connect !== undefined) throw o.connect;
        return {};
      }
      const r = next(o.replies);
      if (r instanceof Error) throw r;
      return r;
    },
  } as unknown as Client;
  let said = "";
  const stderr = new PassThrough().on("data", (d: Buffer) => {
    said += d.toString();
  });
  const { signal } = new AbortController();
  const ctx = { signal, stderr, stdout: stderr, env: {} } as unknown as CommandContext;
  const result = await viaHub(ctx, client, "cloud.control", {}, "en").catch((e: unknown) => e);
  const count = (op: string) => asked.filter((a) => a === op).length;
  return {
    result,
    said,
    sent: count("cloud.control"),
    looked: count("local.status"),
    connects: count("device.connect"),
  };
}

describe("a request to the hub while the connection is down", () => {
  // Fails if a request that had not gone out is not sent once the connection is back, the device
  // is not told to connect now, or what is waited for is not said; or if any of it is done when
  // the first try is answered.
  it("not sent: waited for, said, sent once more", async (t) => {
    const states = ["offline", "connecting", "connected"];
    const r = await ask(t, { replies: [offline(false), { fine: 1 }], states });
    assert.deepEqual([r.result, r.sent, r.connects], [{ fine: 1 }, 2, 1]);
    assert.match(r.said, /waiting for the connection/);
    const at = await ask(t, { replies: [{ fine: 1 }], states: ["offline"] });
    assert.deepEqual([at.sent, at.looked, at.said], [1, 0, ""]);
  });

  // Fails if a request that may have gone out is sent again (it may have been carried out), or
  // another refusal is taken for the connection being down.
  it("maybe sent, or another refusal: never sent again", async (t) => {
    for (const e of [offline(true), new RequestError({ code: "offline", message: "?" })]) {
      const r = await ask(t, { replies: [e, { fine: 1 }], states: ["connected"] });
      assert.deepEqual([r.result, r.sent, r.looked], [e, 1, 0]);
    }
    const no = new RequestError({ code: "not_allowed", message: "no", sent: false });
    assert.equal((await ask(t, { replies: [no], states: ["connected"] })).sent, 1);
  });

  // Fails if a connection that will not come back by itself is waited for, or made again: one
  // another connection replaced would be taken over, a device not joined waited for in vain.
  it("replaced, revoked, not joined: said at once, not connected again", async (t) => {
    for (const state of ["replaced", "revoked", "reregister_required", "not_admitted", "none"]) {
      const e = offline(false);
      const r = await ask(t, { replies: [e], states: [state] });
      assert.deepEqual([r.result, r.sent, r.connects, r.said], [e, 1, 0, ""], state);
    }
    // Found out while waiting.
    const e = offline(false);
    const r = await ask(t, {
      replies: [e],
      waitMs: 1_000,
      states: ["offline", "connecting", "revoked"],
    });
    assert.deepEqual([r.result, r.sent, r.looked], [e, 1, 3]);
  });

  // Fails if one that does not come back in time is waited for longer, or its error is not the
  // one the request got; or if a session, which may not have the device connect, does not wait
  // for the device's own next try.
  it("not in time: the request's own error; a session waits too", async (t) => {
    const e = offline(false);
    const late = await ask(t, { replies: [e], states: ["offline"], waitMs: 250 });
    assert.deepEqual([late.result, late.sent], [e, 1]);
    const connect = new RequestError({ code: "not_allowed", message: "for operators" });
    const states = ["offline", "connected"];
    const r = await ask(t, { replies: [offline(false), { fine: 1 }], states, connect });
    assert.deepEqual([r.result, r.sent], [{ fine: 1 }, 2]);
  });

  // Fails if the connection is looked at more often than every half second: each look is a whole
  // local.status, for up to 15 s, by every command waiting.
  it("looked at every half second", () => {
    assert.deepEqual([HUB_WAIT_MS, HUB_LOOK_MS], [15_000, 500]);
    assert.deepEqual(hubWaitHooks, { waitMs: HUB_WAIT_MS, lookMs: HUB_LOOK_MS });
  });
});
