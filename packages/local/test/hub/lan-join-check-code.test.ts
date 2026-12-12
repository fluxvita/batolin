import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CheckCodeError,
  crockford50,
  joinCheckCode,
  joinCheckDigest,
} from "../../src/hub/lan/join-check-code.ts";

// A join's check code (5.11 "设备加入") against the fixed vectors in
// docs/zh-CN/research/lan-hub-test-vectors.md.

const b = (hex: string) => Buffer.from(hex, "hex").toString("base64url");
const VECTOR = {
  device: b("4b4ad7c0c660fedc911d858eabdf9529380aaf240351821977ed267ba9d7fb61"),
  confirmKey: b("4f8fa215001dcbdd1dce4cab067616f0baf3b33ff44fb2671f4eb7499abe045b"),
  certificate: b("aa4f9faf956b72cc9bb7244b4d7dc4816e67b50988aae6cfac6727ba40963d54"),
  nD: b("a0f02c296559f53b20ac4603acbdf5cffbe03da7b824268b3a1f24548292213e"),
  nH: b("107b1a9808fcbc924d646cd7db0eee1370c410cd4746e07ed2542ee0f971c7f0"),
};

describe("a join's check code (5.11)", () => {
  // Fails if the digest is not over the domain, 0x00 and the five inputs in the vectors' order,
  // or the code is not its first 50 bits in Crockford base32.
  it("the vectors: digest and code", () => {
    assert.equal(
      joinCheckDigest(VECTOR).toString("hex"),
      "07386987b7129f3427718da523649fc4ec9aae5f34c9de3d9075c741a08ad4b6",
    );
    assert.equal(joinCheckCode(VECTOR), "0WW6K-1XQ2A");
  });

  // Fails if two inputs can be swapped without changing the code (the order is the binding).
  it("each input in its place", () => {
    const swapped = { ...VECTOR, nD: VECTOR.nH, nH: VECTOR.nD };
    assert.notEqual(joinCheckCode(swapped), "0WW6K-1XQ2A");
    const keys = { ...VECTOR, device: VECTOR.confirmKey, confirmKey: VECTOR.device };
    assert.notEqual(joinCheckCode(keys), "0WW6K-1XQ2A");
  });

  // Fails if the 50 bits are not read from the first byte's highest bit on.
  it("the first 50 bits, highest first", () => {
    assert.equal(crockford50(Buffer.alloc(32, 0)), "00000-00000");
    assert.equal(crockford50(Buffer.alloc(32, 0xff)), "ZZZZZ-ZZZZZ");
    // 0x08 0x42 0x10 0x84 0x21 0x08 0x42: every 5-bit group 00001 for the first 50 bits.
    const ones = Buffer.concat([Buffer.from("0842108421084210", "hex"), Buffer.alloc(24)]);
    assert.equal(crockford50(ones), "11111-11111");
  });

  // Fails if an input not 32 bytes, or not one spelling of its bytes, is taken.
  it("inputs: 32 bytes each, strict base64url", () => {
    for (const [name, value] of [
      ["device", VECTOR.device.slice(0, -1)],
      ["nD", Buffer.alloc(31).toString("base64url")],
      ["nH", Buffer.alloc(33).toString("base64url")],
      ["certificate", `${VECTOR.certificate}=`],
      ["confirmKey", `${VECTOR.confirmKey.slice(0, -1)}B`],
    ] as const) {
      assert.throws(() => joinCheckCode({ ...VECTOR, [name]: value }), CheckCodeError, name);
    }
  });
});
