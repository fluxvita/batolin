// The digests kept in the place of start.env's values (4.8, 4.11), and clearing the store of those
// that older versions kept. What the releases themselves wrote: e2e/upgrade-start-env.test.ts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import {
  digestWith,
  envEntries,
  specWithoutValues,
  withoutValues,
} from "../src/launcher/start-env.ts";
import { CLEAR_AT_ONCE_BYTES, ClearValues } from "../src/local/clear-values.ts";
import { localParts } from "../src/local/process.ts";
import { MIGRATIONS, START_VALUES_INDEX } from "../src/local/store/schema.ts";
import type { NotCleared } from "../src/local/store/start-values.ts";
import { Store } from "../src/local/store/store.ts";
import { migrate } from "../src/sqlite.ts";
import { identity, inProcessWithStore, removeTree, Sandbox } from "./helpers.ts";

const KEY = "made-up-key-0123456789abcdef";
const digest = digestWith(new Uint8Array(32));

function directory(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-values-")));
  t.after(() => removeTree(dir));
  return dir;
}

test("a digest: the name is in it, and the salt; directories are kept as they are", () => {
  assert.notEqual(digest("A_KEY", KEY), digest("B_KEY", KEY));
  assert.notEqual(digest("A_KEY", KEY), digestWith(new Uint8Array(32).fill(1))("A_KEY", KEY));
  // Not to be taken apart otherwise: "AB" + "C" is not "A" + "BC".
  assert.notEqual(digest("AB", "C"), digest("A", "BC"));
  const env = { Z_KEY: KEY, CODEX_HOME: "/c", TEMP: "/t" };
  assert.deepEqual(envEntries(env, digest), [
    ["CODEX_HOME", "/c"],
    ["TEMP", "/t"],
    ["Z_KEY", null, digest("Z_KEY", KEY)],
  ]);
});

test("what older versions kept, without its values; once more, nothing changes", () => {
  const old = JSON.stringify([
    "dsh",
    [],
    "/w",
    null,
    null,
    [
      ["A_KEY", KEY],
      ["TMP", "/t"],
    ],
    [],
    [],
  ]);
  const fingerprint = withoutValues(old, digest) ?? "";
  assert.ok(!fingerprint.includes(KEY) && fingerprint.includes("/t"));
  assert.equal(withoutValues(fingerprint, digest), fingerprint);
  const spec = JSON.stringify({ argv: [], env: { A_KEY: KEY, X_HOME: "/x" }, env_pass: [] });
  const kept = specWithoutValues(spec, old, digest) ?? "";
  assert.ok(!kept.includes(KEY) && kept.includes('"X_HOME":"/x"'));
  assert.equal(specWithoutValues(kept, fingerprint, digest), kept);
  // Without a fingerprint it is not known what batolin put in: no value but a directory's stays.
  assert.ok(!(specWithoutValues(spec, "broken", digest) ?? "").includes("/x"));
  for (const none of ["", "x", "{}", "[]", "[1,2,3,4,5,[6]]"])
    assert.equal(withoutValues(none, digest), null, none);
  for (const none of ["", "x", "[]", '{"env":[]}', '{"env":{"A":1}}'])
    assert.equal(specWithoutValues(none, old, digest), null, none);
});

/** A store of the version before, with a launch and a seat as they were then. */
function before(path: string, start: string, spec: string): void {
  const db = new DatabaseSync(path);
  migrate(db, path, MIGRATIONS.slice(0, START_VALUES_INDEX));
  db.prepare(
    `INSERT INTO launcher_launches (launch, line, name, kind, mode, start, requested, run_spec)
     VALUES ('L1', 'ops', 'dev', 'dsh', 'fresh', ?, 1, ?)`,
  ).run(start, spec);
  db.prepare(
    "INSERT INTO launcher_seats (line, name, last_session_id, last_start) VALUES ('ops', 'dev', 's', ?)",
  ).run(start);
  db.close();
}

// Fails if a record that cannot be read is left as it is, with what may be a key in it.
test("a record that cannot be read is emptied", (t) => {
  const path = join(directory(t), "local.db");
  before(path, `{"broken ${KEY}`, `also ${KEY}`);
  const store = Store.open(path);
  t.after(() => store.close());
  const launch = store.launcher.launch("L1");
  assert.deepEqual([launch?.start, launch?.runSpec], ["", null]);
  store.startValues.clear();
  assert.ok(!readFileSync(path, "latin1").includes(KEY));
});

test("a new store has nothing to clear; one with no room is told, and cleared when there is", (t) => {
  const dir = directory(t);
  const fresh = Store.open(join(dir, "new.db"));
  t.after(() => fresh.close());
  assert.equal(fresh.startValues.toClear, false);
  const path = join(dir, "local.db");
  before(path, JSON.stringify(["dsh", [], "/w", null, null, [["A_KEY", KEY]], [], []]), "{}");
  const store = Store.open(path);
  const left = store.startValues.clear(() => 10);
  assert.ok(left?.why === "space" && left.mb >= 1, JSON.stringify(left));
  assert.deepEqual(store.startValues.notCleared, left);
  store.close();
  // At the next start.
  const again = Store.open(path);
  t.after(() => again.close());
  assert.equal(again.startValues.toClear, true);
  assert.equal(again.startValues.clear(), null);
  assert.equal(again.startValues.notCleared, null);
});

// Fails if everything is held up for it while a batch runs, with a store that takes long; or if it
// is never done.
test("cleared after the start; a large store once nothing is at work", async () => {
  const run = async (bytes: number, busy: boolean[], result: NotCleared | null) => {
    const said: string[] = [];
    let cleared = 0;
    const clear = () => {
      cleared++;
      return result;
    };
    const looks: boolean[] = [];
    const c = new ClearValues({
      values: { toClear: true, bytes, clear, notCleared: result },
      busy: () => {
        const b = busy.shift() ?? false;
        looks.push(b);
        return b;
      },
      ...{ log: (l: string) => said.push(l), afterMs: 1, againMs: 1 },
    });
    c.start();
    while (said.length === 0) await new Promise((r) => setTimeout(r, 1));
    c.stop();
    return { said: said[0], cleared, looks };
  };
  const small = await run(CLEAR_AT_ONCE_BYTES, [true], null);
  assert.deepEqual([small.cleared, small.looks], [1, []]);
  const large = await run(CLEAR_AT_ONCE_BYTES + 1, [true, true, false], null);
  assert.deepEqual([large.cleared, large.looks], [1, [true, true, false]]);
  assert.match((await run(1, [], { why: "space", mb: 30 })).said ?? "", /30 MB free are needed$/);
});

// Fails if a command given while the store is written anew, which holds the local process up, is
// refused or gives up: it is to be answered late. The time is that of a store of 150 MB.
test("while it is cleared: a look and a write wait, and are answered", async (t) => {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const op = await sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply())["ok"], true);
  assert.equal((await op.request("seat.register", { name: "dev" }))["ok"], true);
  const store = local.store as Store;
  // A person's, without what a session this test may be run from has in its environment.
  const { PATH, HOME, BATOLIN_HOME } = sb.env();
  const env = { PATH, HOME, BATOLIN_HOME };
  const cli = join(import.meta.dirname, "../src/cli/main.ts");
  const run = (args: string[]) => {
    const child = spawn(process.execPath, [cli, ...args], { env, stdio: "pipe" });
    let out = "";
    for (const from of [child.stdout, child.stderr]) from.on("data", (d) => (out += d));
    child.stdin.end();
    return new Promise<[code: number | null, out: string, at: number]>((r) =>
      child.on("close", (code) => r([code, out, Date.now()])),
    );
  };
  let from = 0;
  const clear = new ClearValues({
    values: {
      ...{ toClear: true, bytes: 1, notCleared: null },
      clear: () => {
        from = Date.now();
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_500);
        return store.startValues.clear();
      },
    },
    // Before either can have asked: node alone takes longer to start.
    ...{ busy: () => false, log: () => {}, afterMs: 20 },
  });
  t.after(() => clear.stop());
  const asked = [run(["status"]), run(["seat", "register", "late"])];
  clear.start();
  const [status, wrote] = await Promise.all(asked);
  // Each answered only after it was held up: one answered before says nothing.
  for (const [what, r] of Object.entries({ status, wrote }))
    assert.ok(from > 0 && (r?.[2] ?? 0) - from >= 2_500, `${what} was answered before`);
  assert.deepEqual([status?.[0], wrote?.[0]], [0, 0], `${status?.[1]}\n${wrote?.[1]}`);
  assert.match(status?.[1] ?? "", /dev/);
  assert.notEqual(store.identities.seat("default", "late"), null);
});
