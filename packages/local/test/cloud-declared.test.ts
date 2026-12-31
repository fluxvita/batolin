import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { eventText } from "../src/cli/text.ts";
import {
  DeclaredSeats,
  FAILED_RETRY_FIRST_MS,
  FAILED_RETRY_MAX_MS,
} from "../src/cloud/declared.ts";
import { NameLocks } from "../src/cloud/names.ts";
import { DEFAULT_POLICY } from "../src/local/policy.ts";
import type { RunEvent } from "../src/local/store/store.ts";
import { Store } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";
import { code, world } from "./world.ts";

// Seats declared in config.json on lines on the cloud (5.0, 5.10 step 3 as of !204): registered
// when not yet, unregistered once removed from config.json (only those registered as declared),
// not_registered until then (not started, cannot send).

function open(t: TestContext): Store {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bldecl-")));
  t.after(() => removeTree(dir));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  return store;
}

/** Names on the cloud stood in: held ones, and how register and unregister answer. */
function fakeNames(joined: Set<string>) {
  const held = new Set<string>();
  const calls: string[] = [];
  const failures = new Map<string, ProtocolError>();
  return {
    locks: new NameLocks(),
    held,
    calls,
    failures,
    isJoined: (line: string) => joined.has(line),
    holds: (line: string, _kind: string, name: string) => held.has(`${line}/${name}`),
    register: async (line: string, _kind: string, name: string) => {
      calls.push(`register ${line}/${name}`);
      const f = failures.get(`${line}/${name}`);
      if (f !== undefined) throw f;
      held.add(`${line}/${name}`);
      return 1;
    },
    unregister: async (line: string, _kind: string, name: string) => {
      calls.push(`unregister ${line}/${name}`);
      const f = failures.get(`${line}/${name}`);
      if (f !== undefined) throw f;
      held.delete(`${line}/${name}`);
    },
  };
}

function rig(t: TestContext, declared: { line: string; name: string }[] | null) {
  const store = open(t);
  store.cloudLines.setJoined(["ops", "dev"]);
  const names = fakeNames(new Set(["ops", "dev"]));
  const events: RunEvent[] = [];
  const config = { declared };
  const temp = new Set<string>();
  const clock = { now: 1_000_000 };
  const unregistered: string[] = [];
  const seats = new DeclaredSeats({
    names: names as never,
    lines: store.cloudLines,
    declared: () => config.declared,
    registeredHere: (line, name) => temp.has(`${line}/${name}`),
    record: (e) => events.push(e),
    unregistered: (line, name) => unregistered.push(`${line}/${name}`),
    log: () => {},
    now: () => clock.now,
  });
  return { store, names, events, seats, config, temp, clock, unregistered };
}

describe("step 3: declared seats registered and unregistered", () => {
  // Fails if a declared seat on a line on the cloud not yet held is not registered and recorded
  // as declared, or one held or on a local line is registered.
  it("registered when not held; recorded as declared", async (t) => {
    const r = rig(t, [
      { line: "ops", name: "w-1" },
      { line: "ops", name: "w-2" },
      { line: "local", name: "x" },
    ]);
    r.names.held.add("ops/w-2");
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, ["register ops/w-1"]);
    // w-2 already held: recorded as declared too.
    assert.deepEqual(r.store.cloudLines.declared(), [
      { line: "ops", name: "w-1" },
      { line: "ops", name: "w-2" },
    ]);
  });

  // Fails if a failure stops the next seat, is not recorded in the run log, or offline does not
  // stop the rest (they wait for the next connection).
  it("one failing: recorded, the next goes on; offline: the rest waits", async (t) => {
    const r = rig(t, [
      { line: "ops", name: "w-1" },
      { line: "ops", name: "w-2" },
    ]);
    r.names.failures.set("ops/w-1", new ProtocolError("name_taken", "taken", { device: "desk" }));
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, ["register ops/w-1", "register ops/w-2"]);
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0]?.type, "registration");
    assert.equal(r.events[0]?.action, "register");
    assert.equal(r.events[0]?.seat, "w-1");
    assert.equal(r.events[0]?.reason, "name_taken");
    assert.equal(r.events[0]?.device, "desk", "the same user's device holding it");
    assert.deepEqual(r.store.cloudLines.declared(), [{ line: "ops", name: "w-2" }]);

    const off = rig(t, [
      { line: "ops", name: "w-1" },
      { line: "ops", name: "w-2" },
    ]);
    off.names.failures.set("ops/w-1", new ProtocolError("offline", "gone"));
    await off.seats.reconcile();
    assert.deepEqual(off.names.calls, ["register ops/w-1"]);
    assert.equal(off.events.length, 0);
  });

  // Fails if a name is given up on the hub while its seat still ends its last turn here (4.8), or
  // not once it is done.
  it("still ending its turn here: its name waits for it", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    await r.seats.reconcile();
    r.config.declared = [];
    let ending = true;
    r.seats.endingHere = () => ending;
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, ["register ops/w-1"]);
    assert.equal(r.store.cloudLines.declared().length, 1, "not forgotten");
    ending = false;
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, ["register ops/w-1", "unregister ops/w-1"]);
    assert.deepEqual(r.unregistered, ["ops/w-1"]);
  });

  // Fails if a seat removed from config.json and recorded as declared is not unregistered
  // (also when the cache does not show it: missing or behind, not_owner then counts as done),
  // or a seat never recorded as declared (registered for the moment) is unregistered.
  it("removed from config.json: unregistered whatever the cache; only declared ones", async (t) => {
    const r = rig(t, []);
    r.store.cloudLines.addDeclared("ops", "gone");
    r.store.cloudLines.addDeclared("ops", "uncached");
    r.names.held.add("ops/gone");
    r.names.held.add("ops/temp");
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, ["unregister ops/gone", "unregister ops/uncached"]);
    assert.deepEqual(r.unregistered, ["ops/gone", "ops/uncached"], "told (queued changes go)");
    assert.deepEqual(r.store.cloudLines.declared(), []);
    assert.equal(r.names.held.has("ops/temp"), true, "registered for the moment: left alone");
  });

  // Fails if a seat.register of the name (under the shared lock) and the unregistration of a
  // removed declaration interleave: the unregistration waits for it, then sees the seat
  // registered here and leaves the name alone.
  it("unregistering waits for a seat.register of the name, then leaves it be", async (t) => {
    const r = rig(t, []);
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.names.held.add("ops/w-1");
    let release!: () => void;
    const session = r.names.locks.run("ops", "w-1", async () => {
      await new Promise<void>((x) => {
        release = x;
      });
      r.temp.add("ops/w-1");
    });
    const reconciling = r.seats.reconcile();
    for (let i = 0; i < 10; i++) await new Promise((x) => setImmediate(x));
    assert.deepEqual(r.names.calls, [], "waiting for the session's registration");
    release();
    await session;
    await reconciling;
    assert.deepEqual(r.names.calls, []);
    assert.deepEqual(r.store.cloudLines.declared(), []);
  });

  // Fails if a failure stands after its line is left (and joined again): not tried afresh,
  // last_error still the old one.
  it("a line left and joined again: its failures tried afresh", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    r.names.failures.set("ops/w-1", new ProtocolError("name_taken", "taken"));
    await r.seats.reconcile();
    assert.equal(r.names.calls.length, 1);
    r.store.cloudLines.setJoined(["dev"]);
    await r.seats.reconcile();
    assert.equal(r.seats.lastError("ops", "w-1"), null);
    r.store.cloudLines.setJoined(["ops", "dev"]);
    r.names.failures.delete("ops/w-1");
    await r.seats.reconcile();
    assert.equal(r.names.calls.length, 2);
    assert.equal(r.names.held.has("ops/w-1"), true);
  });

  // Fails if the back-off does not double, or goes past an hour.
  it("back-off doubles, up to an hour", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    r.names.failures.set("ops/w-1", new ProtocolError("internal", "busy"));
    await r.seats.reconcile();
    let delay = FAILED_RETRY_FIRST_MS;
    for (let i = 0; i < 10; i++) {
      const before = r.names.calls.length;
      r.clock.now += delay - 1;
      await r.seats.reconcile();
      assert.equal(r.names.calls.length, before, `not before ${delay}`);
      r.clock.now += 1;
      await r.seats.reconcile();
      assert.equal(r.names.calls.length, before + 1, `at ${delay}`);
      delay = Math.min(delay * 2, FAILED_RETRY_MAX_MS);
    }
    assert.equal(delay, FAILED_RETRY_MAX_MS);
  });

  // Fails if a connection coming back again and again records the same failure each time, or
  // last_error goes before a try says otherwise.
  it("hellos again and again: the same failure recorded once; last_error kept", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    r.names.failures.set("ops/w-1", new ProtocolError("name_taken", "taken", { device: "desk" }));
    for (let i = 0; i < 100; i++) await r.seats.afterHello();
    assert.equal(r.names.calls.length, 100, "tried at each hello");
    assert.equal(r.events.length, 1);
    assert.deepEqual(r.seats.lastError("ops", "w-1"), { code: "name_taken", device: "desk" });
  });

  // Fails if CloudLines.remove (a line forgotten on not_joined) keeps its declared records.
  it("a line removed from the cache: its declared records go", (t) => {
    const r = rig(t, []);
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.store.cloudLines.remove("ops");
    assert.deepEqual(r.store.cloudLines.declared(), []);
  });

  // Fails if a name now used by a seat registered here for the moment (the declaration gone,
  // then a session registered it) is unregistered because it was once declared.
  it("taken by a seat registered for the moment: not unregistered, the record dropped", async (t) => {
    const r = rig(t, []);
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.names.held.add("ops/w-1");
    r.temp.add("ops/w-1");
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, []);
    assert.deepEqual(r.unregistered, [], "the name is that seat's: not told");
    assert.deepEqual(r.store.cloudLines.declared(), []);
  });

  // Fails if a declared seat already held (registered before, or for the moment first) is not
  // recorded as declared, so that it would never be unregistered once removed.
  it("declared and already held: recorded as declared", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    r.names.held.add("ops/w-1");
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, []);
    assert.deepEqual(r.store.cloudLines.declared(), [{ line: "ops", name: "w-1" }]);
  });

  // Fails if a seat the cloud refuses is asked again at every look and logged each time
  // (thousands of events a day), rather than once until a new hello, a change of its
  // declaration, or its back-off.
  it("a failing seat: tried and recorded once, until hello, its declaration, or back-off", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    r.names.failures.set("ops/w-1", new ProtocolError("name_taken", "taken", { device: "desk" }));
    for (let i = 0; i < 5; i++) await r.seats.reconcile();
    assert.equal(r.names.calls.length, 1);
    assert.equal(r.events.length, 1);
    assert.deepEqual(r.seats.lastError("ops", "w-1"), { code: "name_taken", device: "desk" });
    // The back-off up: tried again; the same failure is not recorded again.
    r.clock.now += FAILED_RETRY_FIRST_MS;
    await r.seats.reconcile();
    assert.equal(r.names.calls.length, 2);
    assert.equal(r.events.length, 1);
    // A new hello: tried again at once.
    await r.seats.afterHello();
    assert.equal(r.names.calls.length, 3);
    // Its declaration gone and back: the failure no longer stands.
    r.config.declared = [];
    await r.seats.reconcile();
    assert.equal(r.seats.lastError("ops", "w-1"), null);
    r.config.declared = [{ line: "ops", name: "w-1" }];
    r.names.failures.delete("ops/w-1");
    await r.seats.reconcile();
    assert.equal(r.names.calls.length, 4);
    assert.deepEqual(r.store.cloudLines.declared(), [{ line: "ops", name: "w-1" }]);
  });

  // Fails if an error stays after the seat registers at last (launcher.not_registered's
  // last_error would show a failure that no longer stands).
  it("registered at last: the error is gone", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    r.names.failures.set("ops/w-1", new ProtocolError("internal", "busy"));
    await r.seats.reconcile();
    assert.notEqual(r.seats.lastError("ops", "w-1"), null);
    r.names.failures.delete("ops/w-1");
    r.clock.now += FAILED_RETRY_FIRST_MS;
    await r.seats.reconcile();
    assert.equal(r.names.held.has("ops/w-1"), true);
    assert.equal(r.seats.lastError("ops", "w-1"), null);
  });

  // Fails if a person who starts the seat right after its name was let go waits for the back-off
  // (4.13, #1103), or for the next look where it was declared just now.
  it("tryNow: registered at once, not tried yet or its back-off not up", async (t) => {
    const r = rig(t, [
      { line: "ops", name: "w-1" },
      { line: "ops", name: "w-2" },
    ]);
    r.names.failures.set("ops/w-2", new ProtocolError("taken", "held"));
    await r.seats.tryNow("ops", "w-2");
    assert.equal(r.seats.lastError("ops", "w-2")?.code, "taken");
    r.names.held.delete("ops/w-1");
    r.names.failures.set("ops/w-1", new ProtocolError("taken", "held"));
    await r.seats.reconcile();
    r.names.failures.delete("ops/w-1");
    await r.seats.reconcile();
    assert.equal(r.names.held.has("ops/w-1"), false, "backed off");
    await r.seats.tryNow("ops", "w-1");
    assert.equal(r.names.held.has("ops/w-1"), true);
    assert.equal(r.seats.lastError("ops", "w-1"), null);
  });

  // Fails if an answer of an earlier time passes for one of now where nobody can be asked; or the
  // same answer given again for none.
  it("tryNow: whether it was answered", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    const says = (code: ProtocolError["code"]) =>
      r.names.failures.set("ops/w-1", new ProtocolError(code, "x"));
    says("offline");
    assert.equal(await r.seats.tryNow("ops", "w-1"), false, "never asked, and offline");
    says("name_taken");
    assert.equal(await r.seats.tryNow("ops", "w-1"), true);
    assert.equal(await r.seats.tryNow("ops", "w-1"), true, "the same once more");
    says("offline");
    assert.equal(await r.seats.tryNow("ops", "w-1"), false);
    assert.equal(r.seats.lastError("ops", "w-1")?.code, "name_taken", "kept for doctor");
    r.names.failures.delete("ops/w-1");
    assert.equal(await r.seats.tryNow("ops", "w-1"), true);
  });

  // Fails if an unregistration that fails is retried at every look, or recorded without its
  // action and the cloud's own code.
  it("a failing unregistration: once, action unregister, the cloud's code", async (t) => {
    const r = rig(t, []);
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.names.failures.set(
      "ops/w-1",
      new ProtocolError("internal", "refused", { cloud_code: "not_joined" }),
    );
    for (let i = 0; i < 3; i++) await r.seats.reconcile();
    assert.equal(r.names.calls.length, 1);
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0]?.action, "unregister");
    assert.equal(r.events[0]?.reason, "not_joined");
  });

  // Fails if leaving a line keeps its declared records.
  it("a line left: its declared records go", (t) => {
    const r = rig(t, []);
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.store.cloudLines.addDeclared("dev", "w-2");
    r.store.cloudLines.setJoined(["dev"]);
    assert.deepEqual(r.store.cloudLines.declared(), [{ line: "dev", name: "w-2" }]);
  });

  // Fails if anything is done while config.json has no valid version (which seats are declared
  // is not known then: everything would look removed).
  it("config.json invalid: nothing done", async (t) => {
    const r = rig(t, null);
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.names.held.add("ops/w-1");
    await r.seats.reconcile();
    assert.deepEqual(r.names.calls, []);
  });

  // Fails if two reconciles overlap, or one asked while another runs is not run once more
  // after it (a declaration added meanwhile would wait for the next look).
  it("one run at a time; asked meanwhile, once more after", async (t) => {
    const r = rig(t, [{ line: "ops", name: "w-1" }]);
    let inFlight = 0;
    let most = 0;
    const register = r.names.register;
    r.names.register = async (line, kind, name) => {
      inFlight++;
      most = Math.max(most, inFlight);
      // While the first runs: another declaration, and another reconcile asked.
      if (name === "w-1") {
        r.config.declared = [
          { line: "ops", name: "w-1" },
          { line: "ops", name: "w-2" },
        ];
        void r.seats.reconcile();
      }
      await new Promise((x) => setImmediate(x));
      inFlight--;
      return register(line, kind, name);
    };
    await r.seats.reconcile();
    assert.equal(most, 1);
    assert.deepEqual(r.names.calls, ["register ops/w-1", "register ops/w-2"]);
  });

  // Fails if what was recorded as declared survives the cache being cleared (cloud.json gone)
  // or claimed for another cloud or device.
  it("cleared or claimed by another: the declared record goes too", (t) => {
    const r = rig(t, []);
    r.store.cloudLines.claim("https://a.example", "dev-1");
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.store.cloudLines.claim("https://b.example", "dev-1");
    assert.deepEqual(r.store.cloudLines.declared(), []);
    r.store.cloudLines.addDeclared("ops", "w-1");
    r.store.cloudLines.clear();
    assert.deepEqual(r.store.cloudLines.declared(), []);
  });

  // Fails if notRegistered is not "on a line on the cloud and not held here".
  it("notRegistered", async (t) => {
    const r = rig(t, []);
    r.names.held.add("ops/w-2");
    assert.equal(r.seats.notRegistered("ops", "w-1"), true);
    assert.equal(r.seats.notRegistered("ops", "w-2"), false);
    assert.equal(r.seats.notRegistered("local", "w-1"), false);
  });
});

describe("not_registered: cannot send", () => {
  // Fails if a seat the cloud has not registered can send, or one it has cannot; if sending to
  // one is unknown_name (it exists) or let through; or if one that was there before the line was
  // joined, its name on the way, is not told apart (pending: a retry soon does).
  it("msg.publish from or to a seat not registered: not_registered", async (t) => {
    const w = await world(
      t,
      { version: 1 },
      {
        policy: { ...DEFAULT_POLICY, isDeclared: () => true },
        declaredSeats: {
          notRegistered: (_line: string, seat: string) => seat === "w-1",
          lastError: () => null,
        } as never,
        existingSeats: { pending: (_line: string, seat: string) => seat === "w-3" } as never,
      },
    );
    const w1 = await w.seat("w-1");
    const w2 = await w.seat("w-2");
    assert.equal(
      code(await w1.request("msg.publish", { subject: "seat.w-2", body: "x" })),
      "not_registered",
    );
    const w3 = await w.seat("w-3");
    const publish = async (c: typeof w1, to: string) => {
      const r = await c.request("msg.publish", { subject: `seat.${to}`, body: "x" });
      return [code(r) ?? "ok", (r["error"] as { pending?: true } | undefined)?.pending ?? false];
    };
    assert.deepEqual(await publish(w2, "w-1"), ["not_registered", false]);
    assert.deepEqual(await publish(w2, "w-3"), ["not_registered", true]);
    assert.deepEqual(await publish(w3, "w-2"), ["not_registered", true]);
    assert.deepEqual(await publish(w2, "w-2"), ["ok", false]);
  });
});

// Fails if a registration event's device is not kept by the run log or shown in its text form.
it("a registration event keeps its device (run log, text)", async (t) => {
  const store = open(t);
  store.appendEvent({
    ts: "2026-12-07T10:00:00.000Z",
    type: "registration",
    line: "ops",
    seat: "w-1",
    reason: "name_taken",
    device: "desk",
  });
  const [e] = store.events();
  assert.equal(e?.device, "desk");
  assert.match(eventText(e as unknown as Record<string, unknown>), /device=desk/);
});
