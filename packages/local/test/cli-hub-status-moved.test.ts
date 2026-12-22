import assert from "node:assert/strict";
import { test } from "node:test";
import { movedAwayLines } from "../src/cli/commands/hub.ts";

// hub status on a hub handed over to another device (5.11): what it says, first.

// Fails if a hub that was handed over is shown without saying so, to which device, at which
// epoch, that it is frozen, and until when it points the devices still to come to the new one;
// or one still moving is said to be done; or one never handed over gets a line.
test("hub status: handed over, or handing over, said", () => {
  const moved = movedAwayLines({
    state: "moved",
    proposal_id: "P".repeat(22),
    device: "D".repeat(43),
    device_name: "tablet\u001b[2J",
    address: "192.168.1.30:7443",
    epoch: 2,
    exp: 1_800_000_000,
  });
  assert.deepEqual(moved, [
    `handed over to device "tablet?[2J" (${"D".repeat(43)}) at 192.168.1.30:7443, epoch 2: this hub is frozen`,
    "it only tells devices still to come where the network went (hub.moved), until 2027-01-15T08:00:00.000Z",
  ]);
  const moving = movedAwayLines({
    state: "moving",
    proposal_id: "P".repeat(22),
    device: "D".repeat(43),
    device_name: null,
    address: null,
    epoch: 2,
    exp: null,
  });
  assert.deepEqual(moving, [
    `handing over to device (${"D".repeat(43)}), epoch 2: this hub is frozen meanwhile`,
  ]);
  assert.deepEqual(movedAwayLines(null), []);
});
