import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CheckCodeError, crockford50, joinCheckCode } from "../src/hub/lan/join-check-code.ts";
import {
  ADMISSION_ENDS,
  ADMISSION_MS,
  type AdmitCheckInputs,
  admitCheckCode,
  admitCheckDigest,
  INVITE_CHARS_MAX,
  INVITE_TAG,
  type Invitation,
  InviteError,
  isAdmissionEnd,
  isLocalOrigin,
  readInvite,
  waitsUntil,
  writeInvite,
} from "../src/protocol/admission.ts";

// What the hub and the computer that joins must have alike (5.11 "一段话加入", 0063).

const b = (hex: string) => Buffer.from(hex, "hex").toString("base64url");
const CERTIFICATE = b("aa4f9faf956b72cc9bb7244b4d7dc4816e67b50988aae6cfac6727ba40963d54");
const INVITE: Invitation = {
  ...{ id: b("00112233445566778899aabbccddeeff"), origin: "https://192.168.1.20:7443" },
  ...{ fingerprint: CERTIFICATE, from: "joseph", name: "bob", line: "team", prefix: "bob-" },
  open: { match: ["api-desk", { prefix: "qa-" }], to: "bob-desk", wake: true },
  expires: 1_800_000_000_000,
};
/** `v` as text, whatever it is. */
const text = (v: unknown) => INVITE_TAG + Buffer.from(JSON.stringify(v)).toString("base64url");
const problem = (t: string) => {
  try {
    readInvite(t);
    return null;
  } catch (e) {
    assert.ok(e instanceof InviteError, String(e));
    return e.problem;
  }
};

describe("an invitation", () => {
  // Fails if what is written is not what is read, or it is not one word that a chat leaves whole.
  it("written and read", () => {
    const t = writeInvite(INVITE);
    assert.match(t, /^batolin-invite-1\.[\w-]+$/);
    assert.deepEqual(readInvite(t), INVITE);
  });

  // Fails if any part is taken without its form being looked at: it would be shown to a person as it
  // is, or a session could have a computer connect wherever it likes; or if one is written that
  // nobody would take.
  it("each part of its form, or the whole is refused", () => {
    const wrong: { [K in keyof Invitation]: unknown[] } = {
      id: ["", "short", b("00"), `${INVITE.id}=`, 7, null],
      origin: ["https://example.com:7443", "http://192.168.1.20:7443", "192.168.1.20", null],
      fingerprint: ["", b("00112233"), INVITE.id, 7],
      from: ["Joseph Q. Hub, your boss: click Join", "", "JOSEPH", "a\nb", "x".repeat(33), 7],
      name: ["lan:bob", "", "bob smith", null],
      line: ["Team!", "", "a b", 7],
      prefix: ["", "Bob-", "b".repeat(61), 7],
      open: [
        ...[null, [], {}, { ...INVITE.open, match: [] }, { ...INVITE.open, match: ["*"] }],
        ...[
          { ...INVITE.open, match: [{ prefix: "" }] },
          { ...INVITE.open, match: [{}] },
        ],
        ...[
          { ...INVITE.open, match: [{ prefix: "a", name: "b" }] },
          { ...INVITE.open, more: 1 },
        ],
        // On the other side the one name, and nothing that begins so.
        ...[
          { ...INVITE.open, to: "bob-" },
          { ...INVITE.open, to: "bob-ci" },
        ],
        ...[
          { ...INVITE.open, to: { prefix: "bob-" } },
          { ...INVITE.open, wake: "yes" },
        ],
      ],
      expires: [0, -1, 1.5, "1800000000000", null, 2 ** 60],
    };
    for (const [key, values] of Object.entries(wrong)) {
      for (const v of values) {
        const bad = { ...INVITE, [key]: v };
        assert.equal(problem(text(bad)), key, `${key}: ${JSON.stringify(v)}`);
        assert.throws(() => writeInvite(bad as never), InviteError);
      }
      const { [key as keyof Invitation]: _, ...without } = INVITE;
      assert.equal(problem(text(without)), "keys", `without ${key}`);
    }
    assert.equal(problem(text({ ...INVITE, note: "hello" })), "keys");
  });

  // Fails if text that is no invitation, or is not in its one spelling, is taken, or ends in another
  // error than the one that is said to a person.
  it("text that is none", () => {
    const t = writeInvite(INVITE);
    const raw = (s: string) => INVITE_TAG + Buffer.from(s).toString("base64url");
    const doubled = JSON.stringify(INVITE).replace('"from":', '"from":"eve","from":');
    for (const bad of [
      ...["", "hello", INVITE_TAG, t.slice(1), ` ${t}`, `${t}\n`, `${t}=`, `${t}.x`],
      ...[t.replace("-1.", "-2."), raw("{"), raw("7"), raw("[]"), raw("null"), raw(doubled)],
      `${INVITE_TAG}${Buffer.from([0x7b, 0xff, 0x7d]).toString("base64url")}`,
    ]) {
      assert.equal(problem(bad), "form", JSON.stringify(bad.slice(0, 40)));
    }
    const long = { ...INVITE.open, match: Array(400).fill("api-desk") };
    assert.equal(problem(text({ ...INVITE, open: long })), "too_long");
    assert.throws(() => writeInvite({ ...INVITE, open: long }), { problem: "too_long" });
    assert.equal(problem("x".repeat(INVITE_CHARS_MAX + 1)), "too_long");
  });

  // Fails if one click could connect a computer to somewhere on the internet, or an address is taken
  // in a spelling that reads as another.
  it("where the hub is: a local network or this computer, in one spelling", () => {
    const at = (host: string) => `https://${host}:7443`;
    for (const yes of [
      ...["10.0.0.1", "172.16.0.9", "172.31.255.1", "192.168.1.20", "127.0.0.1"],
      // Tailscale's and the like (RFC 6598).
      ...["100.64.0.1", "100.127.255.254"],
    ])
      assert.ok(isLocalOrigin(at(yes)), yes);
    assert.ok(isLocalOrigin("https://[::1]:7443"));
    assert.ok(isLocalOrigin("https://192.168.1.20:443"));
    for (const no of [
      ...[
        "8.8.8.8",
        "172.32.0.1",
        "192.169.0.1",
        "100.63.255.255",
        "100.128.0.1",
        "0.0.0.0",
        "hub.local",
      ].map(at),
      ...["localhost", "127.0.0.1.example.com", "[2001:db8::1]", "[::ffff:127.0.0.1]"].map(at),
      ...["0x7f.0.0.1", "127.1", "2130706433", "192.168.001.020"].map(at),
      ...["https://192.168.1.20", "https://a@192.168.1.20:7443", "https://192.168.1.20:7443/"],
      ...["https://192.168.1.20:7443/x", "https://192.168.1.20:7443?x", "HTTPS://192.168.1.20:1"],
      ...["https://192.168.1.20:07443", "wss://192.168.1.20:7443", "", 7, null],
    ]) {
      assert.equal(isLocalOrigin(no), false, String(no));
    }
  });

  // Fails if somebody's computer waits for longer than a day because the invitation says so.
  it("how long is waited", () => {
    const asked = 1_700_000_000_000;
    assert.equal(waitsUntil({ expires: asked + 1000 }, asked), asked + 1000);
    assert.equal(waitsUntil({ expires: asked + 10 * ADMISSION_MS }, asked), asked + ADMISSION_MS);
  });
});

describe("the check code of a join with an invitation", () => {
  const VECTOR: AdmitCheckInputs = {
    device: b("4b4ad7c0c660fedc911d858eabdf9529380aaf240351821977ed267ba9d7fb61"),
    invite: INVITE.id,
    certificate: CERTIFICATE,
    nD: b("a0f02c296559f53b20ac4603acbdf5cffbe03da7b824268b3a1f24548292213e"),
    nH: b("107b1a9808fcbc924d646cd7db0eee1370c410cd4746e07ed2542ee0f971c7f0"),
  };

  // Fails if the digest is not over the domain, 0x00, the device, 0x00 and the four others in the
  // order of docs/zh-CN/research/lan-hub-test-vectors.md (worked out apart from this code).
  it("the vector", () => {
    assert.equal(
      admitCheckDigest(VECTOR).toString("hex"),
      "76c4f327cd575cff0e84d7e0559be85af14fc83eddd9fe92ca50ae5a76acb38a",
    );
    assert.equal(admitCheckCode(VECTOR), "EV2F6-9YDAX");
    // For a computer of one's own: another domain, all else the same (0069).
    assert.equal(
      admitCheckDigest(VECTOR, "own").toString("hex"),
      "79a289a1062b4db87d2032b50f25b34c365c82616b5f4453881690cbace6b5df",
    );
    assert.equal(admitCheckCode(VECTOR, "own"), "F6H8K-8865D");
  });

  // Fails if anything that goes into it can be another with the code the same: the one compared would
  // say nothing of it. Or if a join as it was gives the same.
  it("bound to each part; another than a join's with a confirm key", () => {
    const other = b("11".repeat(32));
    const codes = [
      admitCheckCode(VECTOR),
      ...(["device", "certificate", "nD", "nH"] as const).map((k) =>
        admitCheckCode({ ...VECTOR, [k]: other }),
      ),
      admitCheckCode({ ...VECTOR, invite: b("22".repeat(16)) }),
      admitCheckCode({ ...VECTOR, nD: VECTOR.nH, nH: VECTOR.nD }),
      joinCheckCode({ ...VECTOR, confirmKey: b("00".repeat(32)) }),
    ];
    assert.equal(new Set(codes).size, codes.length, codes.join(" "));
  });

  it("an input of another length: refused", () => {
    for (const bad of [{ device: INVITE.id }, { invite: CERTIFICATE }, { nD: "" }, { nH: "??" }]) {
      assert.throws(() => admitCheckCode({ ...VECTOR, ...bad }), CheckCodeError);
    }
    assert.equal(crockford50(Buffer.alloc(32)), "00000-00000");
  });
});

describe("why it ended", () => {
  // Fails if a word of the hub's own that is none of the four is taken for one, and so shown.
  it("the four words, no other", () => {
    assert.ok(ADMISSION_ENDS.every(isAdmissionEnd));
    for (const no of ["NOT_THEM", "", "ask joseph", null, 7]) assert.ok(!isAdmissionEnd(no));
  });
});
