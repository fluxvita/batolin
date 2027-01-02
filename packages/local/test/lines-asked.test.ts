// Which lines this computer takes part in (5.0): a hub's list has a line of a name that is here
// already only as its person asked for it on this computer, or it was taken part in before the
// registration was made anew. A name that is not here is taken as it comes.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { deviceLinesAdd } from "../src/cli/commands/device-lines.ts";
import { status } from "../src/cli/commands/status.ts";
import { askAboutOwnLines, isTheirs } from "../src/cli/own-lines.ts";
import { inARow, ours } from "../src/cli/words/catalogue.ts";
import { linesWords } from "../src/cli/words/lines.ts";
import { statusWords } from "../src/cli/words/status.ts";
import { Client } from "../src/client.ts";
import { type CloudFile, certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { dispatchEvent, dispatchState, type LinkParams } from "../src/cloud/cloud-link.ts";
import { createConfirmKey } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { makeCertificate } from "../src/hub/lan/certificate.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { localParts } from "../src/local/process.ts";
import { ulid } from "../src/ulid.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, until } from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

const NET = Buffer.alloc(16, 7).toString("base64url");
const HUB = "https://hub.example.com";
const RULES = JSON.stringify({ version: 1 });
type Reply = Record<string, unknown>;

/** A registration on a LAN hub. */
function onLan(device: string): CloudFile {
  const { der } = makeCertificate("a-hub");
  return {
    ...{ origin: "https://127.0.0.1:7421", device_id: device, device_name: "box" },
    ...{ mode: "lan", network_id: NET, epoch: 1, certificate: der.toString("base64url") },
    fingerprint: certificateFingerprint(der),
  };
}

/** A local process in a hub of the test's, which gives the lines it is told to. */
async function serve(t: TestContext, prepare: (home: string) => void = () => {}, lan = false) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  prepare(sb.home);
  const device = deviceKey(sb.home).thumbprint;
  const cloud = { origin: HUB, device_id: device, device_name: "box" };
  writeCloudFile(sb.home, lan ? onLan(device) : cloud);
  const sent: { op: string; params: Reply }[] = [];
  let last!: LinkParams;
  let answer: (op: string, params: Reply) => Reply = () => ({});
  const link = async (op: string, p: Reply) => {
    sent.push({ op, params: p });
    if (op !== "sync.pull") return { ok: true, result: answer(op, p) };
    const [line] = p["lines"] as [string];
    const its = { line, version: 1, rules: { version: 1 }, retention_days: 14 };
    return { ok: true, result: { snapshots: [{ ...its, names: [], subscriptions: [] }] } };
  };
  const local = inProcessWithStore(t, sb, (store) =>
    localParts(
      sb.paths,
      store,
      () => {},
      undefined,
      (p) => {
        last = p;
        return {
          state: "connected" as const,
          ...{ start() {}, stop() {}, wake() {}, connectNow() {}, skew: () => null },
          request: (op: string, params: Reply = {}) => link(op, params) as never,
        };
      },
    ),
  );
  await local.start(identity(sb.home));
  await until(() => last !== undefined);
  const store = local.store;
  assert.ok(store);
  ends.push(() => dispatchState(last.handlers ?? [], "offline", () => {}));
  const port = { request: async (op: string, p: Reply = {}) => link(op, p) };
  return {
    ...{ sb, local, store, sent, device },
    answers: (f: typeof answer) => {
      answer = f;
    },
    /** The hub's answer to hello: these are your lines. */
    hello: async (lines: string[]) => {
      for (const h of last.handlers ?? [])
        await h.hello?.({ lines, user: "lan:ann" } as never, port as never);
    },
    /** And as they change. */
    changed: (lines: string[]) =>
      void dispatchEvent(last.handlers ?? [], { event: "lines.changed", lines } as never, () => {}),
    /** Anything else it sends down. */
    tell: (frame: Reply) => void dispatchEvent(last.handlers ?? [], frame as never, () => {}),
    /** Something of the line here: its directory. */
    here: (line: string) =>
      mkdirSync(join(sb.home, "lines", line), { mode: 0o700, recursive: true }),
    seat: (line: string) =>
      store.identities.newInstance(line, "dev", "operator", DEFAULT_SEAT_CAPABILITIES, {
        ...{ host: null, sessionId: null, hostPid: null, hostStart: null },
      }),
    joined: () => store.cloudLines.joined().toSorted(),
  };
}

/** What ends the connections of the test that runs: before its store closes, as a stop does. */
const ends: (() => void)[] = [];
const test = (name: string, fn: (t: TestContext) => Promise<void>) =>
  it(name, async (t) => {
    await fn(t);
    for (const end of ends.splice(0)) end();
    await new Promise((r) => setTimeout(r, 60));
  });

describe("a line of this computer's own, on the hub's list", () => {
  // Fails if a line of this computer's own takes part unasked, whatever there is of it here.
  for (const [what, prepare, then] of [
    ["a seat", () => {}, "seat"],
    [
      "a rules file",
      (home: string) => {
        mkdirSync(join(home, "lines", "own"), { mode: 0o700 });
        writeFileSync(join(home, "lines", "own", "rules.json"), RULES, { mode: 0o600 });
      },
      null,
    ],
    [
      "a declared seat",
      (home: string) => {
        const seats = [{ line: "own", name: "w", kind: "claude-code", run: "manual" }];
        writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, seats }), {
          mode: 0o600,
        });
      },
      null,
    ],
    [
      "a wildcard seat",
      (home: string) => {
        const start = { argv: ["claude"], cwd: "/srv/app", prompt: "You are {seat}." };
        const more = { kind: "claude-code", run: "on_message", start, max_running: 1 };
        const seats = [{ line: "own", name: { prefix: "w-" }, ...more, max_names: 2 }];
        writeFileSync(join(home, "config.json"), JSON.stringify({ version: 1, seats }), {
          mode: 0o600,
        });
      },
      null,
    ],
    ["a source", () => {}, "source"],
    ["a message that waits", () => {}, "message"],
  ] as const) {
    test(`with ${what}: not taken part in, by hello or later`, async (t) => {
      const s = await serve(t, prepare);
      if (then === "seat") s.seat("own");
      if (then === "source") s.store.identities.issueCredential("source", "own", "gh");
      if (then === "message") {
        const at = new Date().toISOString();
        s.store.accept(
          {
            ...{
              id: ulid(),
              line: "own",
              ts: at,
              subject: "seat.gone",
              from: { kind: "seat", name: "x", instance: "1" },
            },
            ...{
              origin: "session",
              deliver: "turn",
              reply_to: null,
              refs: [],
              sig: null,
              body: "x",
            },
          } as never,
          [{ seat: "gone", sender: "seat:x", bytes: 1, ceiling: "turn" }],
        );
      }
      await s.hello(["own", "new"]);
      assert.deepEqual(s.joined(), ["new"]);
      s.changed(["own", "new", "newer"]);
      await until(() => s.joined().includes("newer"));
      assert.deepEqual(s.joined(), ["new", "newer"]);
      const pulls = s.sent.filter((r) => r.op === "sync.pull").flatMap((r) => r.params["lines"]);
      assert.ok(pulls.includes("new"), "of the others it is");
      assert.ok(!pulls.includes("own"), "nothing of it asked of the hub");
    });
  }

  // Fails if a line that may be declared in a config.json that cannot be read is taken; or if a new
  // name is still refused once it can be.
  test("config.json not to be read: nothing new until it is", async (t) => {
    const config = (home: string, text: string) =>
      writeFileSync(join(home, "config.json"), text, { mode: 0o600 });
    const s = await serve(t, (home) => config(home, "{"));
    await s.hello(["new"]);
    assert.deepEqual(s.joined(), []);
    config(s.sb.home, JSON.stringify({ version: 1 }));
    await s.hello(["new"]);
    assert.deepEqual(s.joined(), ["new"]);
  });

  // Fails if one asked for on this computer is not taken part in, or only once it is confirmed here.
  test("asked for here: taken part in", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello([]);
    s.answers(() => ({
      ...{ proposal_id: "p".repeat(22) },
      confirm_url: `https://hub.example.com/confirm/${"p".repeat(22)}`,
    }));
    const op = await s.sb.raw();
    t.after(() => op.close());
    await op.hello();
    const params = { device: s.device, lines: ["own"], base: [] };
    ok(await op.request("cloud.propose", { kind: "device.lines", params }));
    s.changed(["own"]);
    await until(() => s.joined().length === 1);
    assert.deepEqual(s.joined(), ["own"]);
  });

  // Fails if what was asked at one hub counts at another.
  test("asked for at one hub, on another's list: not taken part in", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello([]);
    s.store.cloudLines.asked.ask(HUB, ["own"]);
    s.store.cloudLines.claim(`lan:${NET}`, "B".repeat(43));
    await s.hello(["own"]);
    assert.deepEqual(s.joined(), []);
  });

  // Fails if what was asked counts more than once: no longer taken part in, it is asked for anew.
  test("asked for, taken, and taken away: asked anew", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello([]);
    s.store.cloudLines.asked.ask(HUB, ["own"]);
    s.changed(["own"]);
    assert.deepEqual(s.joined(), ["own"]);
    s.changed([]);
    s.changed(["own"]);
    assert.deepEqual(s.joined(), []);
  });

  // Fails if a line kept here after it was taken part in takes part again unasked.
  test("taken part in, then not: this computer's own again", async (t) => {
    const s = await serve(t);
    await s.hello(["team"]);
    s.here("team");
    s.changed([]);
    await until(() => s.joined().length === 0);
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), []);
  });

  // Fails if a line is lost as this computer registers anew in the same hub; or if what was kept for
  // that is used twice.
  test("registered anew at the same hub: those it was in are taken again, once", async (t) => {
    const s = await serve(t);
    await s.hello(["team"]);
    s.here("team");
    s.store.cloudLines.claim(HUB, "C".repeat(43));
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), ["team"]);
    s.changed([]);
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), []);
  });

  // Fails if it takes part at another hub that has a line of that name, or at the first one again
  // after another: it was this computer's own in between.
  test("registered elsewhere, and back: this computer's own at each", async (t) => {
    const s = await serve(t);
    await s.hello(["team"]);
    s.here("team");
    s.store.cloudLines.claim(`lan:${NET}`, "B".repeat(43));
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), []);
    s.store.cloudLines.claim(HUB, "C".repeat(43));
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), []);
  });

  // Fails if the lines take part again unasked once this computer is back at a hub its person left
  // (device reset-key: cloud.json gone): they are its own from the moment it left.
  test("the hub left, and joined again: asked anew", async (t) => {
    const s = await serve(t);
    await s.hello(["team"]);
    s.here("team");
    s.store.cloudLines.clear();
    s.store.cloudLines.claim(HUB, "C".repeat(43));
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), []);
  });

  // Fails if a hello that does not say which lines counts as one that did: what was kept would be
  // gone, and the lines with it.
  test("registered anew, and the first hello has no lines: the next still counts", async (t) => {
    const s = await serve(t);
    await s.hello(["team"]);
    s.here("team");
    s.store.cloudLines.claim(HUB, "C".repeat(43));
    await s.hello("none" as never);
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), ["team"]);
  });

  // Fails if the lines are taken and what let them be is not gone with it, or the other way round:
  // stopped in between, a line would be lost, or what was kept count twice.
  test("taken, and what was kept gone: in one step", async (t) => {
    const s = await serve(t);
    await s.hello(["team"]);
    s.here("team");
    const { cloudLines } = s.store;
    cloudLines.claim(HUB, "C".repeat(43));
    const greeted = cloudLines.asked.greeted.bind(cloudLines.asked);
    cloudLines.asked.greeted = () => {
      throw new Error("stopped");
    };
    await s.hello(["team"]).catch(() => {});
    assert.deepEqual(s.joined(), []);
    cloudLines.asked.greeted = greeted;
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), ["team"]);
  });

  // Fails if a line that is only waiting to be cleared here is refused as its hub has it back
  // (restored from a backup made before it was removed): the last there is of it would be cleared.
  // Or if it is taken once its person said to keep it, or by another hub; or one that is not to be
  // cleared by itself, a collaborator's.
  for (const [what, clears, keep, elsewhere, taken] of [
    ["taken again", 7, false, false, ["team"]],
    ["kept by its person: not", 7, true, false, []],
    ["on another hub's list: not", 7, false, true, []],
    ["another person's line, not cleared by itself: not", null, false, false, []],
  ] as const) {
    test(`removed, and to be cleared here: ${what}`, async (t) => {
      const s = await serve(t);
      await s.hello(["team"]);
      s.here("team");
      s.changed([]);
      const now = Date.now();
      s.store.lineRemovals.ending({
        ...{ line: "team", by: "desk", at: Math.floor(now / 1000), learned_at: now },
        clears_at: clears === null ? null : now + clears * 86_400_000,
      });
      if (keep) assert.ok(s.store.lineRemovals.notEnding("team"));
      if (elsewhere) {
        s.store.cloudLines.claim(`lan:${NET}`, "B".repeat(43));
        s.store.cloudLines.of("second").claim(HUB, s.device);
        assert.deepEqual(s.store.cloudLines.of("second").ofList(["team"]).taken, []);
        return;
      }
      await s.hello(["team"]);
      assert.deepEqual(s.joined(), taken);
    });
  }

  // Fails if a line waiting to be cleared is lost as this computer registers anew at the same hub
  // before it is back on the list (a hub restored, and --rejoin); or if it is taken once kept.
  for (const keep of [false, true]) {
    test(`to be cleared here, and registered anew: ${keep ? "kept, not taken" : "taken again"}`, async (t) => {
      const s = await serve(t);
      await s.hello(["team"]);
      s.here("team");
      s.changed([]);
      const now = Date.now();
      s.store.lineRemovals.ending({
        ...{ line: "team", by: "desk", at: Math.floor(now / 1000), learned_at: now },
        clears_at: now + 86_400_000,
      });
      s.store.cloudLines.claim(HUB, "C".repeat(43));
      if (keep) {
        const op = await s.sb.raw();
        t.after(() => op.close());
        await op.hello();
        ok(await op.request("line.keep", { line: "team" }));
      }
      await s.hello(["team"]);
      assert.deepEqual(s.joined(), keep ? [] : ["team"]);
    });
  }

  // Fails if one confirmed between the hub's list and this computer's asking after it is let go: the
  // list that has it comes only then. Or if it is asked for still once a list after that has not.
  for (const [what, then, taken] of [
    ["on the list that comes after", "changed", ["own"]],
    ["not on the next hello's: void", "hello", []],
  ] as const) {
    test(`confirmed, ${what}`, async (t) => {
      const s = await serve(t);
      s.seat("own");
      await s.hello([]);
      const id = "p".repeat(22);
      s.answers((op) =>
        op === "proposal.get"
          ? { state: "confirmed" }
          : { proposal_id: id, confirm_url: `https://hub.example.com/confirm/${id}` },
      );
      const op = await s.sb.raw();
      t.after(() => op.close());
      await op.hello();
      const params = { device: s.device, lines: ["own"], base: [] };
      ok(await op.request("cloud.propose", { kind: "device.lines", params }));
      await s.hello([]);
      await until(() => s.sent.some((r) => r.op === "proposal.get"));
      await new Promise((r) => setTimeout(r, 50));
      if (then === "hello") await s.hello([]);
      s.changed(["own"]);
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(s.joined(), taken);
    });
  }

  // Fails if an update drops a line that is taken part in: every one of before is there already.
  test("taken part in before the update: goes on", async (t) => {
    const s = await serve(t);
    s.store.cloudLines.setJoined(["team"]);
    s.here("team");
    await s.hello(["team"]);
    assert.deepEqual(s.joined(), ["team"]);
  });

  // What an update cannot know of (5.0): asked for on a batolin that did not write it down yet; the
  // same for one registered anew there and not heard of since. Fails if such a line is taken all the
  // same, or anything of it is lost.
  test("asked for before the update, confirmed after it: not taken, and as it was", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello(["own"]);
    assert.deepEqual(s.joined(), []);
    assert.equal(s.store.identities.seat("own", "dev")?.instance?.ended, null);
  });

  // Fails if what was asked for holds after the person said no to it, or it ran out.
  test("asked for, and rejected: not taken part in", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello([]);
    const id = "p".repeat(22);
    let state = "pending";
    s.answers((op) =>
      op === "proposal.get"
        ? { state }
        : { proposal_id: id, confirm_url: `https://hub.example.com/confirm/${id}` },
    );
    const op = await s.sb.raw();
    t.after(() => op.close());
    await op.hello();
    const params = { device: s.device, lines: ["own"], base: [] };
    ok(await op.request("cloud.propose", { kind: "device.lines", params }));
    state = "rejected";
    ok(await op.request("cloud.proposal", { proposal_id: id }));
    await s.hello(["own"]);
    assert.deepEqual(s.joined(), []);
  });

  // Fails if one that did not get to the hub counts as asked for; or one that may have does not.
  test("asked for with the hub away: only if it may have it", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello([]);
    const op = await s.sb.raw();
    t.after(() => op.close());
    await op.hello();
    const params = { device: s.device, lines: ["own"], base: [] };
    for (const [sent, taken] of [
      [false, []],
      [true, ["own"]],
    ] as const) {
      s.answers(() => {
        throw new ProtocolError("offline", "gone", { sent });
      });
      const r = await op.request("cloud.propose", { kind: "device.lines", params });
      assert.equal(r["ok"], false);
      s.answers(() => ({}));
      await s.hello(["own"]);
      assert.deepEqual(s.joined(), taken, `sent: ${sent}`);
    }
  });

  // Fails if what is asked of a line already taken part in is kept, or another device's lines count.
  test("asked for: the lines new to this computer alone", async (t) => {
    const s = await serve(t);
    for (const l of ["own", "far"]) s.seat(l);
    await s.hello([]);
    const id = "p".repeat(22);
    s.answers(() => ({
      ...{ proposal_id: id, confirm_url: `https://hub.example.com/confirm/${id}` },
    }));
    const op = await s.sb.raw();
    t.after(() => op.close());
    await op.hello();
    const other = { device: "B".repeat(43), lines: ["far"], base: [] };
    ok(await op.request("cloud.propose", { kind: "device.lines", params: other }));
    const params = { device: s.device, lines: ["far", "own"], base: ["far"] };
    ok(await op.request("cloud.propose", { kind: "device.lines", params }));
    await s.hello(["own", "far"]);
    assert.deepEqual(s.joined(), ["own"]);
  });

  // Fails if the person's yes on this computer needs the hub, which has the line on its list already
  // and would refuse to add it; or if a line it does not list can be had that way.
  test("on the list, and its person says yes here: takes part at once", async (t) => {
    const s = await serve(t);
    for (const l of ["own", "other"]) s.seat(l);
    await s.hello(["own", "other"]);
    const op = await s.sb.raw();
    t.after(() => op.close());
    await op.hello();
    const cloud = async () => ok(await op.request("local.status", {}))["cloud"] as Reply;
    assert.deepEqual((await cloud())["not_asked"], ["other", "own"]);
    ok(await op.request("cloud.take", { line: "own" }));
    assert.deepEqual(s.joined(), ["own"]);
    assert.deepEqual((await cloud())["not_asked"], ["other"]);
    assert.ok(!s.sent.some((r) => r.op === "proposal.submit"));
    assert.equal((await op.request("cloud.take", { line: "elsewhere" }))["ok"], false);
    await s.hello(["own", "other"]);
    assert.deepEqual(s.joined(), ["own"], "and stays");
    // The hub away: said, and it is not taken for a yes to use later.
    for (const end of ends) end();
    const away = await op.request("cloud.take", { line: "other" });
    assert.equal((away["error"] as Reply)["code"], "offline");
    await s.hello(["own", "other"]);
    assert.deepEqual(s.joined(), ["own"]);
  });

  // Fails if a message the hub sends down for such a line is kept here, or handed to a seat of the
  // line this computer has of that name.
  test("on the list, not taken part in: a message for it is refused, and not kept", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello(["own"]);
    const id = ulid();
    s.tell({
      ...{ event: "msg.deliver", queue: { id: "q1", seq: 1 }, line_version: 1, to: ["dev"] },
      accepted_at: new Date().toISOString(),
      envelope: {
        ...{ v: 1, id, line: "own", ts: new Date().toISOString(), subject: "seat.dev" },
        from: { kind: "seat", name: "far", instance: "2.1" },
        ...{ origin: "session", deliver: "now", reply_to: null, refs: [], sig: null },
        body: "for the hub's line",
      },
    });
    const refused = () => s.sent.filter((r) => r.op === "msg.reject").map((r) => r.params);
    await until(() => refused().length === 1);
    assert.deepEqual(
      refused().map((r) => [r["id"] ?? r["message_id"], r["seat"], r["reason"]]),
      [[id, "dev", "not_allowed"]],
    );
    assert.equal(s.store.getMessage(id), null);
    assert.deepEqual(s.store.messaging.deliveriesOf(id), []);
  });

  // Fails if its person cannot have the hub stop listing it.
  test("on the list, and not wanted: the hub is told", async (t) => {
    const s = await serve(t);
    s.seat("own");
    await s.hello(["own"]);
    const op = await s.sb.raw();
    t.after(() => op.close());
    await op.hello();
    ok(await op.request("cloud.leave", { line: "own" }));
    assert.ok(s.sent.some((r) => r.op === "device.lines.leave" && r.params["line"] === "own"));
    assert.equal(s.store.identities.seat("own", "dev")?.instance?.ended, null);
  });

  // Fails if a line the hub has this computer take part in by itself is not told of; or one it began
  // with is, or one asked for here; or any more than once.
  test("a new name on the list: told of once", async (t) => {
    const s = await serve(t);
    await s.hello(["first"]);
    const op = await s.sb.raw();
    t.after(() => op.close());
    await op.hello();
    const given = async () =>
      (ok(await op.request("local.status", {}))["cloud"] as Reply)["given"] as string[];
    assert.deepEqual(await given(), []);
    s.store.cloudLines.asked.ask(HUB, ["asked"]);
    s.changed(["first", "asked", "work"]);
    await until(() => s.joined().length === 3);
    assert.deepEqual(await given(), ["work"]);
    ok(await op.request("cloud.told", { lines: ["work"] }));
    await s.hello(["first", "asked", "work"]);
    assert.deepEqual(await given(), []);
  });

  // Fails if it is written down at every connection, or never.
  test("not taken: in the run log once", async (t) => {
    const s = await serve(t);
    s.seat("own");
    for (let i = 0; i < 3; i++) await s.hello(["own"]);
    const said = () =>
      s.store.events().filter((e) => e.type === "rejected" && e.reason === "not_asked_for").length;
    assert.equal(said(), 1);
  });
});

describe("asked about as this computer joins", () => {
  const EN = [
    "The hub has a line own for this computer, and this computer has a line own of its own already, with the seats dev.",
    "It stays as it is, on this computer alone. To have it take part later: batolin device lines add own",
  ];
  const ZH = [
    "中枢上有一条给这台电脑的 line own，而这台电脑上已经有一条自己的 line own，上面有席位 dev。",
    "它照旧，只在这台电脑上。以后要参加：batolin device lines add own",
  ];
  const QUESTIONS = {
    en: "Have your own take part in it, with what is on it?",
    zh: "要让你自己的这条，带着上面的东西一起参加吗？",
  };

  // Fails if any word the person agreed to is another; if it takes part without a yes, or with
  // nobody to ask; or if the line named by the hub alone is asked about.
  for (const [what, language, terminal, yes, taken] of [
    ["no", "en", true, false, ["new"]],
    ["no, in Chinese", "zh", true, false, ["new"]],
    ["yes", "en", true, true, ["new", "own"]],
    ["nobody to ask", "en", false, true, ["new"]],
  ] as const) {
    test(`${what}`, async (t) => {
      const s = await serve(t);
      s.seat("own");
      await s.hello(["own", "new"]);
      const said: string[] = [];
      const asked: string[] = [];
      const ctx = {
        ...{ env: { BATOLIN_HOME: s.sb.home }, signal: AbortSignal.timeout(20_000) },
        connect: (o: { line?: string } = {}) =>
          Client.connect({
            ...{ client: { kind: "cli", version: "0" }, home: s.sb.home, autospawn: false },
            ...o,
          }),
        stderr: { write: (text: string) => said.push(...text.trimEnd().split("\n")), isTTY: false },
      } as unknown as CommandContext;
      await askAboutOwnLines(
        ctx,
        { terminal, language, whose: async () => () => "own" },
        {
          yes: async (q) => {
            asked.push(q);
            return yes;
          },
        },
      );
      const [first, stays] = language === "zh" ? ZH : EN;
      assert.equal(said[0], first);
      assert.deepEqual(asked, terminal ? [QUESTIONS[language]] : []);
      assert.equal(said.includes(stays as string), !taken.includes("own" as never));
      assert.deepEqual(s.joined(), taken);
    });
  }
});

describe("batolin device lines add, of a line on the hub's list already", () => {
  // Fails if it takes part without this computer's passphrase, or not with it; if anything is asked
  // of the hub, which would say its lines changed; or if one the hub does not list goes along with
  // it, unsaid.
  test("with the passphrase, and not without", async (t) => {
    const s = await serve(t, undefined, true);
    for (const l of ["own", "other"]) s.seat(l);
    await s.hello(["own"]);
    createConfirmKey(s.sb.home, "correct horse battery");
    const file = (text: string) => {
      const path = join(s.sb.home, "pass");
      writeFileSync(path, `${text}\n`, { mode: 0o600 });
      return path;
    };
    const said: string[] = [];
    const ctx = {
      ...{ env: { BATOLIN_HOME: s.sb.home }, signal: AbortSignal.timeout(20_000), json: false },
      language: async () => "en",
      connect: (o: { line?: string } = {}) =>
        Client.connect({
          ...{ client: { kind: "cli", version: "0" }, home: s.sb.home, autospawn: false },
          ...o,
        }),
      stderr: { write: (text: string) => said.push(text) },
      emit: (_: unknown, text: () => string) => said.push(text()),
    } as unknown as CommandContext;
    const add = (lines: string[], pass: string) =>
      deviceLinesAdd.run(ctx, {
        values: { "passphrase-file": file(pass) },
        positionals: lines,
      } as never);
    await assert.rejects(add(["own"], "not that one at all"), /passphrase/i);
    assert.deepEqual(s.joined(), []);
    await assert.rejects(add(["own", "other"], "correct horse battery"), /One after the other/);
    assert.deepEqual(s.joined(), []);
    assert.equal(await add(["own"], "correct horse battery"), 0);
    assert.deepEqual(s.joined(), ["own"]);
    assert.match(said.join(""), /This computer takes part in own\./);
    assert.ok(!s.sent.some((r) => r.op === "proposal.submit"));
  });

  // Fails if a confirm key that is gone counts as a passphrase given: on a LAN hub there is one
  // always.
  test("its confirm key gone: refused", async (t) => {
    const s = await serve(t);
    const ctx = { env: { BATOLIN_HOME: s.sb.home } } as unknown as CommandContext;
    // The cloud's: confirmed on its page, no such key here.
    assert.equal(await isTheirs(ctx, "en"), true);
    writeCloudFile(s.sb.home, onLan(s.device));
    await assert.rejects(isTheirs(ctx, "en"), /confirm key is gone.*nothing was changed/);
  });
});

describe("batolin status, of a line the hub had this computer take part in", () => {
  // Fails if a script's status has it recorded as said, and the person never reads it.
  test("said in a terminal alone, once", async (t) => {
    const s = await serve(t);
    await s.hello([]);
    s.changed(["work"]);
    await until(() => s.joined().length === 1);
    const run = async (isTTY: boolean) => {
      const said: string[] = [];
      const write = (text: string) => said.push(text);
      const ctx = {
        ...{ env: { BATOLIN_HOME: s.sb.home }, signal: AbortSignal.timeout(20_000), json: false },
        language: async () => "en",
        connect: (o: { line?: string } = {}) =>
          Client.connect({
            ...{ client: { kind: "cli", version: "0" }, home: s.sb.home, autospawn: false },
            ...o,
          }),
        ...{ stdout: { isTTY, write }, stderr: { isTTY, write } },
        emit: (_: unknown, text: () => string) => said.push(text()),
      } as unknown as CommandContext;
      await status.run(ctx, { values: {}, positionals: [] } as never);
      return said.join("").includes("has this computer take part in the line work");
    };
    assert.deepEqual([await run(false), await run(true), await run(true)], [false, true, false]);
  });
});

describe("what is said of such a line", () => {
  // The words a person agreed to, or reads in a terminal, kept where a change to either language is
  // seen next to the other. After a change that is meant: BATOLIN_WRITE_SAMPLES=1 with this file, and
  // the question of device join is shown to the person again.
  for (const language of ["en", "zh"] as const) {
    it(`as kept in fixtures: ${language}`, () => {
      const say = linesWords(language);
      const at = { line: "work", hub: "https://192.0.2.7:7443" };
      const seats = ours(say("own_seats", { names: inARow(["dev", "qa"], language) }));
      const page = [
        "# device join, both having a line work",
        say("own_here", { ...at, seats }),
        say("own_ask"),
        "# answered no, or Enter alone",
        say("own_stays", at),
        "# answered yes",
        say("own_takes_part", at),
        "# device lines add, the confirm key gone",
        say("own_no_key"),
        "# device lines add work other, work on the hub's list already",
        say("own_apart", { mine: "work", rest: "other", first: "work", next: "other" }),
        "# status, once: a new name",
        statusWords(language)("given", at),
        "",
      ].join("\n");
      const file = new URL(`./fixtures/own-lines.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_WRITE_SAMPLES"] === "1") writeFileSync(file, page);
      assert.equal(page, readFileSync(file, "utf8"));
    });
  }
});
