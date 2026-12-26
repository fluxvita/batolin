// The values of start.env that releases up to 0.4.0 kept in the store (4.8, 4.11), after an upgrade:
// stores made by those releases' own code, with made-up keys in them.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { parseRunSpec } from "../../src/launcher/driver.ts";
import { startFingerprint } from "../../src/launcher/plan.ts";
import { Store } from "../../src/local/store/store.ts";
import { removeTree } from "../helpers.ts";
import { released, withoutTag } from "./release.ts";

const IN_USE = "made-up-key-of-a-seat-in-use-0123456789";
const DELETED = "made-up-key-of-a-seat-long-gone-9876543210";
const start = (env: Record<string, string>) => ({
  ...{ argv: ["dsh"], cwd: "/srv/app", permission_mode: "read-only", prompt: "p" },
  ...{ env, env_pass: ["LANG"], requires: [], options: {} },
});
const ENV = { DEEPSEEK_API_KEY: IN_USE, TMPDIR: "/srv/tmp" };

/** The store's files as bytes, in one string: a key is looked for wherever it may lie. */
const bytes = (path: string) =>
  ["", "-wal", "-shm"]
    .filter((s) => existsSync(path + s))
    .map((s) => readFileSync(path + s, "latin1"))
    .join("|");

/** A store of the release `tag`: a seat with a key, and one that had another and was forgotten. */
async function storeOf(t: TestContext, tag: string): Promise<string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-env-")));
  t.after(() => removeTree(dir));
  const src = released(dir, tag);
  const old = (await import(`${src}local/store/store.ts`)) as { Store: typeof Store };
  const plan = (await import(`${src}launcher/plan.ts`)) as {
    startFingerprint: (kind: string, s: unknown) => string;
  };
  const driver = (await import(`${src}launcher/driver.ts`)) as {
    runSpecOf: (s: unknown) => unknown;
  };
  const path = join(dir, "local.db");
  const store = old.Store.open(path);
  const add = (launch: string, seat: string, env: Record<string, string>, more = {}) => {
    const s = start(env);
    const fingerprint = plan.startFingerprint("dsh", s);
    store.launcher.addLaunch({
      ...{ launch, line: "ops", seat, kind: "dsh", mode: "fresh", resumeSession: null },
      ...{ start: fingerprint, requested: 1, firstLaunch: launch },
      // As it was launched: with the account's directory batolin put in (4.8).
      runSpec: JSON.stringify(driver.runSpecOf({ ...s, env: { ...env, ...more } })),
    });
    store.launcher.settle(launch, "started", 2, { instance: "1.1", sessionId: `s-${seat}` });
    store.launcher.updateSeat("ops", seat, {
      lastSession: { session_id: `s-${seat}`, start: fingerprint, first_launch: launch },
      lastLaunchStart: fingerprint,
    });
  };
  add("L1", "dev", ENV, { DSH_HOME: "/Users/alice/.dsh", OTHER_HOME: "/Users/alice/.other" });
  // Many, so that what goes leaves whole pages free.
  for (let i = 0; i < 200; i++) add(`G${i}`, `gone${i}`, { OLD_TOKEN: DELETED });
  for (let i = 0; i < 200; i++) {
    store.launcher.dropLaunch(`G${i}`);
    store.launcher.forgetSeat("ops", `gone${i}`);
  }
  store.close();
  return path;
}

for (const tag of ["v0.3.0", "v0.4.0"]) {
  // Fails if a key an older release kept is in the store's files after the upgrade, one of a seat
  // deleted long ago too; or if a seat whose start did not change no longer goes on in its session.
  it(`from ${tag}: no value is left in the files, and the seat is not changed`, {
    skip: withoutTag(tag),
  }, async (t) => {
    const path = await storeOf(t, tag);
    const before = bytes(path);
    assert.ok(before.includes(IN_USE) && before.includes(DELETED), "they were there");

    const store = Store.open(path);
    assert.equal(store.startValues.toClear, true);
    assert.equal(store.startValues.clear(), null);
    assert.equal(store.startValues.toClear, false);
    const after = bytes(path);
    assert.deepEqual([after.includes(IN_USE), after.includes(DELETED)], [false, false]);

    const now = startFingerprint("dsh", start(ENV), store.launcher.digest);
    const seat = store.launcher.seat("ops", "dev");
    assert.deepEqual(seat.lastSession, { session_id: "s-dev", start: now, first_launch: "L1" });
    assert.equal(seat.lastLaunchStart, now);
    const launch = store.launcher.launch("L1");
    assert.equal(launch?.start, now);
    const spec = parseRunSpec(launch?.runSpec ?? null);
    // Directories stay: the sandbox's, and the account's batolin had put in, whatever its name.
    assert.deepEqual(spec?.env, {
      ...{ TMPDIR: "/srv/tmp", DSH_HOME: "/Users/alice/.dsh", OTHER_HOME: "/Users/alice/.other" },
    });
    assert.deepEqual(spec?.env_digests, {
      DEEPSEEK_API_KEY: store.launcher.digest("DEEPSEEK_API_KEY", IN_USE),
    });
    assert.deepEqual([spec?.argv, spec?.cwd, spec?.env_pass], [["dsh"], "/srv/app", ["LANG"]]);
    store.close();
    assert.equal(bytes(path).includes(IN_USE), false);

    // Opened again: the same salt, nothing more to do.
    const again = Store.open(path);
    t.after(() => again.close());
    assert.equal(again.launcher.digest("A", "b"), store.launcher.digest("A", "b"));
    assert.equal(again.startValues.toClear, false);
  });
}
