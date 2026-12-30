// confirm-key-none.json (4.15): "not set yet" told from "lost". Each test says what makes it fail.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
  CONFIRM_KEY_NONE_FILE,
  forgetNoConfirmKey,
  noConfirmKeyYet,
  noteNoConfirmKey,
} from "../src/confirm-key-none.ts";
import { removeTree } from "./helpers.ts";

// Fails if it counts for another device (joined anew: its key may be lost, and "not set yet" would
// send the person the wrong way), once a key was set, or when the file is not whole.
it("of the device it names, until a key is set", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bat-none-")));
  t.after(() => removeTree(dir));
  assert.equal(noConfirmKeyYet(dir, "a"), false);
  noteNoConfirmKey(dir, "a");
  assert.equal(statSync(join(dir, CONFIRM_KEY_NONE_FILE)).mode & 0o777, 0o600);
  assert.deepEqual([noConfirmKeyYet(dir, "a"), noConfirmKeyYet(dir, "b")], [true, false]);
  for (const bad of ["{", "null", "[]", '{"device_id":"a"}', '{"version":2,"device_id":"a"}']) {
    writeFileSync(join(dir, CONFIRM_KEY_NONE_FILE), bad, { mode: 0o600 });
    assert.equal(noConfirmKeyYet(dir, "a"), false, bad);
  }
  noteNoConfirmKey(dir, "a");
  forgetNoConfirmKey(dir);
  forgetNoConfirmKey(dir);
  assert.equal(noConfirmKeyYet(dir, "a"), false);
});
