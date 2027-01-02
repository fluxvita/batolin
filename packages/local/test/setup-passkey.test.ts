// The passkey of the page after setup (4.13 "装好以后的一页"): what counts as a person's touch, and what
// does not. The authenticator is made here (authenticator.ts). Each test says what makes it fail.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  challengeOf,
  checkPasskey,
  keepPasskey,
  PasskeyRefused,
  readPasskey,
  SETUP_PASSKEY,
} from "../src/local/setup-passkey.ts";
import { authenticator, type Wrong } from "./authenticator.ts";

const ORIGIN = "http://localhost:4321";
const challenge = challengeOf("n1", "shown", ["allow"]);
const AT = 1_800_000_000;
const ask = { challenge, origin: ORIGIN };
const refused = (fn: () => unknown, what: string) => assert.throws(fn, PasskeyRefused, what);

/** What may be wrong with either answer, and is to be refused. */
const WRONG: Record<string, Wrong> = {
  "another challenge": { challenge: challengeOf("n2", "shown", ["allow"]) },
  "another page": { origin: "http://localhost:4322" },
  "the same port by its address": { origin: "http://127.0.0.1:4321" },
  "a page inside another": { crossOrigin: true },
  "another name": { rp: "example.com" },
  "nobody verified, only present": { flags: 0x41 },
  "not even present": { flags: 0x44 },
};

describe("a passkey just made", () => {
  // Fails if the first one is taken though any one of these is wrong: each alone.
  it("is taken as it was asked for, and not otherwise", () => {
    const a = authenticator();
    const made = checkPasskey(a.make(challenge, ORIGIN), { ...ask, known: null }, () => AT * 1000);
    assert.deepEqual([made.id, made.made], [a.id, AT]);
    for (const [what, wrong] of Object.entries(WRONG))
      refused(() => checkPasskey(a.make(challenge, ORIGIN, wrong), { ...ask, known: null }), what);
    refused(() => checkPasskey(a.sign(challenge, ORIGIN), { ...ask, known: null }), "a signature");
    const used = a.make(challenge, ORIGIN, { type: "webauthn.get" });
    refused(() => checkPasskey(used, { ...ask, known: null }), "made for another purpose");
    const none = a.make(challenge, ORIGIN, { flags: 0x05 });
    refused(() => checkPasskey(none, { ...ask, known: null }), "no key in it");
    const other = { ...a.make(challenge, ORIGIN), id: authenticator().id };
    refused(() => checkPasskey(other, { ...ask, known: null }), "another id than its own");
    const cut = a.make(challenge, ORIGIN);
    const short = Buffer.from(cut.auth_data, "base64url").subarray(0, -1).toString("base64url");
    refused(() => checkPasskey({ ...cut, auth_data: short }, { ...ask, known: null }), "cut short");
  });
});

describe("a signature of the one registered", () => {
  const a = authenticator();
  const known = checkPasskey(a.make(challenge, ORIGIN), { ...ask, known: null });

  // Fails if another passkey, one just made, or the right one on something else lets an account.
  it("counts, and nothing else does", () => {
    assert.equal(checkPasskey(a.sign(challenge, ORIGIN), { ...ask, known }), known);
    for (const [what, wrong] of Object.entries(WRONG)) {
      const flags = wrong.flags === undefined ? {} : { flags: wrong.flags & 0x0f };
      const signed = a.sign(challenge, ORIGIN, { ...wrong, ...flags });
      refused(() => checkPasskey(signed, { ...ask, known }), what);
    }
    refused(() => checkPasskey(a.make(challenge, ORIGIN), { ...ask, known }), "made anew");
    const other_ = a.sign(challenge, ORIGIN, { type: "webauthn.create" });
    refused(() => checkPasskey(other_, { ...ask, known }), "signed for another purpose");
    const other = authenticator();
    refused(() => checkPasskey(other.sign(challenge, ORIGIN), { ...ask, known }), "another");
    const posing = { ...other.sign(challenge, ORIGIN), id: a.id };
    refused(() => checkPasskey(posing, { ...ask, known }), "another under its id");
    const { signature: _, ...without } = a.sign(challenge, ORIGIN);
    refused(() => checkPasskey(without, { ...ask, known }), "no signature");
  });
});

// Fails if a touch for one thing counts for another: another request, other contents, other ticks.
it("what is signed names all of it", () => {
  const all = [
    challengeOf("n", "s", ["allow"]),
    challengeOf("m", "s", ["allow"]),
    challengeOf("n", "t", ["allow"]),
    challengeOf("n", "s", ["allow", "helper"]),
  ];
  assert.equal(new Set(all).size, all.length);
  assert.equal(challengeOf("n", "s", ["helper", "allow"]), all[3]);
});

// Fails if a record that cannot be read passes for none: whoever spoils it could register their own.
it("kept, and not known is not none", (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-passkey-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, SETUP_PASSKEY);
  assert.equal(readPasskey(path), null);
  const made = checkPasskey(authenticator().make(challenge, ORIGIN), { ...ask, known: null });
  keepPasskey(home, made);
  assert.deepEqual(readPasskey(path), made);
  for (const text of ["{", "null", "{}", JSON.stringify({ version: 2, ...made })]) {
    writeFileSync(path, text, { mode: 0o600 });
    assert.ok("why" in (readPasskey(path) ?? {}), text);
  }
});
