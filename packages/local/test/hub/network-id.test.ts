import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isNetworkId } from "../../src/hub/lan/network-id.ts";

// A network id (5.11): 128 bits in base64url, its one spelling only.

describe("a network id (5.11)", () => {
  // Fails if a second spelling of 16 bytes, another length, or another alphabet is taken, or a
  // canonical id refused.
  it("22 base64url characters, canonical, 16 bytes", () => {
    for (const ok of [
      "AAAAAAAAAAAAAAAAAAAAAA",
      "LCwsLCwsLCwsLCwsLCwsLA",
      "_-_-_-_-_-_-_-_-_-_-_w",
    ]) {
      assert.ok(isNetworkId(ok), ok);
    }
    for (const bad of [
      "CCCCCCCCCCCCCCCCCCCCCC",
      "AAAAAAAAAAAAAAAAAAAAAB",
      "AAAAAAAAAAAAAAAAAAAAA",
      "AAAAAAAAAAAAAAAAAAAAAAA",
      "AAAAAAAAAAAAAAAAAAAA==",
      "AAAAAAAAAAAAAAAAAAAA+/",
      "",
      42,
      null,
    ]) {
      assert.ok(!isNetworkId(bad), String(bad));
    }
  });
});
