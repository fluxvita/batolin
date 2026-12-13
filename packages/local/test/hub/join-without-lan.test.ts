import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubDir, hubStatus } from "../../src/hub/lan/control.ts";
import { computer, newHubPlace } from "./lan-network.ts";

// device join <address> without --lan (5.11): the public flow, TLS checking the certificate as it
// always does. A LAN hub's self-signed certificate fails it, with the hint to add --lan; the LAN
// flow is never taken on a TLS failure. On loopback only.

describe("device join without --lan, to a LAN hub (5.11)", () => {
  // Fails if a LAN hub's self-signed certificate is not said to mean "add --lan", or anything is
  // written (cloud.json); or the hint is given for an address not reached at all.
  it("refused, with the hint to add --lan; nothing written", { timeout: 120_000 }, async (t) => {
    const box = await computer(t, "box");
    const started = await box.cli([
      "hub",
      "start",
      "--listen",
      "127.0.0.1:0",
      "--admin",
      "julian",
      "--passphrase-file",
      box.passFile,
      "--same-user",
    ]);
    assert.equal(started.code, EXIT.ok, started.stderr);
    const port = (await hubStatus(hubDir(box.home)))?.port as number;
    const laptop = await computer(t, "laptop");
    const refused = await laptop.cli(["device", "join", `https://127.0.0.1:${port}`]);
    assert.notEqual(refused.code, EXIT.ok);
    assert.match(refused.stderr, /if this is a LAN hub, add --lan/);
    assert.equal(laptop.cloudFile(), null, "nothing written");
    // Nothing listening there: not reached, no hint.
    const closed = (await newHubPlace()).port;
    const nowhere = await laptop.cli(["device", "join", `https://127.0.0.1:${closed}`]);
    assert.notEqual(nowhere.code, EXIT.ok);
    assert.doesNotMatch(nowhere.stderr, /add --lan/);
  });
});
