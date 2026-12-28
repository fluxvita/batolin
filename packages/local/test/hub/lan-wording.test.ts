// What a person reads on a LAN hub says "the hub" (cloud/deployment.ts): never the cloud, its
// pages, passkeys or the device code flow, which a LAN hub does not have; a public deployment's
// text is as it was. Loopback only, nothing multicast (lan-network.ts).

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { noticesText } from "../../src/cli/notices.ts";
import { upstreamOf } from "../../src/cloud/deployment.ts";
import { type Computer, computer, freePort, joinTo } from "./lan-network.ts";

/** What a LAN hub's text never says. */
const NOT_ON_A_LAN = [
  /cloud's pages/,
  /passkey/i,
  /device code flow/,
  /\bthe cloud\b/,
  /a cloud\b(?! or)/,
];

function lanSays(text: string, what: string): void {
  for (const re of NOT_ON_A_LAN) assert.doesNotMatch(text, re, `${what}: ${text}`);
}

describe("notices, by deployment", () => {
  const notices = [
    { action: "device.added", at: 1_800_000_000, device: "desk", reason: "device_code" },
    { action: "confirm_key.added", at: 1_800_000_000, device: "desk", reason: "box" },
  ];

  // Fails if a LAN hub's notices speak of the cloud, its pages, passkeys or the device code flow,
  // or do not say what to do if it was not the person; or a public deployment's change.
  it("a LAN hub's: the hub; a public deployment's: as before", () => {
    const lan = noticesText(notices, "the hub");
    lanSays(lan, "notices");
    assert.match(lan, /notices from the hub about your account/);
    assert.match(lan, /approved with a check code on one of your devices/);
    assert.match(
      lan,
      /batolin device list\) and revoke one you do not know \(batolin device revoke <name>\)/,
    );
    const pub = noticesText(notices, "the cloud");
    assert.match(pub, /notices from the cloud about your account/);
    assert.match(pub, /\(device code flow\)/);
    assert.match(pub, /check your passkeys and devices on the cloud's pages/);
    assert.equal(noticesText(notices), pub, "the cloud unless said");
  });

  // Fails if a mode is named otherwise than as cloud.json has it.
  it("upstreamOf", () => {
    assert.equal(upstreamOf("lan"), "the hub");
    assert.equal(upstreamOf("cloud"), "the cloud");
    assert.equal(upstreamOf(null), "the cloud");
  });
});

/** Standard output and error of a command, run as a person runs it; its exit code checked. */
async function said(c: Computer, argv: string[], code: number = EXIT.ok): Promise<string> {
  const r = await c.cli(argv, { terminal: true });
  assert.equal(r.code, code, `${argv.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout + r.stderr;
}

describe("a LAN hub's commands say the hub (5.11)", () => {
  // Fails if line share, device lines, the notices after a device joined, or a request the hub
  // cannot answer (stopped) say the cloud, its pages, passkeys or the device code flow on a LAN
  // hub's device, or do not say the hub.
  it("line share, device lines, notices, offline", { timeout: 120_000 }, async (t) => {
    const box = await computer(t, "box");
    const laptop = await computer(t, "laptop");
    mkdirSync(join(box.home, "lines", "team"), { recursive: true, mode: 0o700 });
    writeFileSync(join(box.home, "lines", "team", "rules.json"), '{"version": 1}\n', {
      mode: 0o600,
    });
    const port = await freePort();
    await said(box, [
      "hub",
      "start",
      "--listen",
      `127.0.0.1:${port}`,
      "--admin",
      "joseph",
      "--passphrase-file",
      box.passFile,
      "--same-user",
    ]);
    assert.ok(await box.connected(30_000), box.cloudState());
    const none = await said(box, ["device", "lines"]);
    lanSays(none, "device lines");
    assert.match(none, /this device takes part in no line on the hub/);

    const approvals: Promise<unknown>[] = [];
    const joined = await laptop.cli(
      [
        "device",
        "join",
        "--lan",
        `127.0.0.1:${port}`,
        "--account",
        "lan:joseph",
        "--name",
        "laptop",
        "--passphrase-file",
        laptop.passFile,
        "--timeout",
        "30",
        "--json",
      ],
      {
        onLine: (line) => {
          const f = JSON.parse(line) as Record<string, unknown>;
          if (f["state"] === "pending") approvals.push(box.approve(f["user_code"] as string));
        },
      },
    );
    assert.equal(joined.code, EXIT.ok, joined.stderr);
    await Promise.all(approvals);

    // One approved on laptop: box's next command shows the notice of its joining (not laptop's,
    // which was approved on box).
    assert.ok(await laptop.connected(30_000), laptop.cloudState());
    await joinTo(laptop, await computer(t, "desk"), port, "desk");
    const shared = await said(box, [
      "line",
      "share",
      "team",
      "--passphrase-file",
      box.passFile,
      "--timeout",
      "15",
    ]);
    lanSays(shared, "line share and its notices");
    assert.match(shared, /notices from the hub about your account/);
    assert.match(shared, /“desk” was registered/);
    // Neither its joining nor its confirm key; its name is there as where desk was approved.
    assert.doesNotMatch(shared, /device “laptop” was registered|for your device “laptop”/);
    assert.match(shared, /team is on the hub, and this device takes part in it/);

    // The hub stopped: what a request that needs it says.
    await said(box, ["hub", "stop"]);
    const offline = await said(laptop, ["rules", "pull", "team"], EXIT.error);
    lanSays(offline, "rules pull offline");
    assert.match(offline, /the hub/);
    // A proposal through the cloud link's own request (CloudLink.request), offline.
    const proposed = await laptop.cli([
      "device",
      "lines",
      "add",
      "team",
      "--passphrase-file",
      laptop.passFile,
      "--timeout",
      "5",
    ]);
    assert.notEqual(proposed.code, EXIT.ok);
    lanSays(proposed.stdout + proposed.stderr, "a proposal offline");
    assert.match(proposed.stderr, /the hub cannot be reached/);
  });
});
