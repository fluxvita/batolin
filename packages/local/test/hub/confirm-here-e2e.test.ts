import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { DEVICE_KEY_FILE } from "../../src/device-key.ts";
import { hubDir, hubStatus } from "../../src/hub/lan/control.ts";
import { computer } from "./lan-network.ts";

// 4.13 "局域网上交了就当场确认" on a real LAN hub (hub start's own process): a line made through
// cloud.propose (its confirm_by saying who confirms) and confirmed with batolin confirm, the
// device in it (line.create's joining); then batolin rules push confirms its rule change right
// there with --passphrase-file, and without one out of a terminal only says how.

const RULES = { version: 1, seats: [{ match: ["alice"], publish: { deny: ["t.e2e.deny.>"] } }] };

describe("confirmed on the spot on a real LAN hub (4.13)", () => {
  // Fails if the hub's confirm_by is not passed on to cloud.propose's caller, rules push with a
  // passphrase file does not confirm its proposal there (the rules in effect then), or without
  // one it confirms anyway, does not say who confirms it with batolin confirm <id>, or waits.
  it("rules push: confirmed here; no file, only said", { timeout: 180_000 }, async (t) => {
    const a = await computer(t, "box");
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

    const made = (await a.request("cloud.propose", {
      kind: "line.create",
      params: { name: "team", rules: '{"version": 1}' },
    })) as Record<string, unknown>;
    assert.deepEqual(made["confirm_by"], { account: "lan:julian", device_name: null });
    const id = made["proposal_id"] as string;
    const confirmed = await a.cli(["confirm", id, "--passphrase-file", a.passFile]);
    assert.equal(confirmed.code, EXIT.ok, confirmed.stderr);
    // In team once the hub's lines.changed reaches the local process: rules pull works then.
    let pulled = await a.cli(["rules", "pull", "team"]);
    for (let n = 0; pulled.code !== EXIT.ok && n < 80; n++) {
      await new Promise((r) => setTimeout(r, 250));
      pulled = await a.cli(["rules", "pull", "team"]);
    }
    assert.equal(pulled.code, EXIT.ok, pulled.stderr);
    const draft = join(a.home, "lines", "team", "rules.json");
    writeFileSync(draft, `${JSON.stringify(RULES, null, 2)}\n`);
    const pushed = await a.cli(["rules", "push", "team", "--passphrase-file", a.passFile]);
    assert.equal(pushed.code, EXIT.ok, pushed.stderr);
    assert.doesNotMatch(pushed.stderr, /batolin confirm/);
    // In effect: pulled back as the draft.
    assert.equal((await a.cli(["rules", "pull", "team"])).code, EXIT.ok);
    assert.deepEqual(JSON.parse(readFileSync(draft, "utf8")), RULES);

    // Without a passphrase file, out of a terminal: submitted, said who confirms it and how, not
    // waited for (4.13): exit 0, pending.
    writeFileSync(draft, `${JSON.stringify({ version: 1 }, null, 2)}\n`);
    const left = await a.cli(["rules", "push", "team", "--json"]);
    assert.equal(left.code, EXIT.ok, left.stderr);
    assert.match(
      left.stderr,
      /To be confirmed by lan:julian on one of its devices, who runs: batolin confirm [A-Za-z0-9_-]{22}/,
    );
    assert.deepEqual(JSON.parse(left.stdout.trim().split("\n").at(-1) as string), {
      state: "pending",
      proposal_id: (/batolin confirm ([A-Za-z0-9_-]{22})/.exec(left.stderr) as RegExpExecArray)[1],
      confirm_by: { account: "lan:julian", device_name: null },
    });
  });

  // Fails if device reset-key, confirming on the spot the revocation of this very device, takes
  // the connection the revocation ends for a failure (the answer lost: offline) instead of
  // waiting for the revocation and going on: one run, exit 0, the device key replaced.
  it("device reset-key: one run, the key replaced", { timeout: 180_000 }, async (t) => {
    const a = await computer(t, "box");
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
    const status = await hubStatus(hubDir(a.home));
    assert.ok(status?.running);
    const b = await computer(t, "laptop");
    const approvals: Promise<Record<string, unknown>>[] = [];
    const joined = await b.cli(
      [
        "device",
        "join",
        "--lan",
        `127.0.0.1:${status.port}`,
        "--account",
        "lan:julian",
        "--name",
        "laptop",
        "--passphrase-file",
        b.passFile,
        "--timeout",
        "30",
        "--json",
      ],
      {
        onLine: (line) => {
          const f = JSON.parse(line) as Record<string, unknown>;
          if (f["state"] === "pending") approvals.push(a.approve(f["user_code"] as string));
        },
      },
    );
    assert.equal(joined.code, EXIT.ok, joined.stderr + joined.stdout);
    await Promise.all(approvals);
    assert.ok(await b.connected(), `laptop: ${b.cloudState()}`);
    const keyFile = join(b.home, DEVICE_KEY_FILE);
    const before = readFileSync(keyFile, "utf8");
    const reset = await b.cli([
      "device",
      "reset-key",
      "--passphrase-file",
      b.passFile,
      "--timeout",
      "30",
    ]);
    assert.equal(reset.code, EXIT.ok, reset.stderr);
    assert.notEqual(readFileSync(keyFile, "utf8"), before, "a new device key");
  });
});
