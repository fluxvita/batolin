import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { Client } from "../../src/client.ts";
import { connect, testDeclaration } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Device, devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { hubUp, joined, localsUp, teamShared } from "./steps.ts";

// What a session's figures are (4.7: its account's quota level, its context use), as its seat shows
// them: on this computer, to those that follow the line's status (batolin ui), and on another, over
// the hub. The sessions are played by the host's adapter; the local processes and the hub are
// processes of their own.

/** Made-up processes, past what a computer gives (2^22): none is a real one. */
const PID = 5_000_000;
const HOST = "claude-code";
type Level = "ok" | "near" | "at" | "unknown";

interface Instance {
  seat: string;
  instance: string;
}

const known = (used_percent: number) => ({
  state: "known",
  windows: [{ group: null, name: "five_hour", used_percent, resets_at: null }],
  source: "test",
});

/** Sessions of `d`, seats of team: each named, with the account it runs in. */
async function sessions(t: TestContext, d: Device, seats: Readonly<Record<string, string>>) {
  const env = (account: string) => ({ CLAUDE_CONFIG_DIR: join(d.userHome, account) });
  const listed = [...new Set(Object.values(seats))].map(env);
  const all = Object.entries(seats).map(([seat, account], i) => ({
    ...{ session_id: `s-${seat}`, pid: PID + i, name: `team:${seat}`, status: "idle" },
    state: null,
    host_env: env(account),
  }));
  let adapter: Client | null = null;
  const instances = new Map<string, string>();
  const list = () => adapter?.request("adapter.sessions", { listed, sessions: all });
  t.after(() => adapter?.close());
  /** The adapter connected, to a local process started since too, with its sessions listed. */
  const attach = async () => {
    adapter?.close();
    adapter = await connect(d.home, {
      client: { kind: "adapter", version: "0.0.0-test" },
      adapter: testDeclaration(HOST, { account_env: ["CLAUDE_CONFIG_DIR"] }),
    });
    await adapter.stream("adapter.attach", {}, (e) => {
      const is = e.event === "instances" ? (e["instances"] as Instance[]) : [];
      for (const i of e.event === "assigned" ? [e as unknown as Instance] : is) {
        instances.set(i.seat, i.instance);
      }
    });
    await list();
  };
  await attach();
  for (const { session_id, pid, host_env } of all) {
    const seat = session_id.slice(2);
    const claimed = (await (adapter as Client | null)?.request("adapter.claim", {
      ...{ line: "team", seat, session_id, pid, host_env },
      capabilities: { push: ["now"], confirms: false },
    })) as Partial<Instance>;
    if (typeof claimed.instance === "string") instances.set(seat, claimed.instance);
  }
  return {
    attach,
    quota: (account: string, quota: Record<string, unknown>) =>
      (adapter as Client | null)?.request("adapter.quota", { host_env: env(account), quota }),
    /** The host's word on the session of `seat`, by the adapter: in a turn, or idle. */
    turn: (seat: string, host_status: "busy" | "idle") =>
      (adapter as Client | null)?.request("seat.report", {
        ...{ line: "team", seat, instance: instances.get(seat), seq: Date.now() },
        observed: { host_status, host_state: null },
      }),
    /** What the status line of the session of `seat` says, by its own connection. */
    statusLine: async (seat: string, used_percentage: number, context?: number) => {
      const c = await connect(d.home, {
        client: { kind: "hook", version: "0" },
        sessionHint: { host: HOST, session_id: `s-${seat}` },
      });
      const observed = {
        rate_limits: { five_hour: { used_percentage, resets_at: null } },
        ...(context === undefined
          ? {}
          : { context_window: { used_percentage: context, context_window_size: 200_000 } }),
      };
      await c.request("seat.report", { seq: Date.now(), observed });
      c.close();
    },
  };
}

describe("an account's quota that changes, every part a process of its own", {
  skip: NOT_AMONG_FEW,
}, () => {
  // Fails if a seat whose session has reported nothing of its own keeps the level its account had:
  // on box, for one that follows the line there (a page left open), or, laptop's, as box is told of
  // it over the hub; or if, laptop's local process started anew, what one session says of the
  // account is not told of the other session's seat in it.
  it("told of every seat in it, here and on another computer, after a restart too", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    for (const d of [box, laptop]) {
      const scan = ["one", "two"].map((a) => {
        const CLAUDE_CONFIG_DIR = join(d.userHome, a);
        mkdirSync(CLAUDE_CONFIG_DIR, { recursive: true, mode: 0o700 });
        return { CLAUDE_CONFIG_DIR };
      });
      d.configure({ adapters: { [HOST]: { builtin: false, scan } } });
    }
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    const here = await sessions(t, box, { here: "one" });
    const there = await sessions(t, laptop, { a: "one", b: "one", other: "two" });

    /** The levels box gives of laptop's seats. */
    const levels = async () => {
      const r = await box.json<{ seat: string; signals: { quota_level: Level } }[]>([
        "status",
        "team",
      ]);
      const of = (seat: string) => r.find((s) => s.seat === seat)?.signals.quota_level;
      return [of("a"), of("b"), of("other")].join();
    };
    const levelsAre = (wanted: string) =>
      all.wait(`${wanted} of a, b, other on box`, async () =>
        (await levels()) === wanted ? true : null,
      );

    await all.step("laptop's accounts: box is told of each seat's", async () => {
      await there.quota("one", known(100));
      await there.quota("two", known(21));
      await levelsAre("at,at,ok");
      await there.quota("one", known(85));
      await levelsAre("near,near,ok");
    });
    await all.step("box's own: one that follows the line is told", async () => {
      const seen: Level[] = [];
      const page = await connect(box.home, { line: "team" });
      t.after(() => page.close());
      await page.stream("status.follow", {}, (e) => {
        const s = e["status"] as { seat?: string; signals?: { quota_level: Level } } | undefined;
        const level = s?.seat === "here" ? s.signals?.quota_level : undefined;
        if (level !== undefined && level !== seen.at(-1)) seen.push(level);
      });
      const seenLast = (level: Level) =>
        all.wait(`${level} told, after ${seen.join()}`, async () =>
          seen.at(-1) === level ? true : null,
        );
      await here.quota("one", known(100));
      await seenLast("at");
      await here.quota("one", { state: "unknown", reason: "not_reported" });
      await seenLast("unknown");
    });
    await all.step("laptop's local process anew; the status line of a alone", async () => {
      await laptop.ok(["local", "stop"]);
      await localsUp(all, [laptop]);
      await there.attach();
      await levelsAre("unknown,unknown,unknown");
      await there.statusLine("a", 100);
      await levelsAre("at,at,unknown");
    });
    all.done();
  });

  // Fails if, on box, what is known of laptop's seat (its context use, quota level and account) goes
  // away at any moment while its session begins and ends turns, having nothing new to say of them; or
  // if one of those changes of state does not come.
  it("another computer's seat keeps its figures through its turns", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const laptop = all.device("laptop");
    const CLAUDE_CONFIG_DIR = join(laptop.userHome, "one");
    mkdirSync(CLAUDE_CONFIG_DIR, { recursive: true, mode: 0o700 });
    laptop.configure({
      adapters: { [HOST]: { builtin: false, scan: [{ CLAUDE_CONFIG_DIR }] } },
    });
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, laptop, port);
    await teamShared(all, box, laptop);
    const there = await sessions(t, laptop, { a: "one" });

    /** Each state object of a that box was given, in order: its state, and what is known of it. */
    const seen: string[] = [];
    const page = await connect(box.home, { line: "team" });
    t.after(() => page.close());
    await page.stream("status.follow", {}, (e) => {
      const s = e["status"] as
        | {
            seat: string;
            state: string;
            account_ref?: string | null;
            signals?: { quota_level: Level; context: { used_percent?: number } };
          }
        | undefined;
      if (s?.seat !== "a") return;
      const known = `${s.signals?.context.used_percent} ${s.signals?.quota_level}`;
      seen.push(`${s.state}: ${known}${typeof s.account_ref === "string" ? "" : " no account"}`);
    });
    const last = (wanted: string) =>
      all.wait(`"${wanted}" last on box`, async () => (seen.at(-1) === wanted ? true : null));

    await all.step("its status line said, once", async () => {
      await there.statusLine("a", 85, 42);
      await there.turn("a", "idle");
      await last("idle: 42 near");
    });
    const from = seen.length;
    await all.step("two turns, nothing new said", async () => {
      for (let n = 0; n < 2; n++) {
        await there.turn("a", "busy");
        await last("working: 42 near");
        await there.turn("a", "idle");
        await last("idle: 42 near");
      }
    });
    assert.deepEqual(
      seen.slice(from).filter((x) => !x.endsWith(": 42 near")),
      [],
      `all that box was given: ${seen.join(" | ")}`,
    );
    all.done();
  });
});
