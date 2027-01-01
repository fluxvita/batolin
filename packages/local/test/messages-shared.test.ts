import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { rulesShow } from "../src/cli/commands/rules.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { CloudHandler, Link, LinkParams } from "../src/cloud/cloud-link.ts";
import { deviceKey } from "../src/device-key.ts";
import type { LocalProcess } from "../src/local/process.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { envelope } from "../src/local/queries.ts";
import type { Store, StoredMessage } from "../src/local/store/store.ts";
import { partsByLine } from "./by-line.ts";
import {
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

// A line on the cloud shared with collaborators, on a collaborator's device (6.1, 6.2; 4.15
// "发布的判断顺序"): whose a name is comes from the cache's names[].user; a name not in the cache
// is not seen (not_allowed, before the rules); this device's user's names are judged by its own
// grants entry, everyone else's allow nothing here (the view), on every path: publishing,
// subscribing, and receiving from the relay.

const ORIGIN = "https://batolin.example.com";
const OTHER = "B".repeat(43);
const ALICE = "corp:alice";
const BOB = "corp:bob";
/** Bob's view of the line: version 3, his grant only (seats, and Threads under t.x). */
const VIEW = {
  version: 3,
  grants: [
    {
      user: BOB,
      publish: { allow: ["seat.*", "t.x.>"] },
      subscribe: { allow: ["t.x.>", "$sys.seat.*"] },
    },
  ],
  // What concerns Bob: the owner's a-open may reach his b-dev, at most turn.
  open: [
    { from: { match: ["a-open"] }, to: { user: BOB, match: ["b-dev"] }, deliver: "turn" },
    // Bob's b-dev may reach the owner's a-target: its name is in what Bob may see.
    { from: { user: BOB, match: ["b-dev"] }, to: { match: ["a-target"] } },
  ],
};

/** Which device: a collaborator's (Bob), the owner's (Alice) with Bob listed, or a line alone. */
type Role = "collaborator" | "owner" | "alone";

/** Alice's rules: Bob's b-two may reach her a-dev, at most passive (6.2 open). */
const OWNER_RULES = {
  version: 3,
  // Bob's grant, all of it left to its defaults.
  grants: [{ user: BOB }],
  open: [
    {
      from: { user: BOB, match: ["b-two"] },
      to: { match: ["a-dev"] },
      deliver: "passive",
    },
  ],
};

async function serve(
  t: TestContext,
  o: {
    role?: Role;
    answer?: Record<string, unknown>;
    people?: boolean;
    parts?: boolean;
    rules?: object;
  } = {},
) {
  const role = o.role ?? "collaborator";
  const shared = role === "collaborator";
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  // b-decl: declared here on ops, not registered (not in the cache).
  const seats =
    role === "collaborator"
      ? [{ line: "ops", name: "b-decl", kind: "claude-code", run: "manual" }]
      : [];
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats }), {
    mode: 0o600,
  });
  const key = deviceKey(sb.home);
  writeCloudFile(sb.home, { origin: ORIGIN, device_id: key.thumbprint, device_name: "box" });
  const sent: Record<string, unknown>[] = [];
  const link = {
    state: "connected",
    start() {},
    stop() {},
    wake() {},
    connectNow() {},
    request: async (op: string, p: Record<string, unknown> = {}) => {
      if (op === "name.register") return { id: "1", ok: true, result: { holder: 1 } };
      if (op === "msg.send") {
        sent.push(p["envelope"] as Record<string, unknown>);
        return { id: "1", ok: true, result: o.answer ?? { accepted: true } };
      }
      return { id: "1", ok: true, result: {} };
    },
    skew: () => null,
    takesPeople: () => o.people !== false,
    takesParts: () => o.parts !== false,
  };
  let handlers: readonly CloudHandler[] | null = null;
  const makeLink = (p: LinkParams): Link => {
    handlers = p.handlers ?? [];
    return link as unknown as Link;
  };
  let parts: ReturnType<typeof localParts> | null = null;
  const local = inProcessWithStore(t, sb, (store) => {
    parts = localParts(sb.paths, store, () => {}, undefined, makeLink);
    return {
      ...partsByLine(parts, store),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    };
  });
  await local.start(identity(sb.home));
  await until(() => handlers !== null, 10_000);
  const store = local.store as Store;
  store.cloudLines.claim(ORIGIN, key.thumbprint);
  store.cloudLines.setSelfUser(shared ? BOB : ALICE);
  const owner = role === "owner";
  store.cloudLines.setJoined(["ops"]);
  const mine = (name: string) => ({
    kind: "seat" as const,
    name,
    device: key.thumbprint,
    holder: 1,
    user: shared ? BOB : ALICE,
  });
  store.cloudLines.put({
    line: "ops",
    version: 1,
    retention_days: 14,
    rulesText: JSON.stringify(
      shared ? (o.rules ?? VIEW) : owner ? (o.rules ?? OWNER_RULES) : { version: 1 },
    ),
    rulesProblem: null,
    names: shared
      ? [
          mine("b-dev"),
          { kind: "seat", name: "b-two", device: null, holder: 1, user: BOB },
          { kind: "seat", name: "a-open", device: null, holder: 1, user: ALICE },
        ]
      : owner
        ? [
            mine("a-dev"),
            { kind: "seat", name: "a-far", device: OTHER, holder: 1, user: ALICE },
            { kind: "seat", name: "b-two", device: null, holder: 1, user: BOB },
          ]
        : [mine("dev")],
    subscriptions: [],
    view: shared ? "collaborator" : "owner",
    owner: ALICE,
    collaborators: shared || owner ? [{ user: BOB, name: "Bob", prefix: "b-" }] : [],
  });
  await (parts as unknown as ReturnType<typeof localParts>).outbox.ready();
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const op = await sb.raw();
  conns.push(op);
  await op.hello({ line: "ops" });
  const seat = async (name: string) => {
    const r = ok(await op.request("seat.register", { name }));
    const c = await sb.raw();
    conns.push(c);
    await c.hello({ credential: r["credential"] });
    return c;
  };
  const { outbox } = parts as unknown as ReturnType<typeof localParts>;
  return { local: local as unknown as LocalProcess, store, sent, seat, op, link, outbox };
}

/** A message the relay delivers, from `from` on `subject` (seat.b-dev by default). */
const relayed = (
  from: string,
  id: string,
  subject = "seat.b-dev",
  deliver = "passive",
): StoredMessage => ({
  id,
  line: "ops",
  ts: new Date().toISOString(),
  subject,
  from: { kind: "seat", name: from, instance: "1.1" },
  origin: "session",
  deliver,
  reply_to: null,
  refs: [],
  body: "x",
  sig: null,
});

describe("a shared line on a collaborator's device", () => {
  // Fails if a recipient not in the cache is not refused with not_allowed (before the rules,
  // not unknown_name), or one in the cache (the owner's name opened to this user) is.
  it("publish: a name not seen is not_allowed; a seen one goes on", async (t) => {
    const s = await serve(t);
    const dev = await s.seat("b-dev");
    for (const subject of ["seat.a-hidden", "seat.nobody"]) {
      const r = await dev.request("msg.publish", { subject, body: "x" });
      assert.equal(code(r), "not_allowed", subject);
      assert.match(JSON.stringify(r), /that this sender may reach/);
    }
    const opened = ok(await dev.request("msg.publish", { subject: "seat.a-open", body: "y" }));
    assert.equal(opened["relayed"], true);
  });

  // Fails if this user's names are not judged by its own grants entry (parties): a Thread under
  // t.x allowed, another refused; subscribing likewise.
  it("publish and subscribe: by this user's grant", async (t) => {
    const s = await serve(t);
    const dev = await s.seat("b-dev");
    assert.equal(
      ok(await dev.request("msg.publish", { subject: "t.x.y", body: "x" }))["relayed"],
      true,
    );
    assert.equal(
      code(await dev.request("msg.publish", { subject: "t.y.z", body: "x" })),
      "not_allowed",
    );
    ok(await dev.request("sub.add", { subject: "t.x.>" }));
    assert.equal(code(await dev.request("sub.add", { subject: "t.y.>" })), "not_allowed");
  });

  // Fails if a message from a sender not in the cache is delivered (it must be refused, as the
  // owner's names allow nothing here; one in this user's prefix too: whose a name is never comes
  // from the prefix), or one from this user's other device is refused.
  it("receive from the relay: a sender not in the cache refused", async (t) => {
    const s = await serve(t);
    await s.seat("b-dev");
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    const at = Date.now();
    const unknown = messages.receiveRelayed(
      relayed("a-hidden", "01JK0000000000000000000001"),
      ["b-dev"],
      at,
      () => true,
    );
    assert.deepEqual(unknown, [{ seat: "b-dev", reason: "not_allowed" }]);
    // In this user's prefix but not in the cache: not known, so not this user's (no prefix
    // reasoning, 5.10): refused as well.
    const ghost = messages.receiveRelayed(
      relayed("b-ghost", "01JK0000000000000000000003"),
      ["b-dev"],
      at,
      () => true,
    );
    assert.deepEqual(ghost, [{ seat: "b-dev", reason: "not_allowed" }]);
    const own = messages.receiveRelayed(
      relayed("b-two", "01JK0000000000000000000002"),
      ["b-dev"],
      at,
      () => true,
    );
    assert.deepEqual(own, []);
  });
});

describe("a line on the cloud not shared", () => {
  // Fails if the visibility step applies where no collaborator is: a name on no device is
  // unknown_name, as before (the old path).
  it("a name nowhere is unknown_name", async (t) => {
    const s = await serve(t, { role: "alone" });
    const dev = await s.seat("dev");
    assert.equal(
      code(await dev.request("msg.publish", { subject: "seat.nobody", body: "z" })),
      "unknown_name",
    );
  });
});

describe("a shared line on the owner's device", () => {
  // Fails if a name the owner's device does not know yet (a collaborator's, not pulled) is taken
  // as the owner's on receipt: the owner's keys allow Threads (t.>), a collaborator without a
  // grant does not. The owner's own name on another device is delivered.
  it("receive: a sender not in the cache is nobody's known, not the owner's", async (t) => {
    const s = await serve(t, { role: "owner" });
    const dev = await s.seat("a-dev");
    ok(await dev.request("sub.add", { subject: "t.y.>" }));
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    const at = Date.now();
    const unknown = messages.receiveRelayed(
      relayed("b-new", "01JK0000000000000000000011", "t.y.z"),
      ["a-dev"],
      at,
      () => true,
    );
    assert.deepEqual(unknown, [{ seat: "a-dev", reason: "not_allowed" }]);
    const own = messages.receiveRelayed(
      relayed("a-far", "01JK0000000000000000000012", "t.y.z"),
      ["a-dev"],
      at,
      () => true,
    );
    assert.deepEqual(own, []);
  });
});

describe("across users on the owner's device", () => {
  // Fails if another user's name reaches the owner's seat without an open entry (a name not in
  // the cache included: it reaches no one of another user), or one that open lets through is
  // not delivered, or not capped at open's deliver.
  it("receive: reachable only by open, capped by it", async (t) => {
    const s = await serve(t, { role: "owner" });
    await s.seat("a-dev");
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    const at = Date.now();
    const to = "seat.a-dev";
    const recv = (from: string, id: string) =>
      messages.receiveRelayed(relayed(from, id, to, "now"), ["a-dev"], at, () => true);
    assert.deepEqual(recv("b-new", "01JK0000000000000000000021"), [
      { seat: "a-dev", reason: "not_allowed" },
    ]);
    assert.deepEqual(recv("b-two", "01JK0000000000000000000022"), []);
    assert.equal(
      s.store.messaging.delivery("01JK0000000000000000000022", "a-dev")?.ceiling,
      "passive",
    );
  });
});

describe("across users, after review", () => {
  // Fails if a collaborator's device refuses a message from another user that open lets through
  // (its view has no rules of the owner's names: only open decides, 6.2), or does not cap it.
  it("a collaborator's device takes what open lets in, capped", async (t) => {
    const s = await serve(t);
    await s.seat("b-dev");
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    const id = "01JK0000000000000000000031";
    const refused = messages.receiveRelayed(
      relayed("a-open", id, "seat.b-dev", "now"),
      ["b-dev"],
      Date.now(),
      () => true,
    );
    assert.deepEqual(refused, []);
    assert.equal(s.store.messaging.delivery(id, "b-dev")?.ceiling, "turn");
  });

  // Fails if another user's seat can have its message put at once into this user's session (4.6
  // `urgent`), the run log does not say so, or this user's own seats cannot.
  it("urgent: this user's own seats' only", async (t) => {
    const s = await serve(t);
    await s.seat("b-dev");
    await s.seat("b-two");
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    for (const [from, id, taken] of [
      ["a-open", "01JK0000000000000000000032", false],
      ["b-two", "01JK0000000000000000000033", true],
    ] as const) {
      const m: StoredMessage = { ...relayed(from, id, "seat.b-dev", "now"), urgent: true };
      assert.deepEqual(
        messages.receiveRelayed(m, ["b-dev"], Date.now(), () => true),
        [],
      );
      assert.equal(s.store.messaging.delivery(id, "b-dev")?.urgent, taken, from);
      const accepted = s.store.events().find((e) => e.message_id === id && e.type === "accepted");
      assert.equal(accepted?.urgent, true);
      assert.equal(accepted?.urgent_ignored, taken ? undefined : true, from);
    }
  });

  // Fails if, the open entry that let a message in removed, the message still queued for the
  // seat is delivered (4.4, 6.2: what the rules no longer allow is dropped).
  it("open removed: what it let in and is still queued is dropped", async (t) => {
    const s = await serve(t, { role: "owner" });
    await s.seat("a-dev");
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    const id = "01JK0000000000000000000032";
    assert.deepEqual(
      messages.receiveRelayed(
        relayed("b-two", id, "seat.a-dev"),
        ["a-dev"],
        Date.now(),
        () => true,
      ),
      [],
    );
    assert.notEqual(s.store.messaging.delivery(id, "a-dev"), null);
    const cached = s.store.cloudLines.get("ops");
    s.store.cloudLines.put({
      line: "ops",
      version: 2,
      retention_days: 14,
      rulesText: JSON.stringify({ version: 3 }),
      rulesProblem: null,
      names: cached?.names ?? [],
      subscriptions: [],
      view: "owner",
      owner: ALICE,
      collaborators: cached?.collaborators ?? [],
    });
    messages.sync("ops");
    assert.equal(s.store.messaging.delivery(id, "a-dev"), null);
  });

  // Fails if a seat declared here and not in the cache yet is not this device's user's (the
  // parties the process gives its rules): on a collaborator's device it would be nobody's known.
  it("a declared seat not in the cache is this device's user's", async (t) => {
    const s = await serve(t);
    const parties = s.local.rules?.partiesOf("ops");
    assert.equal(parties?.ownerOf?.("b-decl"), BOB);
    assert.notEqual(parties?.ownerOf?.("b-other"), BOB, "one neither held nor declared");
  });
});

describe("requests on a shared line", () => {
  // Fails if a collaborator's device does not show its rules as a view (source view, the grant
  // there, defaulted only within the view: the limits and its grant's unwritten keys, never the
  // keys outside it), or the owner's device does not show grants and open.
  it("rules.show: a view on a collaborator's device; open on the owner's", async (t) => {
    const s = await serve(t);
    const r = ok(await s.op.request("rules.show", { line: "ops" }));
    assert.equal(r["source"], "view");
    const doc = r["rules"] as { grants: { user: string }[] };
    assert.equal(doc.grants[0]?.user, BOB);
    const paths = (r["defaulted"] as { path: string }[]).map((d) => d.path);
    for (const p of [
      "/limits/seat_hour",
      "/grants/0/caps",
      "/grants/0/limits",
      "/grants/0/sources",
    ]) {
      assert.ok(paths.includes(p), p);
    }
    assert.ok(!paths.includes("/names") && !paths.includes("/grants/0/publish"), paths.join());
    const owner = await serve(t, { role: "owner" });
    const o = ok(await owner.op.request("rules.show", { line: "ops" }));
    assert.equal(o["source"], "cloud");
    assert.deepEqual((o["rules"] as { open: unknown }).open, OWNER_RULES.open);
  });

  // Fails if rules.explain does not explain a name by the rules that judge it (a collaborator's
  // by their grant), or a collaborator's device explains another user's name (not_found).
  it("rules.explain: by the grant; others' names not_found on a view", async (t) => {
    const s = await serve(t);
    const mine = ok(await s.op.request("rules.explain", { seat: "b-dev" }));
    assert.match(String(mine["text"]), /t\.x\.>/);
    assert.equal(code(await s.op.request("rules.explain", { seat: "a-open" })), "not_found");
    const owner = await serve(t, { role: "owner" });
    const bob = ok(await owner.op.request("rules.explain", { seat: "b-two" }));
    assert.match(
      String(bob["text"]),
      /may publish to: seat\.\*, person\.\*\n/,
      "a grantless collaborator: seats",
    );
  });

  // Fails if a name this device does not see is answered as anything but not there.
  it("status.get of a name not seen: not_found", async (t) => {
    const s = await serve(t);
    assert.equal(code(await s.op.request("status.get", { seat: "a-hidden" })), "not_found");
  });
});

describe("a seat's state on a shared line", () => {
  // Fails if a seat may subscribe to the state of a name this device does not see (it must answer
  // as not there, not_allowed), or may not to one it sees.
  it("sub.add $sys.seat of a name not seen: not_allowed", async (t) => {
    const s = await serve(t);
    const dev = await s.seat("b-dev");
    const hidden = await dev.request("sub.add", { subject: "$sys.seat.a-hidden" });
    assert.equal(code(hidden), "not_allowed");
    assert.match(JSON.stringify(hidden), /whose state this seat may follow/);
    ok(await dev.request("sub.add", { subject: "$sys.seat.a-open" }));
  });

  // Fails if the owner's seat is not told that nothing is opened to the seat it wrote to, and whose
  // it is; or if that is said of any other refusal, of a seat it is opened to, or on the computer
  // of somebody who may not know that such a seat is there.
  it("refused by the hub: why, on the owner's computer alone, and only if so", async (t) => {
    const told = async (o: Parameters<typeof serve>[1], from: string, to: string) => {
      const s = await serve(t, o);
      const c = await s.seat(from);
      const r = ok(await c.request("msg.publish", { subject: `seat.${to}`, body: "hello" }));
      const about = () =>
        s.store.messaging
          .deliveriesIn("ops", ["queued"])
          .filter((d) => d.seat === from && d.subject === `$sys.notice.${from}`)
          .map((d) => s.store.getMessage(d.messageId)?.body ?? "")
          .filter((b) => b.includes(String(r["id"])));
      await until(() => about().length === 1, 10_000);
      return (about()[0] as string).replace(String(r["id"]), "ID");
    };
    const no = { accepted: false, reason: "not_allowed" };
    assert.equal(
      await told({ role: "owner", answer: no }, "a-dev", "b-two"),
      "message ID to seat b-two was refused: on line ops nothing is opened from this seat to it, a seat of corp:bob. Only your user can open it, in the line's rules. Do not send it again before that\n",
    );
    const as = /^message ID was refused \((not_allowed|queue_full)\); it will not be delivered$/m;
    const open = [{ from: { match: ["a-dev"] }, to: { user: BOB, match: ["b-two"] } }];
    const rules = { version: 3, grants: [{ user: BOB }], open };
    assert.match(await told({ role: "owner", answer: no, rules }, "a-dev", "b-two"), as);
    const full = { accepted: false, reason: "queue_full" };
    assert.match(await told({ role: "owner", answer: full }, "a-dev", "b-two"), as);
    assert.match(await told({ answer: no }, "b-dev", "a-open"), as);
  });

  // Fails if the state of a name this device does not see is told to a seat here (subscribed to
  // every seat's state), or that of one it sees is not.
  it("$sys.seat notices: none of a name not seen", async (t) => {
    const s = await serve(t);
    const dev = await s.seat("b-dev");
    ok(await dev.request("sub.add", { subject: "$sys.seat.*" }));
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    const told = () =>
      s.store.messaging
        .deliveriesIn("ops", ["queued"])
        .filter((d) => d.seat === "b-dev")
        .map((d) => d.subject);
    for (const seat of ["a-hidden", "a-open"]) {
      messages.sendSeatState({ line: "ops", seat, state: "idle", launcher: null });
    }
    assert.deepEqual(
      told().filter((x) => x.startsWith("$sys.seat.a-")),
      ["$sys.seat.a-open"],
    );
  });
});

describe("after #107's review", () => {
  // Fails if the owner's device explains a name not in the cache (one about to be registered) as
  // nobody's known (a grantless collaborator, the sentinel printed), rather than by whose prefix
  // it is in: the owner's keys outside the collaborators', the collaborator's grant inside.
  it("rules.explain on the owner's device: a name not pulled yet by its prefix", async (t) => {
    const s = await serve(t, { role: "owner" });
    const mine = String(ok(await s.op.request("rules.explain", { seat: "a-newseat" }))["text"]);
    assert.match(mine, /may publish to: seat\.\*, t\.>/);
    const bobs = String(ok(await s.op.request("rules.explain", { seat: "b-newseat" }))["text"]);
    assert.match(bobs, /may publish to: seat\.\*, person\.\*\n/);
    assert.ok(!`${mine}${bobs}`.includes("\u0000"), "no sentinel shown");
  });

  // Fails if the owner's device lists a collaborator's unwritten grant keys as defaulted (that
  // is only a collaborator's own view of its own grant).
  it("rules.show on the owner's device: no grant defaults", async (t) => {
    const s = await serve(t, { role: "owner" });
    const r = ok(await s.op.request("rules.show", { line: "ops" }));
    const paths = (r["defaulted"] as { path: string }[]).map((d) => d.path);
    assert.ok(!paths.some((p) => p.startsWith("/grants/")), paths.join());
  });

  // Fails if a seat declared here and not in the cache yet counts as not seen (its state may be
  // subscribed to).
  it("a declared seat is seen", async (t) => {
    const s = await serve(t);
    const dev = await s.seat("b-dev");
    ok(await dev.request("sub.add", { subject: "$sys.seat.b-decl" }));
  });

  // Fails if batolin rules show does not say what a grant's unwritten key means, whatever the
  // grant's index (/grants/<n>/...).
  it("batolin rules show: a grant's defaults explained", async () => {
    const texts: string[] = [];
    const ctx = {
      env: {},
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: false,
      connect: async () => ({
        caller: { kind: "operator", line: "ops" },
        request: async () => ({
          line: "ops",
          source: "view",
          rules: { version: 3 },
          defaulted: [{ path: "/grants/0/caps", written: false }],
        }),
        close: () => {},
      }),
      emit: (_r: unknown, text: () => string) => texts.push(text()),
    } as unknown as CommandContext;
    await rulesShow.run(ctx, { values: {}, positionals: ["ops"] });
    assert.match(texts[0] ?? "", /\/grants\/0\/caps: caps is not set: no delivery cap/);
  });
});

describe("$sys.seat subscriptions by the names a user may see (design's ruling)", () => {
  // Fails if the owner's device may not subscribe to the state of a collaborator's name not
  // pulled yet: the owner sees every name.
  it("the owner: any name, pulled or not", async (t) => {
    const s = await serve(t, { role: "owner" });
    const dev = await s.seat("a-dev");
    ok(await dev.request("sub.add", { subject: "$sys.seat.b-new" }));
    ok(await dev.request("sub.add", { subject: "$sys.seat.a-new" }));
  });

  // Fails if a collaborator may not subscribe to a name in its own prefix before it is
  // registered, is not told its state once it is, or a name outside what it may see is answered
  // differently whether it exists or not.
  it("a collaborator: its prefix before registering; outside, the same refusal", async (t) => {
    const s = await serve(t);
    const dev = await s.seat("b-dev");
    ok(await dev.request("sub.add", { subject: "$sys.seat.b-later" }));
    // The other side of an open entry Bob sends by.
    ok(await dev.request("sub.add", { subject: "$sys.seat.a-target" }));
    const cached = s.store.cloudLines.get("ops");
    s.store.cloudLines.put({
      line: "ops",
      version: 2,
      retention_days: 14,
      rulesText: cached?.goodRulesText ?? "{}",
      rulesProblem: null,
      names: [
        ...(cached?.names ?? []),
        { kind: "seat", name: "b-later", device: null, holder: 1, user: BOB },
      ],
      // The control plane's table, now with the subscription made before the seat.
      subscriptions: [
        { seat: "b-dev", subject: "$sys.seat.b-later", fallback: false, static: false },
      ],
      view: "collaborator",
      owner: ALICE,
      collaborators: cached?.collaborators ?? [],
    });
    const messages = s.local.messages as NonNullable<LocalProcess["messages"]>;
    messages.sendSeatState({ line: "ops", seat: "b-later", state: "idle", launcher: null });
    const told = s.store.messaging
      .deliveriesIn("ops", ["queued"])
      .filter((d) => d.seat === "b-dev" && d.subject === "$sys.seat.b-later");
    assert.equal(told.length, 1);
    const exists = await dev.request("sub.add", { subject: "$sys.seat.a-hidden" });
    const nowhere = await dev.request("sub.add", { subject: "$sys.seat.a-nowhere" });
    assert.equal(code(exists), "not_allowed");
    assert.equal(
      JSON.stringify(exists["error"]).replace("a-hidden", "X"),
      JSON.stringify(nowhere["error"]).replace("a-nowhere", "X"),
    );
  });
});

describe("a person on a shared line (0042)", () => {
  /** VIEW with bob's grant at its defaults: his seats may answer him. */
  const DEFAULTS = { ...VIEW, grants: [{ user: BOB }] };
  const ME = "person.corp_3abob";
  const person = (user: string, id: string, subject = "seat.b-dev"): StoredMessage => ({
    ...relayed("b-two", id, subject, "turn"),
    from: { kind: "person", user },
    origin: "person",
  });
  const receive = (s: Awaited<ReturnType<typeof serve>>, m: StoredMessage, to: string[]) =>
    (s.local.messages as NonNullable<LocalProcess["messages"]>).receiveRelayed(
      m,
      to,
      Date.now(),
      () => true,
    );

  // Fails if a person's message does not say who they are, by which the seat's answer finds them on
  // any of their devices; is not sent for a seat elsewhere; or a seat here has to go by the hub.
  it("to a seat here, and to one of theirs elsewhere", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    await s.seat("b-dev");
    const here = ok(await s.op.request("msg.publish", { subject: "seat.b-dev", body: "x" }));
    assert.equal(here["relayed"], false);
    assert.deepEqual(s.store.getMessage(here["id"] as string)?.from, { kind: "person", user: BOB });
    assert.deepEqual(s.sent, []);
    const far = ok(
      await s.op.request("msg.publish", { subject: "seat.b-two", body: "x", urgent: true }),
    );
    assert.equal(far["relayed"], true);
    await until(() => s.sent.length === 1);
    assert.deepEqual(
      [s.sent[0]?.["from"], s.sent[0]?.["origin"], s.sent[0]?.["urgent"]],
      [{ kind: "person", user: BOB }, "person", true],
    );
  });

  // Fails if a seat's `person.me` (0055) goes to the hub, or is kept or logged, as it is written; or
  // another user keeps it from its user by a seat of theirs called me.
  it("person.me: the user's own subject goes to the hub, whoever has a seat called me", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    const dev = await s.seat("b-dev");
    const cached = s.store.cloudLines.get("ops");
    s.store.cloudLines.put({
      ...{ line: "ops", version: 2, retention_days: 14 },
      ...{ rulesText: cached?.goodRulesText ?? "{}", rulesProblem: null, subscriptions: [] },
      names: [
        ...(cached?.names ?? []),
        { kind: "seat", name: "me", device: null, holder: 1, user: ALICE },
      ],
      ...{ view: "collaborator", owner: ALICE, collaborators: cached?.collaborators ?? [] },
    });
    const sent = ok(await dev.request("msg.publish", { subject: "person.me", body: "done" }));
    await until(() => s.sent.length === 1);
    assert.equal(s.sent[0]?.["subject"], ME);
    const kept = s.store.getMessage(sent["id"] as string);
    const log = s.store.queryEvents({ line: "ops", limit: 100 });
    assert.equal(kept?.subject, ME);
    assert.ok(!JSON.stringify([s.sent, kept, log]).includes("person.me"));
  });

  // Fails if what the hub answered for a person's message cannot be had, or another's, or a seat's
  // own, can be asked about; or a seat elsewhere that may not answer is not among those.
  it("msg.sent; rules.show's cannot_answer", async (t) => {
    const s = await serve(t, { answer: { accepted: false, reason: "unsupported_target" } });
    const dev = await s.seat("b-dev");
    // VIEW names what bob's seats may publish, without person.*; a-open is another user's.
    const shown = ok(await s.op.request("rules.show", {}));
    assert.deepEqual(shown["cannot_answer"], ["b-decl", "b-dev", "b-two"]);
    assert.equal(ok(await dev.request("rules.show", {}))["cannot_answer"], undefined);
    const send = async () =>
      ok(await s.op.request("msg.publish", { subject: "seat.b-two", body: "x" }))["id"];
    const state = async (message_id: unknown) => ok(await s.op.request("msg.sent", { message_id }));
    const refused = await send();
    await until(async () => (await state(refused))["state"] !== "waiting");
    assert.deepEqual(await state(refused), { state: "refused", reason: "unsupported_target" });
    s.link.state = "waiting";
    assert.deepEqual(await state(await send()), { state: "waiting", connected: false });
    const here = ok(await s.op.request("msg.publish", { subject: "seat.b-dev", body: "x" }));
    assert.deepEqual(await state(here["id"]), { state: "taken" });
    assert.equal(code(await dev.request("msg.sent", { message_id: refused })), "not_allowed");
    // Not among those this process gave to the hub: not said to be there. And one that never went.
    const id = "01JK0000000000000000000009";
    const lone = { ...person(BOB, id, "seat.b-two") };
    s.store.transaction(() => s.store.acceptInTransaction(lone, []));
    assert.deepEqual(await state(id), { state: "unknown" });
    (s.local.messages as NonNullable<LocalProcess["messages"]>).relayOutcome({
      kind: "expired",
      message: lone,
    });
    assert.deepEqual(await state(id), { state: "refused", reason: "expired" });
    const seats = ok(await dev.request("msg.publish", { subject: "seat.b-two", body: "x" }));
    assert.equal(code(await s.op.request("msg.sent", { message_id: seats["id"] })), "not_found");
  });

  // Fails if a person writes to another user's seat because the rules open it to a seat of theirs.
  it("never to another user's seat", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    const r = await s.op.request("msg.publish", { subject: "seat.a-open", body: "x" });
    assert.equal(code(r), "not_allowed");
    assert.match(JSON.stringify(r), /another user's seat/);
    assert.deepEqual(s.sent, []);
  });

  // Fails if a seat's answer is not both kept here and sent on to the person's other devices, or it
  // can be to anybody but its own user.
  it("a seat's answer: kept here and sent on, to its own user only", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    const dev = await s.seat("b-dev");
    for (const subject of ["person.local", "person.corp_3aalice"]) {
      assert.equal(code(await dev.request("msg.publish", { subject, body: "x" })), "not_allowed");
    }
    const r = ok(await dev.request("msg.publish", { subject: ME, body: "green" }));
    assert.deepEqual([r["relayed"], r["deliveries"]], [true, []]);
    await until(() => s.sent.length === 1);
    assert.equal(s.sent[0]?.["subject"], ME);
    const got = ok(await s.op.request("msg.recent", { subject: ME }));
    assert.equal((got["messages"] as { body: string }[])[0]?.body, "green");
  });

  // Fails if, with a hub of an earlier batolin, a person's message goes to it to be thrown away; one
  // to a seat here is refused, which needs no hub; or the seat's answer is lost.
  it("a hub of an earlier batolin: said for a seat elsewhere; here as before", async (t) => {
    const s = await serve(t, { people: false, rules: DEFAULTS });
    const dev = await s.seat("b-dev");
    const r = await s.op.request("msg.publish", { subject: "seat.b-two", body: "x" });
    assert.equal(code(r), "not_allowed");
    assert.match(JSON.stringify(r), /upgrade batolin there/);
    ok(await s.op.request("msg.publish", { subject: "seat.b-dev", body: "x" }));
    const answer = ok(await dev.request("msg.publish", { subject: ME, body: "green" }));
    assert.deepEqual([answer["relayed"], answer["kept_here"]], [false, true]);
    assert.equal(s.store.getMessage(answer["id"] as string)?.body, "green");
    assert.deepEqual(s.sent, []);
  });

  // Fails if a hub that would drop what is quoted (0059) is given it, now or once it is back; if
  // the person is not told which computer to upgrade; or if a seat here needs the hub for it.
  it("quotes and files with a hub that takes none: refused, or not sent; here as before", async (t) => {
    const s = await serve(t, { parts: false, rules: DEFAULTS });
    await s.seat("b-dev");
    const parts = [{ kind: "file", name: "a", text: "x" }];
    const write = (subject: string, more: object = {}) =>
      s.op.request("msg.publish", { subject, body: "x", parts, ...more });
    const r = await write("seat.b-two");
    assert.equal(code(r), "not_allowed");
    assert.match(JSON.stringify(r), /the hub's computer does not carry quotes and files yet/);
    ok(await write("seat.b-dev"));
    ok(await write("seat.b-two", { parts: undefined }));
    s.link.state = "waiting";
    const id = ok(await write("seat.b-two"))["id"] as string;
    const sent = async () => ok(await s.op.request("msg.sent", { message_id: id }));
    assert.deepEqual(await sent(), { state: "waiting", connected: false });
    s.link.state = "connected";
    await s.outbox.ready();
    assert.deepEqual(await sent(), { state: "refused", reason: "hub_unsupported" });
    assert.deepEqual(
      s.sent.map((e) => e["parts"]),
      [undefined],
    );
    const [event] = s.store.events().filter((e) => e.type === "not_sent");
    assert.deepEqual([event?.message_id, event?.reason], [id, "hub_unsupported"]);
  });

  // Fails if they are lost on the way in from the relay, or a caller that may not see the body
  // is given them.
  it("quotes and files from the relay: kept; an envelope only says how many", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    await s.seat("b-dev");
    const id = "01JK0000000000000000000009";
    const parts = [{ kind: "file" as const, name: "a", text: "x" }];
    assert.deepEqual(receive(s, { ...person(BOB, id), parts, also_to: ["b-two"] }, ["b-dev"]), []);
    const m = s.store.getMessage(id) as StoredMessage;
    assert.deepEqual([m.parts, m.also_to], [parts, ["b-two"]]);
    const seen = envelope(m) as Record<string, unknown>;
    assert.deepEqual(
      [seen["parts"], seen["parts_count"], seen["also_to"]],
      [undefined, 1, ["b-two"]],
    );
  });

  // Fails if what this user wrote before the line was on a hub, kept without a user, is no longer
  // theirs once others are on it; or if another's is said to be theirs (0059).
  it("quoting what a person wrote: one's own from before the hub; never a collaborator's", async (t) => {
    const s = await serve(t, { role: "owner" });
    await s.seat("a-dev");
    const [before, bobs] = ["01JK000000000000000000000A", "01JK000000000000000000000B"];
    const old = person(ALICE, before, "seat.a-dev");
    s.store.accept({ ...old, from: { kind: "person", user: null }, body: "before" });
    s.store.accept(person(BOB, bobs, "seat.b-two"));
    const quote = (message_id: string) =>
      s.op.request("msg.publish", {
        ...{ subject: "seat.a-dev", body: "x" },
        parts: [{ kind: "quote", message_id }],
      });
    const id = ok(await quote(before))["id"] as string;
    const m = s.store.getMessage(id);
    assert.deepEqual(m?.from, { kind: "person", user: ALICE });
    assert.deepEqual(m?.parts, [
      { kind: "quote", from: { kind: "person" }, message_id: before, text: "before" },
    ]);
    const refused = await quote(bobs);
    assert.equal(code(refused), "bad_request");
    assert.match(JSON.stringify(refused), /written under another account/);
  });

  // Fails if one written while the hub cannot be reached is refused by what is not known.
  it("offline: kept for the hub", async (t) => {
    const s = await serve(t, { people: false, rules: DEFAULTS });
    s.link.state = "waiting";
    const r = ok(await s.op.request("msg.publish", { subject: "seat.b-two", body: "x" }));
    assert.equal(r["relayed"], true);
    assert.equal(s.store.cloudLines.outbox().length, 1);
  });

  // Fails if a person's message from the relay does not reach their seat as theirs, urgent and at the
  // end of the turn; or another user's is taken (a guardrail: the relay holds to it).
  it("from the relay: their own delivered, another's refused", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    await s.seat("b-dev");
    const id = "01JK0000000000000000000005";
    assert.deepEqual(receive(s, { ...person(BOB, id), urgent: true }, ["b-dev"]), []);
    const d = s.store.messaging.delivery(id, "b-dev");
    assert.deepEqual([d?.sender, d?.ceiling, d?.urgent], [`person:${BOB}`, "turn", true]);
    const other = "01JK0000000000000000000006";
    assert.deepEqual(receive(s, person(ALICE, other), ["b-dev"]), [
      { seat: "b-dev", reason: "not_allowed" },
    ]);
    assert.equal(s.store.getMessage(other), null);
  });

  // Fails if an answer from the relay is not kept for its person, is kept twice, wakes a seat, or is
  // another user's.
  it("an answer from the relay: kept once, for this user", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    await s.seat("b-dev");
    const id = "01JK0000000000000000000007";
    const m = relayed("b-two", id, ME);
    for (let i = 0; i < 2; i++) assert.deepEqual(receive(s, m, []), []);
    const got = ok(await s.op.request("msg.recent", { subject: ME }));
    assert.deepEqual(
      (got["messages"] as { id: string }[]).map((x) => x.id),
      [id],
    );
    assert.equal(s.store.events().filter((e) => e.message_id === id).length, 1);
    const theirs = "01JK0000000000000000000008";
    receive(s, relayed("a-open", theirs, "person.corp_3aalice"), []);
    assert.equal(s.store.getMessage(theirs), null);
  });

  // Fails if a device of the person skipped by the relay is not seen anywhere, or the seat is given a
  // notice of it (it can do nothing about it).
  it("a device skipped: in the run log", async (t) => {
    const limited_devices = [{ device: "desk", limited_by: "queue_messages" }, { device: 7 }];
    const s = await serve(t, { rules: DEFAULTS, answer: { accepted: true, limited_devices } });
    const dev = await s.seat("b-dev");
    ok(await dev.request("msg.publish", { subject: ME, body: "x" }));
    const events = () => s.store.events().filter((e) => e.type === "limited");
    await until(() => events().length > 0);
    assert.deepEqual(
      events().map((e) => [e.device, e.limited_by, e.seat, e.subject]),
      [["desk", "queue_messages", "b-dev", ME]],
    );
    assert.equal(s.store.messaging.queueOf("ops", "b-dev", ["queued"]).length, 0);
  });

  // Fails if who sent what a seat leaves behind is told otherwise than seat rm says before it asks
  // (4.13, #965): a sender on this computer is; one on another is not, nor is the hub.
  it("a seat gone with messages waiting: only senders here are told", async (t) => {
    const s = await serve(t, { rules: DEFAULTS });
    await s.seat("b-dev");
    const here = await s.seat("b-near");
    const own = ok(await here.request("msg.publish", { subject: "seat.b-dev", body: "near" }))[
      "id"
    ];
    const id = "01JK0000000000000000000009";
    assert.deepEqual(receive(s, relayed("b-two", id, "seat.b-dev"), ["b-dev"]), []);
    assert.equal(s.store.messaging.queueOf("ops", "b-dev", ["queued"]).length, 2);
    const asked: [string, unknown][] = [];
    const request = s.link.request;
    s.link.request = async (op: string, p: Record<string, unknown> = {}) => {
      asked.push([op, p]);
      return request(op, p);
    };
    ok(await s.op.request("seat.unregister", { seat: "b-dev" }));
    const told = s.store.messaging
      .queueOf("ops", "b-near", ["queued"])
      .map((d) => s.store.getMessage(d.messageId)?.body ?? "");
    assert.equal(told.length, 1);
    assert.match(told[0] ?? "", new RegExp(`^message ${own} was not delivered`));
    assert.ok(!JSON.stringify(asked).includes(id));
  });
});
