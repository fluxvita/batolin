import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { endingIn, endingOn, endingSaid } from "../src/cli/invitations-end.ts";
import { RequestError } from "../src/client.ts";
import { hub, idOf } from "./hub/admission-rig.ts";
import { result } from "./hub/lan-rig.ts";

// The invitations that end with a hub's certificate, told to the administrator (5.11, 0063). The
// commands that say so are run in test/e2e/hub-restored.test.ts.

describe("the invitations that end with a hub's certificate", () => {
  // Fails if one that is good is left out, or one that is over, or is for a computer of one's own,
  // is told of as if somebody waited.
  it("those that are good, asked of the hub and read from its directory alike", async (t) => {
    const h = await hub(t);
    const ask = async (op: string) => result(await h.ch.ask(op));
    assert.deepEqual([await endingOn(ask), endingIn(h.r.dir, h.now())], [[], []]);
    await idOf(h);
    const gone = await idOf(h, { name: "cora" });
    result(await h.ch.ask("admission.cancel", { invite: gone }));
    await idOf(h, { name: "ann" });
    result(await h.ch.ask("admission.create", { kind: "own", line: "team" }));
    const good = ["bob", "ann"].map((name) => ({ name, line: "team" }));
    assert.deepEqual(await endingOn(ask), good);
    assert.deepEqual(endingIn(h.r.dir, h.now()), good);
    assert.deepEqual(endingIn(h.r.dir, h.now() + 25 * 3600_000), [], "their time over");
  });

  // Fails if a hub of an earlier batolin is said to have invitations that nobody ever made; or if
  // one that did not say, or cannot be read, passes for one that has none.
  it("none where there is no such thing; not known where the hub does not say", async (t) => {
    const no = (code: string) => () => Promise.reject(new RequestError({ code, message: "no" }));
    assert.deepEqual(await endingOn(no("unknown_op")), []);
    for (const code of ["offline", "internal"]) assert.equal(await endingOn(no(code)), null, code);
    assert.equal(await endingOn(() => Promise.reject(new Error("the connection went"))), null);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-ending-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    assert.equal(endingIn(dir, 0), null, "no storage");
    const path = join(dir, "control.db");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE devices (id TEXT)");
    db.close();
    assert.deepEqual(endingIn(dir, 0), [], "an earlier one's");
    writeFileSync(path, "nothing that is a database, though long enough to be one");
    assert.equal(endingIn(dir, 0), null, "not to be read");
  });

  // Fails if nothing to say is said, or a name could pass for batolin's own words.
  it("said in both languages, and not at all when there is none", () => {
    const two = [
      { name: "bob", line: "team" },
      { name: "ann\u001b[2J", line: "docs" },
    ];
    assert.deepEqual(endingSaid([], "en"), []);
    const [en, ...more] = endingSaid(two, "en");
    assert.equal(more.length, 0);
    assert.match(String(en), /^Invitations not used yet end with this, .*: bob \(team\), ann/);
    assert.ok(!String(en).includes("\u001b"));
    assert.match(String(endingSaid(two.slice(0, 1), "zh")), /要重新发：bob（team）$/);
    // From a backup's file: it cannot be known whose, and it is said all the same.
    assert.match(
      String(endingSaid(null, "en")),
      /^Invitations sent before and not used yet end with this:/,
    );
  });
});
