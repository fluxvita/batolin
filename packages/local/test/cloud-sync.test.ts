import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext, test } from "node:test";
import { ConnectionLost } from "../src/cloud/connection.ts";
import {
  CloudSync,
  MAX_PULLING,
  MAX_PULLS_FOR_CHANGES,
  MAX_RESTARTS,
  READY_HOOK_TIMEOUT_MS,
  RETRY_FIRST_MS,
  type SyncPort,
} from "../src/cloud/sync.ts";
import { openingNow } from "../src/cloud/waiting-invites.ts";
import { Store } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";

// The cache of the cloud's lines (5.0, 5.5, 5.10): hello's lines, lines.changed, sync.changed,
// paged sync.pull, snapshot_changed, not_joined, rules that cannot be read, ensureVersion.

function open(t: TestContext): Store {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blsync-")));
  t.after(() => removeTree(dir));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  return store;
}

/** A name as the cloud gives it. */
const nm = (name: string) => ({ kind: "seat" as const, name, device: "dev-1", holder: 1 });

const RULES = { version: 1, seats: [{ match: [{ prefix: "w-" }], publish: { deny: ["t.x.>"] } }] };

/** The cloud's side of sync.pull: a snapshot per line, as answer() gives, pages of `pageSize`. */
class FakeCloud implements SyncPort {
  pulls: Record<string, unknown>[] = [];
  /** By line: version, rules, names, subscriptions. */
  lines = new Map<
    string,
    {
      version: number;
      rules: unknown;
      names: unknown[];
      subscriptions: unknown[];
      rulesVersion?: unknown;
      /** 5.10 view, owner, collaborators: sent on the first page when given. */
      view?: unknown;
      owner?: unknown;
      collaborators?: unknown;
    }
  >();
  pageSize = 100;
  /** Errors to answer the next pulls with, in order. */
  errors: string[] = [];
  /** Called on each pull before answering (to change things meanwhile). */
  during: (n: number) => void = () => {};

  async request(op: string, params: Record<string, unknown> = {}) {
    assert.equal(op, "sync.pull");
    this.pulls.push(params);
    // A sync looping on pulls fails the test instead of hanging it.
    if (this.pulls.length > 200) throw new Error("looping");
    this.during(this.pulls.length);
    const error = this.errors.shift();
    if (error !== undefined) return { id: "x", ok: false, error: { code: error, message: error } };
    const [line] = params["lines"] as [string];
    const l = this.lines.get(line);
    if (l === undefined) return { id: "x", ok: false, error: { code: "not_joined", message: "" } };
    const items = [
      ...l.names.map((n) => ({ names: n })),
      ...l.subscriptions.map((s) => ({ subscriptions: s })),
    ];
    const start = typeof params["next"] === "string" ? Number(params["next"]) : 0;
    const slice = items.slice(start, start + this.pageSize);
    const part: Record<string, unknown> = {
      line,
      version: l.version,
      ...(start === 0
        ? {
            retention_days: 14,
            rules: l.rules,
            ...(l.rulesVersion === undefined ? {} : { rules_version: l.rulesVersion }),
            ...(l.view === undefined ? {} : { view: l.view }),
            ...(l.owner === undefined ? {} : { owner: l.owner }),
            ...(l.collaborators === undefined ? {} : { collaborators: l.collaborators }),
          }
        : {}),
      names: slice.flatMap((i) => ("names" in i ? [i.names] : [])),
      subscriptions: slice.flatMap((i) => ("subscriptions" in i ? [i.subscriptions] : [])),
    };
    const more = start + this.pageSize < items.length;
    return {
      id: "x",
      ok: true,
      result: { snapshots: [part], ...(more ? { next: String(start + this.pageSize) } : {}) },
    };
  }
}

/** Timers that fire only when advanced (retries of refused lines). */
function manualTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      setTimeout(fn: () => void, ms: number) {
        const id = next++;
        due.set(id, { at: now + ms, fn });
        return id;
      },
      clearTimeout(h: unknown) {
        due.delete(h as number);
      },
    },
    advance(ms: number) {
      now += ms;
      for (const [id, d] of [...due.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (d.at > now) continue;
        due.delete(id);
        d.fn();
      }
    },
    pending: () => due.size,
  };
}

function rig(t: TestContext) {
  const store = open(t);
  const logs: string[] = [];
  const clock = manualTimers();
  const sync = new CloudSync({
    lines: store.cloudLines,
    log: (l) => logs.push(l),
    timers: clock.timers,
  });
  const cloud = new FakeCloud();
  return { store, sync, cloud, logs, cache: store.cloudLines, clock };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

describe("hello", () => {
  // Fails if hello's lines are not the ones taken part in, or each is not pulled whole and
  // cached with its rules, names and subscriptions; or default is taken.
  it("its lines taken part in, each pulled and cached; default ignored", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", {
      version: 3,
      rules: RULES,
      names: [nm("a")],
      subscriptions: [],
    });
    r.cloud.lines.set("dev", { version: 1, rules: { version: 1 }, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops", "dev", "default", "Bad Name"] });
    assert.deepEqual(r.cache.joined(), ["dev", "ops"]);
    const ops = r.cache.get("ops");
    assert.equal(ops?.version, 3);
    assert.equal(ops?.retentionDays, 14);
    assert.deepEqual(JSON.parse(ops?.goodRulesText ?? "null"), RULES);
    assert.deepEqual(ops?.names, [nm("a")]);
    assert.equal(ops?.rulesProblem, null);
    assert.equal(
      r.logs.filter((l) => /names line default, which is only ever local/.test(l)).length,
      1,
    );
    assert.equal(r.logs.filter((l) => /Bad Name, not a line name/.test(l)).length, 1);
    assert.ok(
      !r.cloud.pulls.some((p) => (p["lines"] as string[]).includes("default")),
      "never pulled",
    );
    // A later hello without ops forgets it.
    await r.sync.connected(r.cloud, { lines: ["dev"] });
    assert.deepEqual(r.cache.joined(), ["dev"]);
  });

  // Fails if pages are not put together in order (rules from the first only), or the snapshot
  // is written before the last page.
  it("paged: the parts put together in order", async (t) => {
    const r = rig(t);
    const names = Array.from({ length: 7 }, (_, i) => nm(`n${i}`));
    const subscriptions = [{ seat: "a", subject: "t.x", fallback: false, static: false }];
    r.cloud.lines.set("ops", { version: 2, rules: RULES, names, subscriptions });
    r.cloud.pageSize = 3;
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.cloud.pulls.length, 3);
    assert.deepEqual(r.cloud.pulls[1], { lines: ["ops"], next: "3" });
    const ops = r.cache.get("ops");
    assert.deepEqual(ops?.names, names);
    assert.deepEqual(ops?.subscriptions, subscriptions);
  });

  // Fails if snapshot_changed does not start the pull again from the first page, or not_joined
  // does not forget the line.
  it("snapshot_changed: again from the first page; not_joined: forgotten", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 2, rules: RULES, names: [], subscriptions: [] });
    r.cloud.errors = ["snapshot_changed"];
    await r.sync.connected(r.cloud, { lines: ["ops", "zz-gone"] });
    assert.deepEqual(r.cloud.pulls[1], { lines: ["ops"] }, "from the first page");
    assert.equal(r.cache.get("ops")?.version, 2);
    assert.deepEqual(r.cache.joined(), ["ops"], "gone: not_joined, forgotten");
  });

  // Fails if a snapshot is not numbered by when its pull began (an answer given after that is
  // not in it, so what is kept for the answer must stand), or a pull begun later does not count.
  it("a snapshot counts from when its pull began, not when it lands", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    let mark = -1;
    r.cloud.during = (n) => {
      // The cloud answers a change while this pull is on its way.
      if (n === 1) mark = r.cache.lastPullBegun();
    };
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.cache.get("ops")?.version, 1);
    assert.equal(r.cache.pulledSince("ops", mark), false, "begun before the answer");
    r.cloud.during = () => {};
    await r.sync.pull("ops");
    assert.equal(r.cache.pulledSince("ops", mark), true, "begun after it");
  });

  // Fails if pages of two versions are put together into one snapshot, or another line's part
  // in a page is taken as this line's.
  it("parts of two versions: not cached; another line's part: left out", async (t) => {
    const r = rig(t);
    const names = Array.from({ length: 4 }, (_, i) => nm(`n${i}`));
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names, subscriptions: [] });
    r.cloud.pageSize = 2;
    r.cloud.during = (n) => {
      if (n === 2) r.cloud.lines.set("ops", { version: 2, rules: RULES, names, subscriptions: [] });
    };
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.cache.get("ops")?.version, null, "two versions: not cached");
    assert.match(r.logs.join("\n"), /two versions/);

    const mixed = rig(t);
    mixed.cloud.lines.set("ops", {
      version: 1,
      rules: RULES,
      names: [nm("a")],
      subscriptions: [],
    });
    const plain = mixed.cloud.request.bind(mixed.cloud);
    mixed.cloud.request = async (op, params) => {
      const reply = await plain(op, params);
      const result = reply["result"] as Record<string, unknown[]> | undefined;
      result?.["snapshots"]?.push({
        line: "other",
        version: 9,
        names: [nm("x")],
        subscriptions: [],
      });
      return reply;
    };
    await mixed.sync.connected(mixed.cloud, { lines: ["ops"] });
    assert.deepEqual(mixed.cache.get("ops")?.names, [nm("a")]);
  });

  // Fails if rules that cannot be read replace the last good ones, or the reason is not kept.
  it("rules that cannot be read: the last good ones stay", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    r.cloud.lines.set("ops", { version: 2, rules: { version: 99 }, names: [], subscriptions: [] });
    await r.sync.pull("ops");
    const ops = r.cache.get("ops");
    assert.equal(ops?.version, 2);
    assert.deepEqual(JSON.parse(ops?.rulesText ?? "null"), { version: 99 });
    assert.deepEqual(JSON.parse(ops?.goodRulesText ?? "null"), RULES);
    assert.equal(ops?.goodVersion, 1);
    assert.match(ops?.rulesProblem ?? "", /version/);
    assert.match(r.logs.join("\n"), /cannot be read/);
  });
});

describe("events", () => {
  // Fails if sync.changed pulls for the version cached, or does not pull for another.
  it("sync.changed: pulled only for another version", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.sync.event({ event: "sync.changed", line: "ops", version: 1 }), true);
    await settle();
    assert.equal(r.cloud.pulls.length, 1, "the same version: not pulled");
    r.cloud.lines.set("ops", { version: 2, rules: RULES, names: [], subscriptions: [] });
    r.sync.event({ event: "sync.changed", line: "ops", version: 2 });
    await settle();
    assert.equal(r.cloud.pulls.length, 2);
    assert.equal(r.cache.get("ops")?.version, 2);
    r.sync.event({ event: "sync.changed", line: "other", version: 9 });
    await settle();
    assert.equal(r.cloud.pulls.length, 2, "a line not taken part in: nothing");
  });

  // Fails if a sync.changed seen during a pull, naming another version than the snapshot's,
  // does not pull once more; or one that never matches pulls without end.
  it("a change during a pull: pulled again; bounded", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    r.cloud.during = (n) => {
      if (n === 1) {
        r.sync.event({ event: "sync.changed", line: "ops", version: 2 });
        r.cloud.lines.set("ops", { version: 2, rules: RULES, names: [], subscriptions: [] });
      }
    };
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    await settle();
    assert.equal(r.cache.get("ops")?.version, 2);
    const before = r.cloud.pulls.length;
    r.cloud.during = () => r.sync.event({ event: "sync.changed", line: "ops", version: 77 });
    await r.sync.pull("ops");
    await settle();
    assert.ok(
      r.cloud.pulls.length - before <= MAX_PULLS_FOR_CHANGES + 1,
      `${r.cloud.pulls.length}`,
    );
    assert.match(r.logs.join("\n"), /keeps changing/);
  });

  // Fails if lines newly joined (by hello or lines.changed) are not told, once each, before
  // they are pulled; or a line already joined is told again.
  it("lines newly joined: told before they are pulled", async (t) => {
    const store = open(t);
    const told: string[][] = [];
    const sync = new CloudSync({
      lines: store.cloudLines,
      log: () => {},
      joined: (lines) =>
        told.push([
          ...lines,
          `pulled:${store.cloudLines.get(lines[0] as string)?.version ?? "no"}`,
        ]),
    });
    const cloud = new FakeCloud();
    cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    cloud.lines.set("dev", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await sync.connected(cloud, { lines: ["ops"] });
    sync.event({ event: "lines.changed", lines: ["ops", "dev"] });
    await settle();
    await sync.connected(cloud, { lines: ["ops", "dev"] });
    assert.deepEqual(told, [
      ["ops", "pulled:no"],
      ["dev", "pulled:no"],
    ]);
  });

  // Fails if a line joined while connected does not get afterJoin once pulled; or gets it when
  // the connection went during the pull (the next hello does its steps), or while a hello's
  // pulls and afterPull are still to come (they do it).
  it("afterJoin: once pulled; not when the connection went, nor during a hello's steps", async (t) => {
    const store = open(t);
    let afterJoins = 0;
    let release: (() => void) | null = null;
    const sync = new CloudSync({
      lines: store.cloudLines,
      log: () => {},
      afterJoin: async () => {
        afterJoins++;
      },
      afterPull: () =>
        new Promise<void>((res) => {
          release = res;
        }),
    });
    const cloud = new FakeCloud();
    for (const l of ["ops", "dev", "qa"]) {
      cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    }
    // During a hello's steps (afterPull not done yet): skipped.
    const hello = sync.connected(cloud, { lines: [] });
    await settle();
    sync.event({ event: "lines.changed", lines: ["ops"] });
    await settle();
    assert.equal(afterJoins, 0, "the hello's afterPull does it");
    (release as unknown as () => void)();
    await hello;
    // Connected, the hello's steps done: once the line is pulled.
    sync.event({ event: "lines.changed", lines: ["ops", "dev"] });
    await settle();
    assert.equal(afterJoins, 1);
    // The connection gone while the line is pulled: not called.
    cloud.during = () => sync.disconnected();
    sync.event({ event: "lines.changed", lines: ["ops", "dev", "qa"] });
    await settle();
    assert.equal(afterJoins, 1);
  });

  // Fails if lines.changed does not pull the lines new to the list and forget the others.
  it("lines.changed: new ones pulled, the others forgotten", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    r.cloud.lines.set("dev", { version: 5, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.sync.event({ event: "lines.changed", lines: ["dev"] }), true);
    await settle();
    assert.deepEqual(r.cache.joined(), ["dev"]);
    assert.equal(r.cache.get("dev")?.version, 5);
    assert.equal(r.sync.event({ event: "msg.deliver" }), false, "not the sync's");
  });

  // Fails if ensureVersion pulls when the version is cached, or more than once for a version.
  it("ensureVersion: pulled when it differs, once per version", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    await r.sync.ensureVersion("ops", 1);
    assert.equal(r.cloud.pulls.length, 1);
    // The cloud is at 2 when the message says 3: pulled once for 3, not again.
    r.cloud.lines.set("ops", { version: 2, rules: RULES, names: [], subscriptions: [] });
    await r.sync.ensureVersion("ops", 3);
    await r.sync.ensureVersion("ops", 3);
    assert.equal(r.cloud.pulls.length, 2);
    assert.equal(r.cache.get("ops")?.version, 2);
  });

  // Fails if ensureVersion says the cache is there when the pull failed (the message would be
  // judged by the old rules), or not when it is (cached, or pulled for that version).
  it("ensureVersion: false when the pull fails; true once pulled", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(await r.sync.ensureVersion("ops", 1), true, "cached");
    r.cloud.lines.set("ops", { version: 2, rules: RULES, names: [], subscriptions: [] });
    r.cloud.errors = ["internal"];
    assert.equal(await r.sync.ensureVersion("ops", 2), false, "the pull failed");
    assert.equal(await r.sync.ensureVersion("ops", 2), true, "pulled now");
    assert.equal(await r.sync.ensureVersion("nowhere", 1), false, "not taken part in");
  });

  // Fails if two asks for the same line while one pull is going make two pulls at once instead
  // of one more after.
  it("one pull per line at a time; asked meanwhile, once more after", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    let inFlight = 0;
    let most = 0;
    const plain = r.cloud.request.bind(r.cloud);
    r.cloud.request = async (op, params) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await settle();
      inFlight--;
      return plain(op, params);
    };
    const before = r.cloud.pulls.length;
    // Asked again once the first pull's request is out: one more pull after it, not two.
    const first = r.sync.pull("ops");
    await new Promise((x) => setImmediate(x));
    await Promise.all([first, r.sync.pull("ops"), r.sync.pull("ops")]);
    assert.equal(most, 1);
    assert.equal(r.cloud.pulls.length - before, 2);
  });

  // Fails if a line the cloud refuses to give (an error of its own) stops the other lines, or a
  // connection gone mid-way does not stop the rest (the next hello pulls everything again).
  it("one line refused: the others pulled; the connection gone: the rest left", async (t) => {
    const r = rig(t);
    for (const l of ["a", "b"]) {
      r.cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    }
    r.cloud.errors = ["internal"];
    await r.sync.connected(r.cloud, { lines: ["a", "b"] });
    assert.equal(r.cache.get("a")?.version, null, "a refused");
    assert.equal(r.cache.get("b")?.version, 1, "b still pulled");
    const gone = rig(t);
    for (const l of ["a", "b"]) {
      gone.cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    }
    let calls = 0;
    const plain = gone.cloud.request.bind(gone.cloud);
    gone.cloud.request = async (op, params) => {
      if (++calls === 1) throw new ConnectionLost("the connection went");
      return plain(op, params);
    };
    await gone.sync.connected(gone.cloud, { lines: ["a", "b"] });
    assert.equal(calls, 1, "b not tried on a connection gone");
  });

  // Fails if nothing is said when pulling without a connection, or a pull after disconnected()
  // is made.
  it("disconnected: no pulls", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    r.sync.disconnected();
    await assert.rejects(r.sync.pull("ops"), /not connected/);
  });
});

describe("review: what the cloud gives is checked, nothing loops, nothing is lost", () => {
  // 1. Fails if a sync.changed from before a pull still counts after it (an extra pull, and a
  // false "keeps changing").
  it("only what is said during a pull counts", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    // During the first pull the cloud moves to 2 and says so: the pull gets 2, all is well.
    r.cloud.during = (n) => {
      if (n !== 1) return;
      r.cloud.lines.set("ops", { version: 2, rules: RULES, names: [], subscriptions: [] });
      r.sync.event({ event: "sync.changed", line: "ops", version: 2 });
    };
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.cache.get("ops")?.version, 2);
    const before = r.cloud.pulls.length;
    r.cloud.lines.set("ops", { version: 3, rules: RULES, names: [], subscriptions: [] });
    await r.sync.ensureVersion("ops", 3);
    assert.equal(r.cloud.pulls.length - before, 1);
    assert.doesNotMatch(r.logs.join("\n"), /keeps changing/);
  });

  // M4. Fails if a sync.changed naming an older version than the cache (v3 with v5 cached) is
  // not pulled (versions are compared only for equality).
  it("a version other than the cached one, older too, is pulled", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 5, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    r.sync.event({ event: "sync.changed", line: "ops", version: 3 });
    await settle();
    assert.equal(r.cloud.pulls.length, 2);
  });

  // 2, 5. Fails if what the cloud gives is cached unchecked (retention, version, names,
  // subscriptions), or a bad line stops the others.
  it("a bad snapshot: not cached, the other lines still pulled", async (t) => {
    const bads: [string, Record<string, unknown>][] = [
      ["retention 1.5", { retention_days: 1.5 }],
      ["retention -1", { retention_days: -1 }],
      ["no version", { version: undefined }],
      ["a version that is an object", { version: { v: 1 } }],
      ["names not names", { names: [42, "x", null] }],
      ["an empty name record", { names: [{}] }],
      ["a holder of 0", { names: [{ kind: "seat", name: "a", device: "d", holder: 0 }] }],
      ["a subscription not one", { subscriptions: [{ seat: "a" }] }],
      [
        "a subscription without static",
        { subscriptions: [{ seat: "a", subject: "t.x", fallback: false }] },
      ],
      ["no rules in the first page", { rules: undefined }],
    ];
    for (const [what, over] of bads) {
      const r = rig(t);
      r.cloud.lines.set("bad", { version: 1, rules: RULES, names: [], subscriptions: [] });
      r.cloud.lines.set("good", { version: 1, rules: RULES, names: [], subscriptions: [] });
      const plain = r.cloud.request.bind(r.cloud);
      r.cloud.request = async (op, params) => {
        const reply = await plain(op, params);
        const result = reply["result"] as { snapshots: Record<string, unknown>[] } | undefined;
        const part = result?.snapshots[0];
        if (part?.["line"] === "bad") {
          for (const [k, v] of Object.entries(over)) {
            if (v === undefined) delete part[k];
            else part[k] = v;
          }
        }
        return reply;
      };
      await r.sync.connected(r.cloud, { lines: ["bad", "good"] });
      assert.equal(r.cache.get("bad")?.pulledAt, null, what);
      assert.ok(
        r.logs.some((l) => /bad_reply|sync.pull of bad:/.test(l)),
        `${what}: a bad reply`,
      );
      assert.equal(r.cache.get("good")?.version, 1, `${what}: the others pulled`);
    }
  });

  // 3. Fails if a `lines` that is not a list empties the cache.
  it("lines not a list: the cache left as it is", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    await r.sync.connected(r.cloud, { lines: "ops" });
    r.sync.event({ event: "lines.changed", lines: null });
    assert.deepEqual(r.cache.joined(), ["ops"]);
    assert.match(r.logs.join("\n"), /not a list/);
  });

  // 4. Fails if snapshot_changed without end, or a page named again, loops.
  it("snapshot_changed without end, or a page named twice: given up", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    r.cloud.errors = Array.from({ length: 50 }, () => "snapshot_changed");
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.cloud.pulls.length, MAX_RESTARTS + 1);
    assert.equal(r.cache.get("ops")?.pulledAt, null);

    const loop = rig(t);
    loop.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    loop.cloud.request = async () => ({
      id: "x",
      ok: true,
      result: { snapshots: [], next: "same" },
    });
    await loop.sync.connected(loop.cloud, { lines: ["ops"] });
    assert.ok(loop.logs.some((l) => /a page named twice/.test(l)));
  });

  // 6. Fails if a pull from before a line was left and joined again forgets it (not_joined
  // answered to the old pull).
  it("left and joined again during a pull: kept, pulled again", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    let answered = false;
    const plain = r.cloud.request.bind(r.cloud);
    r.cloud.request = async (op, params) => {
      if (!answered) {
        answered = true;
        r.sync.event({ event: "lines.changed", lines: [] });
        r.sync.event({ event: "lines.changed", lines: ["ops"] });
        return { id: "x", ok: false, error: { code: "not_joined", message: "" } };
      }
      return plain(op, params);
    };
    await r.sync.pull("ops");
    await settle();
    assert.deepEqual(r.cache.joined(), ["ops"]);
    assert.equal(r.cache.get("ops")?.version, 1);
  });

  // Fails if more than MAX_PULLING lines are pulled at once.
  it(`at most ${MAX_PULLING} lines at once`, async (t) => {
    const r = rig(t);
    const lines = Array.from({ length: 9 }, (_, i) => `l${i}`);
    for (const l of lines)
      r.cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    let inFlight = 0;
    let most = 0;
    const plain = r.cloud.request.bind(r.cloud);
    r.cloud.request = async (op, params) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await settle();
      inFlight--;
      return plain(op, params);
    };
    await r.sync.connected(r.cloud, { lines: [] });
    r.sync.event({ event: "lines.changed", lines });
    for (let i = 0; i < 20; i++) await settle();
    assert.equal(r.cache.joined().filter((l) => r.cache.get(l)?.version === 1).length, 9);
    assert.equal(most, MAX_PULLING);
  });

  // Fails if a line refused (limit_reached, internal) waits for the next event or hello rather
  // than being tried again, backing off.
  it("a refused line is tried again, backing off", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    r.cloud.errors = ["limit_reached", "internal"];
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.cache.get("ops")?.pulledAt, null);
    r.clock.advance(RETRY_FIRST_MS);
    await settle();
    assert.equal(r.cache.get("ops")?.pulledAt, null, "refused again");
    r.clock.advance(RETRY_FIRST_MS);
    await settle();
    assert.equal(r.cache.get("ops")?.pulledAt, null, "not before 2 s the second time");
    r.clock.advance(RETRY_FIRST_MS);
    await settle();
    assert.equal(r.cache.get("ops")?.version, 1);
    // A retry pending when the connection goes is cancelled.
    r.cloud.errors = ["internal"];
    r.sync.event({ event: "sync.changed", line: "ops", version: 99 });
    await settle();
    assert.equal(r.clock.pending(), 1);
    r.sync.disconnected();
    assert.equal(r.clock.pending(), 0);
  });

  // Fails if an error of the store (not of the connection) stops the other lines.
  it("a store error on one line: the others still pulled", async (t) => {
    const r = rig(t);
    for (const l of ["a", "b"]) {
      r.cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    }
    const put = r.cache.put.bind(r.cache);
    r.cache.put = (snapshot) => {
      if (snapshot.line === "a") throw new Error("disk full");
      return put(snapshot);
    };
    await r.sync.connected(r.cloud, { lines: ["a", "b"] });
    assert.equal(r.cache.get("b")?.version, 1);
    assert.match(r.logs.join("\n"), /disk full/);
  });

  // M9. Fails if the pulls of an older connection go on after a new hello.
  it("a new hello: the older connection's pulls stop", async (t) => {
    const r = rig(t);
    for (const l of ["a", "b", "c"]) {
      r.cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    }
    const second = new FakeCloud();
    second.lines = r.cloud.lines;
    let first = true;
    const plain = r.cloud.request.bind(r.cloud);
    r.cloud.request = async (op, params) => {
      if (first) {
        first = false;
        void r.sync.connected(second, { lines: ["a", "b", "c"] });
        await settle();
      }
      return plain(op, params);
    };
    await r.sync.connected(r.cloud, { lines: ["a", "b", "c"] });
    assert.equal(r.cloud.pulls.length, 1, "the first connection stopped after its first pull");
  });

  // Fails if the cache of another cloud or device survives a claim, or the same one does not.
  it("claim: another cloud's cache forgotten; clear: all forgotten", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
    r.sync.claim("https://a.example", "dev-1");
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    r.sync.claim("https://a.example", "dev-1");
    assert.deepEqual(r.cache.joined(), ["ops"], "the same: kept");
    r.sync.claim("https://b.example", "dev-1");
    assert.deepEqual(r.cache.joined(), [], "another cloud: forgotten");
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    r.sync.clear();
    assert.deepEqual(r.cache.joined(), []);
  });

  // Fails if what this computer does by itself with its lines passes for the word of a cloud it has
  // not heard yet: who is on the others is not known until that says which it has here (#989), at
  // hello or later. The one that is held back is not either, for leaving.json cannot be read.
  it("another cloud: its lines not known until it says; not by a line left here", async (t) => {
    const r = rig(t);
    const unheard = () => ["a", "b"].map((l) => r.cache.isUnheard(l));
    for (const l of ["a", "b"]) {
      r.cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    }
    r.sync.claim("https://a.example", "dev-1");
    await r.sync.connected(r.cloud, { lines: ["a", "b"] });
    assert.deepEqual(unheard(), [false, false]);
    r.sync.claim("https://b.example", "dev-1");
    assert.deepEqual(unheard(), [true, true]);
    await r.sync.leave("a");
    r.sync.gone("a");
    assert.deepEqual(unheard(), [true, true], "left here: the cloud has said nothing");
    r.sync.event({ event: "lines.changed", lines: "not a list" });
    assert.deepEqual(unheard(), [true, true], "nor has it by what cannot be read");
    r.sync.event({ event: "lines.changed", lines: ["b"] });
    assert.deepEqual(unheard(), [false, false]);
    r.sync.claim("https://c.example", "dev-1");
    assert.deepEqual(unheard(), [false, true], "a was not on the one before");
    await r.sync.connected(r.cloud, { lines: ["b"] });
    assert.deepEqual(unheard(), [false, false]);
    // leaving.json cannot be read: b, which it names, is not taken part in for now, and others may be
    // on it.
    r.sync.claim("https://d.example", "dev-1");
    const held = new CloudSync({
      ...{ lines: r.cache, timers: r.clock.timers, log: () => {} },
      leaving: { lines: () => [], problem: () => "not JSON", send: async () => {} },
    });
    await held.connected(r.cloud, { lines: ["b"] });
    assert.deepEqual([r.cache.joined(), unheard()], [[], [false, true]]);
  });

  // Fails if a LAN hub at another address (handed over, restored) is taken for another cloud; if
  // the cache an earlier batolin kept under the hub's address is forgotten at the update; or if
  // another network at the same address, or this device made anew, finds the cache there.
  it("claim: a LAN hub is known by its network, not its address", async (t) => {
    const r = rig(t);
    for (const l of ["ops", "left"]) {
      r.cloud.lines.set(l, { version: 1, rules: RULES, names: [], subscriptions: [] });
    }
    const [a, b] = ["https://192.0.2.7:7443", "https://192.0.2.8:7443"];
    r.sync.claim(a, "dev-1");
    await r.sync.connected(r.cloud, { lines: ["ops", "left"] });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    r.sync.claim("lan:N", "dev-1", a);
    assert.deepEqual(r.cache.joined(), ["ops"], "kept by an earlier batolin");
    r.sync.claim("lan:N", "dev-1", b);
    assert.deepEqual(r.cache.joined(), ["ops"], "moved");
    // Else the hub's word that it was removed, which may come after the move, is not known for it.
    assert.equal(r.store.lineRemovals.formerVersion("left"), 1, "what a line left before was");
    r.sync.claim("lan:M", "dev-1", b);
    assert.deepEqual(r.cache.joined(), [], "another network at the same address");
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    r.sync.claim("lan:M", "dev-2", b);
    assert.deepEqual(r.cache.joined(), [], "another device");
  });
});

// Fails if the time the rules in effect were adopted moves when only the version does (a name
// registered), or stays when the rules change, or moves for rules that cannot be read.
test("goodAt: when the rules in effect were first pulled", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blsync-")));
  t.after(() => removeTree(dir));
  let clock = 1_000;
  const store = Store.open(join(dir, "local.db"), { now: () => clock });
  t.after(() => store.close());
  const sync = new CloudSync({ lines: store.cloudLines, log: () => {} });
  const cloud = new FakeCloud();
  cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
  await sync.connected(cloud, { lines: ["ops"] });
  assert.equal(store.cloudLines.get("ops")?.goodAt, 1_000);
  clock = 2_000;
  cloud.lines.set("ops", { version: 2, rules: RULES, names: [nm("w-1")], subscriptions: [] });
  await sync.pull("ops");
  assert.equal(store.cloudLines.get("ops")?.goodAt, 1_000, "the same rules: unchanged");
  clock = 3_000;
  cloud.lines.set("ops", { version: 3, rules: { version: 99 }, names: [], subscriptions: [] });
  await sync.pull("ops");
  assert.equal(store.cloudLines.get("ops")?.goodAt, 1_000, "unreadable: unchanged");
  clock = 4_000;
  cloud.lines.set("ops", { version: 4, rules: { version: 1 }, names: [], subscriptions: [] });
  await sync.pull("ops");
  assert.equal(store.cloudLines.get("ops")?.goodAt, 4_000, "new rules: adopted now");
});

// Fails if what comes after the pulls at hello (5.10 step 3) does not run after every line is
// pulled, or runs for an older connection.
test("afterPull: after the pulls at hello", async (t) => {
  const store = open(t);
  const order: string[] = [];
  const cloud = new FakeCloud();
  cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
  const plain = cloud.request.bind(cloud);
  cloud.request = async (op, params) => {
    order.push("pull");
    return plain(op, params);
  };
  const sync = new CloudSync({
    lines: store.cloudLines,
    log: () => {},
    afterPull: async () => {
      order.push("after");
    },
  });
  await sync.connected(cloud, { lines: ["ops"] });
  assert.deepEqual(order, ["pull", "after"]);
});

// Fails if CloudSync as a handler does not pull at hello, or does not stop at a state other
// than connected.
test("as a handler: hello pulls, a state not connected stops", async (t) => {
  const store = open(t);
  const sync = new CloudSync({ lines: store.cloudLines, log: () => {} });
  const cloud = new FakeCloud();
  cloud.lines.set("ops", { version: 1, rules: RULES, names: [], subscriptions: [] });
  await sync.hello({ lines: ["ops"] }, cloud);
  assert.equal(store.cloudLines.get("ops")?.version, 1);
  sync.state("offline");
  await assert.rejects(sync.pull("ops"), /not connected/);
});

describe("ready hooks (5.10 step 5, then 6)", () => {
  function readyRig(t: TestContext, ready: () => Promise<boolean>) {
    const store = open(t);
    const logs: string[] = [];
    const clock = manualTimers();
    const sync = new CloudSync({
      lines: store.cloudLines,
      log: (l) => logs.push(l),
      timers: clock.timers,
      ready: async () => ready(),
    });
    const cloud = new FakeCloud();
    return { sync, cloud, logs, clock };
  }

  // Fails if the hooks are not called after sync.ready is answered, in the order hung, each
  // after the one before is done, with the connection's port; or are called when it is not
  // answered.
  it("in order, one after the other, once sync.ready is answered", async (t) => {
    let answered = false;
    const r = readyRig(t, async () => answered);
    const calls: string[] = [];
    let release!: () => void;
    r.sync.onReady(async (port) => {
      assert.equal(port, r.cloud);
      calls.push("a:start");
      await new Promise<void>((res) => {
        release = res;
      });
      calls.push("a:end");
    });
    r.sync.onReady(async () => {
      calls.push("b");
    });
    await r.sync.connected(r.cloud, { lines: [] });
    assert.deepEqual(calls, [], "sync.ready not answered: none");
    answered = true;
    const going = r.sync.connected(r.cloud, { lines: [] });
    await settle();
    assert.deepEqual(calls, ["a:start"]);
    release();
    await going;
    assert.deepEqual(calls, ["a:start", "a:end", "b"]);
  });

  // Fails if a connection lost while a hook runs does not stop the rest, or the next hello does
  // not call them all again from the first.
  it("a connection lost stops the rest; the next hello calls them all again", async (t) => {
    const r = readyRig(t, async () => true);
    const calls: string[] = [];
    let lose = true;
    r.sync.onReady(async () => {
      calls.push("a");
      if (lose) r.sync.disconnected();
    });
    r.sync.onReady(async () => {
      calls.push("b");
    });
    await r.sync.connected(r.cloud, { lines: [] });
    assert.deepEqual(calls, ["a"]);
    lose = false;
    await r.sync.connected(r.cloud, { lines: [] });
    assert.deepEqual(calls, ["a", "a", "b"]);
  });

  // Fails if a hook that throws stops the others, or one that never returns holds up the next
  // past READY_HOOK_TIMEOUT_MS; or what it throws after being left is not logged (or escapes).
  it("one that throws, or never returns: logged, and the next called", async (t) => {
    const r = readyRig(t, async () => true);
    const calls: string[] = [];
    let fail!: (err: Error) => void;
    r.sync.onReady(async () => {
      throw new Error("boom");
    });
    r.sync.onReady(
      () =>
        new Promise<void>((_res, rej) => {
          calls.push("stuck");
          fail = rej;
        }),
    );
    r.sync.onReady(async () => {
      calls.push("last");
    });
    const going = r.sync.connected(r.cloud, { lines: [] });
    await settle();
    assert.deepEqual(calls, ["stuck"]);
    r.clock.advance(READY_HOOK_TIMEOUT_MS);
    await going;
    assert.deepEqual(calls, ["stuck", "last"]);
    assert.match(r.logs.join("\n"), /a ready hook failed: Error: boom/);
    assert.match(r.logs.join("\n"), /took over \d+ ms; went on/);
    fail(new Error("late"));
    await settle();
    assert.match(r.logs.join("\n"), /a ready hook failed: Error: late/);
    assert.equal(r.clock.pending(), 0, "no timer left");
  });
});

describe("rules_version (5.10)", () => {
  // Fails if the snapshot's rules_version is not cached with the line, or one that is not a
  // string is taken (the pull must be refused, the cache left as it was).
  it("cached; one that is not a string refused", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", {
      version: 1,
      rules: RULES,
      names: [],
      subscriptions: [],
      rulesVersion: "rv-1",
    });
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    await settle();
    assert.equal(r.cache.get("ops")?.rulesVersion, "rv-1");
    r.cloud.lines.set("ops", {
      version: 2,
      rules: RULES,
      names: [],
      subscriptions: [],
      rulesVersion: 7,
    });
    await assert.rejects(r.sync.pull("ops"), /rules_version 7 is not a string/);
    assert.equal(r.cache.get("ops")?.rulesVersion, "rv-1");
    assert.equal(JSON.stringify(r.cache.get("ops")?.version), "1");
  });
});

// Fails if a snapshot with another user's name (device null) or names carrying their user is
// refused (6.2, 5.10), or they are not kept as given; or if version 3 rules are not taken, or
// rules at a version this device does not act on (4) are: they are not supported, the last good
// ones stay.
test("collaborators: names without their device; version 3 taken, 4 not", async (t) => {
  const r = rig(t);
  const mine = { ...nm("a-dev"), user: "corp:alice" };
  const theirs = {
    kind: "seat" as const,
    name: "b-dev",
    device: null,
    holder: 1,
    user: "corp:bob",
  };
  const parties = {
    view: "owner",
    owner: "corp:alice",
    collaborators: [{ user: "corp:bob", name: "Bob", prefix: "b-" }],
  };
  r.cloud.lines.set("ops", {
    version: 1,
    rules: RULES,
    names: [mine, theirs],
    subscriptions: [],
    ...parties,
  });
  await r.sync.connected(r.cloud, { lines: ["ops"], user: "corp:alice" });
  const ops = r.cache.get("ops");
  assert.deepEqual(ops?.names, [mine, theirs]);
  assert.equal(ops?.rulesProblem, null);
  // Version 3 (a collaborator's view here) is acted on; a newer one is not supported, the
  // last good rules stay.
  const view = { version: 3, grants: [], open: [] };
  r.cloud.lines.set("ops", {
    version: 2,
    rules: view,
    names: [mine],
    subscriptions: [],
    ...parties,
  } as never);
  await r.sync.pull("ops");
  const taken = r.cache.get("ops");
  assert.equal(taken?.rulesProblem, null);
  assert.deepEqual(JSON.parse(taken?.goodRulesText ?? "null"), view);
  r.cloud.lines.set("ops", {
    version: 3,
    rules: { version: 5 },
    names: [mine],
    subscriptions: [],
    ...parties,
  } as never);
  await r.sync.pull("ops");
  const after = r.cache.get("ops");
  assert.equal(after?.version, 3);
  assert.match(after?.rulesProblem ?? "", /version 5 is not supported/);
  assert.deepEqual(JSON.parse(after?.goodRulesText ?? "null"), view);
});

// ---- whose the line is (5.10 view, owner, collaborators; 6.1, 6.2) ----

describe("sync: view, owner and collaborators", () => {
  const alice = "corp:alice";
  const bob = "corp:bob";
  const carol = "corp:carol";
  const named = (name: string, user: string, device: string | null) => ({
    kind: "seat" as const,
    name,
    device,
    holder: 1,
    user,
  });
  /** A rig whose cache is claimed and whose hello said `self`. */
  async function claimed(t: TestContext, self: string, snapshot: Record<string, unknown>) {
    const r = rig(t);
    r.cache.claim("https://a.example", "dev-1");
    r.cloud.lines.set("ops", {
      version: 1,
      rules: RULES,
      names: [],
      subscriptions: [],
      ...snapshot,
    } as never);
    await r.sync.connected(r.cloud, { lines: ["ops"], user: self });
    return r;
  }

  // Fails if this device's user from hello is not kept, one from an earlier hello is kept past
  // a hello without one, or a new claim (another cloud or device) keeps it.
  it("hello's user kept; forgotten without one, and on a new claim", async (t) => {
    const r = await claimed(t, alice, {});
    assert.equal(r.cache.selfUser(), alice);
    // A hello without a user (a cloud before them, or none given): the earlier one forgotten.
    await r.sync.connected(r.cloud, { lines: ["ops"] });
    assert.equal(r.cache.selfUser(), null);
    r.cache.setSelfUser(alice);
    r.cache.claim("https://b.example", "dev-1");
    assert.equal(r.cache.selfUser(), null);
  });

  // Fails if the owner's device does not keep the view, the owner and every collaborator (over
  // pages too, a long display name included: it has no limit), or a cloud before collaborators
  // (none of them) is refused or keeps any.
  it("kept on the owner's device; none from a cloud before collaborators", async (t) => {
    const r = await claimed(t, alice, {
      view: "owner",
      owner: alice,
      collaborators: [{ user: bob, name: "Bob", prefix: "b-" }],
      names: [named("a-dev", alice, "dev-1"), named("b-dev", bob, null)],
    });
    const ops = r.cache.get("ops");
    assert.deepEqual(
      [ops?.view, ops?.owner, ops?.collaborators],
      ["owner", alice, [{ user: bob, name: "Bob", prefix: "b-" }]],
    );
    // Over pages: view, owner and collaborators come with the first one only (5.10).
    const paged = rig(t);
    paged.cache.claim("https://a.example", "dev-1");
    paged.cloud.pageSize = 1;
    const parties = {
      view: "owner",
      owner: alice,
      collaborators: [{ user: bob, name: "é".repeat(200), prefix: "b-" }],
    };
    paged.cloud.lines.set("ops", {
      version: 1,
      rules: RULES,
      names: [named("a-1", alice, "dev-1"), named("a-2", alice, "dev-1"), named("b-1", bob, null)],
      subscriptions: [],
      ...parties,
    } as never);
    await paged.sync.connected(paged.cloud, { lines: ["ops"], user: alice });
    assert.ok(paged.cloud.pulls.length >= 3, "pulled over pages");
    const p = paged.cache.get("ops");
    assert.deepEqual(
      [p?.view, p?.owner, p?.collaborators, p?.names.length],
      ["owner", alice, parties.collaborators, 3],
    );
    const old = await claimed(t, alice, { names: [nm("a-dev")] });
    const o = old.cache.get("ops");
    assert.deepEqual([o?.view, o?.owner, o?.collaborators, o?.version], [null, null, [], 1]);
  });

  // Fails if a snapshot contradicting itself is cached: a view that does not match the owner and
  // this device's user, a collaborator's view listing someone else, a name of a user who is no
  // party to the line, names with users and no owner. A user of the rules' open is a party.
  it("contradictions refused, the last good snapshot kept; open's users taken", async (t) => {
    const good = {
      view: "collaborator",
      owner: alice,
      collaborators: [{ user: bob, name: "Bob", prefix: "b-" }],
      names: [named("b-dev", bob, "dev-1")],
    };
    const bad: Record<string, Record<string, unknown>> = {
      "view owner, not the owner": { ...good, view: "owner" },
      "another collaborator listed": {
        ...good,
        collaborators: [...good.collaborators, { user: carol, name: "C", prefix: "c-" }],
      },
      "a stray user": { ...good, names: [...good.names, named("c-dev", carol, null)] },
      "users without an owner": { names: good.names },
      "the owner as a collaborator": {
        ...good,
        collaborators: [{ user: alice, name: "A", prefix: "a-" }],
      },
    };
    for (const [why, snapshot] of Object.entries(bad)) {
      const r = await claimed(t, bob, good);
      assert.equal(r.cache.get("ops")?.version, 1, why);
      r.cloud.lines.set("ops", {
        version: 2,
        rules: RULES,
        names: [],
        subscriptions: [],
        ...snapshot,
      } as never);
      await assert.rejects(r.sync.pull("ops"), /sync.pull of ops/, why);
      assert.equal(r.cache.get("ops")?.version, 1, `${why}: the last good one kept`);
    }
    // On the owner's device, the owner listed among the collaborators.
    const own = await claimed(t, alice, { ...good, view: "owner", names: [] });
    own.cloud.lines.set("ops", {
      version: 2,
      rules: RULES,
      names: [],
      subscriptions: [],
      view: "owner",
      owner: alice,
      collaborators: [{ user: alice, name: "A", prefix: "a-" }],
    } as never);
    await assert.rejects(own.sync.pull("ops"), /a collaborator that is not/);
    const opened = await claimed(t, bob, {
      ...good,
      rules: { version: 1, open: [{ from: { user: carol, match: [{ prefix: "c-" }] } }] },
      names: [...good.names, named("c-dev", carol, null)],
    });
    assert.equal(opened.cache.get("ops")?.names.length, 2);
  });
});

// What the notice of an accepted invitation says of it (4.14 `opening`) hangs on whether what is
// kept of the line is of now (#1120).
describe("whether what is kept of a line is as the hub has it", () => {
  const [alice, bob] = ["lan:alice", "lan:bob"];
  const theirs = { user: bob, match: [{ prefix: "b-" }] };
  const opened = {
    version: 3,
    open: [
      { from: { match: ["dev"] }, to: theirs, deliver: "turn" },
      { from: theirs, to: { match: ["dev"] }, deliver: "turn" },
    ],
  };
  const ops = (version: number, rules: object, on: boolean) => ({
    ...{ version, rules, names: [], subscriptions: [], view: "owner", owner: alice },
    collaborators: on ? [{ user: bob, name: "Bob", prefix: "b-" }] : [],
  });
  const HELLO = { lines: ["ops"], user: alice };

  // Fails if a computer that slept while the seats were opened on another says, once it is back and
  // before it has the line as it is now, that the person is off the line, or that nothing was opened.
  for (const [why, before] of [
    ["asleep since before they accepted", ops(1, { version: 1 }, false)],
    ["asleep since they accepted", ops(1, { version: 1 }, true)],
  ] as const) {
    it(`${why}: not known until the line is pulled again`, async (t) => {
      const r = rig(t);
      const invite = { line: "ops", account: bob, match: ["dev"], until: 1_000 };
      // Past its time, nothing waiting by the hub's own word.
      const now = () => openingNow(invite, [], r.cache.get("ops"), r.sync.isCurrent("ops"), 2_000);
      r.cloud.lines.set("ops", before as never);
      await r.sync.connected(r.cloud, HELLO);
      assert.equal(now(), before.collaborators.length === 0 ? "gone" : "lapsed");
      r.sync.disconnected();
      r.cloud.lines.set("ops", ops(2, opened, true) as never);
      assert.equal(now(), null, "away");
      const during: unknown[] = [];
      r.cloud.during = () => during.push(now());
      await r.sync.connected(r.cloud, HELLO);
      assert.deepEqual(during, [null], "back, the line on its way");
      assert.equal(now(), "opened");
    });
  }

  // Fails if a line the hub does not have this device on looks as if it were still to come; or one is
  // said to be off before the hub has said which there are (#1219).
  it("off a line: by the hub's word on this connection only", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", ops(1, { version: 1 }, true) as never);
    const off = () => [r.sync.isOff("ops"), r.sync.isOff("other")];
    assert.deepEqual(off(), [false, false], "not connected yet");
    await r.sync.connected(r.cloud, HELLO);
    assert.deepEqual(off(), [false, true]);
    r.sync.event({ event: "lines.changed", lines: [] });
    assert.deepEqual(off(), [true, true]);
    r.sync.disconnected();
    assert.deepEqual(off(), [false, false], "away");
  });

  // Fails if a line is taken for current while a change the hub told of is not pulled, or its pull
  // failed; or is not again, once pulled, with the version it had.
  it("not while a change told of is still to come, or could not be had", async (t) => {
    const r = rig(t);
    r.cloud.lines.set("ops", ops(1, { version: 1 }, true) as never);
    assert.equal(r.sync.isCurrent("ops"), false);
    await r.sync.connected(r.cloud, HELLO);
    assert.equal(r.sync.isCurrent("ops"), true);
    r.sync.event({ event: "sync.changed", line: "ops", version: 1 });
    assert.equal(r.sync.isCurrent("ops"), true, "the version there is");
    r.cloud.errors = ["internal"];
    r.sync.event({ event: "sync.changed", line: "ops", version: 2 });
    assert.equal(r.sync.isCurrent("ops"), false);
    await settle();
    assert.equal(r.sync.isCurrent("ops"), false, "refused");
    r.cloud.lines.set("ops", ops(2, opened, true) as never);
    r.clock.advance(600_000);
    await settle();
    assert.equal(r.sync.isCurrent("ops"), true, "tried again");
    r.sync.disconnected();
    assert.equal(r.sync.isCurrent("ops"), false);
    await r.sync.connected(r.cloud, HELLO);
    assert.equal(r.sync.isCurrent("ops"), true, "nothing changed meanwhile");
  });
});
