// What the local process puts into each registration's parts (process.ts), with two of them (decision
// 0043, #529): left out of one, or of both, nothing throws, and what it is for just does not happen.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { hubsOver } from "./two-hubs.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

/** Lines alpha on the first hub, beta on the second, and w in use here on each, on neither yet. */
async function serve(t: TestContext) {
  let two!: ReturnType<typeof hubsOver>;
  const w = await world(t, { version: 1 }, (store) => {
    two = hubsOver(t, store);
    const { cloudNames, declaredSeats, existingSeats, declaredHolds } = two.hubs;
    return {
      ...{ hubs: two.hubs, cloudNames, declaredSeats, existingSeats, declaredHolds },
      cloud: two.a.parts.cloud,
    };
  });
  const { identities } = w.store;
  const none = { host: null, sessionId: null, hostPid: null, hostStart: null };
  for (const line of ["alpha", "beta"])
    identities.newInstance(line, "w", "operator", DEFAULT_SEAT_CAPABILITIES, none);
  two.joined(two.a, "alpha");
  two.joined(two.b, "beta");
  const each = [
    { h: two.a, line: "alpha" },
    { h: two.b, line: "beta" },
  ];
  const queued = (line: string) => w.store.messaging.queueOf(line, "w", ["queued"]).length;
  return { ...w, ...two, each, queued };
}

describe("put into each registration's parts", () => {
  // Fails if a seat refused is not let go; or is while its name's lock is held: by a claim of it,
  // say, which would find its seat gone half way.
  it("letGo: under the name's lock", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      let free = () => {};
      let holding: Promise<void> | null = null;
      h.answer = () => {
        // Next in the lock, after the registration that is being answered.
        holding ??= s.hubs.cloudNames.locks.run(
          line,
          "w",
          () =>
            new Promise<void>((r) => {
              free = r;
            }),
        );
        return { ok: false, error: { code: "name_taken", message: "taken" } };
      };
      const { credential } = s.store.identities.issueCredential("seat", line, "w");
      const conn = await s.open({ credential });
      await h.parts.existingSeats.reconcile();
      await until(() => s.queued(line) === 1);
      // Told: from here on only the lock is waited for.
      ok(await conn.request("inbox.take", { at: "turn_start" }));
      await until(() => s.queued(line) === 0);
      await new Promise((r) => setTimeout(r, 200));
      assert.notEqual(s.store.identities.seat(line, "w"), null, `${line}: the lock is held`);
      free();
      await holding;
      await until(() => s.store.identities.seat(line, "w") === null);
    }
  });

  // Fails if the name of a seat no longer declared is given up while the seat is not done with
  // here (4.8: its last turn): another computer could take it meanwhile.
  it("endingHere: its name waits", async (t) => {
    const s = await serve(t);
    let ending = true;
    const { undeclared } = s.local as unknown as { undeclared: { pending: unknown } };
    undeclared.pending = (_line: string, name: string) => ending && name === "gone";
    for (const { h, line } of s.each) {
      s.store.cloudLines.addDeclared(line, "gone");
      const given = () => h.asked.filter((a) => a.startsWith("name.unregister"));
      ending = true;
      await h.parts.declaredSeats.reconcile();
      assert.deepEqual(given(), [], line);
      ending = false;
      await h.parts.declaredSeats.reconcile();
      assert.equal(given().length, 1, line);
    }
  });

  // Fails if an instance goes on under a name that is another holder's there, until the next pull.
  it("registered: an instance of another holder ends at once", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      h.answer = () => ({ ok: true, result: { holder: 5 } });
      const before = s.store.identities.seat(line, "w")?.instance;
      assert.equal(before?.ended, null);
      await h.parts.existingSeats.reconcile();
      const now = s.store.identities.seat(line, "w")?.instance;
      assert.ok(now?.seq !== before?.seq || now?.ended !== null, line);
    }
  });

  // Fails if a seat whose name does not get in is not told: it could not send, and not know why.
  it("retrying: told, whichever of the two registers it", async (t) => {
    const s = await serve(t);
    for (const { h, line } of s.each) {
      h.answer = () => ({ ok: false, error: { code: "internal", message: "no" } });
      await h.parts.existingSeats.reconcile();
      assert.equal(s.queued(line), 1, `${line}: a seat that was here`);
      s.config.seats.push({ line, name: "w" });
      await h.parts.declaredSeats.reconcile();
      assert.equal(s.queued(line), 2, `${line}: a declared one`);
    }
  });
});
