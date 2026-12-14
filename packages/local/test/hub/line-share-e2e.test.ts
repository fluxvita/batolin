import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { computer } from "./lan-network.ts";

// batolin line share and batolin device lines on a real LAN hub (hub start's own process), each
// confirmed on the spot with --passphrase-file (4.13), as a person uses them.

// This device's own line, its rules file written as a person would (indented by four).
const SHARED = '{\n    "version": 1\n}\n';
const CHANGED = { version: 1, seats: [{ match: ["alice"], publish: { deny: ["t.e2e.deny.>"] } }] };
const OTHER = '{\n    "version": 1,\n    "names": ["bob"]\n}\n';

describe("line share and device lines on a real LAN hub (4.13, 5.10)", () => {
  // Fails if line share does not put the line on the hub with this device in it, or rewrites the
  // rules file, or leaves it without the draft's base (a push needing a pull first); if device
  // lines does not list it, remove does not take the device out, add does not put it back; or a
  // file that is not the line's rules gets a base, or is rewritten, on joining (5.0).
  it("shared; listed; removed; added back", { timeout: 180_000 }, async (t) => {
    const a = await computer(t, "box");
    const file = join(a.home, "lines", "team", "rules.json");
    mkdirSync(join(a.home, "lines", "team"), { recursive: true, mode: 0o700 });
    writeFileSync(file, SHARED, { mode: 0o600 });
    const started = await a.cli([
      "hub",
      "start",
      "--listen",
      "127.0.0.1:0",
      "--admin",
      "julian",
      "--passphrase-file",
      a.passFile,
      "--same-user",
    ]);
    assert.equal(started.code, EXIT.ok, started.stderr);
    assert.ok(await a.connected(), `box: ${a.cloudState()}`);
    // Confirmed on the spot: decided at once, so a short --timeout fails by its exit code (not
    // the test's own timeout) if the command did not confirm it here.
    const pass = ["--passphrase-file", a.passFile, "--timeout", "10"];
    const listed = async () => {
      const r = await a.cli(["device", "lines", "--json"]);
      assert.equal(r.code, EXIT.ok, r.stderr);
      return (JSON.parse(r.stdout) as { lines: string[] }).lines;
    };
    assert.deepEqual(await listed(), []);

    const shared = await a.cli(["line", "share", "team", ...pass]);
    assert.equal(shared.code, EXIT.ok, shared.stderr);
    assert.doesNotMatch(shared.stderr, /batolin confirm/, "confirmed on the spot");
    assert.deepEqual(await listed(), ["team"]);
    assert.equal(readFileSync(file, "utf8"), SHARED, "the file as it was, byte for byte");
    // Shared again: on the hub already.
    const again = await a.cli(["line", "share", "team", ...pass]);
    assert.notEqual(again.code, EXIT.ok);
    assert.match(again.stderr, /on the hub already/);
    // Taking part already: adding it again is refused, nothing submitted.
    const twice = await a.cli(["device", "lines", "add", "team", ...pass]);
    assert.notEqual(twice.code, EXIT.ok);
    assert.match(twice.stderr, /takes part in team already/);
    // The draft is based on these rules once line share returns, as after rules pull: changed
    // and pushed at once, no pull first and no waiting.
    writeFileSync(file, `${JSON.stringify(CHANGED, null, 2)}\n`, { mode: 0o600 });
    const pushed = await a.cli(["rules", "push", "team", ...pass]);
    assert.equal(pushed.code, EXIT.ok, pushed.stderr);

    const removed = await a.cli(["device", "lines", "remove", "team", ...pass]);
    assert.equal(removed.code, EXIT.ok, removed.stderr);
    assert.deepEqual(await listed(), []);
    // Not taking part: removing it again is refused.
    const gone = await a.cli(["device", "lines", "remove", "team", ...pass]);
    assert.notEqual(gone.code, EXIT.ok);
    assert.match(gone.stderr, /does not take part in team/);

    // Back in, the rules file there not the line's rules: left as it is, no base (5.0).
    writeFileSync(file, OTHER, { mode: 0o600 });
    const added = await a.cli(["device", "lines", "add", "team", ...pass]);
    assert.equal(added.code, EXIT.ok, added.stderr);
    assert.deepEqual(await listed(), ["team"]);
    // Its rules pulled when add returns (the cloud's in effect), the file untouched.
    assert.equal(readFileSync(file, "utf8"), OTHER);
    const refused = await a.cli(["rules", "push", "team", ...pass]);
    assert.notEqual(refused.code, EXIT.ok);
    assert.match(refused.stderr, /rules pull/);
  });

  // Fails if a device.lines confirmed after the device's lines changed is performed (0029): here
  // the device took part in another line meanwhile, which the old whole list would have left.
  it("device lines add confirmed after the lines changed: lines_changed", {
    timeout: 180_000,
  }, async (t) => {
    const a = await computer(t, "box");
    for (const line of ["team", "other"]) {
      mkdirSync(join(a.home, "lines", line), { recursive: true, mode: 0o700 });
      writeFileSync(join(a.home, "lines", line, "rules.json"), SHARED, { mode: 0o600 });
    }
    const started = await a.cli([
      "hub",
      "start",
      "--listen",
      "127.0.0.1:0",
      "--admin",
      "julian",
      "--passphrase-file",
      a.passFile,
      "--same-user",
    ]);
    assert.equal(started.code, EXIT.ok, started.stderr);
    assert.ok(await a.connected(), `box: ${a.cloudState()}`);
    const pass = ["--passphrase-file", a.passFile, "--timeout", "10"];
    assert.equal((await a.cli(["line", "share", "team", ...pass])).code, EXIT.ok);
    assert.equal((await a.cli(["device", "lines", "remove", "team", ...pass])).code, EXIT.ok);
    // Submitted against no lines, not confirmed (no passphrase file, out of a terminal): left
    // pending, not waited for (4.13).
    const left = await a.cli(["device", "lines", "add", "team", "--timeout", "1"]);
    assert.equal(left.code, EXIT.ok, left.stderr);
    const id = /batolin confirm ([A-Za-z0-9_-]{22})/.exec(left.stderr)?.[1];
    assert.ok(id, left.stderr);
    // Meanwhile the device takes part in another line.
    assert.equal((await a.cli(["line", "share", "other", ...pass])).code, EXIT.ok);
    const late = await a.cli(["confirm", id, "--passphrase-file", a.passFile, "--json"]);
    assert.notEqual(late.code, EXIT.ok);
    assert.match(late.stdout + late.stderr, /lines_changed/);
    const r = await a.cli(["device", "lines", "--json"]);
    assert.deepEqual((JSON.parse(r.stdout) as { lines: string[] }).lines, ["other"], "other kept");
  });
});
