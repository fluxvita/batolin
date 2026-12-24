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
  "control.invites",
  "control.join_keys",
  // They join again.
  "control.lan_joins",
  // Learnt again from each hello.
  "control.lan_device_schemas",
  // The hand-over's own.
  "control.lan_handovers",
  "relay.meta",
  // Not on purpose: missed, and added with #526. Take it out of here then.
  "control.name_holds",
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
