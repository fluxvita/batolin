// The relay tests' rig: a control plane and a relay on fresh stores, and envelopes.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ControlPlane, type ControlView } from "@fluxvita/batolin/src/hub/control/plane.ts";
import { Relay } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { ulid } from "@fluxvita/batolin/src/ulid.ts";
import { openStores } from "../src/storage.ts";

export const A1 = { device: "a1", user: "alice" };
export const A2 = { device: "a2", user: "alice" };
export const B1 = { device: "b1", user: "bob" };
export const NOW = Date.parse("2026-12-05T10:00:00.000Z");

/**
 * A control plane and a relay on fresh stores. alice has a1 (seat dev) and a2 (seat ops); bob's
 * b1 (seat bobs) is on the line too: bob is a collaborator with the prefix bobs (6.1), nothing
 * opened to or from him.
 */
export function rig(
  t: TestContext,
  rules: object = { version: 1 },
  o: {
    inflight?: number;
    view?: (cp: ControlPlane) => ControlView;
    paused?: () => boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "bl-relay-"));
  let stores = openStores(dir);
  t.after(() => {
    stores.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let clock = NOW;
  const now = () => clock;
  let cp = new ControlPlane({ db: stores.control, now, log: () => {} });
  let starts = 0;
  const make = () =>
    new Relay({
      db: stores.relay,
      view: o.view === undefined ? cp : o.view(cp),
      now,
      epoch: `e${++starts}`,
      log: () => {},
      ...(o.inflight === undefined ? {} : { inflight: o.inflight }),
      ...(o.paused === undefined ? {} : { paused: o.paused }),
    });
  let relay = make();
  cp.addUser("alice");
  cp.addUser("bob");
  cp.addDevice({ id: "a1", user: "alice", name: "laptop" });
  cp.addDevice({ id: "a2", user: "alice", name: "desktop" });
  cp.addDevice({ id: "b1", user: "bob", name: "bobs" });
  cp.createLine("alice", { name: "team", rules: JSON.stringify(rules) });
  cp.setDeviceLines("a1", ["team"]);
  cp.setDeviceLines("a2", ["team"]);
  // bob a collaborator of team with the prefix bobs (6.1), his b1 on the line.
  stores.control
    .prepare(
      `INSERT INTO user_identities (user_id, issuer, subject, provider, email_verified, orgs, last_login)
       VALUES ('bob', 'https://idp.example.com', 'bob', 'corp', 0, '[]', 0)`,
    )
    .run();
  // Who bob is in the rules (the core's user_ids, as a login writes it).
  stores.control
    .prepare("INSERT INTO user_ids (user_id, stable, name) VALUES ('bob', 'corp:bob', NULL)")
    .run();
  stores.control
    .prepare(
      "INSERT INTO collaborators (line, user_id, prefix, added) VALUES ('team', 'bob', 'bobs', 'x')",
    )
    .run();
  stores.control.prepare("INSERT INTO device_lines (device, line) VALUES ('b1', 'team')").run();
  cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
  cp.nameRegister(A2, { line: "team", kind: "seat", name: "ops" });
  cp.nameRegister(B1, { line: "team", kind: "seat", name: "bobs" });
  return {
    /** Moves the clock (both the control plane's and the relay's). */
    at(ms: number) {
      clock = ms;
    },
    get cp() {
      return cp;
    },
    get relay() {
      return relay;
    },
    db: () => stores.relay,
    control: () => stores.control,
    /** The queue items of `device`, in order. */
    items(device: string) {
      return (
        stores.relay
          .prepare("SELECT seq, kind, payload FROM items WHERE device = ? ORDER BY seq")
          .all(device) as { seq: number; kind: string; payload: string }[]
      ).map((r) => ({ seq: Number(r.seq), kind: r.kind, ...(JSON.parse(r.payload) as object) }));
    },
    /** Closes and opens both databases again, as a restart of the cloud would (a new epoch). */
    reopen() {
      stores.close();
      stores = openStores(dir);
      cp = new ControlPlane({ db: stores.control, now, log: () => {} });
      relay = make();
    },
  };
}

/** An envelope from a1's seat dev; `over` replaces fields (undefined removes one). */
export function env(over: Record<string, unknown> = {}): Record<string, unknown> {
  const e: Record<string, unknown> = {
    id: ulid(NOW),
    line: "team",
    ts: "2026-12-05T09:59:00.000Z",
    subject: "seat.ops",
    from: { kind: "seat", name: "dev", instance: "1.3" },
    origin: "session",
    deliver: "now",
    reply_to: null,
    refs: [],
    body: "hello",
    sig: null,
    ...over,
  };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return e;
}

export const reason = (r: { accepted: boolean; reason?: string }) =>
  r.accepted ? "accepted" : r.reason;
