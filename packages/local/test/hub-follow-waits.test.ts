import assert from "node:assert/strict";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { deviceConnect, deviceConnectHooks } from "../src/cli/commands/device-connect.ts";
import { lanCloudChecks } from "../src/cli/doctor-lan.ts";
import { noticesText } from "../src/cli/notices.ts";
import { personTime } from "../src/cli/person-time.ts";
import { certificateFingerprint, readCloudFile, writeCloudFile } from "../src/cloud/cloud-file.ts";
import {
  CloudLink,
  dispatchEvent,
  dispatchState,
  type LinkParams,
} from "../src/cloud/cloud-link.ts";
import { withHubFollowed } from "../src/cloud/notices.ts";
import { deviceKey } from "../src/device-key.ts";
import { makeCertificate } from "../src/hub/lan/certificate.ts";
import { certificateCode } from "../src/hub/lan/join-check-code.ts";
import { signMoved } from "../src/hub/lan/moved.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { type ListedNotice, PersonNotices } from "../src/local/person-notices.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// A device whose LAN hub is not there, and another made with its key is (5.11 "地址变了", decision
// 0052): how long it waits, going over at once, and going back.

const NETWORK = Buffer.alloc(16, 7).toString("base64url");
const HERE = "https://192.0.2.7:7443";
const THERE = "https://192.0.2.9:7443";
const MIN = 60_000;
const tick = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
};

function rig(t: TestContext) {
  const sb = new Sandbox(t);
  let now = 1_800_000_000_000;
  const due = new Map<number, { at: number; fn: () => void }>();
  let ids = 0;
  const timers = {
    setTimeout: (fn: () => void, ms: number) => {
      due.set(++ids, { at: now + ms, fn });
      return ids;
    },
    clearTimeout: (id: unknown) => void due.delete(id as number),
  };
  const store = Store.open(join(sb.home, "local.db"), { now: () => now });
  t.after(() => store.close());
  const old = makeCertificate("old-hub");
  const neu = makeCertificate("new-hub");
  const content = {
    ...{ v: 1 as const, network_id: NETWORK, epoch: 2, address: THERE },
    fingerprint: certificateFingerprint(neu.der),
    certificate: neu.der.toString("base64url"),
    ...{ at: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 30 * 86400 },
  };
  /** Which hubs are there: the pinned one where it was, and the other. */
  const on = { old: false, neu: true };
  /** The other hub, and the hub.moved it shows. */
  let other = { cert: neu, moved: signMoved(old.keyPem, content) as unknown };
  const device = deviceKey(sb.home).thumbprint;
  writeCloudFile(sb.home, {
    ...{ origin: HERE, device_id: device, device_name: "laptop", mode: "lan" },
    certificate: old.der.toString("base64url"),
    fingerprint: certificateFingerprint(old.der),
    ...{ network_id: NETWORK, epoch: 1 },
  });
  let last: LinkParams | null = null;
  const logs: string[] = [];
  const link = new CloudLink({
    ...{ home: sb.home, version: "0.0.0-test", now: () => now, timers },
    log: (l) => logs.push(l),
    addresses: () => "192.0.2.2",
    follows: store.hubSettings("").follows,
    makeLink: (p) => {
      last = p;
      return {
        state: "offline",
        ...{ start() {}, stop() {}, wake() {}, connectNow() {}, skew: () => null },
        request: async () => ({}) as never,
      };
    },
    findHub: {
      discover: async () => [
        { address: "192.0.2.9", port: 7443, networkId: NETWORK, fingerprint10: "x".repeat(10) },
      ],
      observe: async (origin) => {
        const its =
          origin === HERE && on.old ? old : origin === THERE && on.neu ? other.cert : null;
        if (its === null) throw new Error("nobody there");
        return {
          certificate: its.der,
          moved: async () => (its === old ? null : other.moved),
          close: () => {},
        };
      },
    },
  });
  link.start();
  t.after(() => link.stop());
  const offline = async (n = 1) => {
    for (let i = 0; i < n; i++) dispatchState(last?.handlers ?? [], "offline", () => {});
    await tick();
  };
  return {
    ...{ link, store, on, offline, logs, content, old, neu, device },
    event: (f: Record<string, unknown>) =>
      dispatchEvent(last?.handlers ?? [], f as never, () => {}),
    /** Time goes by, the connection tried and failing each minute, as a real one does at most. */
    pass: async (ms: number) => {
      const until = now + ms;
      let tried = now;
      while (now < until) {
        now = Math.min(now + 1000, until);
        for (const [id, d] of [...due]) {
          if (d.at > now || !due.delete(id)) continue;
          d.fn();
        }
        if (now - tried >= MIN) {
          tried = now;
          await offline();
        }
        await tick();
      }
    },
    now: () => now,
    connected: () => dispatchState(last?.handlers ?? [], "connected", () => {}),
    /** In the other's place a third, made with the other's key. */
    third: () => {
      const cert = makeCertificate("third");
      const fingerprint = certificateFingerprint(cert.der);
      const its = {
        ...content,
        epoch: 3,
        fingerprint,
        certificate: cert.der.toString("base64url"),
      };
      other = { cert, moved: signMoved(neu.keyPem, its) };
    },
    /** The computer asleep: nothing runs meanwhile. */
    sleep: (ms: number) => {
      now += ms;
    },
    at: () => {
      const f = readCloudFile(sb.home);
      return f.kind === "present" ? [f.file.origin, f.file.epoch] : null;
    },
  };
}

describe("a LAN hub with another certificate, the pinned one not there", () => {
  // Fails if it is followed before the pinned one was looked for 10 minutes, or not then without
  // anything else happening; or if what is waited for is not said.
  it("followed once the pinned one was looked for 10 minutes; said meanwhile", async (t) => {
    const r = rig(t);
    await r.offline(3);
    const code = certificateCode(r.content.fingerprint);
    const until = new Date(1_800_000_000_000 + 10 * MIN).toISOString();
    const s = r.link.status();
    assert.deepEqual(s.other_hubs, [{ origin: THERE, certificate: code, until }]);
    const [said] = lanCloudChecks("en", s, 1_800_000_000_000);
    assert.match(said?.message ?? "", /looks for the hub it knows first/);
    assert.ok(
      said?.message.includes(code) && said.message.includes(personTime(Date.parse(until) / 1000)),
    );
    assert.ok(!said?.message.includes(until), "the person's clock, not UTC as it is kept");
    await r.pass(10 * MIN - 2000);
    assert.deepEqual(r.at(), [HERE, 1]);
    await r.pass(5000);
    assert.deepEqual(r.at(), [THERE, 2], r.logs.join("\n"));
  });

  // Fails if a computer that slept through the night follows at once when it wakes, its hub's
  // computer perhaps waking too: whether the look or the connection's own timer comes first.
  for (const first of ["the look", "the connection"]) {
    it(`woken after a night, ${first} first: the 10 minutes anew`, async (t) => {
      const r = rig(t);
      await r.offline(3);
      await r.pass(5 * MIN);
      r.sleep(8 * 60 * MIN);
      if (first === "the connection") await r.offline(3);
      await r.pass(9 * MIN);
      assert.deepEqual(r.at(), [HERE, 1]);
      await r.pass(2 * MIN);
      assert.deepEqual(r.at(), [THERE, 2]);
    });
  }

  // Fails if a hub started anew, away for a few seconds, loses its device to another that is there
  // all the time; or if the minutes before it was seen still count.
  it("the pinned one back after some minutes: stays, and the 10 minutes anew", async (t) => {
    const r = rig(t);
    await r.offline(3);
    await r.pass(8 * MIN);
    r.on.old = true;
    await r.pass(6 * MIN);
    assert.deepEqual(r.link.status().other_hubs, []);
    r.on.old = false;
    await r.pass(8 * MIN);
    assert.deepEqual(r.at(), [HERE, 1]);
    await r.pass(8 * MIN);
    assert.deepEqual(r.at(), [THERE, 2]);
  });

  // Fails if a person's yes does not count at once, or counts for another certificate than the one
  // shown, or against the pinned hub that is there again.
  it("a person says so: at once, that certificate only", async (t) => {
    const r = rig(t);
    const code = certificateCode(r.content.fingerprint);
    assert.equal(await r.link.follow(code), "gone", "none found yet");
    await r.offline(3);
    assert.equal(await r.link.follow(certificateCode("A".repeat(43))), "gone");
    r.on.old = true;
    assert.equal(await r.link.follow(code), "pinned");
    assert.deepEqual(r.at(), [HERE, 1]);
    r.on.old = false;
    assert.equal(await r.link.follow(code.toLowerCase()), "followed");
    await tick();
    assert.deepEqual(r.at(), [THERE, 2]);
    assert.equal(r.link.status().hub_followed?.seen, true, "the person knows");
  });

  // Fails if that it went over, put away on the page (4.14 notice.dismiss), is said again; if when it
  // was is not kept; or if it is put away though the run log could not take that: all of it in the
  // store as it is, not a stand-in's.
  it("put away on the page: with its trace, or not at all", async (t) => {
    const r = rig(t);
    await r.offline(3);
    await r.pass(11 * MIN);
    assert.deepEqual(r.at(), [THERE, 2]);
    const page = new PersonNotices({
      store: r.store,
      link: () => r.link,
      opening: () => null,
      budget: () => 1e6,
    });
    const ask = (op: string, frame: Record<string, unknown> = {}) =>
      new Map(page.handlers()).get(op)?.({
        caller: { kind: "operator" },
        request: { frame },
      } as unknown as RequestContext) as { notices: ListedNotice[] };
    const [one] = ask("notice.list").notices;
    assert.equal(one?.action, "hub.followed");
    const append = r.store.appendEvent;
    r.store.appendEvent = () => {
      throw new Error("no room");
    };
    assert.throws(() => ask("notice.dismiss", { ids: [one?.id] }), /no room/);
    r.store.appendEvent = append;
    assert.deepEqual(ask("notice.list").notices, [one], "as it was");
    ask("notice.dismiss", { ids: [one?.id] });
    assert.deepEqual(ask("notice.list").notices, []);
    assert.equal(withHubFollowed(null, r.link), null, "nor in the terminal");
    const at = Math.floor(r.now() / 1000);
    const kept = ask("notice.list", { said: true }).notices;
    assert.deepEqual(kept, [{ ...one, said_at: at, put_away_at: at }]);
  });

  // Fails if going back does not pin what was pinned before, or the hub left is followed again: by
  // itself, or by a hub.moved to it; or if a person cannot change their mind.
  it("back: pinned as before, the other not followed again", async (t) => {
    const r = rig(t);
    assert.equal(r.link.goBack(), null, "nothing to go back to");
    await r.offline(3);
    await r.pass(11 * MIN);
    assert.deepEqual(r.at(), [THERE, 2]);
    // Told once, on the next command of a person.
    const told = withHubFollowed(null, r.link);
    const code = certificateCode(r.content.fingerprint);
    const text = noticesText(told?.fields.cloud_notices as never, "the hub");
    assert.ok(text.includes(code) && text.includes("device connect --back"), text);
    assert.doesNotMatch(text, /notices from the hub/);
    assert.equal(lanCloudChecks("en", r.link.status(), 0)[0]?.code, "hub_followed");
    told?.written(true);
    assert.equal(withHubFollowed(null, r.link), null);
    assert.ok(!lanCloudChecks("en", r.link.status(), 0).some((f) => f.code === "hub_followed"));

    // That the hub was restored is recorded of the one left: it goes. Another network's stays.
    const mine = `lan:${NETWORK}`;
    r.store.hubSettings("").setWentBackAt(mine, r.now());
    assert.equal(r.link.goBack()?.origin, HERE);
    assert.equal(r.store.hubSettings("").wentBackAt(mine), null);
    assert.deepEqual(r.at(), [HERE, 1]);
    assert.equal(r.link.status().hub_followed, null);
    await r.offline(3);
    await r.pass(30 * MIN);
    assert.deepEqual(r.at(), [HERE, 1]);
    assert.deepEqual(r.link.status().other_hubs, [
      { origin: THERE, certificate: code, until: null },
    ]);
    r.event({ event: "hub.moved", moved: signMoved(r.old.keyPem, r.content) });
    await tick();
    assert.deepEqual(r.at(), [HERE, 1]);
    assert.equal(await r.link.follow(code), "followed");
    await tick();
    r.store.hubSettings("").setWentBackAt("lan:another", 7);
    assert.equal(r.link.goBack()?.origin, HERE);
    assert.equal(r.store.hubSettings("").wentBackAt("lan:another"), 7);
  });

  // Fails if the hub gone over to can take the way back away by leading the device on to a third.
  it("led on by the other hub: still one step back, and neither followed again", async (t) => {
    const r = rig(t);
    await r.offline(3);
    await r.pass(11 * MIN);
    const third = makeCertificate("third");
    const fingerprint = certificateFingerprint(third.der);
    const on = { ...r.content, epoch: 3, address: "https://192.0.2.11:7443", fingerprint };
    const moved = { ...on, certificate: third.der.toString("base64url") };
    r.event({ event: "hub.moved", moved: signMoved(r.neu.keyPem, moved) });
    await tick();
    assert.deepEqual(r.at(), ["https://192.0.2.11:7443", 3]);
    assert.equal(r.link.goBack()?.origin, HERE);
    const link = `lan:${NETWORK}`;
    for (const f of [r.content.fingerprint, fingerprint]) {
      assert.ok(r.store.hubSettings("").follows.isUnwanted(link, f));
    }
  });

  // Fails if the way back is still there after 30 days, or is said to be.
  it("30 days later: no way back", async (t) => {
    const r = rig(t);
    await r.offline(3);
    await r.pass(11 * MIN);
    const left = Date.parse(r.link.status().hub_followed?.until ?? "") - r.now();
    r.sleep(left - 1);
    assert.notEqual(r.link.status().hub_followed, null, "to the last");
    r.sleep(1);
    assert.equal(r.link.status().hub_followed, null);
    assert.equal(r.link.goBack(), null);
    assert.deepEqual(r.at(), [THERE, 2]);
  });

  // Fails if going over twice, each hub found by this device itself, forgets the first.
  it("over twice: back twice, one step at a time", async (t) => {
    const r = rig(t);
    await r.offline(3);
    await r.pass(11 * MIN);
    assert.deepEqual(r.at(), [THERE, 2]);
    r.connected();
    r.third();
    await r.offline(3);
    await r.pass(11 * MIN);
    assert.deepEqual(r.at(), [THERE, 3], r.logs.join("\n"));
    assert.equal(r.link.goBack()?.epoch, 2);
    assert.deepEqual(r.at(), [THERE, 2]);
    assert.equal(r.link.goBack()?.epoch, 1);
    assert.deepEqual(r.at(), [HERE, 1]);
    assert.equal(r.link.goBack(), null);
  });

  // Fails if, gone back, the notices of the hub before are counted as the other one's: one numbered
  // lower than those taken there would never be acknowledged, and one of the same number not kept.
  it("back: the notices counted as the hub before numbers them", async (t) => {
    for (const before of [null, "A".repeat(22)]) {
      const r = rig(t);
      const { cloudNotices: n } = r.store;
      const notice = (seq: number) => ({
        ...{ seq, event: "user.reset" as const, at: 1, device_name: null, method: null },
      });
      if (before !== null) n.countAnew(r.device, before);
      n.keep(r.device, notice(5));
      n.setAcked(r.device, 5);
      await r.offline(3);
      await r.pass(11 * MIN);
      // The other hub: with a numbering of its own, or saying nothing of it.
      if (before === null) n.renumbered(r.device, "B".repeat(22));
      n.keep(r.device, notice(900));
      n.setAcked(r.device, 900);
      r.link.goBack();
      assert.equal(n.numbering(r.device), before);
      assert.equal(n.acked(r.device), null);
      assert.ok(n.keep(r.device, notice(6)));
      assert.equal(n.contiguous(r.device), 6);
    }
  });
});

describe("batolin device connect on a LAN", () => {
  const REAL = { ...deviceConnectHooks };
  const CODES = ["AAAAA-BBBBB-CCCCC-DDDDD", "EEEEE-FFFFF-GGGGG-HHHHH"];
  function run(t: TestContext, cloud: Record<string, unknown>, values: Record<string, unknown>) {
    t.after(() => Object.assign(deviceConnectHooks, REAL));
    const sb = new Sandbox(t);
    writeCloudFile(sb.home, {
      ...{ origin: HERE, device_id: "A".repeat(43), device_name: "laptop", mode: "lan" },
      ...(() => {
        const c = makeCertificate("hub").der;
        const certificate = c.toString("base64url");
        return { certificate, fingerprint: certificateFingerprint(c), network_id: NETWORK };
      })(),
      epoch: 1,
    });
    const asked: unknown[] = [];
    const said: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d) => said.push(String(d)));
    const ctx = {
      ...{ env: { BATOLIN_HOME: sb.home }, stderr, stdin: Readable.from([]) },
      signal: new AbortController().signal,
      language: async () => "en",
      emit: (_: unknown, text: () => string) => said.push(text()),
      connect: async () => ({
        request: async (op: string, p: Record<string, unknown>) => {
          if (op === "local.status") return { cloud: { state: "offline", origin: HERE, ...cloud } };
          asked.push(p);
          return p["back"] === true
            ? { back_to: HERE, certificate: CODES[0] }
            : { state: "followed" };
        },
      }),
    } as unknown as CommandContext;
    const done = deviceConnect.run(ctx, { values, positionals: [] } as never);
    return done.then(
      (code) => ({ code, asked, said: said.join("\n") }),
      (err: Error) => ({ code: err.message, asked, said: said.join("\n") }),
    );
  }
  const others = (n: number) => ({
    other_hubs: CODES.slice(0, n).map((certificate) => ({
      ...{ origin: THERE, certificate, until: "2027-01-01T00:00:00.000Z" },
    })),
  });

  // Fails if another hub is gone over to without a yes, off a terminal without its code, or with
  // another's; or if the pinned hub, there, has anything asked.
  it("another certificate: only with a yes, or its code", async (t) => {
    const silent = await run(t, others(1), {});
    assert.match(String(silent.code), /not in a terminal: give --certificate/);
    assert.match(silent.said, /AAAAA-BBBBB-CCCCC-DDDDD/);
    assert.deepEqual(silent.asked, [{}]);
    const wrong = await run(t, others(1), { certificate: CODES[1] });
    assert.match(String(wrong.code), /none found has that code/);
    assert.deepEqual(wrong.asked, [{}]);
    const right = await run(t, others(2), { certificate: "eeeeefffffggggghhhhh" });
    assert.deepEqual(right.asked, [{}, { certificate: CODES[1] }]);

    const person = { interactive: () => true, line: async () => "2" };
    Object.assign(deviceConnectHooks, { ...person, yes: async () => false });
    const no = await run(t, others(1), {});
    assert.deepEqual([no.code, no.asked], [0, [{}]]);
    const which = await run(t, others(2), {});
    assert.deepEqual(which.asked, [{}, { certificate: CODES[1] }]);
    Object.assign(deviceConnectHooks, { yes: async () => true });
    assert.deepEqual((await run(t, others(1), {})).asked, [{}, { certificate: CODES[0] }]);
    const there = await run(t, { state: "connected" }, {});
    assert.deepEqual([there.code, there.asked], [0, [{}]]);
  });

  // Fails if a device that its hub does not take, or whose files are of no use, is told that the hub
  // was not found and is looked for again, or exits 0: its person would wait for nothing.
  it("the hub there, and does not take this device: why, and what to do", async (t) => {
    for (const [state, says] of [
      ["revoked", /revoked on .*device reset-key, then batolin device join --lan/],
      ["not_admitted", /not on .* admission list/],
      ["reregister_required", /join again with batolin device join --lan/],
      ["replaced", /took this device's place again/],
      ["unusable", /cannot be used: no key/],
    ] as const) {
      const problem = state === "unusable" ? "no key" : null;
      const r = await run(t, { state, mode: "lan", problem }, {});
      assert.match(String(r.code), says, state);
      assert.doesNotMatch(r.said, /not found/);
    }
    deviceConnectHooks.waitMs = 0;
    const away = await run(t, { state: "offline", mode: "lan" }, {});
    assert.equal(away.code, 0);
    assert.match(away.said, /the hub was not found/);
  });

  // Fails if --back asks anything else, or does not say that what was sent stays sent.
  it("--back", async (t) => {
    const r = await run(t, {}, { back: true });
    assert.deepEqual([r.code, r.asked], [0, [{ back: true }]]);
    assert.match(r.said, /going back does not undo that/);
    assert.match(String((await run(t, {}, { back: true, certificate: "x" })).code), /give one/);
  });
});
