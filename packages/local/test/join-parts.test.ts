// join.ask and join.answer in the local process (4.14, 5.11 "一段话加入"): who may ask what, over the
// socket. The hub and the browser are stand-ins. Each test says what makes it fail.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { certificateFingerprint } from "../src/cloud/cloud-file.ts";
import type { Written } from "../src/local/connections.ts";
import type { AskReply } from "../src/local/join-asks.ts";
import { JoinParts, type JoinPartsOptions } from "../src/local/join-parts.ts";
import { ADMISSION_MS, writeInvite } from "../src/protocol/admission.ts";
import { assertNotRoot } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// The same text each time it is made.
const EXPIRES = Date.now() + ADMISSION_MS / 2;
const invite = (line = "apps", fingerprint = Buffer.alloc(32, 3).toString("base64url")) =>
  writeInvite({
    id: Buffer.alloc(16, 1).toString("base64url"),
    origin: "https://192.168.1.5:7443",
    fingerprint,
    ...{ from: "lin", name: "mick", line, prefix: "mick-" },
    open: { match: ["lin-desk"], to: "mick-desk", wake: true },
    expires: EXPIRES,
  });

const SESSION = { session_hint: { host: "claude-code", session_id: "s1" } };

async function rig(t: TestContext) {
  const opened: string[] = [];
  let asked = 0;
  const hub = new Proxy({} as NonNullable<JoinPartsOptions["hub"]>, {
    get: () => async () => {
      asked++;
      throw new Error("no hub here");
    },
  });
  const w = await world(t, undefined, {
    joining: {
      hub,
      open: async (url) => {
        opened.push(url);
        return () => {};
      },
    },
  });
  return { w, opened, asked: () => asked };
}

describe("an invitation in the local process", () => {
  // Fails if a session is taken to know that it can go on, by an answer that never got to it: then
  // neither it nor batolin takes the seat (#1219).
  it("let in: told only once the answer is written out", async (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bat-parts-")));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const der = Buffer.from("a certificate");
    const fingerprint = certificateFingerprint(der);
    const text = invite("apps", fingerprint);
    const kept = {
      ...{ version: 1, invite: text, state: "admitted", seat: true, session: "claude-code s1" },
      ...{ asked: Date.now(), until: EXPIRES, ended: Date.now(), interval: 5 },
      ...{ checkCode: "7KQ2M-X4T9P", deviceName: "laptop", device: "d", code: "c" },
      networkId: Buffer.alloc(16, 2).toString("base64url"),
      pin: { fingerprint, certificate: der.toString("base64url") },
    };
    writeFileSync(join(home, "join-ask.json"), JSON.stringify(kept), { mode: 0o600 });
    const parts = new JoinParts({
      ...{ home, lines: () => ["default"], takesPart: () => true, skips: () => false },
      sessionOf: () => ({ host: "claude-code", sessionId: "s1", hostPid: null, hostStart: null }),
      openSessions: async () => [],
      desk: {
        place: () => "here",
        seat: () => assert.fail("it asked a moment ago"),
        tellSession: () => false,
        tellPerson: () => {},
      },
      log: () => {},
    } as unknown as JoinPartsOptions);
    t.after(() => parts.stop());
    parts.start();
    const ask = new Map(parts.handlers()).get("join.ask") as (ctx: unknown) => Promise<Written>;
    const ctx = { request: { frame: { invite: text } }, caller: { kind: "session" } };
    const answered = async (ok: boolean) => {
      const w = await ask(ctx);
      const { state, place } = w.result as AskReply;
      assert.deepEqual([state, place], ["admitted", "here"]);
      w.written(ok);
      return parts.wait.current()?.carried === true;
    };
    assert.equal(await answered(false), false);
    assert.equal(await answered(true), true);
  });

  // Fails if JoinParts stops forwarding live skips() updates into JoinAsks (#1211).
  it("the asking session's permission mode is read live through JoinParts", async (t) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bat-parts-mode-")));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    let skips = false;
    const text = invite("apps");
    const parts = new JoinParts({
      ...{ home, lines: () => ["default"], takesPart: () => false, skips: () => skips },
      sessionOf: () => ({ host: "claude-code", sessionId: "s1", hostPid: null, hostStart: null }),
      openSessions: async () => [],
      knownNotBy: () => null,
      open: async () => null,
      desk: {
        place: () => "here",
        seat: () => assert.fail("not seated here"),
        tellSession: () => false,
        tellPerson: () => {},
      },
      log: () => {},
    });
    t.after(() => parts.stop());
    const handlers = new Map(parts.handlers());
    const ask = handlers.get("join.ask") as (ctx: unknown) => Promise<Written>;
    const answer = handlers.get("join.answer") as (ctx: unknown) => Promise<unknown>;
    await ask({ request: { frame: { invite: text } }, caller: { kind: "session" } });
    const first = (await answer({
      request: { frame: { invite: text } },
      caller: { kind: "operator" },
    })) as { session: { asks: boolean | null }; shown: string };
    assert.equal(first.session.asks, null);

    skips = true;
    const refreshed = (await answer({
      request: { frame: { invite: text } },
      caller: { kind: "operator" },
    })) as { session: { asks: boolean | null } };
    assert.equal(refreshed.session.asks, false);

    const stale = (await answer({
      request: { frame: { invite: text, answer: "session", shown: first.shown } },
      caller: { kind: "operator" },
    })) as { changed?: true; change?: string; session: { asks: boolean | null } };
    assert.deepEqual([stale.changed, stale.change, stale.session.asks], [true, "mode", false]);
  });

  // Fails if a session can answer, or look at what the person is shown (the check code is there);
  // or a page opens for the person, who is in a terminal.
  it("a session and a seat ask; the person alone answers", async (t) => {
    const r = await rig(t);
    const session = await r.w.open(SESSION);
    const seat = await r.w.seat("dev");
    const op = await r.w.open();
    for (const c of [session, seat]) {
      for (const params of [{}, { answer: "session" }, { answer: "no" }, { yes: true }]) {
        const got = await c.request("join.answer", { invite: invite(), ...params });
        assert.equal(code(got), "not_allowed");
      }
    }
    assert.equal(ok(await op.request("join.ask", { invite: invite() }))["state"], "asked");
    assert.deepEqual(r.opened, []);
    const said = ok(await session.request("join.ask", { invite: invite() }));
    assert.deepEqual([said["state"], said["page"], said["seat"]], ["asked", false, null]);
    assert.equal(r.opened.length, 1);
    assert.equal(JSON.stringify(said).includes("127.0.0.1"), false);
    const seen = ok(await op.request("join.answer", { invite: invite() }));
    // That it asks before it runs a command is never supposed.
    assert.equal((seen["session"] as { asks: unknown }).asks, null);
    assert.equal(r.asked(), 0);
    const given = { invite: invite(), shown: seen["shown"] };
    ok(await op.request("join.answer", { ...given, answer: "no" }));
    assert.equal(ok(await session.request("join.ask", { invite: invite() }))["state"], "declined");
    assert.equal(r.asked(), 0);
  });

  // Fails if a line of this computer's own could be joined over, or two answers are taken at once.
  it("refused: a line there is here already; two answers in one", async (t) => {
    const r = await rig(t);
    const op = await r.w.open();
    const same = { invite: invite("default") };
    const seen = ok(await op.request("join.answer", same));
    assert.equal(seen["hindrance"], "same_line");
    const answer = { ...same, shown: seen["shown"], answer: "only" };
    assert.equal(code(await op.request("join.answer", answer)), "not_allowed");
    const both = { invite: invite(), answer: "no", yes: true };
    assert.equal(code(await op.request("join.answer", both)), "bad_request");
    assert.equal(code(await op.request("join.ask", { invite: "x" })), "bad_request");
    assert.equal(r.asked(), 0);
  });
});
