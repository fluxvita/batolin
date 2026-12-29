// A line shared with a collaborator, on a device of either, with a cloud that only answers: for the
// tests of what goes over it (6.1, 6.2).

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { CloudHandler, Link, LinkParams } from "../src/cloud/cloud-link.ts";
import { deviceKey } from "../src/device-key.ts";
import type { LocalProcess } from "../src/local/process.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store, StoredMessage } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { partsByLine } from "./by-line.ts";
import {
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";
import { ok } from "./world.ts";

export const ORIGIN = "https://batolin.example.com";
export const OTHER = "B".repeat(43);
export const ALICE = "corp:alice";
export const BOB = "corp:bob";
/** Bob's view of the line: version 3, his grant only (seats, and Threads under t.x). */
export const VIEW = {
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
export type Role = "collaborator" | "owner" | "alone";

/** Alice's rules: Bob's b-two may reach her a-dev, at most passive (6.2 open). */
export const OWNER_RULES = {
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

export async function serve(
  t: TestContext,
  o: {
    role?: Role;
    answer?: Record<string, unknown>;
    people?: boolean;
    parts?: boolean;
    rules?: object;
    /** config.json's `hours` (4.15). */
    hours?: object;
    /** The line's subscriptions, as the hub has them. */
    subscriptions?: { seat: string; subject: string }[];
    /** Further seats of the collaborator's, known on the owner's device. */
    others?: readonly string[];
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
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({ version: 1, seats, ...(o.hours === undefined ? {} : { hours: o.hours }) }),
    {
      mode: 0o600,
    },
  );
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
            ...["b-two", ...(o.others ?? [])].map((name) => ({
              ...{ kind: "seat" as const, name, device: null, holder: 1, user: BOB },
            })),
          ]
        : [mine("dev")],
    subscriptions: (o.subscriptions ?? []).map((s) => ({ ...s, fallback: false, static: false })),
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
  const seat = async (name: string, capabilities?: Capabilities) => {
    const r = ok(
      await op.request("seat.register", { name, ...(capabilities ? { capabilities } : {}) }),
    );
    const c = await sb.raw();
    conns.push(c);
    await c.hello({ credential: r["credential"] });
    return c;
  };
  const { outbox } = parts as unknown as ReturnType<typeof localParts>;
  return { local: local as unknown as LocalProcess, store, sent, seat, op, link, outbox };
}

/** A message the relay delivers, from `from` on `subject` (seat.b-dev by default). */
export const relayed = (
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
