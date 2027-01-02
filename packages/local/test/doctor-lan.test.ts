// batolin doctor's LAN hub checks (5.11, 4.13 doctor; cli/doctor-lan.ts): each check's level and
// what it says, the last connection kept across restarts, and doctor as a whole on a device of a
// LAN hub that is offline, on the hub's machine. mDNS is never sent to the LAN by a test (5.11):
// the look is given.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { after, before, describe, it, type TestContext } from "node:test";
import { cloudChecks } from "../src/cli/commands/doctor.ts";
import {
  doctorLanHooks,
  duplicateHubChecks,
  hubMachineChecks,
  lanCloudChecks,
} from "../src/cli/doctor-lan.ts";
import { main } from "../src/cli/main.ts";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { deviceKey } from "../src/device-key.ts";
import { makeCertificate } from "../src/hub/lan/certificate.ts";
import { enableHub, type HubStatus, hubDir } from "../src/hub/lan/control.ts";
import { initHub, type Listen } from "../src/hub/lan/hub-data.ts";
import { Advertiser, discover, type Found, udpTransport } from "../src/hub/lan/mdns/service.ts";
import { openLanStores } from "../src/hub/lan/start.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { Store } from "../src/local/store/store.ts";
import { VERSION } from "../src/version.ts";
import { identity, inProcessWithStore, Sandbox } from "./helpers.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

const NET = "KioqKioqKioqKioqKioqKg";
const NOW = Date.parse("2026-12-14T00:00:00.000Z");
const DAY = 24 * 3600_000;

// No test sends to the LAN: the look is always given here.
let given: () => Promise<Found[]> = async () => [];
const real = doctorLanHooks.find;
before(() => {
  doctorLanHooks.find = () => given();
});
after(() => {
  doctorLanHooks.find = real;
});

describe("this device on a LAN hub (5.11)", () => {
  const lan = (o: Record<string, unknown>) => ({
    state: "offline",
    mode: "lan",
    origin: "https://192.168.1.20:7443",
    ...o,
  });

  // Fails if a LAN hub offline is not a warning naming when this device last connected and where,
  // or is reported on a public deployment's link, or online.
  it("offline: a warning, when and where", () => {
    const [w, ...rest] = lanCloudChecks(
      "en",
      lan({ last_connected_at: new Date(NOW - DAY).toISOString() }),
      NOW,
    );
    assert.deepEqual(rest, []);
    assert.equal(w?.level, "warning");
    assert.equal(w?.code, "hub_offline");
    assert.match(
      w?.message ?? "",
      /192\.168\.1\.20:7443 is not online \(last connected 2026-12-13 00:00\): its machine may be asleep or off\. .*batolin device connect looks now$/,
    );
    // One that told of another hub made with its key may wait for a person; no guess otherwise.
    const waits = /Or it waits for an answer, .*: batolin hub superseded, on the hub's computer$/;
    const [told] = lanCloudChecks("en", lan({ hub_superseded_at: (NOW - DAY) / 1000 }), NOW);
    assert.match(told?.message ?? "", waits);
    assert.doesNotMatch(w?.message ?? "", waits);
    // One that says itself that it waits: known, and not said to be off.
    const [known, ...none] = lanCloudChecks("en", lan({ hub_waiting: true }), NOW);
    assert.deepEqual([known?.code, none], ["hub_waiting", []]);
    assert.match(known?.message ?? "", /On the hub's computer: batolin hub superseded/);
    // One that has no such device: as it is, not said to be off.
    const [gone, ...more] = lanCloudChecks("en", lan({ not_known: true }), NOW);
    assert.deepEqual([gone?.code, more], ["not_known", []]);
    assert.match(gone?.message ?? "", /does not know this computer/);
    // The way that is open to whoever has another computer there: no code is given for them.
    assert.match(
      gone?.message ?? "",
      /reset-key --force, then batolin device join --lan [\d.]+:\d+, and approve it on another/,
    );
    assert.doesNotMatch(gone?.message ?? "", /asleep/);
    assert.deepEqual(lanCloudChecks("en", lan({ mode: "cloud" }), NOW), []);
    assert.deepEqual(lanCloudChecks("en", lan({ state: "connected" }), NOW), []);
  });

  // Fails if a hub found and not followed (0052) is not said with why, waiting is still advised, or
  // it is said once connected; or a restored hub is not an info for 7 days.
  it("a hub found and not followed: why; one restored from a backup: info, 7 days", () => {
    const not_followed = { origin: "https://192.168.1.30:7443", why: "it expired" };
    const last_connected_at = new Date(NOW - DAY).toISOString();
    const [w] = lanCloudChecks("en", lan({ last_connected_at, not_followed }), NOW);
    assert.match(w?.message ?? "", /192\.168\.1\.30:7443 .*\(it expired\): waiting does not help/);
    assert.match(w?.message ?? "", /--rejoin here$/);
    assert.deepEqual(lanCloudChecks("en", lan({ state: "connected", not_followed }), NOW), []);
    const back = (days: number) =>
      lanCloudChecks(
        "en",
        lan({ state: "connected", hub_went_back_at: (NOW - days * DAY) / 1000 }),
        NOW,
      ).map((f) => [f.level, f.code]);
    assert.deepEqual(back(1), [["info", "hub_restored"]]);
    assert.deepEqual(back(8), []);
  });

  // Fails if a device offline past a hub.moved's life (or never connected) is not told how to
  // join again (the hub may have been handed over meanwhile), or one offline a day is.
  it("offline past 7 days, or never: the rejoin said", () => {
    for (const last of [new Date(NOW - 8 * DAY).toISOString(), null]) {
      const [w] = lanCloudChecks("en", lan({ last_connected_at: last }), NOW);
      assert.match(w?.message ?? "", /batolin device rejoin .* --rejoin here/, String(last));
    }
  });

  // Fails if a user.reset notice younger than 7 days is not a warning saying to look at the hub's
  // machine if it was not the person, or an older one still is.
  it("user.reset: 7 days, a warning", () => {
    const fresh = lanCloudChecks(
      "en",
      lan({ state: "connected", user_reset_at: (NOW - DAY) / 1000 }),
      NOW,
    );
    assert.deepEqual(
      fresh.map((f) => [f.level, f.code]),
      [["warning", "user_reset"]],
    );
    assert.match(fresh[0]?.message ?? "", /if it was not you, look at that machine/);
    assert.deepEqual(
      lanCloudChecks("en", lan({ state: "connected", user_reset_at: (NOW - 8 * DAY) / 1000 }), NOW),
      [],
    );
  });
});

describe("the hub's machine (5.11)", () => {
  const status = (o: Partial<HubStatus>): HubStatus =>
    ({
      not_answering: null,
      storage_unread: false,
      running: true,
      pid: 1,
      enabled: true,
      listen: [],
      version: VERSION,
      port: 7443,
      fingerprint: "f",
      network_id: NET,
      epoch: 1,
      admin: "lan:joseph",
      online_devices: 0,
      allow_idle_sleep: false,
      idle_sleep: { state: "requested" },
      log: "/x/hub.log",
      handover: null,
      moved_away: null,
      last_backup: null,
      others: [],
      ...o,
    }) as HubStatus;
  function hubIn(t: TestContext, listen: Listen) {
    const sb = new Sandbox(t);
    const dir = hubDir(sb.home);
    mkdirSync(dir, { mode: 0o700 });
    initHub(dir, { networkId: NET, port: 0, listen });
    return sb.home;
  }
  const followed: Listen = {
    address: "192.168.1.20",
    explicit: false,
    interface: "en0",
    network: "192.168.1.0/24",
    gateway: null,
  };

  // Fails if a hub enabled but not running is not an error, idle sleep not held off not an info
  // with its reason, or the same user with an account attached (or unknown) not a warning.
  it("not running: error; idle sleep: info; the same user attached: warning", async (t) => {
    const home = hubIn(t, followed);
    const codes = async (s: Partial<HubStatus>, accounts: unknown) =>
      (await hubMachineChecks("en", home, accounts, async () => status(s))).map((f) => [
        f.level,
        f.code,
      ]);
    assert.deepEqual(await codes({ running: false }, []), [["error", "hub_not_running"]]);
    assert.deepEqual(await codes({ running: false, enabled: false }, []), []);
    assert.deepEqual(
      await codes({ idle_sleep: { state: "unavailable", reason: "no systemd-inhibit" } }, []),
      [["info", "hub_idle_sleep"]],
    );
    assert.deepEqual(await codes({}, ["claude-code"]), [["warning", "hub_same_user"]]);
    assert.deepEqual(
      await codes({}, null),
      [["warning", "hub_same_user"]],
      "unknown: taken as attached",
    );
  });

  // Fails if a hub with other devices and no backup of use (none, of an earlier certificate, over
  // 30 days old) is not an info, or one with a fresh one, alone, or handed over is.
  it("no backup of use: info, with other devices to lose it only", async (t) => {
    const home = hubIn(t, followed);
    const said = async (o: Partial<HubStatus>) =>
      (await hubMachineChecks("en", home, [], async () => status(o), false, NOW))
        .filter((f) => f.code === "hub_backup")
        .map(
          (f) =>
            `${f.level} ${f.code} ${/never|new certificate|last backed up/.exec(f.message)?.[0]}`,
        );
    const at = (days: number) => new Date(NOW - days * DAY).toISOString();
    const db = openLanStores(hubDir(home));
    t.after(() => {
      db.control.close();
      db.relay.close();
    });
    assert.deepEqual(await said({}), [], "no other device");
    db.control.exec("INSERT INTO users (id, created) VALUES ('u', '2026-01-01')");
    db.control.exec(
      "INSERT INTO devices (id, user, name, created) VALUES ('d', 'u', 'laptop', '2026-01-01')",
    );
    assert.deepEqual(await said({}), ["info hub_backup never"]);
    const moved_away = { state: "moved" } as HubStatus["moved_away"];
    assert.deepEqual(await said({ moved_away }), []);
    const last = (days: number, current: boolean) => ({ last_backup: { at: at(days), current } });
    assert.deepEqual(await said(last(1, true)), []);
    assert.deepEqual(await said(last(31, true)), ["info hub_backup last backed up"]);
    assert.deepEqual(await said(last(1, false)), ["info hub_backup new certificate"]);
  });

  // Fails if doctor run from a session reads the hub's holder key or asks its status (hub commands
  // are operators' only), or does not say the hub is checked from a terminal not started from one.
  it("from a session: not checked, said", async (t) => {
    const home = hubIn(t, followed);
    const found = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () => {
        throw new Error("the hub's status asked from a session");
      },
      true,
    );
    assert.deepEqual(
      found.map((f) => [f.level, f.code]),
      [["info", "hub_unchecked"]],
    );
    assert.match(found[0]?.message ?? "", /runs in your own terminal/);
  });

  // Fails if a hub that stopped listening on its LAN address (followed, or given with --listen;
  // hub.json's listen.lost) is not an error naming it and pointing at hub start --listen; or a
  // hub on loopback from the start is reported: --listen 127.0.0.1 (as hub start records it,
  // explicit) or no LAN found then.
  it("its LAN address lost: error; loopback from the start: nothing", async (t) => {
    for (const listen of [
      { ...followed, address: null, lost: "192.168.1.20" },
      { ...followed, address: null, explicit: true, lost: "192.168.1.20" },
    ]) {
      const home = hubIn(t, listen);
      const found = await hubMachineChecks("en", home, [], async () => status({}));
      assert.deepEqual(
        found.map((f) => [f.level, f.code]),
        [["error", "hub_lan_lost"]],
      );
      assert.match(found[0]?.message ?? "", /192\.168\.1\.20/);
      assert.match(found[0]?.message ?? "", /batolin hub start --listen <address>/);
    }
    for (const listen of [
      // hub start --listen 127.0.0.1 (cli/commands/hub.ts chooseListen).
      { address: null, explicit: true, interface: null, network: null, gateway: null },
      { address: null, explicit: false, interface: null, network: null, gateway: null },
    ]) {
      const home = hubIn(t, listen);
      assert.deepEqual(
        await hubMachineChecks("en", home, [], async () => status({})),
        [],
        JSON.stringify(listen),
      );
    }
  });

  // Fails if a hub handed over (`moved`) still triggers LAN-lost error, same-user warning, or
  // idle-sleep info; if it does not report one clear info with `batolin hub remove`; if it claims
  // every computer has followed when this computer or a third non-revoked device has not; or if
  // it reports `hub_not_running` error once every computer has followed (or hub.moved expired).
  it("handed over (moved): single info, no LAN/same-user/idle-sleep complaints, two-tier followed check (#1311)", async (t) => {
    const home = hubIn(t, { ...followed, address: null, lost: "192.168.1.20" });
    const db = openLanStores(hubDir(home));
    t.after(() => {
      db.control.close();
      db.relay.close();
    });
    const me = deviceKey(home).thumbprint;
    const cert = makeCertificate("new-hub");
    const writeReg = (epoch: number) =>
      writeCloudFile(home, {
        origin: "https://192.168.1.30:7443",
        device_id: me,
        device_name: "laptop",
        mode: "lan",
        certificate: cert.der.toString("base64url"),
        fingerprint: certificateFingerprint(cert.der),
        network_id: NET,
        epoch,
      });
    db.control.exec("INSERT INTO users (id, created) VALUES ('u', '2026-01-01')");
    db.control
      .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, 'u', ?, '2026-01-01')")
      .run(me, "laptop");
    db.control
      .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, 'u', ?, '2026-01-01')")
      .run("target-dev", "mini");
    db.control
      .prepare(
        `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at, started_at, exp)
         VALUES ('p1', 'target-dev', 'u', 'moved', 1, 2, ?)`,
      )
      .run(Math.floor((NOW + 7 * DAY) / 1000));

    const moved: NonNullable<HubStatus["moved_away"]> = {
      state: "moved",
      proposal_id: "p1",
      device: "target-dev",
      device_name: "mini",
      address: "https://192.168.1.30:7443",
      epoch: 2,
      exp: Math.floor((NOW + 7 * DAY) / 1000),
    };
    const base: Partial<HubStatus> = {
      moved_away: moved,
      idle_sleep: { state: "unavailable", reason: "no caffeinate" },
    };

    // Tier 2: this computer has not followed to epoch 2 yet.
    writeReg(1);
    const tier2En = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () => status(base),
      false,
      NOW,
    );
    assert.deepEqual(
      tier2En.map((f) => [f.level, f.code]),
      [["info", "hub_handed_over"]],
    );
    assert.match(tier2En[0]?.message ?? "", /tells computers that have not followed yet/);
    assert.match(tier2En[0]?.message ?? "", /batolin hub remove/);
    assert.doesNotMatch(tier2En[0]?.message ?? "", /already followed/);

    const tier2Zh = await hubMachineChecks(
      "zh",
      home,
      ["claude-code"],
      async () => status(base),
      false,
      NOW,
    );
    assert.match(tier2Zh[0]?.message ?? "", /移交走的局域网中枢还留在这里/);
    assert.match(tier2Zh[0]?.message ?? "", /batolin hub remove/);
    assert.doesNotMatch(tier2Zh[0]?.message ?? "", /都已经跟过去了/);

    // While not all followed and not expired, enabled + stopped still flags hub_not_running.
    const stoppedWaiting = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () => status({ ...base, running: false, enabled: true }),
      false,
      NOW,
    );
    assert.deepEqual(
      stoppedWaiting.map((f) => [f.level, f.code]),
      [
        ["error", "hub_not_running"],
        ["info", "hub_handed_over"],
      ],
    );

    // Tier 1: this computer followed to epoch 2, and the only other active device is target-dev.
    writeReg(2);
    const tier1En = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () => status({ ...base, running: false, enabled: true }),
      false,
      NOW,
    );
    assert.deepEqual(
      tier1En.map((f) => [f.level, f.code]),
      [["info", "hub_handed_over"]],
      "stopped hub is not an error once every computer has followed",
    );
    assert.match(tier1En[0]?.message ?? "", /every computer has already followed/);
    assert.match(tier1En[0]?.message ?? "", /batolin hub remove/);

    const tier1Zh = await hubMachineChecks(
      "zh",
      home,
      ["claude-code"],
      async () => status(base),
      false,
      NOW,
    );
    assert.match(tier1Zh[0]?.message ?? "", /每台电脑都已经跟过去了/);

    // A revoked 3rd device does not block Tier 1.
    db.control
      .prepare(
        "INSERT INTO devices (id, user, name, created, revoked_at) VALUES (?, 'u', ?, '2026-01-01', '2026-02-01')",
      )
      .run("old-dev", "old");
    const withRevoked = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () => status(base),
      false,
      NOW,
    );
    assert.match(withRevoked[0]?.message ?? "", /every computer has already followed/);

    // Tier 2 zero-false-positive guard: a 3rd active device could still be offline.
    db.control
      .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, 'u', ?, '2026-01-01')")
      .run("third-dev", "studio");
    const withThird = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () => status(base),
      false,
      NOW,
    );
    assert.deepEqual(
      withThird.map((f) => [f.level, f.code]),
      [["info", "hub_handed_over"]],
    );
    assert.doesNotMatch(withThird[0]?.message ?? "", /already followed/);

    // Past hub.moved exp, stopped hub is no longer reported as hub_not_running error.
    const expiredStopped = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () =>
        status({
          ...base,
          running: false,
          enabled: true,
          moved_away: { ...moved, exp: Math.floor((NOW - DAY) / 1000) },
        }),
      false,
      NOW,
    );
    assert.deepEqual(
      expiredStopped.map((f) => [f.level, f.code]),
      [["info", "hub_handed_over"]],
    );

    // Still `moving` (in-flight transfer): not treated as handed over yet.
    const moving = await hubMachineChecks(
      "en",
      home,
      ["claude-code"],
      async () => status({ ...base, moved_away: { ...moved, state: "moving", exp: null } }),
      false,
      NOW,
    );
    const movingCodes = moving.map((f) => f.code);
    assert.ok(!movingCodes.includes("hub_handed_over"));
    assert.ok(movingCodes.includes("hub_lan_lost"));
    assert.ok(movingCodes.includes("hub_same_user"));
    assert.ok(movingCodes.includes("hub_idle_sleep"));
  });
});

describe("two hubs advertising one network (5.11)", () => {
  const hub = (f: string, networkId = NET): Found => ({
    address: "192.168.1.20",
    port: 7443,
    networkId,
    fingerprint10: f,
  });

  // Fails if two certificates advertised for this network are not a warning, one is, another
  // network's counts, or mDNS that cannot be used is not said (an info) rather than taken for none.
  it("two: warning; one, or another network's: nothing; mDNS unusable: info", async () => {
    const run = (found: Found[]) => duplicateHubChecks("en", NET, async () => found);
    assert.deepEqual(
      (await run([hub("aaaaaaaaaa"), hub("bbbbbbbbbb")])).map((f) => [f.level, f.code]),
      [["warning", "hub_twice"]],
    );
    assert.deepEqual(await run([hub("aaaaaaaaaa"), hub("aaaaaaaaaa")]), []);
    assert.deepEqual(await run([hub("aaaaaaaaaa"), hub("bbbbbbbbbb", "B".repeat(22))]), []);
    const off = await duplicateHubChecks("en", NET, async () => {
      throw new Error("no UDP socket for mDNS");
    });
    assert.deepEqual(
      off.map((f) => [f.level, f.code]),
      [["info", "mdns_unavailable"]],
    );
  });
});

describe("the last connection, kept (4.14, 5.11)", () => {
  // Fails if when a connection was last accepted is not kept across restarts (a laptop back after
  // long is when doctor needs it).
  it("kept in the store, read back by another opening", (t) => {
    const sb = new Sandbox(t);
    const s = Store.open(sb.paths.store, { fullfsync: false });
    assert.equal(s.hubSettings("").lastConnectedAt("lan:A"), null);
    s.hubSettings("").setLastConnectedAt("lan:A", NOW);
    s.close();
    const again = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => again.close());
    assert.equal(again.hubSettings("").lastConnectedAt("lan:A"), NOW);
  });

  // Fails if, joined to another hub, the time this device last reached the one before is given as
  // the new one's (doctor then says when it "last connected" to a hub it never reached, and not
  // how to join again); or the new one's, once connected, is not.
  it("another hub's: not this one's", (t) => {
    const sb = new Sandbox(t);
    const s = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => s.close());
    s.hubSettings("").setLastConnectedAt("lan:A", NOW - 9 * DAY);
    assert.equal(s.hubSettings("").lastConnectedAt("lan:B"), null);
    s.hubSettings("").setLastConnectedAt("lan:B", NOW);
    assert.equal(s.hubSettings("").lastConnectedAt("lan:B"), NOW);
    assert.equal(s.hubSettings("").lastConnectedAt("lan:A"), null, "the one before goes");
  });
});

describe("batolin doctor on a LAN hub's device and machine", () => {
  // Fails if doctor does not run the LAN checks: this device's hub offline (its link cannot reach
  // it), two hubs advertising its network, and, on the hub's machine, the hub enabled but not
  // running (an error: exit 5).
  it("offline, two hubs, not running: reported", async (t) => {
    const sb = new Sandbox(t);
    const cert = makeCertificate("a-hub");
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:9",
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "box",
      mode: "lan",
      certificate: cert.der.toString("base64url"),
      fingerprint: certificateFingerprint(cert.der),
      network_id: NET,
      epoch: 1,
    });
    const dir = hubDir(sb.home);
    mkdirSync(dir, { mode: 0o700 });
    initHub(dir, {
      networkId: NET,
      port: 0,
      listen: { address: null, explicit: false, interface: null, network: null, gateway: null },
    });
    enableHub(dir);
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
      mode: 0o600,
    });
    given = async () => [
      { address: "192.168.1.20", port: 7443, networkId: NET, fingerprint10: "aaaaaaaaaa" },
      { address: "192.168.1.21", port: 7443, networkId: NET, fingerprint10: "bbbbbbbbbb" },
    ];
    const local = inProcessWithStore(t, sb, (store) => {
      // The administrator's confirm key reset on the hub's machine yesterday (a notice kept).
      store.cloudNotices.keep(deviceKey(sb.home).thumbprint, {
        seq: 1,
        event: "user.reset",
        at: Math.floor(Date.now() / 1000) - 24 * 3600,
        device_name: null,
        method: null,
      });
      return {
        ...localParts(sb.paths, store, () => {}),
        snapshots: new ProcessSnapshots({ read: async () => "" }),
        envReader: async () => null,
      };
    });
    await local.start(identity(sb.home));
    // The link has tried, and failed: offline.
    for (let i = 0; i < 100 && local.cloud?.status().state !== "offline"; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const doctor = async (session: boolean) => {
      const out = new PassThrough();
      const chunks: string[] = [];
      out.on("data", (d: Buffer) => chunks.push(d.toString()));
      const code = await main(["doctor", "--json"], {
        env: { BATOLIN_HOME: sb.home },
        stdin: Readable.from([]),
        stdout: out,
        stderr: new PassThrough(),
        // Whether it runs in a session is given: this test may itself run in one.
        inHostSession: async () => session,
      });
      const report = JSON.parse(chunks.join("")) as { checks: { level: string; code: string }[] };
      return { code, codes: report.checks.map((c) => c.code) };
    };
    const operator = await doctor(false);
    for (const c of ["hub_offline", "hub_twice", "hub_not_running", "user_reset"]) {
      assert.ok(operator.codes.includes(c), `${c} in ${operator.codes}`);
    }
    assert.equal(operator.code, 5, "an error: exit 5");
    // From a session: the hub's machine not checked (said), the rest as before.
    const session = await doctor(true);
    assert.ok(session.codes.includes("hub_unchecked"), `${session.codes}`);
    assert.ok(!session.codes.includes("hub_not_running"), `${session.codes}`);
    for (const c of ["hub_offline", "hub_twice", "user_reset"]) {
      assert.ok(session.codes.includes(c), `${c} in ${session.codes}`);
    }
  });
});

describe("the LAN's mDNS under node:test (5.11)", () => {
  // Fails if a test that gives no transport of its own can send to the LAN: the real one throws
  // under node:test, so discovery (strict) fails and advertising does not start (it logs why).
  it("the real transport refused", async () => {
    assert.ok(process.env["NODE_TEST_CONTEXT"] !== undefined, "run by node:test");
    await assert.rejects(
      udpTransport({ responder: false }, () => {}),
      /not used under node:test/,
    );
    await assert.rejects(discover({ strict: true }), /not used under node:test/);
    const logged: string[] = [];
    const ad = new Advertiser({ log: (l) => logged.push(l) });
    await ad.start({
      networkId: NET,
      fingerprint: "f".repeat(43),
      port: 7443,
      addresses: ["192.168.1.20"],
      network: "192.168.1.0/24",
      interface: "en0",
    });
    assert.ok(
      logged.some((l) => /advertising failed/.test(l)),
      logged.join("\n"),
    );
    await ad.stop();
  });
});

describe("joining again, as the deployment has it (5.11)", () => {
  // Fails if a revoked device, or one offline past what its deployment allows, is told to join
  // a LAN hub as a public deployment is joined (device join https://…), or a public
  // deployment's device as a LAN hub's; or a LAN hub's port is not given (7443 left out).
  it("revoked, offline too long: device join --lan <host>[:<port>] on a LAN hub", () => {
    const of = (o: Record<string, unknown>) =>
      cloudChecks("en", { device_id: "d", problem: null, ...o } as never)
        .filter((f) => f.code === "cloud_revoked" || f.code === "cloud_reregister_required")
        .map((f) => f.message);
    const [revoked] = of({ state: "revoked", mode: "lan", origin: "https://192.168.1.20:7443" });
    assert.match(
      revoked ?? "",
      /batolin device reset-key, then batolin device join --lan 192\.168\.1\.20$/,
    );
    const [ported] = of({ state: "revoked", mode: "lan", origin: "https://192.168.1.20:9000" });
    assert.match(ported ?? "", /batolin device join --lan 192\.168\.1\.20:9000$/);
    const [v6] = of({
      state: "reregister_required",
      mode: "lan",
      origin: "https://[fd00::1]:7443",
    });
    assert.match(v6 ?? "", /join again with batolin device join --lan \[fd00::1\]$/);
    const [pub] = of({ state: "revoked", mode: "cloud", origin: "https://batolin.example.com" });
    assert.match(pub ?? "", /then batolin device join https:\/\/batolin\.example\.com$/);
  });
});
