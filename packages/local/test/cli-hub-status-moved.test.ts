import assert from "node:assert/strict";
import { test } from "node:test";
import { handedOverLines, movedAwayLines } from "../src/cli/commands/hub.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

// hub status on a hub handed over to another device (5.11): what it says, first.

// Fails if a hub that was handed over is shown without saying so, to which device, at which
// epoch, that it is frozen, and until when it points the devices still to come to the new one;
// or one still moving is said to be done; or one never handed over gets a line.
test("hub status: handed over, or handing over, said", () => {
  const moved = movedAwayLines(
    {
      state: "moved",
      proposal_id: "P".repeat(22),
      device: "D".repeat(43),
      device_name: "tablet\u001b[2J",
      address: "192.168.1.30:7443",
      epoch: 2,
      exp: 1_800_000_000,
    },
    "en",
  );
  assert.deepEqual(moved, [
    `handed over to device "tablet?[2J" (${"D".repeat(43)}) at 192.168.1.30:7443, epoch 2: this hub is frozen`,
    "it only tells devices still to come where the network went (hub.moved), until 2027-01-15 08:00",
  ]);
  const moving = movedAwayLines(
    {
      state: "moving",
      proposal_id: "P".repeat(22),
      device: "D".repeat(43),
      device_name: null,
      address: null,
      epoch: 2,
      exp: null,
    },
    "en",
  );
  assert.deepEqual(moving, [
    `handing over to device (${"D".repeat(43)}), epoch 2: this hub is frozen meanwhile`,
  ]);
  assert.deepEqual(movedAwayLines(null, "en"), []);
});

// Fails if a machine whose hub was handed over and retired says only that there is no hub here,
// not to whom and when it went, that this device is a member of it now, and that hub start makes
// a new network.
test("hub status: retired after a hand-over, said from its record", () => {
  assert.deepEqual(
    handedOverLines(
      {
        network_id: "N".repeat(22),
        epoch: 2,
        to: { device_name: "tablet", address: "192.168.1.30:7443", fingerprint: "F" },
        at: 1_800_000_000,
        exp: 1_800_604_800,
      },
      "en",
    ),
    [
      'no hub on this machine: it was handed over to device "tablet" at 192.168.1.30:7443 at 2027-01-15 08:00 (epoch 2), and retired at 2027-01-22 08:00',
      "this device is now a member of that hub; batolin hub start here makes a new network",
    ],
  );
});
