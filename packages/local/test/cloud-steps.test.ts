import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import {
  type CloudHandler,
  dispatchEvent,
  type Link,
  type LinkParams,
} from "../src/cloud/cloud-link.ts";
import { deviceKey } from "../src/device-key.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, Sandbox, until, writeFileSync } from "./helpers.ts";

// The local process as localParts makes it, on a cloud that answers in memory: what happens
// after a hello (5.10 "重连之后的顺序" steps 2 to 4), and when a line is joined while connected
// (5.0 "第一次参加一条 line": at once).

const ORIGIN = "https://batolin.example.com";

/** A cloud with lines, answering sync.pull, name.register and sub.add / sub.remove. */
function fakeCloud(device: () => string) {
  const ops: string[] = [];
  let refuseReady = false;
  const names = new Map<string, { name: string; device: string; holder: number }[]>();
  const subs = new Map<string, { seat: string; subject: string; fallback: boolean }[]>();
  const lineOf = (line: string) => {
    if (!names.has(line)) names.set(line, []);
    if (!subs.has(line)) subs.set(line, []);
  };
  const request = async (op: string, p: Record<string, unknown> = {}) => {
    const line = (p["line"] ?? (p["lines"] as string[] | undefined)?.[0]) as string;
    ops.push(`${op} ${line}${p["subject"] === undefined ? "" : ` ${p["subject"]}`}`);
    lineOf(line);
    if (op === "sync.pull") {
      return {
        id: "1",
        ok: true,
        result: {
          snapshots: [
            {
              line,
              version: ops.length,
              retention_days: 14,
              rules: { version: 1 },
              names: names.get(line)?.map((n) => ({ kind: "seat", ...n })),
              subscriptions: subs.get(line)?.map((s) => ({ ...s, static: false })),
            },
          ],
        },
      };
    }
    if (op === "name.register") {
      names.get(line)?.push({ name: p["name"] as string, device: device(), holder: 1 });
      return { id: "1", ok: true, result: { holder: 1 } };
    }
    if (op === "sync.ready" && refuseReady) {
      return { id: "1", ok: false, error: { code: "internal", message: "no" } };
    }
    if (op === "sub.add") {
      subs.get(line)?.push({
        seat: p["seat"] as string,
        subject: p["subject"] as string,
        fallback: p["fallback"] === true,
      });
      return { id: "1", ok: true, result: { static: false } };
    }
    return { id: "1", ok: true, result: {} };
  };
  return {
    ops,
    names,
    subs,
    request,
    refuseReady: (v: boolean) => {
      refuseReady = v;
    },
  };
}

async function serve(
  t: TestContext,
  o: { declared?: string[]; setup?: (s: Store, device: string) => void; keptMs?: number },
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({
      version: 1,
      seats: (o.declared ?? []).map((name) => ({
        line: "ops",
        name,
        kind: "claude-code",
        run: "manual",
        start: { argv: ["claude"], cwd: "/srv" },
      })),
    }),
    { mode: 0o600 },
  );
  const key = deviceKey(sb.home);
  writeCloudFile(sb.home, { origin: ORIGIN, device_id: key.thumbprint, device_name: "box" });
  const cloud = fakeCloud(() => key.thumbprint);
  let handlers: readonly CloudHandler[] | null = null;
  let params: LinkParams | null = null;
  const reconnects: number[] = [];
  const makeLink = (p: LinkParams): Link => {
    handlers = p.handlers ?? [];
    params = p;
    return {
      state: "connected",
      start() {},
      stop() {},
      wake() {},
      connectNow() {},
      reconnectLater(_why: string, afterMs: number) {
        reconnects.push(afterMs);
      },
      request: cloud.request,
      skew: () => null,
    } as unknown as Link;
  };
  let parts: ReturnType<typeof localParts> | null = null;
  const local = inProcessWithStore(t, sb, (store) => {
    o.setup?.(store, key.thumbprint);
    parts = localParts(sb.paths, store, () => {}, undefined, makeLink);
    return {
      ...parts,
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
      ...(o.keptMs === undefined ? {} : { undeclaredKeptMs: o.keptMs }),
    };
  });
  await local.start(identity(sb.home));
  await until(() => handlers !== null, 10_000);
  const all = () => handlers as readonly CloudHandler[];
  const hello = async (lines: string[]) => {
    await Promise.all(all().map((h) => h.hello?.({ v: 1, lines, notices: [] }, cloud)));
  };
  const store = local.store as Store;
  return {
    home: sb.home,
    cloud,
    store,
    hello,
    event: (f: Record<string, unknown>) => dispatchEvent(all(), f as never, () => {}),
    subs: (parts as unknown as ReturnType<typeof localParts>).cloudSubs,
    device: key.thumbprint,
    reconnects: () => reconnects,
    /** The relay queue position the connection's hello carries. */
    queue: () => (params as unknown as LinkParams).queue?.() ?? null,
  };
}

describe("after hello", () => {
  // Fails if the steps do not come in 5.10's order: the pulls, then the declared seats (step
  // 3), then the subscription changes queued (step 4), then sync.ready (step 5).
  it("pulls, names (step 3), queued subscriptions (step 4), sync.ready (step 5)", async (t) => {
    const s = await serve(t, { declared: ["w-1"] });
    s.store.cloudLines.setJoined(["ops"]);
    s.store.cloudLines.enqueue("ops", {
      action: "add",
      seat: "w-1",
      subject: "t.a.>",
      fallback: false,
    });
    await s.hello(["ops"]);
    await until(() => s.cloud.ops.some((o) => o.startsWith("sync.ready")), 10_000);
    assert.deepEqual(
      s.cloud.ops.filter((o) => !o.startsWith("notice") && !o.startsWith("status.report")),
      ["sync.pull ops", "name.register ops", "sub.add ops t.a.>", "sync.ready undefined"],
    );
  });

  // Fails if subscriptions left here on a line already taken part in (a crash between joining
  // and adopting, an older version) are not adopted and sent at the next hello.
  it("subscriptions left here on a joined line: adopted and sent", async (t) => {
    const s = await serve(t, {
      setup: (store, device) => {
        // This cloud's and device's cache already (else connecting forgets it all).
        store.cloudLines.claim(ORIGIN, device);
        store.cloudLines.setJoined(["ops"]);
        store.messaging.putSubscription("ops", "dev", "t.left.>", false);
      },
    });
    await s.hello(["ops"]);
    await until(() => s.cloud.ops.includes("sub.add ops t.left.>"), 10_000);
    assert.deepEqual(s.store.messaging.subscriptions("ops"), []);
    await until(() => s.store.cloudLines.queued().length === 0, 10_000);
  });
});

describe("a message that waited for a hub restored from an older backup (5.11)", () => {
  /** This device on ops, one message of it waiting; what is sent to the hub, by id. */
  const waiting = async (t: TestContext) => {
    const id = `01JF${"1".padStart(22, "0")}`;
    const s = await serve(t, {
      setup: (store, device) => {
        store.cloudLines.claim(ORIGIN, device);
        store.cloudLines.setJoined(["ops"]);
        const ts = new Date().toISOString();
        store.accept(
          {
            id,
            line: "ops",
            ts,
            subject: "seat.ops",
            from: { kind: "seat", name: "dev", instance: "1.1" },
            origin: "session",
            deliver: "turn",
            reply_to: null,
            refs: [],
            body: "waited",
            sig: null,
          },
          [],
          [],
          () => store.cloudLines.outboxAdd(id, "ops", ts),
        );
      },
    });
    const ready = async (lines: string[], times: number) => {
      await s.hello(lines);
      const done = () => s.cloud.ops.filter((o) => o.startsWith("sync.ready")).length === times;
      await until(done, 10_000);
    };
    const sends = () => s.cloud.ops.filter((o) => o.startsWith("msg.send")).length;
    return { s, ready, sends, left: () => s.store.cloudLines.outbox().length };
  };

  // Fails if it is not sent where the line is still taken part in: the next one proves nothing then.
  it("the line there: sent, after sync.ready", async (t) => {
    const w = await waiting(t);
    await w.ready(["ops"], 1);
    await until(() => w.sends() === 1, 10_000);
    const ops = w.s.cloud.ops;
    const at = (op: string) => ops.findIndex((o) => o.startsWith(op));
    assert.ok(at("sync.ready") < at("msg.send"), ops.join());
  });

  // Fails if it is sent to a hub that does not have this device on the line, or is kept and gets
  // into a line of that name shared later.
  it("the line not there: let go before anything is sent; not in one of that name later", async (t) => {
    const w = await waiting(t);
    await w.ready([], 1);
    assert.equal(w.left(), 0);
    await w.ready(["ops"], 2);
    await w.s.hello(["ops"]);
    assert.equal(w.sends(), 0, w.s.cloud.ops.join());
  });
});

describe("a line joined while connected", () => {
  // Fails if a line joined by lines.changed while connected does not have its subscriptions
  // here sent at once (only at the next hello), or later changes on it are queued behind them
  // instead of made at once (5.0: while connected, at once).
  it("its subscriptions here sent at once; later changes made at once", async (t) => {
    const s = await serve(t, {});
    s.store.messaging.putSubscription("ops", "dev", "t.local.>", false);
    await s.hello([]);
    s.event({ event: "lines.changed", lines: ["ops"] });
    await until(() => s.cloud.ops.includes("sub.add ops t.local.>"), 10_000);
    await until(() => s.store.cloudLines.queued().length === 0, 10_000);
    assert.deepEqual(s.store.messaging.subscriptions("ops"), [], "none kept here");
    const made = await s.subs.change("ops", {
      action: "add",
      seat: "dev",
      subject: "t.next.>",
      fallback: false,
    });
    assert.equal(made, "done");
  });

  // Fails if the declared seats of a line joined while connected are not registered before its
  // subscriptions are sent: a sub.add for a seat the cloud does not have yet is refused
  // (not_owner), and the change lost.
  it("its declared seats registered before its subscriptions are sent", async (t) => {
    const s = await serve(t, { declared: ["w-1"] });
    s.store.messaging.putSubscription("ops", "w-1", "t.w.>", false);
    // Its seat is here before the line is: asked for on this computer, as a person does (5.0).
    s.store.cloudLines.asked.ask(s.store.cloudLines.link() as string, ["ops"]);
    await s.hello([]);
    s.event({ event: "lines.changed", lines: ["ops"] });
    await until(() => s.cloud.ops.includes("sub.add ops t.w.>"), 10_000);
    assert.deepEqual(
      s.cloud.ops.filter((o) => / ops/.test(o)),
      ["sync.pull ops", "name.register ops", "sub.add ops t.w.>"],
    );
  });
});

describe("a declared seat unregistered", () => {
  // Fails if a declared seat removed from config.json by hand loses its name on the cloud before its
  // time is over (4.8), or keeps it after; or if its queued subscription changes are kept, to be
  // sent for a name no longer this device's.
  it("its queued subscription changes go", async (t) => {
    const s = await serve(t, { declared: ["w-1"], keptMs: 1000 });
    // Its seat is here before the line is: asked for on this computer, as a person does (5.0).
    s.store.cloudLines.asked.ask(s.store.cloudLines.link() as string, ["ops"]);
    await s.hello(["ops"]);
    await until(() => s.store.cloudLines.declared().length === 1, 10_000);
    s.store.cloudLines.enqueue("ops", {
      action: "add",
      seat: "w-1",
      subject: "t.w.>",
      fallback: false,
    });
    writeFileSync(join(s.home, "config.json"), JSON.stringify({ version: 1, seats: [] }), {
      mode: 0o600,
    });
    const at = Date.now();
    await until(() => s.cloud.ops.includes("name.unregister ops"), 10_000);
    assert.ok(Date.now() - at >= 900, "not before its time");
    await until(() => s.store.cloudLines.queued().length === 0, 10_000);
  });
});

describe("the relay queue position", () => {
  // Fails if hello does not carry where the relay's queue was made durable to (5.10 hello
  // queue), for this device.
  it("hello carries the cursor made durable", async (t) => {
    const s = await serve(t, {});
    assert.equal(s.queue(), null, "none yet: from the start");
    s.store.transaction(() => s.store.cloudLines.setCursor(s.device, "q7", 12));
    assert.deepEqual(s.queue(), { id: "q7", seq: 12 });
  });
});

describe("sync.ready refused", () => {
  // Fails if a sync.ready the cloud refuses goes unheard (the ready hooks then never run on
  // this connection): it is taken as the connection failing, made again later, later each
  // time in a row (a cloud that never takes it is not looped on), and afresh once it is taken.
  it("taken as the connection failing: made again later, later each time", async (t) => {
    const s = await serve(t, {});
    s.cloud.refuseReady(true);
    await s.hello([]);
    await s.hello([]);
    await until(() => s.reconnects().length === 2, 10_000);
    assert.deepEqual(s.reconnects(), [5_000, 10_000]);
    s.cloud.refuseReady(false);
    await s.hello([]);
    s.cloud.refuseReady(true);
    await s.hello([]);
    await until(() => s.reconnects().length === 3, 10_000);
    assert.equal(s.reconnects()[2], 5_000, "afresh after one taken");
  });
});
