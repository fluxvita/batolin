// A credential issued again to a seat whose instance goes on (4.11): which are valid, and when each
// goes.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { Store } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";

const HOST = "dsh";
const CAPS = { push: ["turn" as const], take: [], confirms: false };

function opened(t: TestContext): Store {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-again-")));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => {
    store.close();
    removeTree(dir);
  });
  return store;
}

function seat(t: TestContext, name = "dev", store = opened(t)) {
  const { identities } = store;
  const start = (resume: { sessionId: string } | null = null, sessionId = `s-${name}`) => {
    const l = identities.issueLaunchCredential("team", name, resume);
    identities.bindStarted(l.launch, { host: HOST, sessionId, pid: null, capabilities: CAPS });
    return l;
  };
  const first = start();
  const gone: string[] = [];
  identities.onRevoked = (ids) => gone.push(...ids);
  return {
    ...{ store, identities, start, first, gone },
    again: () => identities.issueCredentialAgain("team", name),
    used: (ref: string) => identities.credentialUsed("team", name, ref, false),
    done: (ref: string) => identities.credentialUsed("team", name, ref, true),
    seq: () => identities.seat("team", name)?.instance?.seq as number,
    valid: (...all: { credential: string }[]) =>
      all.map((c) => identities.verifyCredential(c.credential) !== null),
  };
}

describe("a credential issued again (4.11)", () => {
  // Fails if the one a batch may still run with goes before a batch with the new one is over, or
  // stays after that.
  it("the one before stays until a batch with the new one ended as it should", (t) => {
    const s = seat(t);
    const a = s.again();
    assert.deepEqual(s.valid(s.first, a), [true, true]);
    s.used(a.ref);
    assert.deepEqual(s.valid(s.first, a), [true, true], "went in, and is not over");
    s.done(a.ref);
    assert.deepEqual(s.valid(s.first, a), [false, true]);
    assert.equal(s.gone.length, 1);
  });

  // Fails if more than two are ever valid; if the one the session last had goes for one that no
  // batch went in with, as when the batch before still has the session; or if a used one is taken
  // for unused after this process began anew.
  it("again before it was used: that one goes; again after: the first goes", (t) => {
    const s = seat(t);
    const [a, b] = [s.again(), s.again()];
    assert.deepEqual(s.valid(s.first, a, b), [true, false, true]);
    s.used(b.ref);
    const c = s.again();
    assert.deepEqual(s.valid(s.first, a, b, c), [false, false, true, true]);
    s.done(c.ref);
    assert.deepEqual(s.valid(s.first, a, b, c), [false, false, false, true]);
  });

  // Fails if a batch that ends once its adapter has come again, with the one it was begun with,
  // takes away the one issued since: the seat would be known by nothing from then on.
  it("a batch that ends late takes away what is older than its own alone", (t) => {
    const s = seat(t);
    const a = s.again();
    s.used(a.ref);
    const b = s.again();
    s.done(a.ref);
    assert.deepEqual(s.valid(s.first, a, b), [false, true, true]);
    s.used(b.ref);
    s.done(b.ref);
    assert.deepEqual(s.valid(a, b), [false, true]);
  });

  // Fails if the row that says one was used passes for a launch: a late `started`, a resume and the
  // seat's session go by the latest of those.
  it("is no launch: the seat's latest stays the one it was, and a resume goes on", (t) => {
    const s = seat(t);
    const a = s.again();
    s.used(a.ref);
    assert.equal(s.identities.latestLaunch("team", "dev")?.id, s.first.launch);
    assert.equal(s.identities.launched(s.seq()), true);
    const next = s.start({ sessionId: "s-dev" });
    assert.equal(s.identities.latestLaunch("team", "dev")?.id, next.launch);
    assert.deepEqual(s.valid(s.first, a, next), [false, false, true]);
  });

  // Fails if one waiting for its launch to be bound is taken away by a batch that ends meanwhile.
  it("that of a launch that may still start stays", (t) => {
    const s = seat(t);
    const a = s.again();
    const out = s.identities.issueLaunchCredential("team", "dev", { sessionId: "s-dev" });
    s.done(a.ref);
    assert.deepEqual(s.valid(s.first, a, out), [false, true, true]);
  });

  // Fails if one outlives what it was issued for, whether it was used or not.
  for (const [what, over] of [
    ["the instance ends", (s) => s.identities.endInstance(s.seq())],
    [
      "the seat is given to another session",
      (s) => s.identities.revokeSeatCredentials("team", "dev"),
    ],
    ["the seat begins anew", (s) => s.start(null, "s-other")],
  ] as [string, (s: ReturnType<typeof seat>) => void][])
    it(`${what}: both go`, (t) => {
      for (const used of [false, true]) {
        const s = seat(t);
        const a = s.again();
        if (used) s.done(a.ref);
        over(s);
        assert.deepEqual(s.valid(s.first, a), [false, false], `used: ${used}`);
      }
    });

  // Fails if a seat that never had one issued again loses its own as its instance ends: a resume
  // goes on with it (4.2).
  it("none issued again: the seat's own stays when its instance ends", (t) => {
    const s = seat(t);
    s.identities.endInstance(s.seq());
    assert.deepEqual(s.valid(s.first), [true]);
  });

  // Fails if a name that is another seat's, no one's, or of one that went, takes any away.
  it("a name that is not the seat's is nothing", (t) => {
    const store = opened(t);
    const s = seat(t, "dev", store);
    const other = store.identities.issueLaunchCredential("team", "other", null);
    const a = s.again();
    for (const ref of ["", "x", other.credential.split(".")[1] as string]) s.done(ref);
    assert.deepEqual(s.valid(s.first, a, other), [true, true, true]);
    const b = s.again();
    s.done(a.ref);
    assert.deepEqual(s.valid(s.first, a, b), [true, false, true], "one that went");
  });
});
