import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { CloudFile } from "../../src/cloud/cloud-file.ts";
import { until, writeFileSync } from "../helpers.ts";
import { bindable, freePort } from "../hub/ports.ts";
import { type Device, type Devices, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { released, withoutTag } from "./release.ts";
import {
  CONFIRMED,
  cloud,
  connected,
  hubUp,
  joined,
  localsUp,
  rejoined,
  seat,
  teamShared,
} from "./steps.ts";

// A LAN hub lost with its computer and made again from its backup on another (5.11, decision 0052),
// every part a process of its own (devices.ts), on the network of one-lan.ts. There is no mDNS on
// it: the new hub is at the address the old one had.

const LAN = "192.168.77.1";

/** `f` on the control.db of the hub on `d`. */
function onHub<T>(d: Device, f: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(d.home, "hub", "control.db"), { timeout: 5000 });
  try {
    return f(db);
  } finally {
    db.close();
  }
}

/** Somebody invited with one text to the hub on `d` (0063), as `invite new` has the hub keep it. */
const invited = (d: Device, name: string) =>
  onHub(d, (db) =>
    db
      .prepare(
        `INSERT INTO lan_admissions
           (id, name, line, prefix, open, user_id, device, by_session, created, expires)
         VALUES (?1, ?1, 'team', ?1 || '-', '{}', 'u', 'd', 0, ?2, ?2 + 3600000)`,
      )
      .run(name, Date.now()),
  );
const ENDED = /Invitations not used yet end with this, and have to be sent again: (\w+) \(team\)/g;

/**
 * `d` on team and nothing else. Waited for: at a hub's new address the lines are read anew, and
 * the connection is there a moment before them.
 */
const onTeam = (all: Devices, d: Device) =>
  all.wait(`${d.name} on team`, async () => {
    const { lines } = await d.json<{ lines: string[] }>(["device", "lines"]);
    return lines.length === 1 && lines[0] === "team" ? true : null;
  });

/** The last that knows nothing of a hub restored: 0.5.0 looks for it, and says so. */
const EARLIER = "v0.4.2";

describe("a hub made again from its backup, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if spare, which was in no network, does not become the hub and the administrator's
  // device; if box, said to be lost, is not revoked; if laptop or tablet does not follow by itself,
  // or a message one of them sent the other while there was no hub does not arrive; if nothing can
  // be confirmed on spare; or if the same backup is taken again beside the hub that runs. All of it
  // the same with laptop on one before restores, but that it is named as one to upgrade.
  for (const earlier of [null, EARLIER]) {
    const also = earlier === null ? "" : `, laptop on ${earlier}`;
    const skip = earlier === null ? false : withoutTag(earlier);
    it(`box lost: on spare, the others come by themselves, what waited arrives${also}`, {
      timeout: 300_000,
      skip,
    }, async (t) => {
      const all = devices(t);
      const [box, laptop, tablet, spare] = ["box", "laptop", "tablet", "spare"].map((n) =>
        all.device(n),
      ) as [Device, Device, Device, Device];
      // What laptop's commands print on standard error: the earlier batolin says a notice with
      // whichever comes first.
      let laptopSaid = "";
      const run = laptop.cli;
      laptop.cli = async (...given) => {
        const ran = await run(...given);
        laptopSaid += ran.stderr;
        return ran;
      };
      if (earlier !== null) laptop.runs(released(all.root, earlier));
      const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
      const port = await freePort("127.0.0.1", on);
      for (const d of [box, laptop, tablet, spare]) {
        d.also("./one-lan.ts", {
          BL_E2E_LAN_ON: on,
          BL_E2E_LAN_PORT: String(port),
          // laptop never by itself in this test's time: its person says so. An earlier one does not
          // wait, and goes over at once.
          BL_E2E_LAN_FOLLOW_MS: d === laptop ? "3600000" : "3000",
        });
      }
      await localsUp(all, [box, laptop, tablet, spare]);
      await hubUp(all, box, port, LAN);
      for (const d of [laptop, tablet]) await joined(all, box, d, port, LAN);
      await teamShared(all, box, laptop);
      await tablet.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
      const from = await seat(laptop, "writer");
      await seat(tablet, "reader");
      const send = (body: string) =>
        laptop.ok(["send", "reader", "-", "--line", "team"], { ...from, input: body });
      const has = (body: string) =>
        all.wait(`"${body}" there`, async () =>
          (
            await tablet.json<{ message: { body: string } }[]>([
              "queue",
              "reader",
              "--line",
              "team",
            ])
          ).some((e) => e.message.body === body)
            ? true
            : null,
        );
      await send("before");
      await has("before");

      const file = join(all.root, "kept.backup");
      const passphrase = await all.step("box backs its hub up", async () => {
        const r = await box.ok(["hub", "backup", file], {
          answers: [
            {
              when: /^ {2}([0-9A-Z-]{31})$[\s\S]*from what you wrote down: $/m,
              type: (m) => m[1]?.slice(-7) ?? "",
            },
          ],
        });
        const shown = /^ {2}([0-9A-Z]{5}(-[0-9A-Z]{5}){4}-[0-9A-Z])$/m.exec(r.all)?.[1];
        assert.ok(shown !== undefined, r.all);
        return shown;
      });
      const listen = ["--listen", `${LAN}:${port}`, "--same-user"];
      await all.step("not beside the hub that runs", async () => {
        const r = await spare.cli(["hub", "restore", file, ...listen], {
          answers: [
            { when: /The backup's passphrase: $/, type: passphrase },
            { when: /Is that computer lost or stolen\?[^◇]*$/, type: "n" },
            { when: /in somebody else's hands[^◇]*$/, type: "n" },
          ],
        });
        assert.notEqual(r.code, 0);
        assert.match(r.all, /the hub is still there, at https:\/\/192\.168\.77\.1/);
        assert.deepEqual(
          readdirSync(spare.home).filter((f) => f.startsWith("hub") || /^(cloud|confirm)/.test(f)),
          [],
        );
      });
      await all.step("box is gone; laptop goes on writing", async () => {
        await box.ok(["hub", "stop"]);
        await box.ok(["local", "stop"]);
        await send("while there was no hub");
      });
      laptopSaid = "";
      const its = await all.step("spare restores it", async () => {
        const r = await spare.ok(["hub", "restore", file, ...listen], {
          answers: [
            { when: /The backup's passphrase: $/, type: passphrase },
            { when: /Is that computer lost or stolen\?[^◇]*$/, type: "y" },
            { when: /by number \(Enter for none\): $/, type: "" },
            { when: /New batolin passphrase for this computer: $/, type: PASS },
            { when: /New batolin passphrase for this computer, again: $/, type: PASS },
          ],
          ms: 60_000,
        });
        assert.match(r.all, /Yet to come: "laptop", "tablet"\./);
        assert.equal(
          r.all.match(/Invitations sent before and not used yet end with this/g)?.length,
          2,
        );
        assert.match(
          r.all,
          /takes part in none of the lines yet\. To have it take part: .*\. Yours: team$/m,
        );
        const old = /With an older batolin than a restore needs[^\n]*: ([^.\n]*)\. A line/.exec(
          r.all,
        );
        assert.equal(old?.[1], earlier === null ? undefined : '"laptop"', r.all);
        const code = /certificate's code: (\S+)/.exec(r.all)?.[1] ?? "none";
        assert.ok((await spare.ok(["hub", "status"])).all.includes(code));
        return code;
      });
      if (earlier === null) {
        await all.step(
          "laptop waits, says so, and goes over at once when its person says so",
          async () => {
            // Looked for just before the hub is there: again 30 s later at the soonest, as below.
            const found = async () => {
              const said = (await laptop.ok(["status", "--line", "team"])).all;
              return said.includes(its) && said.includes("looks for the hub it knows first")
                ? true
                : null;
            };
            await all.wait("laptop has found it", found, 120_000);
            const no = await laptop.cli(["device", "connect"]);
            assert.notEqual(no.code, 0);
            assert.match(no.all, /not in a terminal: give --certificate/);
            await laptop.ok(["device", "connect", "--certificate", its]);
          },
        );
      }
      await all.step("the others follow; what waited arrives", async () => {
        // Looked for just before the hub is there, it is looked for again 30 s later at the
        // soonest, when a connection is tried (up to 60 s apart).
        for (const d of [spare, laptop, tablet]) await connected(all, d, 120_000);
        await has("while there was no hub");
        await send("after");
        await has("after");
        const seats = await laptop.json<{ seat: string; device: string }[]>(["status", "team"]);
        assert.deepEqual(seats.map((s) => s.seat).sort(), ["reader", "writer"]);
      });
      await all.step("spare is the administrator's, box is not in it any more", async () => {
        const listed = await spare.json<{ name: string; self: boolean; revoked: boolean }[]>([
          "device",
          "list",
        ]);
        const said = JSON.stringify(listed);
        assert.equal(listed.filter((d) => d.self && !d.revoked).length, 1, said);
        assert.equal(listed.filter((d) => !d.revoked).length, 3, said);
        // box's: the one revoked.
        assert.equal(listed.filter((d) => d.revoked).length, 1, said);
        await spare.ok(["line", "init", "other"]);
        await spare.ok(["line", "share", "other"], { answers: CONFIRMED });
      });
      // Fails if the person is told that somebody compared a check code for spare; or, on the
      // earlier batolin, is not told of it at all, as of a way of joining it does not know (#1027).
      await all.step(
        "told of spare: as the hub was restored, and no more than is true",
        async () => {
          const heard = async (d: Device, last: RegExp) => {
            let said = "";
            await all.wait(`${d.name} is told`, async () => {
              said += (await d.ok(["line", "ls"], { answers: [] })).stderr;
              return last.test(said) ? true : null;
            });
            return said;
          };
          const key = /a confirm key was registered for your device “[^”]+”/;
          const now = await heard(tablet, key);
          const how = " \\(as the hub was restored from a backup, on that computer\\)$";
          assert.match(now, new RegExp(`device “[^”]+” was registered on your account${how}`, "m"));
          assert.match(now, new RegExp(`${key.source}${how}`, "m"));
          if (earlier === null) return;
          await all.wait("laptop has been told", async () => {
            await laptop.ok(["line", "ls"]);
            return key.test(laptopSaid) ? true : null;
          });
          const then = laptopSaid;
          assert.match(then, /: device “[^”]+” was registered on your account$/m);
          assert.doesNotMatch(now + then, /check code on one|join key/);
        },
      );
      if (earlier === null) {
        // Fails if the old hub does not take a device that went over and came back, or it goes
        // again.
        await all.step("laptop goes back: box's hub knows it still", async () => {
          await spare.ok(["hub", "stop"]);
          await box.ok(["hub", "start", "--allow-idle-sleep"]);
          const back = await laptop.ok(["device", "connect", "--back"]);
          assert.match(back.all, /is back with the hub/);
          await connected(all, laptop, 120_000);
          const pinned = async (d: Device) =>
            (JSON.parse(readFileSync(join(d.home, "cloud.json"), "utf8")) as CloudFile).epoch;
          assert.deepEqual([await pinned(laptop), await pinned(tablet)], [1, 2]);
          await onTeam(all, laptop);
        });
      }
      all.done();
    });
  }

  // Why the notice of a computer restored on keeps a `method` the earlier ones know (5.10): fails
  // once they take another too, or no longer take this one with a field more.
  it(`${EARLIER} drops a notice with a method it does not know`, {
    skip: withoutTag(EARLIER),
  }, async (t) => {
    const old = (await import(`${released(devices(t).root, EARLIER)}cloud/notices.ts`)) as {
      parseNotice(f: Record<string, unknown>): unknown;
    };
    const of = (method: string) =>
      old.parseNotice({
        ...{ event: "device.added", seq: 1, at: 1, device_name: "spare", method },
        restored: true,
      });
    assert.match(String(of("restored")), /method must be/);
    assert.equal(typeof of("join_key"), "object");
  });

  // Fails if a restore cut short anywhere cannot be finished by the same command again; if a hub
  // runs meanwhile, here or on box; if one more is made once this computer is registered with it
  // (the devices would go by a certificate that is not there); or if laptop does not follow.
  it("cut short at each step: the same again finishes it, one hub at most", {
    timeout: 300_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop, spare] = ["box", "laptop", "spare"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
    const port = await freePort("127.0.0.1", on);
    const net = {
      ...{ BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(port) },
      BL_E2E_LAN_FOLLOW_MS: "3000",
    };
    for (const d of [box, laptop, spare]) d.also("./one-lan.ts", net);
    await localsUp(all, [box, laptop, spare]);
    await hubUp(all, box, port, LAN);
    await joined(all, box, laptop, port, LAN);
    await teamShared(all, box, laptop);
    const [file, pass, own] = ["kept.backup", "pass", "own"].map((f) => join(all.root, f)) as [
      string,
      string,
      string,
    ];
    writeFileSync(pass, "twenty characters it is\n", { mode: 0o600 });
    writeFileSync(own, `${PASS}\n`, { mode: 0o600 });
    await box.ok(["hub", "backup", file, "--passphrase-file", pass]);
    await box.ok(["hub", "stop"]);
    const argv = ["hub", "restore", file, "--backup-passphrase-file", pass, "--same-user"];
    argv.push("--passphrase-file", own, "--listen", `${LAN}:${port}`);
    argv.push("--old-computer", "kept", "--old-hub-gone", "--removed-user", "lan:zoe");
    const hubs = () =>
      readdirSync(spare.home)
        .filter((f) => f.startsWith("hub"))
        .map((f) => f.replace(/\d.*$/, ""))
        .sort();
    // Each goes further than the one before; what is there afterwards, beside what was there.
    for (const [at, left] of [
      ["made", ["hub.restoring"]],
      ["installed", ["hub"]],
      ["aside", ["hub.removed-", "hub.restoring"]],
      ["registered", ["hub", "hub.removed-"]],
    ] as const) {
      await all.step(`cut short: ${at}`, async () => {
        spare.also("./dies-restoring.ts", { ...net, BL_E2E_DIES_AT: at });
        const r = await spare.cli(argv, { ms: 60_000 });
        assert.notEqual(r.code, 0, r.all);
        assert.deepEqual(hubs(), left, r.all);
        spare.also("./one-lan.ts", net);
        for (const d of [box, spare]) {
          const s = await d.cli(["hub", "status", "--json"]);
          assert.doesNotMatch(s.stdout, /"running": *true/, `${d.name}: ${s.all}`);
        }
      });
    }
    await all.step("one more thing asked for: refused, not left out", async () => {
      const r = await spare.cli([...argv, "--revoke", "laptop"]);
      assert.notEqual(r.code, 0);
      assert.match(r.all, /device "laptop" revoked is not done in it: nothing was changed/);
      assert.equal((await spare.json<{ running: boolean }>(["hub", "status"])).running, false);
    });
    await all.step("the same once more: it runs, and laptop follows", async () => {
      const made = JSON.parse(readFileSync(join(spare.home, "hub", "hub.json"), "utf8")) as {
        certificate: { fingerprint: string };
      };
      const back = await spare.ok(argv, { ms: 60_000 });
      assert.match(back.all, /takes part in none of the lines yet\. .*\. Yours: team$/m);
      const now = await spare.json<{ running: boolean; fingerprint: string }>(["hub", "status"]);
      assert.deepEqual([now.running, now.fingerprint], [true, made.certificate.fingerprint]);
      assert.equal((await box.json<{ running: boolean }>(["hub", "status"])).running, false);
      for (const d of [spare, laptop]) await connected(all, d, 120_000);
      await onTeam(all, laptop);
    });
    all.done();
  });

  // Fails if the owner cannot restore the hub while the old one runs in somebody else's hands; if
  // box is not revoked, or is asked about; if a device of bob's, removed since, is not; or if
  // laptop, connected to the old one all along, cannot be brought over.
  for (const running of [true, false]) {
    const name = running
      ? "box stolen, its hub running: on spare, laptop brought over by hand"
      : "a hub of the old key silent, back afterwards: laptop brought over by hand, box kept";
    it(name, { timeout: 300_000 }, async (t) => {
      const all = devices(t);
      const [box, laptop, spare] = ["box", "laptop", "spare"].map((n) => all.device(n)) as [
        Device,
        Device,
        Device,
      ];
      const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
      const port = await freePort("127.0.0.1", on);
      const next = await freePort("127.0.0.1", on);
      for (const d of [box, laptop, spare]) {
        d.also("./one-lan.ts", { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(port) });
      }
      await localsUp(all, [box, laptop, spare]);
      await hubUp(all, box, port, LAN);
      await joined(all, box, laptop, port, LAN);
      await teamShared(all, box, laptop);
      const [file, pass, own] = ["kept.backup", "pass", "own"].map((f) => join(all.root, f)) as [
        string,
        string,
        string,
      ];
      writeFileSync(pass, "twenty characters it is\n", { mode: 0o600 });
      writeFileSync(own, `${PASS}\n`, { mode: 0o600 });
      // Another account, with a device: written into the hub, as it was before it was removed.
      const bobs = "B".repeat(43);
      onHub(box, (db) => {
        const at = "2026-01-01T00:00:00.000Z";
        db.prepare("INSERT INTO users (id, created) VALUES ('u-bob', ?)").run(at);
        db.prepare("INSERT INTO lan_accounts VALUES ('u-bob', 'bob', ?)").run(at);
        db.prepare(
          "INSERT INTO devices (id, user, name, created) VALUES (?, 'u-bob', 'bobs', ?)",
        ).run(bobs, at);
      });
      await box.ok(["hub", "backup", file, "--passphrase-file", pass]);
      if (!running) await box.ok(["hub", "stop"]);
      await all.step("spare restores it, the old one in other hands", async () => {
        const argv = ["hub", "restore", file, "--backup-passphrase-file", pass];
        argv.push("--passphrase-file", own, "--listen", `${LAN}:${next}`, "--same-user");
        argv.push("--old-computer", running ? "lost" : "kept");
        if (running) {
          const kept = argv.map((a) => (a === "lost" ? "kept" : a));
          const no = await spare.cli([...kept, "--stale", "--old-hub-gone"]);
          assert.notEqual(no.code, 0);
        }
        const r = await spare.ok(
          [...argv, "--old-hub-taken", "--removed-user", "bob", "--removed-user", "lan:zoe"],
          {
            ms: 60_000,
          },
        );
        assert.match(r.all, /removed the account lan:bob: 1 device/);
        // Made and removed since the backup: said to be kept from others, and it is.
        assert.match(r.all, /The name lan:zoe is not given again/);
        const kept = onHub(spare, (db) =>
          db.prepare("SELECT 1 AS n FROM lan_kept_names WHERE stable = 'lan:zoe'").get(),
        );
        assert.equal(kept?.["n"], 1);
        const revokedAt = onHub(
          spare,
          (db) =>
            db.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(bobs)?.["revoked_at"],
        );
        assert.equal(typeof revokedAt, "string", "bob's device cannot connect");
        assert.match(r.all, running ? /Yet to come: "laptop"\./ : /Yet to come: .*"laptop"/);
        assert.match(r.all, /connected to the other hub does not[^\n]* marked to join again/);
        // Said before it is done, and at the end again: only its person can stop the one on box.
        const toStop = r.all.match(/the hub on \S+ itself is yours to stop/g) ?? [];
        assert.equal(toStop.length, running ? 0 : 2, r.all);
        await connected(all, spare);
        const listed = await spare.json<{ name: string; self: boolean; revoked: boolean }[]>([
          "device",
          "list",
        ]);
        // box's, by this computer's name: revoked when that computer is lost, and only then.
        const revoked = listed.filter((d) => d.revoked);
        assert.equal(revoked.length, running ? 1 : 0, JSON.stringify(listed));
        if (running) assert.ok(revoked[0]?.self === false && revoked[0].name !== "laptop");
      });
      const hubOf = (d: Device) =>
        (JSON.parse(readFileSync(join(d.home, "cloud.json"), "utf8")) as CloudFile).origin;
      if (!running) {
        // Not found before: laptop looks at the address it knows, and the old one is there again.
        await box.ok(["hub", "start", "--allow-idle-sleep"]);
        await connected(all, laptop, 120_000);
      }
      assert.equal((await cloud(laptop)).state, "connected");
      assert.equal(hubOf(laptop), `https://${LAN}:${port}`, "still with the old one");
      await rejoined(all, spare, laptop, `${LAN}:${next}`);
      assert.equal(hubOf(laptop), `https://${LAN}:${next}`);
      await onTeam(all, laptop);
      if (!running) {
        await all.step(
          "box, as it was told: its hub stopped, joined; the old one does not start",
          async () => {
            await box.ok(["hub", "stop"]);
            await rejoined(all, spare, box, `${LAN}:${next}`);
            await onTeam(all, box);
            assert.notEqual((await box.cli(["hub", "start", "--allow-idle-sleep"])).code, 0);
            assert.equal((await box.json<{ running: boolean }>(["hub", "status"])).running, false);
            assert.equal(hubOf(box), `https://${LAN}:${next}`);
            // Nobody is left without a hub: not kept for being in use.
            const gone = await box.ok(["hub", "remove", "--yes"]);
            assert.match(gone.all, /it goes on without this one/);
          },
        );
      }
      all.done();
    });
  }

  // Fails if the computer the hub was on, in it already, cannot restore it with options alone;
  // if the hub that was there is deleted, not put aside; if its device is asked about as lost; or
  // if laptop does not follow.
  // And if a computer that joined after the backup is told that the hub is off, or cannot join again.
  it("box's own hub broken: again on box, with options alone", { timeout: 300_000 }, async (t) => {
    const all = devices(t);
    const [box, laptop, later] = ["box", "laptop", "later"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
    const port = await freePort("127.0.0.1", on);
    for (const d of [box, laptop, later]) {
      d.also("./one-lan.ts", { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(port) });
    }
    await localsUp(all, [box, laptop, later]);
    await hubUp(all, box, port, LAN);
    await joined(all, box, laptop, port, LAN);
    await teamShared(all, box, laptop);
    const [file, pass] = [join(all.root, "kept.backup"), join(all.root, "pass")];
    writeFileSync(pass, "a passphrase of one's own, long enough\n", { mode: 0o600 });
    await box.ok(["hub", "backup", file, "--passphrase-file", pass]);
    await joined(all, box, later, port, LAN);
    const before = (await box.json<{ epoch: number }>(["hub", "status"])).epoch;
    invited(box, "mick");
    await box.ok(["hub", "stop"]);
    await all.step("restored", async () => {
      const argv = ["hub", "restore", file, "--backup-passphrase-file", pass, "--same-user"];
      const not = await box.cli(argv);
      assert.notEqual(not.code, 0);
      assert.match(not.all, /not in a terminal: give --old-hub-gone/);
      const r = await box.json<{
        epoch: number;
        put_aside: string;
        address: string;
        lines_to_add: string[];
        invitations_ended: { name: string; line: string }[];
      }>([...argv, "--old-hub-gone"]);
      assert.deepEqual(r.invitations_ended, [{ name: "mick", line: "team" }]);
      assert.deepEqual([r.epoch, r.address], [before + 1, LAN]);
      assert.deepEqual(r.lines_to_add, [], "on team as before: nothing to say of it");
      assert.ok(readdirSync(r.put_aside).includes("control.db"), "the old one, whole");
    });
    await all.step("both in it again, team as it was", async () => {
      await connected(all, box);
      // The hub has a new certificate: laptop follows by looking for it, after three failures and
      // then 30 s apart at least. The first look may come just before the hub is back.
      await connected(all, laptop, 120_000);
      for (const d of [box, laptop]) await onTeam(all, d);
    });
    // Joined after the backup was made: the hub has no such device, and says so itself.
    await all.step("later is told that the hub does not know it", async () => {
      const said = /the hub at \S+ does not know this computer/;
      await all.wait(
        "later is not known",
        async () => ((await cloud(later)) as { not_known?: boolean }).not_known === true || null,
        120_000,
      );
      assert.match((await later.cli(["status"])).all, said);
      const doctor = (await later.cli(["doctor"])).all;
      assert.match(doctor, said);
      assert.doesNotMatch(doctor, /asleep/);
      const now = await later.cli(["device", "connect"]);
      assert.notEqual(now.code, 0);
      assert.match(now.all, said);
      const again = await later.cli([
        ...["device", "join", "--lan", `${LAN}:${port}`, "--account", "lan:joseph"],
      ]);
      assert.notEqual(again.code, 0);
      assert.match(again.all, said, "at once, not after a minute of waiting");
      // The way out that was named, and in again.
      const reset = await later.ok(["device", "reset-key", "--force"]);
      assert.match(reset.all, /there was nothing to revoke on it/);
      assert.doesNotMatch(reset.all, /WARNING/);
      await joined(all, box, later, port, LAN);
      assert.equal(((await cloud(later)) as { not_known?: boolean }).not_known, false);
    });
    all.done();
  });

  // Fails if box's hub, back after spare restored it, runs beside spare's before a person answers;
  // if box's device or laptop is not with spare's after a yes; if box's hub is deleted; or if it
  // cannot be brought back from where it was put aside, should the yes have been wrong.
  it("the old hub back beside the restored one: it waits, gives way, and can be had again", {
    timeout: 300_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop, spare] = ["box", "laptop", "spare"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
    const port = await freePort("127.0.0.1", on);
    // Beside box's hub, not in its place: as on another computer, its address the same made-up one.
    const other = await freePort("127.0.0.1", on);
    // What each finds by mDNS. laptop does not see spare's before box's is back.
    const found = (d: Device) => join(all.root, `found-by-${d.name}.json`);
    const see = (d: Device, hubs: unknown[]) => writeFileSync(found(d), JSON.stringify(hubs));
    for (const d of [box, laptop, spare]) {
      d.also("./one-lan.ts", {
        BL_E2E_LAN_ON: on,
        BL_E2E_LAN_PORT: String(port),
        BL_E2E_LAN_FOUND: found(d),
      });
    }
    await localsUp(all, [box, laptop, spare]);
    await hubUp(all, box, port, LAN);
    await joined(all, box, laptop, port, LAN);
    await teamShared(all, box, laptop);
    const [file, pass, own] = ["kept.backup", "pass", "own"].map((f) => join(all.root, f)) as [
      string,
      string,
      string,
    ];
    writeFileSync(pass, "twenty characters it is\n", { mode: 0o600 });
    writeFileSync(own, `${PASS}\n`, { mode: 0o600 });
    await box.ok(["hub", "backup", file, "--passphrase-file", pass]);
    await box.ok(["hub", "stop"]);
    const listen = ["--listen", `${LAN}:${port}`, "--same-user"];
    const its = await all.step("spare restores it, box kept", async () => {
      const argv = ["hub", "restore", file, "--backup-passphrase-file", pass];
      argv.push(
        "--passphrase-file",
        own,
        "--old-computer",
        "kept",
        "--old-hub-gone",
        "--same-user",
      );
      argv.push("--listen", `${LAN}:${other}`);
      const r = await spare.json<{ code: string; fingerprint: string; network_id: string }>(argv, {
        ms: 60_000,
      });
      const f = { address: LAN, port: other, networkId: r.network_id };
      return { code: r.code, hub: { ...f, fingerprint10: r.fingerprint.slice(0, 10) } };
    });
    const { code } = its;
    see(box, [its.hub]);
    const statusOf = (d: Device) =>
      d.json<{
        running: boolean;
        waiting: boolean;
        others: { code: string; not_mine: boolean }[];
      }>(["hub", "status"]);
    await all.step("box's is there, and takes nothing by itself", async () => {
      const no = await box.cli(["hub", "start", "--allow-idle-sleep"]);
      assert.notEqual(no.code, 0);
      assert.match(no.all, /give --restored <certificate code>, or --not-me/);
      const s = await statusOf(box);
      assert.deepEqual(
        [s.running, s.waiting, s.others.map((o) => [o.code, o.not_mine])],
        [true, true, [[code, false]]],
      );
      const { all: said } = await box.cli(["doctor"]);
      assert.match(said, /this one takes nothing until you answer/);
      assert.doesNotMatch(said, /enabled on this machine but not running/);
      // Seen at once, without doctor: start and status say it, and which command.
      const waits = /hub waits for your answer, and takes nothing [^\n]*batolin hub superseded/;
      assert.match((await box.ok(["status"])).all, waits);
      const start = await box.cli(["start", "--yes"]);
      assert.notEqual(start.code, 0);
      assert.match(start.all, waits);
    });
    const hubOf = (d: Device) =>
      (JSON.parse(readFileSync(join(d.home, "cloud.json"), "utf8")) as CloudFile).origin;
    // Spare's could be anybody's with the backup: laptop, which finds it now, stays with box's.
    await all.step("laptop does not go over by itself", async () => {
      see(laptop, [its.hub]);
      await laptop.ok(["device", "connect"]);
      const waits = /the LAN hub at \S+ waits for its person's answer/;
      await until(async () => waits.test((await laptop.ok(["status"])).all), 60_000);
      // More than the three failures after which a hub that is gone is looked for.
      for (let i = 0; i < 4; i++) {
        await laptop.ok(["device", "connect"]);
        await new Promise((r) => setTimeout(r, 2_000));
      }
      assert.equal(hubOf(laptop), `https://${LAN}:${port}`);
      assert.match((await laptop.cli(["doctor"])).all, waits);
    });
    await all.step("a yes: box and laptop are with spare's", async () => {
      const r = await box.ok(["hub", "start", "--allow-idle-sleep"], {
        answers: [{ when: /Did you restore it, and does it show [^◇]*$/, type: "y" }],
        ms: 60_000,
      });
      assert.ok(r.all.includes(`certificate ${code}`), r.all);
      assert.equal(hubOf(box), `https://${LAN}:${other}`);
      await connected(all, box);
      await laptop.ok(["device", "connect"]);
      await connected(all, laptop, 120_000);
      for (const d of [box, laptop]) await onTeam(all, d);
    });
    const [aside = ""] = readdirSync(box.home).filter((f) => f.startsWith("hub.superseded-"));
    assert.ok(readdirSync(join(box.home, aside)).includes("key.pem"), aside);
    assert.ok(!readdirSync(box.home).includes("hub"));
    await all.step("it was not theirs after all: box's hub again", async () => {
      await spare.ok(["hub", "stop"]);
      const argv = ["hub", "restore", join(box.home, aside), ...listen];
      const no = await box.cli(argv);
      assert.notEqual(no.code, 0);
      assert.match(no.all, /has had another hub since/);
      const r = await box.json<{ epoch: number; code: string }>([...argv, "--stale"], {
        ms: 60_000,
      });
      assert.notEqual(r.code, code);
      assert.equal(hubOf(box), `https://127.0.0.1:${port}`);
      await connected(all, box);
      await box.ok(["device", "rejoin", "laptop"], { answers: CONFIRMED });
      await rejoined(all, box, laptop, `${LAN}:${port}`);
      for (const d of [box, laptop]) await onTeam(all, d);
    });
    all.done();
  });

  // Fails if box, laptop or tablet (off meanwhile) does not follow by itself; if box goes by its
  // LAN address after; if tablet is not said to be missing, or laptop is.
  it("a new certificate: those on follow at once, the one off when it is back", {
    timeout: 300_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop, tablet] = ["box", "laptop", "tablet"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
    const port = await freePort("127.0.0.1", on);
    for (const d of [box, laptop, tablet]) {
      d.also("./one-lan.ts", { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(port) });
    }
    await localsUp(all, [box, laptop, tablet]);
    await hubUp(all, box, port, LAN);
    for (const d of [laptop, tablet]) await joined(all, box, d, port, LAN);
    await teamShared(all, box, laptop);
    const status = () =>
      box.json<{ epoch: number; fingerprint: string; pid: number }>(["hub", "status"]);
    const before = await status();
    await tablet.ok(["local", "stop"]);
    invited(box, "mick");
    await all.step("rekeyed", async () => {
      const r = await box.ok(["hub", "rekey"], { answers: CONFIRMED, ms: 90_000 });
      // Before it is asked, and once it is done.
      assert.deepEqual(
        [...r.all.matchAll(ENDED)].map((m) => m[1]),
        ["mick", "mick"],
      );
      assert.match(r.all, /Not back yet: "tablet"\./);
    });
    const after = await status();
    assert.equal(after.epoch, before.epoch + 1);
    assert.notEqual(after.fingerprint, before.fingerprint);
    assert.equal(after.pid, before.pid, "the same process");
    await all.step("all three in it", async () => {
      await tablet.ok(["line", "ls"]);
      for (const d of [box, laptop, tablet]) await connected(all, d);
      const at = JSON.parse(readFileSync(join(box.home, "cloud.json"), "utf8")) as CloudFile;
      assert.equal(at.origin, `https://127.0.0.1:${port}`);
    });
    all.done();
  });
});
