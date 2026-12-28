import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { MIGRATIONS, WHOSE_NAMES_INDEX } from "../src/local/store/schema.ts";
import { Store, type StoredMessage } from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";
import { Sandbox } from "./helpers.ts";

// Which hub a person named in the store is of: two hubs may each have a `lan:ann`, and what is kept
// of them outlasts the registration, and the line's place on it.

const TS = "2026-12-28T12:00:00.000Z";

function open(t: TestContext) {
  const path = new Sandbox(t).paths.store;
  const store = Store.open(path, { fullfsync: false });
  t.after(() => store.close());
  return { path, store };
}

/** Keeps a message ann wrote on `line`. */
function keep(store: Store, line: string): string {
  const message: StoredMessage = {
    ...{ id: ulid(), line, ts: TS, subject: "seat.dev" },
    from: { kind: "person", user: "lan:ann" },
    ...{ origin: "local", deliver: "auto", reply_to: null, refs: [], body: "hi", sig: null },
  };
  store.accept(message);
  return message.id;
}

/** `cloud` of a row, as it is in the file. */
function cloudOf(path: string, table: "messages" | "left_lines", key: string): unknown {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const by = table === "messages" ? "id" : "line";
    const row = db.prepare(`SELECT cloud FROM ${table} WHERE ${by} = ?`).get(key);
    assert.ok(row !== undefined, `${key} is in ${table}`);
    return row["cloud"];
  } finally {
    db.close();
  }
}

/** Two registrations, each on a line of its own; `here` is on none. */
function twoHubs(store: Store) {
  const first = store.cloudLines.of("");
  const second = store.cloudLines.of("second");
  first.claim("lan:net-1", "D1");
  first.setJoined(["team"]);
  second.claim("lan:net-2", "D2");
  second.setJoined(["ops"]);
  return { first, second };
}

describe("which hub a name in the store is of", () => {
  // Fails if a message is kept without the hub its line is on, with the first one's for a line of
  // another or of none, or if what is kept changes once the line is off that hub.
  it("a message: the hub its line was on as it was kept", (t) => {
    const { path, store } = open(t);
    const { first, second } = twoHubs(store);
    const [team, ops, here] = ["team", "ops", "here"].map((l) => keep(store, l)) as [
      string,
      string,
      string,
    ];
    const kept = () => [team, ops, here].map((id) => cloudOf(path, "messages", id));
    assert.deepEqual(kept(), ["lan:net-1", "lan:net-2", ""]);
    second.setJoined([]);
    first.clear();
    assert.deepEqual(kept(), ["lan:net-1", "lan:net-2", ""], "off both since");
    assert.equal(cloudOf(path, "messages", keep(store, "ops")), "", "on none now");
  });

  // Fails if whose line it was is kept without the hub that said so, or with another's.
  it("a line this user is no longer on: the hub that said so", (t) => {
    const { path, store } = open(t);
    twoHubs(store);
    store.lineRemovals.left({ line: "ops", owner: "lan:ann", at: 1 }, false, "second");
    store.lineRemovals.left({ line: "team", owner: "lan:ann", at: 1 }, false, "");
    assert.equal(cloudOf(path, "left_lines", "ops"), "lan:net-2");
    assert.equal(cloudOf(path, "left_lines", "team"), "lan:net-1");
  });

  // Fails if what was kept while a hub was known by its address is another hub's from when it is
  // known by its network.
  it("a hub known by its address before", (t) => {
    const { path, store } = open(t);
    const at = "https://192.0.2.1:7443";
    const lines = store.cloudLines;
    lines.claim(at, "D1");
    lines.setJoined(["team"]);
    const id = keep(store, "team");
    store.lineRemovals.left({ line: "old", owner: "lan:ann", at: 1 }, false, "");
    lines.claim("lan:net-1", "D1", at);
    assert.equal(cloudOf(path, "messages", id), "lan:net-1");
    assert.equal(cloudOf(path, "left_lines", "old"), "lan:net-1");
  });

  // Fails if the hub of what an earlier batolin kept is made up, as the one there is or as none.
  it("kept before this: not known, and not made up", (t) => {
    const path = new Sandbox(t).paths.store;
    const raw = new DatabaseSync(path);
    for (const m of MIGRATIONS.slice(0, WHOSE_NAMES_INDEX)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${WHOSE_NAMES_INDEX}`);
    raw.exec(
      `INSERT INTO start_values (id, salt, to_clear) VALUES (1, x'${"0".repeat(64)}', 0);
       INSERT INTO cloud_owners (hub, origin, device_id) VALUES ('', 'lan:net-1', 'D1');
       INSERT INTO messages (id, line, ts, subject, from_kind, from_name, origin, deliver, refs, body)
       VALUES ('M1', 'team', '${TS}', 'seat.dev', 'person', 'lan:ann', 'local', 'auto', '[]', 'hi');
       INSERT INTO left_lines (line, owner, at, quiet) VALUES ('old', 'lan:ann', 1, 0);`,
    );
    raw.close();
    const store = Store.open(path);
    t.after(() => store.close());
    assert.equal(cloudOf(path, "messages", "M1"), null);
    assert.equal(cloudOf(path, "left_lines", "old"), null);
    assert.equal(store.getMessage("M1")?.body, "hi");
    assert.deepEqual(store.lineRemovals.leftLines(), [{ line: "old", owner: "lan:ann", at: 1 }]);
  });
});
