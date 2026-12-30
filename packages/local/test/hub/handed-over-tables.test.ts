import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { removeTree } from "../helpers.ts";

/** What a hand-over leaves behind on purpose (5.11, HANDED_OVER's comment says why). */
const LEFT: readonly string[] = [
  // Tokens, and what only guards against floods.
  "control.access_tokens",
  "control.code_failures",
  "control.dpop_jti",
  "control.rate_counts",
  // Not used by a LAN hub.
  "control.device_authorizations",
  "control.join_keys",
  // They join again.
  "control.lan_joins",
  // They carry this hub's certificate, which the new hub does not have: it gives new ones.
  "control.lan_pair_codes",
  "control.lan_reset_codes",
  "control.lan_admissions",
  // Learnt again from each hello.
  "control.lan_device_schemas",
  // The hand-over's own.
  "control.lan_handovers",
  "relay.meta",
];

// Fails if a table of the hub's stores is neither handed over nor left behind by name: whoever adds
// one decides, and one forgotten would be lost to the new hub without a word.
it("every table of a hub is handed over, or left behind by name", async (t) => {
  // After start.ts, which it and storage.ts need loaded first (they import each other).
  const { HANDED_OVER } = await import("../../src/hub/lan/handover.ts");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-handed-")));
  chmodSync(dir, 0o700);
  t.after(() => removeTree(dir));
  const stores = openLanStores(dir);
  t.after(() => {
    stores.relay.close();
    stores.control.close();
  });
  const of = (name: string, db: DatabaseSync) =>
    (
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    ).map((r) => `${name}.${r.name}`);
  const there = [...of("control", stores.control), ...of("relay", stores.relay)].sort();
  const handed = HANDED_OVER.map((h) => `${h.db}.${h.table}`);
  assert.deepEqual([...new Set([...handed, ...LEFT])].sort(), there);
  assert.deepEqual(
    handed.filter((x) => LEFT.includes(x)),
    [],
    "one or the other",
  );
});

/**
 * What is handed over, and the hub's storage version that came with it. An older batolin refuses a
 * hand-over with a table it does not expect, and only after the hub has frozen; another version
 * is refused before (decision 0040). So when the list changes, a migration goes with it, one that
 * changes no table if need be (storage.ts NAME_HOLDS_HANDED_OVER), and both are written here.
 */
const SINCE = { core: 20, lan: 11, relay: 5 };
const LIST: readonly string[] = [
  "control.users",
  "control.user_ids",
  "control.lan_accounts",
  "control.lan_kept_names",
  "control.meta where key = 'lan_admin'",
  "control.devices",
  "control.confirm_keys",
  "control.lines",
  "control.line_rules",
  "control.collaborators",
  "control.invites",
  "control.lan_invite_opens",
  "control.lan_known_devices",
  "control.lan_admitted",
  "control.device_lines",
  "control.names",
  "control.name_holders",
  "control.name_holds",
  "control.removed_lines",
  "control.versions_floor",
  "control.subscriptions",
  "control.user_notices",
  "control.notice_counters",
  "control.notices_numbering",
  "control.device_notice_cursors",
  "control.proposals where state != 'pending'",
  "control.lan_rejoins",
  "relay.items",
  "relay.item_seats",
  "relay.sends",
  "relay.relay_devices",
  "relay.rejects",
  "relay.source_dedup",
];

// Fails if the list of what is handed over changes, a condition of it too, with nobody made to
// look at the version; or if the version written here is one the hub's storage does not have yet.
it("the list of what is handed over changes only with the storage's version", async () => {
  await import("../../src/hub/lan/start.ts");
  const { HANDED_OVER } = await import("../../src/hub/lan/handover.ts");
  const { hubSchema } = await import("../../src/hub/lan/hub-schema.ts");
  assert.deepEqual(
    HANDED_OVER.map((h) => `${h.db}.${h.table}${h.where === undefined ? "" : ` where ${h.where}`}`),
    LIST,
    "the list changed: add a migration to the hub's storage, then write both here",
  );
  const now = hubSchema();
  for (const chain of ["core", "lan", "relay"] as const) {
    assert.ok(now[chain] >= SINCE[chain], `${chain}: ${now[chain]}, here ${SINCE[chain]}`);
  }
});
