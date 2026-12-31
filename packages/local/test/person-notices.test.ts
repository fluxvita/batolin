import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { putAwayOfLate, worthTelling } from "../src/cli/notices.ts";
import { Client } from "../src/client.ts";
import type { CloudLink } from "../src/cloud/cloud-link.ts";
import { givenNotice, helloNotices, parseNotice } from "../src/cloud/notices.ts";
import { createConfirmKey } from "../src/confirm-key.ts";
import { thumbprint } from "../src/hub/jws.ts";
import { DISMISS_MAX, type ListedNotice, NOTICES_MAX } from "../src/local/person-notices.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { NOTICE_RETENTION_MS, type Notice } from "../src/local/store/cloud-notices.ts";
import { MIGRATIONS, START_VALUES_INDEX } from "../src/local/store/schema.ts";
import { Store } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { openDatabase } from "../src/sqlite.ts";
import { assertNotRoot, Sandbox, until } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();
process.env["TZ"] = "UTC";

// The hub's notices for the page (4.14 notice.list, notice.dismiss, local.status `notices`, #1004):
// read without using them up, put away by an id of their own, said once for the terminal and the
// page together.

const DEVICE = "A".repeat(43);
const ORIGIN = "https://192.0.2.7:7443";
const TAKES: Capabilities = { push: [], take: ["turn"], confirms: false };

const n = (seq: number, event = "passkey.added", extra: Record<string, unknown> = {}) =>
  parseNotice({ event, seq, at: 1_765_000_000 + seq, ...extra }) as Notice;

const FOLLOWED = {
  ...{ at: "2026-12-01T00:00:00.000Z", from: "https://192.0.2.1:7443", from_certificate: "OLD" },
  ...{ certificate: "NEW", until: "2026-12-31T00:00:00.000Z" },
};

/** What a link is here: the device it is registered as, and whether it went over to another hub. */
function link(is: { device: string | null; followed: boolean }): CloudLink {
  const f = { ...FOLLOWED, seen: false, said_at: null, put_away_at: null } as {
    seen: boolean;
    said_at: number | null;
    put_away_at: number | null;
  };
  return {
    start() {},
    stop() {},
    deviceId: () => is.device,
    linkName: () => null,
    pinned: () => null,
    status: () => ({
      ...{ state: "connected", origin: ORIGIN, device_id: is.device, mode: "lan" },
      ...{ other_hubs: [], hub_followed: is.followed ? f : null },
    }),
    hubFollowedSeen: (putAway = false) => {
      if (f.seen) return false;
      f.seen = true;
      f.said_at = Date.now();
      if (putAway) f.put_away_at = f.said_at;
      return true;
    },
    connect: () => "not_joined",
    request: async () => {
      throw new Error("not in these tests");
    },
  } as unknown as CloudLink;
}

/** The process table: this process, with no host's session above it: the client is an operator. */
function table(): ProcessSnapshots {
  const text = `${process.pid} 1 ${process.geteuid?.() ?? 0} Wed Dec  2 11:03:10 2026 node node`;
  return new ProcessSnapshots({ read: async () => text });
}

async function rig(t: TestContext) {
  const is = { device: DEVICE as string | null, followed: false };
  const w = await world(t, { version: 1 }, { cloud: link(is), snapshots: table() });
  const op = await w.open();
  const { cloudNotices } = w.store;
  const page = async (more: Record<string, unknown> = {}) =>
    ok(await op.request("notice.list", more)) as unknown as {
      notices: ListedNotice[];
      next: string | null;
    };
  const actions = async (more: Record<string, unknown> = {}) =>
    (await page(more)).notices.map((x) => x.action);
  const dismiss = (...ids: string[]) => op.request("notice.dismiss", { ids });
  const status = async () =>
    ok(await op.request("local.status", {}))["notices"] as { waiting: number; rev: number };
  /** What a command in a terminal is told. */
  const connect = (notices: boolean) =>
    Client.connect({ client: { kind: "cli" }, notices, home: w.sb.home, autospawn: false });
  const terminal = async () => {
    const c = await connect(true);
    c.close();
    return c.cloudNotices.map((x) => x["action"]);
  };
  const logged = () => {
    const db = new DatabaseSync(w.sb.paths.store, { readOnly: true });
    try {
      return db
        .prepare("SELECT action, line, device, reason FROM events WHERE type = 'notice_dismissed'")
        .all()
        .map((r) => ({ ...r }));
    } finally {
      db.close();
    }
  };
  return { w, op, is, cloudNotices, page, actions, dismiss, status, connect, terminal, logged };
}

const DISMISSED = { line: null, device: null, reason: null };

describe("notice.list", () => {
  // Fails if to list them, however often, counts as said: the terminal would keep quiet.
  it("read without using them up", async (t) => {
    const r = await rig(t);
    r.cloudNotices.keep(DEVICE, n(1));
    r.cloudNotices.keep(DEVICE, n(2, "device.added", { device_name: "box", method: "join_key" }));
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(await r.actions(), ["device.added", "passkey.added"], "newest first");
    }
    assert.deepEqual(await r.actions({ said: true }), ["device.added", "passkey.added"]);
    const [first] = (await r.page()).notices;
    const { id, ...rest } = first as ListedNotice;
    assert.ok(id.length > 0);
    assert.deepEqual(rest, {
      ...{ action: "device.added", at: 1_765_000_002, device: "box", reason: "join_key" },
      ...{ said_at: null, put_away_at: null },
    });
    assert.deepEqual(await r.terminal(), ["passkey.added", "device.added"], "still said");
    // Said there: no news here, and to be found still.
    await until(async () => (await r.actions()).length === 0);
    const old = (await r.page({ said: true })).notices;
    assert.equal(old.length, 2);
    assert.ok(old.every((x) => typeof x.said_at === "number" && x.put_away_at === null));
  });

  // Fails if another account's, a placeholder of one that could not be read, or anything at all on
  // a computer that is on no hub is listed or counted.
  it("this account's only", async (t) => {
    const r = await rig(t);
    r.cloudNotices.keep("B".repeat(43), n(1));
    r.cloudNotices.keepPlaceholder(DEVICE, 1);
    r.cloudNotices.keep(DEVICE, n(2, "passkey.reset"));
    assert.deepEqual(await r.actions({ said: true }), ["passkey.reset"]);
    assert.equal((await r.status()).waiting, 1);
    r.is.device = null;
    assert.deepEqual(await r.actions({ said: true }), []);
    assert.equal((await r.status()).waiting, 0);
  });

  // Fails if a device approved on this computer is listed or counted; or if, this computer's own
  // first key left out by who shows them, as in the terminal, what is there is not what the
  // terminal says.
  it("not what was done here", async (t) => {
    const r = await rig(t);
    const own = thumbprint(createConfirmKey(r.w.sb.home, "correct horse battery"));
    const [laptop, key, proposal] = ["L".repeat(43), "K".repeat(43), "P".repeat(22)];
    r.cloudNotices.recordApproval(proposal, { device: laptop, confirmKey: key });
    const keyed = { device_name: "box", by: null };
    const all = [
      n(1, "device.added", {
        ...{ device_name: "laptop", method: "device_code" },
        ...{ device_id: laptop, proposal_id: proposal },
      }),
      n(2, "confirm_key.added", { ...keyed, device_id: DEVICE, key: own, first: true }),
      n(3, "confirm_key.added", { ...keyed, device_id: DEVICE, key, first: true }),
      n(4, "confirm_key.added", { ...keyed, device_id: DEVICE, key: own, first: false }),
    ];
    for (const x of all) r.cloudNotices.keep(DEVICE, x);
    const listed = (await r.page({ said: true })).notices;
    assert.deepEqual(
      listed.map((x) => x.at - 1_765_000_000),
      [4, 3, 2],
    );
    assert.equal((await r.status()).waiting, 3);
    const shown = (l: unknown) =>
      worthTelling(l as Record<string, unknown>[], r.w.sb.home, async () => DEVICE);
    const given = helloNotices(r.cloudNotices, DEVICE)?.fields.cloud_notices ?? [];
    const times = async (l: unknown) => (await shown(l)).map((x) => x["at"]);
    assert.deepEqual((await times(given)).reverse(), await times(listed));
    assert.equal((await times(listed)).length, 2);
  });

  // Fails if a page misses one or gives one twice, also when the last of a page is put away
  // before the next is asked for.
  it("page by page", async (t) => {
    const r = await rig(t);
    for (let i = 1; i <= 5; i++) r.cloudNotices.keep(DEVICE, n(i));
    const seen: number[] = [];
    let before: string | null = null;
    do {
      const p = await r.page({ limit: 2, ...(before === null ? {} : { before }) });
      seen.push(...p.notices.map((x) => x.at - 1_765_000_000));
      before = p.next;
      if (before !== null) ok(await r.dismiss(before));
    } while (before !== null);
    assert.deepEqual(seen, [5, 4, 3, 2, 1]);
    for (const wrong of [
      ...[{ said: 1 }, { limit: 0 }, { limit: NOTICES_MAX + 1 }],
      ...[{ before: 1 }, { before: "nothing" }],
    ]) {
      assert.equal(code(await r.op.request("notice.list", wrong)), "bad_request");
    }
  });
});

describe("notice.dismiss", () => {
  // Fails if one put away is said in the terminal, or another with it; if it leaves no trace, or
  // more in the run log than what kind it was; or if to do it again leaves another.
  it("that one: not said again, and logged once", async (t) => {
    const r = await rig(t);
    r.cloudNotices.keep(DEVICE, n(1, "device.added", { device_name: "box", method: "join_key" }));
    r.cloudNotices.keep(DEVICE, n(2, "passkey.removed"));
    const [, box] = (await r.page()).notices;
    ok(await r.dismiss(box?.id ?? ""));
    ok(await r.dismiss(box?.id ?? ""));
    assert.deepEqual(await r.actions(), ["passkey.removed"]);
    assert.deepEqual(r.logged(), [{ action: "device.added", ...DISMISSED }]);
    const [, away] = (await r.page({ said: true })).notices;
    assert.equal(typeof away?.put_away_at, "number");
    assert.equal(away?.said_at, away?.put_away_at);
    assert.deepEqual(await r.terminal(), ["passkey.removed"]);
  });

  // Fails if a notice nobody saw is put away: the hub, restored from a backup, gives the numbers
  // of the old ones to new ones while the page is open.
  it("the hub numbers them anew meanwhile: the one that was meant", async (t) => {
    const r = await rig(t);
    r.cloudNotices.keep(DEVICE, n(1, "passkey.removed"));
    const [old] = (await r.page()).notices;
    assert.equal(r.cloudNotices.renumbered(DEVICE, "1".repeat(22)), true);
    r.cloudNotices.keep(DEVICE, n(1, "passkey.added"));
    ok(await r.dismiss(old?.id ?? ""));
    assert.deepEqual(await r.actions(), ["passkey.added"]);
  });

  // Fails if this computer's own word is taken for one of the hub's: numbered among them, it would
  // stand for one of theirs that never comes, or be acknowledged to it.
  it("this computer's own: beside the hub's, and not counted with them", async (t) => {
    const r = await rig(t);
    const seated = { line: "ops", seat: "bob-desk", session: "work", woken: false };
    r.cloudNotices.keepOwn(DEVICE, { event: "join_seated", at: 1, seated });
    assert.equal(r.cloudNotices.contiguous(DEVICE), null);
    r.cloudNotices.keep(DEVICE, n(1, "passkey.removed"));
    r.cloudNotices.renumbered(DEVICE, "1".repeat(22));
    r.cloudNotices.keepOwn(DEVICE, { event: "join_seated", at: 1, seated });
    r.cloudNotices.keep(DEVICE, n(1, "passkey.added"));
    assert.equal(r.cloudNotices.contiguous(DEVICE), 1);
    const { notices } = await r.page();
    assert.equal(notices.length, 4);
    const own = notices.find((one) => one.action === "join_seated");
    assert.deepEqual({ ...own, ...seated }, own);
    // Beside the other kind this computer writes, one after the other: neither takes the number of
    // the other, nor is said as the hub's.
    const users = [{ user: "lan:ann", name: "Ann" }];
    const unasked = { line: "ops", seat: "dev", users };
    r.cloudNotices.keepOwn(DEVICE, { event: "seat_stopped_asking", at: 1, unasked });
    r.cloudNotices.keepOwn(DEVICE, { event: "join_not_seated", at: 1, seated });
    const kept = r.cloudNotices.all(DEVICE);
    assert.equal(kept.length, 6);
    assert.equal(new Set(kept.map((one) => one.seq)).size, 6);
    const [asked, not] = ["seat_stopped_asking", "join_not_seated"].map((e) =>
      kept.find((one) => one.event === e),
    );
    assert.deepEqual([asked?.unasked, not?.seated], [unasked, seated]);
    assert.equal(r.cloudNotices.contiguous(DEVICE), 1);
  });

  // Fails if one of another account's is marked said, or is an error, as is one unknown.
  it("another account's, or unknown: passed over", async (t) => {
    const r = await rig(t);
    const other = "B".repeat(43);
    r.cloudNotices.keep(other, n(1));
    r.cloudNotices.keep(DEVICE, n(1));
    const [theirs] = r.cloudNotices.unshown(other);
    ok(await r.dismiss(theirs?.id ?? "", "nothing"));
    assert.equal(r.cloudNotices.unshown(other).length, 1);
    assert.equal((await r.status()).waiting, 1);
    assert.deepEqual(r.logged(), []);
    // This account's of the same number: that one alone.
    ok(await r.dismiss((await r.page()).notices[0]?.id ?? ""));
    assert.equal(r.cloudNotices.unshown(other).length, 1);
    for (const ids of [undefined, "a", [], [1], Array(DISMISS_MAX + 1).fill("a")]) {
      assert.equal(code(await r.op.request("notice.dismiss", { ids })), "bad_request");
    }
  });

  // Fails if a notice is put away though the run log could not take it: gone with no trace.
  it("the run log cannot take it: not put away", async (t) => {
    const r = await rig(t);
    r.cloudNotices.keep(DEVICE, n(1));
    const db = new DatabaseSync(r.w.sb.paths.store);
    db.exec(`CREATE TRIGGER full BEFORE INSERT ON events WHEN NEW.type = 'notice_dismissed'
             BEGIN SELECT RAISE(ABORT, 'no room'); END`);
    db.close();
    const [one] = (await r.page()).notices;
    assert.equal((await r.dismiss(one?.id ?? ""))["ok"], false);
    assert.deepEqual(await r.actions(), ["passkey.added"]);
    assert.equal((await r.page()).notices[0]?.put_away_at, null);
  });

  // Fails if the terminal and the page at once lose another notice, fail, or make one put away
  // into one that was not.
  it("the terminal says it at the same time: once, and nothing else goes with it", async (t) => {
    const r = await rig(t);
    r.cloudNotices.keep(DEVICE, n(1));
    const [one] = (await r.page()).notices;
    // Read for the terminal, not written yet.
    const hello = helloNotices(r.cloudNotices, DEVICE);
    assert.equal(hello?.fields.cloud_notices.length, 1);
    r.cloudNotices.keep(DEVICE, n(2, "passkey.reset"));
    ok(await r.dismiss(one?.id ?? ""));
    const away = (await r.page({ said: true })).notices[1];
    hello?.written(true);
    assert.deepEqual((await r.page({ said: true })).notices[1], away);
    assert.deepEqual(await r.actions(), ["passkey.reset"]);
    // The other way round: said first, then put away.
    const [two] = (await r.page()).notices;
    helloNotices(r.cloudNotices, DEVICE)?.written(true);
    ok(await r.dismiss(two?.id ?? ""));
    assert.equal((await r.page({ said: true })).notices[0]?.put_away_at, null);
    assert.equal(r.logged().length, 1);
  });

  // Fails if this device's own word that it went over to another hub is not among them, or stays.
  it("that this device went over to another hub: as the others", async (t) => {
    const r = await rig(t);
    r.is.followed = true;
    r.cloudNotices.keep(DEVICE, n(1));
    const listed = (await r.page()).notices;
    assert.deepEqual(listed.map((x) => x.action).sort(), ["hub.followed", "passkey.added"]);
    const own = listed.find((x) => x.action === "hub.followed");
    assert.deepEqual([own?.address, own?.from, own?.reason], [ORIGIN, FOLLOWED.from, "NEW"]);
    ok(await r.dismiss(own?.id ?? ""));
    assert.deepEqual(await r.terminal(), ["passkey.added"]);
    const all = (await r.page({ said: true })).notices;
    assert.equal(typeof all.find((x) => x.id === own?.id)?.put_away_at, "number");
    assert.deepEqual(r.logged(), [{ action: "hub.followed", ...DISMISSED }]);
  });
});

describe("the sign that there are some", () => {
  // Fails if a change is not told: one that comes, one put away, one said in a terminal, or one for
  // another with the count the same; or if it moves with no change.
  it("local.status, and pushed by local.follow", async (t) => {
    const r = await rig(t);
    const c = await r.connect(false);
    t.after(() => c.close());
    const pushed: { waiting: number; rev: number }[] = [];
    await c.stream("local.follow", {}, (e) => {
      const s = (e["status"] as { notices?: { waiting: number; rev: number } }).notices;
      if (s !== undefined) pushed.push(s);
    });
    const told = async (waiting: number) => {
      const from = pushed.length;
      await until(() => pushed.slice(from - 1).some((p) => p.waiting === waiting), 5_000);
    };
    r.cloudNotices.keep(DEVICE, n(1));
    await told(1);
    const { rev } = await r.status();
    assert.equal((await r.status()).rev, rev, "nothing changed");
    // One goes, one comes: as many as before.
    ok(await r.dismiss((await r.page()).notices[0]?.id ?? ""));
    r.cloudNotices.keep(DEVICE, n(2));
    const now = await r.status();
    assert.equal(now.waiting, 1);
    assert.ok(now.rev > rev);
    await r.terminal();
    await told(0);
  });

  // Fails if a session learns of them, or puts one away.
  it("a session: nothing of it", async (t) => {
    const r = await rig(t);
    r.cloudNotices.keep(DEVICE, n(1));
    const dev = await r.w.seat("dev", TAKES);
    const [one] = (await r.page()).notices;
    assert.equal(code(await dev.request("notice.list", {})), "not_allowed");
    assert.equal(code(await dev.request("notice.dismiss", { ids: [one?.id] })), "not_allowed");
    assert.equal("notices" in ok(await dev.request("local.status", {})), false);
    assert.equal((await r.status()).waiting, 1);
  });
});

describe("put away of late, for doctor", () => {
  // Fails if one of the person's own account that was put away on the page is not said, in the
  // terminal's own words; or if one said in a terminal is, one of others', or one of long ago.
  it("the own account's, for 7 days", async (t) => {
    const r = await rig(t);
    const c = await r.connect(false);
    t.after(() => c.close());
    const box = { device_name: "box", method: "device_code" };
    r.cloudNotices.keep(DEVICE, n(1, "passkey.removed"));
    await r.terminal();
    await until(async () => (await r.status()).waiting === 0);
    r.cloudNotices.keep(DEVICE, n(2, "device.added", box));
    r.cloudNotices.keep(DEVICE, n(3, "invite.declined", { line: "ops", account: "lan:bob" }));
    const { notices } = await r.page();
    assert.equal(notices.length, 2);
    ok(await r.dismiss(...notices.map((x) => x.id)));
    const signal = new AbortController().signal;
    const late = (now?: number) => putAwayOfLate(c, signal, "the hub", "en", now);
    const said = await late();
    assert.equal(said.length, 1);
    assert.match(said[0]?.text ?? "", /box/);
    assert.match(said[0]?.advice ?? "", /^if this was not you/);
    const day = 24 * 3600;
    assert.equal((await late(Date.now() / 1000 + 6 * day)).length, 1);
    assert.deepEqual(await late(Date.now() / 1000 + 8 * day), []);
  });
});

describe("the store that has them", () => {
  // Fails if a computer approved here turns up as news when the approval is forgotten: the notice
  // came a moment after it, and sweep() has not come by. Or if one of others is over too soon.
  it("over after 90 days, and the approval not before", (t) => {
    let now = 1_800_000_000_000;
    const store = Store.open(new Sandbox(t).paths.store, { fullfsync: false, now: () => now });
    t.after(() => store.close());
    const { cloudNotices: c } = store;
    const [device, key, proposal] = ["L".repeat(43), "K".repeat(43), "P".repeat(22)];
    c.recordApproval(proposal, { device, confirmKey: key });
    now += 2_000;
    const added = { device_name: "laptop", method: "device_code" };
    c.keep(DEVICE, n(1, "device.added", { ...added, device_id: device, proposal_id: proposal }));
    c.keep(DEVICE, n(2));
    const told = () => {
      const given = (helloNotices(c, DEVICE)?.fields.cloud_notices ?? []) as { at: number }[];
      const news = given.filter((x) => (x as { approved_here?: true }).approved_here !== true);
      const listed = c.all(DEVICE).filter((x) => !c.approvedHere(x));
      assert.deepEqual(
        news.map((x) => x.at),
        listed.map((x) => x.at),
      );
      return news.map((x) => x.at - 1_765_000_000);
    };
    const start = now;
    for (const [after, there] of [
      ...[[0, [2]] as const, [NOTICE_RETENTION_MS - 1_000, [2]] as const],
      ...[[NOTICE_RETENTION_MS - 1, [2]] as const, [NOTICE_RETENTION_MS + 60_000, []] as const],
    ]) {
      now = start + after;
      assert.deepEqual(told(), there, `${after} ms after`);
    }
  });

  // Fails if what is said a second time, by whoever comes later, changes when it was said first.
  it("said once: when, and how, stay", (t) => {
    let now = 1_800_000_000_000;
    const store = Store.open(new Sandbox(t).paths.store, { fullfsync: false, now: () => now });
    t.after(() => store.close());
    const { cloudNotices: c } = store;
    c.keep(DEVICE, n(1));
    c.keep(DEVICE, n(2));
    const [two, one] = c.all(DEVICE).map((x) => x.id) as [string, string];
    assert.equal(c.putAway(one), true);
    c.markShown([two]);
    const was = c.all(DEVICE);
    now += 60_000;
    c.markShown([one, two]);
    assert.deepEqual([c.putAway(one), c.putAway(two)], [false, false]);
    assert.deepEqual(c.all(DEVICE), was);
  });

  // Fails if, once upgraded, one that was said is not, or the other way round, or one has no id or
  // another's.
  it("upgraded: said stays said, and each has an id", (t) => {
    const sb = new Sandbox(t);
    // As it was before that step, and before the one that has more put in than its SQL.
    const db = openDatabase(sb.paths.store, {
      migrations: MIGRATIONS.slice(0, START_VALUES_INDEX),
    });
    const add = db.prepare(
      `INSERT INTO cloud_notices (device_id, seq, event, at, received_at, shown_at)
       VALUES (?, ?, 'passkey.added', 1, ?, ?)`,
    );
    const now = Date.now();
    for (const d of [DEVICE, "B".repeat(43)]) {
      for (let i = 1; i <= 4; i++) add.run(d, i, now, i % 2 === 0 ? now : null);
    }
    db.close();
    const store = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => store.close());
    const all = [DEVICE, "B".repeat(43)].flatMap((d) => store.cloudNotices.all(d));
    assert.equal(new Set(all.map((x) => x.id)).size, 8);
    assert.ok(all.every((x) => typeof x.id === "string" && x.put_away_at === null));
    assert.deepEqual(
      all.map((x) => [x.seq, x.shown_at]),
      [4, 3, 2, 1, 4, 3, 2, 1].map((s) => [s, s % 2 === 0 ? now : null]),
    );
  });

  // Fails if one that waits for the owner is given without how it is now, or another is with it.
  it("an invitation accepted: how its opening is now, when it waited for the owner", () => {
    const given = (opens: string) =>
      givenNotice(
        n(1, "invite.accepted", {
          ...{ line: "ops", account: "lan:bob", opens, match: ["api"], devices: [], until: 9 },
        }),
        (invite) => (invite.line === "ops" ? "opened" : null),
      );
    assert.equal(given("waiting").opens, "waiting");
    assert.equal(given("waiting").opening, "opened");
    assert.equal(given("now").opens, "now");
    assert.ok(!("opening" in given("now")));
  });
});
