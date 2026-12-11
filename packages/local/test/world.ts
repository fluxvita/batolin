// A local process wired to its rules file, with seats and sources to connect as: shared by the
// messaging tests (messages, queries).

import assert from "node:assert/strict";
import { mkdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { fileParts, openFileStores, type Registry } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox, writeFileSync } from "./helpers.ts";

const RULES = "lines/default/rules.json";

/** A local process wired to its rules file, with seats and sources to connect as. */
export async function world(
  t: TestContext,
  rules: Record<string, unknown> = { version: 1 },
  /** More of the process's parts, or a function of its store giving them. */
  extra: Partial<Registry> | ((store: Store) => Partial<Registry>) = {},
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  let generation = 0;
  const writeRules = (doc: Record<string, unknown>) => {
    const path = join(sb.home, RULES);
    writeFileSync(path, JSON.stringify(doc), { mode: 0o600 });
    // A distinct mtime each time, so the change is seen even within one clock tick.
    const at = new Date(Date.now() + 1000 * ++generation);
    utimesSync(path, at, at);
  };
  writeRules(rules);
  const local = inProcessWithStore(t, sb, (store) => ({
    ...fileParts(openFileStores(sb.home, store, () => {})),
    ...(typeof extra === "function" ? extra(store) : extra),
  }));
  await local.start(identity(sb.home));
  const store = local.store;
  assert.ok(store);
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  /** Registers a seat (with these capabilities) and connects as it. */
  const seat = async (name: string, caps: Capabilities = DEFAULT_SEAT_CAPABILITIES) => {
    store.identities.newInstance("default", name, "operator", caps, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    const { credential } = store.identities.issueCredential("seat", "default", name);
    return open({ credential });
  };
  const source = async (name: string) => {
    const { credential } = store.identities.issueCredential("source", "default", name);
    return open({ credential });
  };
  return { sb, local, store, open, seat, source, writeRules };
}

export const ok = (r: Record<string, unknown>, why = "") => {
  assert.equal(r["ok"], true, `${why} ${JSON.stringify(r)}`);
  return r["result"] as Record<string, unknown>;
};
export const code = (r: Record<string, unknown>) =>
  (r["error"] as Record<string, unknown> | undefined)?.["code"];

export const GH = { gh: { publish: ["t.gh.>"] } };
