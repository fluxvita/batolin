import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { partiesOf, shared, whose } from "../src/cloud/parties.ts";
import type { CachedName, PulledSnapshot } from "../src/local/store/cloud-lines.ts";
import { Store } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";

// Whose a name on a cloud line is (6.1, 6.2; 5.10 sync.pull): the cache's names[].user, this
// device's own names its user's, anything else not known; and a line not shared goes the old way.

const alice = "corp:alice";
const bob = "corp:bob";

function cache(t: TestContext, self: string | null) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blparties-")));
  t.after(() => removeTree(dir));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  store.cloudLines.claim("https://a.example", "dev-1");
  if (self !== null) store.cloudLines.setSelfUser(self);
  return store.cloudLines;
}

const name = (n: string, user: string | undefined, device: string | null): CachedName => ({
  kind: "seat",
  name: n,
  device,
  holder: 1,
  ...(user === undefined ? {} : { user }),
});

function put(lines: Store["cloudLines"], s: Partial<PulledSnapshot>) {
  lines.setJoined(["ops"]);
  lines.put({
    line: "ops",
    version: 1,
    retention_days: 14,
    rulesText: "{}",
    rulesProblem: null,
    names: [],
    subscriptions: [],
    ...s,
  });
}

describe("whose a name is", () => {
  // Fails if, on the owner's device of a shared line, the owner's names are not null, a
  // collaborator's not that user, the device's own name not yet in the cache not the owner's,
  // or a name it does not know not undefined.
  it("the owner's device: by the cache's users", (t) => {
    const lines = cache(t, alice);
    put(lines, {
      view: "owner",
      owner: alice,
      collaborators: [{ user: bob, name: "Bob", prefix: "b-" }],
      names: [name("a-dev", alice, "dev-1"), name("b-dev", bob, null)],
    });
    const o = { lines, here: (_l: string, n: string) => n === "a-new" };
    assert.equal(shared(o, "ops"), true);
    assert.equal(whose(o, "ops", "a-dev"), null);
    assert.equal(whose(o, "ops", "b-dev"), bob);
    assert.equal(whose(o, "ops", "a-new"), null);
    assert.equal(whose(o, "ops", "x-dev"), undefined);
    assert.deepEqual(partiesOf(o, "ops"), { collaborators: [{ user: bob, prefix: "b-" }] });
  });

  // Fails if, on a collaborator's device, its own name not in the cache yet is not its user's,
  // or a name in a collaborator's prefix but not in the cache is taken as known (no prefix
  // reasoning: 5.10).
  it("a collaborator's device: its own names its user's; no prefix reasoning", (t) => {
    const lines = cache(t, bob);
    put(lines, {
      view: "collaborator",
      owner: alice,
      collaborators: [{ user: bob, name: "Bob", prefix: "b-" }],
      names: [name("b-dev", bob, "dev-1"), name("a-open", alice, null)],
    });
    const o = { lines, here: (_l: string, n: string) => n === "b-new" };
    assert.equal(whose(o, "ops", "b-new"), bob);
    assert.equal(whose(o, "ops", "b-other"), undefined);
    assert.equal(whose(o, "ops", "a-open"), null);
  });

  // Fails if a line not shared (no collaborators on the owner's device, a cloud before
  // collaborators, a line not on the cloud) does not take every name as the owner's.
  it("not shared: every name the owner's", (t) => {
    const lines = cache(t, alice);
    put(lines, { view: "owner", owner: alice, collaborators: [], names: [] });
    const o = { lines, here: () => false };
    assert.equal(shared(o, "ops"), false);
    assert.equal(whose(o, "ops", "anything"), null);
    assert.equal(whose(o, "elsewhere", "anything"), null);
    const old = cache(t, null);
    put(old, { names: [name("a-dev", undefined, "dev-1")] });
    assert.equal(shared({ lines: old }, "ops"), false);
    assert.equal(whose({ lines: old, here: () => false }, "ops", "zz"), null);
  });
});
