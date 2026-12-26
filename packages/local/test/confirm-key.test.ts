import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  scryptSync,
  verify,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { askPassphrase, passphraseFromFile } from "../src/cli/passphrase.ts";
import { readSecret, type Terminal } from "../src/cli/picker.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  changePassphrase,
  changePassphraseForTests,
  createConfirmKey,
  deriveKey,
  parseConfirmKey,
  publicKeyOf,
  readConfirmKey,
  signConfirmation,
  unlockConfirmKey,
} from "../src/confirm-key.ts";
import { prepareHome } from "../src/home.ts";
import { confirmationPreimage, PreimageError } from "../src/hub/lan/confirm-preimage.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// A device's confirm key on a LAN hub (5.11 "人在场", 4.15 confirm-key.json): made and kept on the
// command line's side only, encrypted under a passphrase; and how a passphrase is asked for.

const PASS = "correct horse battery";
const OTHER = "a different passphrase";

function home(t: TestContext): string {
  return prepareHome(join(new Sandbox(t).home, "home"), undefined, { socket: false }).path;
}

const fileOf = (h: string) => JSON.parse(readFileSync(join(h, CONFIRM_KEY_FILE), "utf8"));
const write = (h: string, o: unknown) =>
  writeFileSync(join(h, CONFIRM_KEY_FILE), JSON.stringify(o), { mode: 0o600 });

describe("the confirm key file (4.15)", () => {
  // Fails if the key made cannot be unlocked with its passphrase, the file is not owner-only or
  // not 4.15's shape, a second key overwrites the first, or a link is followed.
  it("made, owner only, one per device; unlocked by its passphrase", (t) => {
    const h = home(t);
    const jwk = createConfirmKey(h, PASS);
    const f = readConfirmKey(h);
    assert.ok(f);
    assert.deepEqual(f.public_jwk, jwk);
    assert.deepEqual(Object.keys(fileOf(h)).sort(), [
      "ciphertext",
      "kdf",
      "nonce",
      "public_jwk",
      "version",
    ]);
    assert.deepEqual([f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p], ["scrypt", 2 ** 17, 8, 1]);
    assert.equal(statSync(join(h, CONFIRM_KEY_FILE)).mode & 0o777, 0o600);
    const key = unlockConfirmKey(f, PASS);
    assert.equal(key.asymmetricKeyType, "ec");
    const before = readFileSync(join(h, CONFIRM_KEY_FILE), "utf8");
    assert.throws(() => createConfirmKey(h, PASS), /has a confirm key already/);
    assert.equal(readFileSync(join(h, CONFIRM_KEY_FILE), "utf8"), before);
    assert.deepEqual(
      readdirSync(h).filter((n) => n.includes("confirm-key") && n !== CONFIRM_KEY_FILE),
      [],
      "no temporary file left",
    );
    const linked = home(t);
    symlinkSync(join(h, CONFIRM_KEY_FILE), join(linked, CONFIRM_KEY_FILE));
    assert.throws(() => readConfirmKey(linked), /symbolic link/);
  });

  // Fails if a wrong passphrase unlocks it, or a file changed anywhere (its public key, its kdf,
  // its nonce, its ciphertext) does, or says which it was.
  it("a wrong passphrase, or a file changed anywhere, unlocks nothing", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const good = fileOf(h);
    const other = home(t);
    createConfirmKey(other, PASS);
    const flip = (s: string) => `${s.slice(0, -2)}${s.at(-2) === "A" ? "B" : "A"}${s.at(-1)}`;
    const changed: [string, unknown][] = [
      ["another public key", { ...good, public_jwk: fileOf(other).public_jwk }],
      ["another salt", { ...good, kdf: { ...good.kdf, salt: fileOf(other).kdf.salt } }],
      ["N lowered", { ...good, kdf: { ...good.kdf, N: 2 ** 16 } }],
      ["another nonce", { ...good, nonce: fileOf(other).nonce }],
      ["the ciphertext", { ...good, ciphertext: flip(good.ciphertext) }],
    ];
    const message =
      /that is not the batolin passphrase of this computer \(it is not the one you log in with\), or the confirm key file was changed/;
    assert.throws(() => unlockConfirmKey(good, OTHER), message);
    for (const [what, doc] of changed) {
      write(h, doc);
      const f = readConfirmKey(h);
      assert.ok(f, what);
      assert.throws(() => unlockConfirmKey(f, PASS), message, what);
    }
  });

  // Fails if a file out of 4.15's bounds (an N that would take gigabytes, an unknown member, a
  // private key in the clear) is taken, or scrypt runs before it is refused.
  it("out of bounds: refused before anything is derived", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const good = fileOf(h);
    for (const [what, doc] of [
      ["N 2^30", { ...good, kdf: { ...good.kdf, N: 2 ** 30 } }],
      ["N 2^19", { ...good, kdf: { ...good.kdf, N: 2 ** 19 } }],
      ["N 2^13", { ...good, kdf: { ...good.kdf, N: 2 ** 13 } }],
      ["N not a power of two", { ...good, kdf: { ...good.kdf, N: 100_000 } }],
      ["r 64", { ...good, kdf: { ...good.kdf, r: 64 } }],
      ["another kdf", { ...good, kdf: { ...good.kdf, name: "pbkdf2" } }],
      ["a private member", { ...good, public_jwk: { ...good.public_jwk, d: "x" } }],
      ["an unknown member", { ...good, note: "x" }],
      ["version 2", { ...good, version: 2 }],
      ["a short nonce", { ...good, nonce: "AAAA" }],
    ] as const) {
      const started = Date.now();
      assert.equal(parseConfirmKey(JSON.stringify(doc)), null, what);
      assert.ok(Date.now() - started < 50, `${what}: refused at once`);
    }
    write(h, { ...good, kdf: { ...good.kdf, N: 2 ** 30 } });
    assert.throws(() => readConfirmKey(h), /not a confirm key file batolin can use/);
  });

  // Fails if too little memory for scrypt is reported as a wrong passphrase rather than saying
  // what it needs.
  it("scrypt without the memory it needs: said plainly", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const f = readConfirmKey(h);
    assert.ok(f);
    assert.throws(
      () => deriveKey(PASS, f.kdf, 16 * 1024 * 1024),
      (e: unknown) => e instanceof ConfirmKeyError && /needs about 128 MiB/.test(e.message),
    );
  });

  // Fails if a short passphrase is taken, or the same one typed in another normal form
  // (decomposed) does not unlock the key.
  it("at least 12 characters; NFC first", (t) => {
    const h = home(t);
    assert.throws(() => createConfirmKey(h, "short"), /at least 12 characters/);
    assert.equal(existsSync(join(h, CONFIRM_KEY_FILE)), false);
    const composed = "café crème brûlée";
    createConfirmKey(h, composed);
    const f = readConfirmKey(h);
    assert.ok(f);
    unlockConfirmKey(f, composed.normalize("NFD"));
  });

  // Fails if a passphrase change changes the key (what the hub registered), leaves the old
  // passphrase working, or writes over a file changed meanwhile.
  it("the passphrase changed, the key kept", (t) => {
    const h = home(t);
    const jwk = createConfirmKey(h, PASS);
    changePassphrase(h, PASS, OTHER);
    const f = readConfirmKey(h);
    assert.ok(f);
    assert.deepEqual(f.public_jwk, jwk);
    assert.throws(() => unlockConfirmKey(f, PASS));
    unlockConfirmKey(f, OTHER);
    assert.throws(() => changePassphrase(h, PASS, "yet another passphrase"));
    assert.throws(() => changePassphrase(h, OTHER, "short"), /at least 12/);
  });

  // Fails if the preimage is not 5.11's bytes (the domain, 0x00, the network id's 16 bytes, the
  // content's 32-byte hash, the nonce's bytes), or ES256 is not over it once: the vector below is
  // built here byte by byte and the signature checked against it with node:crypto alone. Also
  // if a confirmation's signature passes as a rejection's, or an id or nonce not strictly
  // base64url is taken.
  it("signatures over 5.11's preimage, signed once; confirm and reject apart", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const f = readConfirmKey(h);
    assert.ok(f);
    const key = unlockConfirmKey(f, PASS);
    const id = Buffer.alloc(16, 5);
    const networkId = id.toString("base64url");
    const hash = Buffer.alloc(32, 7);
    const nonceBytes = Buffer.alloc(32, 9);
    const nonce = nonceBytes.toString("base64url");
    // The fixed vector: "batolin-lan-confirm-v1", 00, 16 × 05, 32 × 07, 32 × 09.
    const vector = Buffer.from(
      `${Buffer.from("batolin-lan-confirm-v1", "utf8").toString("hex")}00${"05".repeat(16)}${"07".repeat(32)}${"09".repeat(32)}`,
      "hex",
    );
    assert.equal(vector.length, 22 + 1 + 16 + 32 + 32);
    assert.deepEqual(confirmationPreimage("confirm", networkId, hash, nonce), vector);
    const sig = Buffer.from(signConfirmation(key, "confirm", networkId, hash, nonce), "base64url");
    assert.equal(sig.length, 64);
    const pub = { key: publicKeyOf(f.public_jwk), dsaEncoding: "ieee-p1363" as const };
    assert.equal(verify("sha256", vector, pub, sig), true, "ES256 over the preimage itself");
    const rejectVector = Buffer.concat([
      Buffer.from("batolin-lan-reject-v1", "utf8"),
      Buffer.from([0]),
      id,
      hash,
      nonceBytes,
    ]);
    assert.equal(verify("sha256", rejectVector, pub, sig), false, "not a rejection's");
    const rejected = signConfirmation(key, "reject", networkId, hash, nonce);
    assert.equal(verify("sha256", rejectVector, pub, Buffer.from(rejected, "base64url")), true);
    for (const [bad, n] of [
      ["net-1", nonce],
      [`${networkId}A`, nonce],
      [networkId.replace(/.$/, "B"), nonce],
      [networkId, "a+b="],
      [networkId, `${nonce.slice(0, -1)}B`],
      // 5.11: the nonce is 32 bytes; a shorter or longer one is not signed.
      [networkId, Buffer.alloc(16, 1).toString("base64url")],
      [networkId, Buffer.alloc(33, 1).toString("base64url")],
    ] as const) {
      assert.throws(
        () => confirmationPreimage("confirm", bad, hash, n),
        PreimageError,
        `${bad} ${n}`,
      );
    }
  });

  // Fails if the file is not sealed with 4.15's AAD (the JCS text of version, public_jwk and
  // kdf): it is opened here independently, with node:crypto and that AAD, and without it fails.
  it("sealed with 4.15's AAD: opened independently", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const f = fileOf(h);
    const key = scryptSync(
      Buffer.from(PASS.normalize("NFC"), "utf8"),
      Buffer.from(f.kdf.salt, "base64url"),
      32,
      {
        N: f.kdf.N,
        r: f.kdf.r,
        p: f.kdf.p,
        maxmem: 256 * 1024 * 1024,
      },
    );
    const data = Buffer.from(f.ciphertext, "base64url");
    const open = (aad: Buffer | null) => {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(f.nonce, "base64url"));
      if (aad !== null) d.setAAD(aad);
      d.setAuthTag(data.subarray(data.length - 16));
      return Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
    };
    const jwk = f.public_jwk;
    const kdf = f.kdf;
    // RFC 8785 for these members: keys sorted, no whitespace, written out here by hand.
    const jcs =
      `{"kdf":{"N":${kdf.N},"name":"scrypt","p":${kdf.p},"r":${kdf.r},"salt":"${kdf.salt}"},` +
      `"public_jwk":{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"},"version":1}`;
    const plain = JSON.parse(open(Buffer.from(jcs, "utf8")).toString("utf8"));
    assert.equal(plain.d.length > 0, true);
    assert.throws(() => open(null), "without the AAD it does not open");
  });

  // Fails if a key that does not match the file's public key is taken: a file sealed (AAD
  // and all) around another key's public half, which only the check of the key unlocked refuses.
  it("the key unlocked must be the file's public key's", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const mine = readConfirmKey(h);
    assert.ok(mine);
    const privateJwk = unlockConfirmKey(mine, PASS).export({ format: "jwk" });
    const other = home(t);
    createConfirmKey(other, PASS);
    const head = { version: 1, public_jwk: fileOf(other).public_jwk, kdf: mine.kdf };
    const aad =
      `{"kdf":{"N":${head.kdf.N},"name":"scrypt","p":${head.kdf.p},"r":${head.kdf.r},"salt":"${head.kdf.salt}"},` +
      `"public_jwk":{"crv":"P-256","kty":"EC","x":"${head.public_jwk.x}","y":"${head.public_jwk.y}"},"version":1}`;
    const key = scryptSync(Buffer.from(PASS, "utf8"), Buffer.from(head.kdf.salt, "base64url"), 32, {
      N: head.kdf.N,
      r: head.kdf.r,
      p: head.kdf.p,
      maxmem: 256 * 1024 * 1024,
    });
    const nonce = Buffer.alloc(12, 3);
    const c = createCipheriv("aes-256-gcm", key, nonce);
    c.setAAD(Buffer.from(aad, "utf8"));
    const ct = Buffer.concat([
      c.update(Buffer.from(JSON.stringify(privateJwk), "utf8")),
      c.final(),
      c.getAuthTag(),
    ]);
    write(h, { ...head, nonce: nonce.toString("base64url"), ciphertext: ct.toString("base64url") });
    const f = readConfirmKey(h);
    assert.ok(f);
    assert.throws(
      () => unlockConfirmKey(f, PASS),
      /not the batolin passphrase of this computer \(it is not the one you log in with\), or the confirm key file was changed/,
    );
  });

  // Fails if a passphrase change writes over a file changed while it ran.
  it("a passphrase change: not over a file changed meanwhile", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const other = home(t);
    createConfirmKey(other, PASS);
    const replaced = readFileSync(join(other, CONFIRM_KEY_FILE), "utf8");
    changePassphraseForTests.beforeCheck = () =>
      writeFileSync(join(h, CONFIRM_KEY_FILE), replaced, { mode: 0o600 });
    t.after(() => {
      delete changePassphraseForTests.beforeCheck;
    });
    assert.throws(() => changePassphrase(h, PASS, OTHER), /changed meanwhile/);
    assert.equal(readFileSync(join(h, CONFIRM_KEY_FILE), "utf8"), replaced);
  });

  // Fails if a dangling link in the file's place is reported as a key already there, or a
  // temporary file left by a write cut short (an encrypted private key) is never removed.
  it("a link in its place said as one; a leftover temporary file swept", (t) => {
    const h = home(t);
    symlinkSync(join(h, "nowhere"), join(h, CONFIRM_KEY_FILE));
    assert.throws(() => createConfirmKey(h, PASS), /is a symbolic link/);
    const clean = home(t);
    const left = join(clean, `.${CONFIRM_KEY_FILE}.4242.0123456789ab.tmp`);
    writeFileSync(left, "{}", { mode: 0o600 });
    createConfirmKey(clean, PASS);
    assert.equal(existsSync(left), false);
    assert.deepEqual(
      readdirSync(clean).filter((n) => n.endsWith(".tmp")),
      [],
    );
  });
});

describe("asking for a passphrase (5.11)", () => {
  function terminal() {
    const input = new PassThrough() as PassThrough & {
      isTTY: boolean;
      isRaw: boolean;
      setRawMode: (raw: boolean) => void;
    };
    input.isTTY = true;
    input.isRaw = false;
    const modes: boolean[] = [];
    input.setRawMode = (raw) => {
      modes.push(raw);
      input.isRaw = raw;
    };
    let text = "";
    const output = new Writable({
      write(chunk, _e, cb) {
        text += chunk.toString();
        cb();
      },
    });
    const t: Terminal = { input, output, signal: new AbortController().signal };
    return { t, input, modes, text: () => text };
  }
  const tick = () => new Promise((r) => setImmediate(r));

  // Fails if what is typed is echoed, backspace does not take a character back, spaces are
  // trimmed, Ctrl-C does not give up, or the terminal is not put back.
  it("never echoed; backspace; Ctrl-C gives up; the terminal put back", async () => {
    const x = terminal();
    const got = readSecret(x.t, "Passphrase: ");
    await tick();
    x.input.write(" secret wordz\x7f \r");
    assert.equal(await got, " secret word ");
    assert.equal(x.text(), "Passphrase: \n");
    assert.deepEqual(x.modes, [true, false]);
    const y = terminal();
    const gone = readSecret(y.t, "Passphrase: ");
    await tick();
    y.input.write("abc\x03");
    assert.equal(await gone, null);
    assert.deepEqual(y.modes, [true, false]);
  });

  // Fails if a passphrase file others may read or a link is taken; if one line end at the end
  // (LF, CR LF) is not taken off; or if what is left is not the passphrase alone and is taken
  // anyway: empty, another line (also a blank first one), a byte order mark, not UTF-8.
  it("from a file: owner only, not a link; the passphrase alone", (t) => {
    const dir = new Sandbox(t).home;
    const path = join(dir, "pass.txt");
    const put = (data: string | Buffer) => writeFileSync(path, data, { mode: 0o600 });
    for (const [data, got] of [
      [`${PASS}\n`, PASS],
      [`${PASS}\r\n`, PASS],
      [PASS, PASS],
      [` ${PASS} \n`, ` ${PASS} `],
    ] as const) {
      put(data);
      assert.equal(passphraseFromFile(path, "en"), got, JSON.stringify(data));
    }
    for (const [data, why] of [
      ["", /is empty/],
      ["\n", /is empty/],
      [`${PASS}\nsecond line\n`, /more than one line/],
      [`\n${PASS}\n`, /more than one line/],
      [`${PASS}\n\n`, /more than one line/],
      [`${PASS}\r`, /more than one line/],
      [`\uFEFF${PASS}\n`, /byte order mark/],
      [Buffer.from([0x70, 0x61, 0xff, 0x0a]), /not UTF-8/],
    ] as const) {
      put(data);
      assert.throws(() => passphraseFromFile(path, "en"), why, JSON.stringify(String(data)));
    }
    put(`${PASS}\n`);
    chmodSync(path, 0o640);
    assert.throws(() => passphraseFromFile(path, "en"), /may be read by others/);
    chmodSync(path, 0o600);
    symlinkSync(path, join(dir, "link.txt"));
    assert.throws(() => passphraseFromFile(join(dir, "link.txt"), "en"), /symbolic link/);
  });

  // Fails if, not in a terminal and with no file, a passphrase is read from anywhere else
  // (standard input) instead of a usage error naming the option.
  it("not in a terminal and no file: a usage error", async () => {
    const ctx = {
      stdin: Readable.from([`${PASS}\n`]),
      stdout: new PassThrough(),
      signal: new AbortController().signal,
    } as never;
    await assert.rejects(
      askPassphrase(ctx, { language: "en", prompt: "Passphrase", option: "--passphrase-file" }),
      /not in a terminal: .*--passphrase-file/,
    );
  });
});

describe("batolin device passphrase (4.13)", () => {
  async function cli(argv: string[], env: NodeJS.ProcessEnv) {
    const out: string[] = [];
    const err: string[] = [];
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
    return { code, stdout: out.join(""), stderr: err.join("") };
  }

  // Fails if it works without a key, from a session, or without the files when not in a
  // terminal; or if it does not change the passphrase with them.
  it("from files; none without a key; not for a session", async (t) => {
    const h = home(t);
    const dir = new Sandbox(t).home;
    const oldFile = join(dir, "old");
    const newFile = join(dir, "new");
    writeFileSync(oldFile, `${PASS}\n`, { mode: 0o600 });
    writeFileSync(newFile, `${OTHER}\n`, { mode: 0o600 });
    const env = { BATOLIN_HOME: h, PATH: "/usr/bin:/bin" };
    const args = ["device", "passphrase", "--passphrase-file", oldFile];
    const none = await cli([...args, "--new-passphrase-file", newFile], env);
    assert.equal(none.code, EXIT.error);
    assert.match(none.stderr, /not_found: this device has no confirm key/);
    createConfirmKey(h, PASS);
    const noNew = await cli(args, env);
    assert.equal(noNew.code, EXIT.usage, "not in a terminal: the new one from a file too");
    const session = await cli([...args, "--new-passphrase-file", newFile], {
      ...env,
      CLAUDE_CODE_SESSION_ID: "s",
    });
    assert.equal(session.code, EXIT.error);
    assert.match(session.stderr, /not_allowed/);
    // The current passphrase checked first: a wrong one fails before the new one is asked for.
    const wrongFile = join(dir, "wrong");
    writeFileSync(wrongFile, `${OTHER}\n`, { mode: 0o600 });
    const wrong = await cli(["device", "passphrase", "--passphrase-file", wrongFile], env);
    assert.equal(wrong.code, EXIT.error, wrong.stderr);
    assert.match(wrong.stderr, /not the batolin passphrase of this computer/);
    // A new passphrase too short: a usage error, nothing changed.
    const shortFile = join(dir, "short");
    writeFileSync(shortFile, "short\n", { mode: 0o600 });
    const tooShort = await cli([...args, "--new-passphrase-file", shortFile], env);
    assert.equal(tooShort.code, EXIT.usage, tooShort.stderr);
    const r = await cli([...args, "--new-passphrase-file", newFile], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const f = readConfirmKey(h);
    assert.ok(f);
    unlockConfirmKey(f, OTHER);
  });
});

describe("the local process never reads the confirm key (4.14 cloud.control)", () => {
  // Fails if anything the local process loads (every module under src/local/ and all they
  // import, followed through relative imports) imports the confirm key's module: the passphrase
  // and the private key are the command line's alone.
  it("not in what src/local/ imports, all the way down", () => {
    const src = join(import.meta.dirname, "..", "src");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? walk(join(dir, e.name))
          : e.name.endsWith(".ts")
            ? [join(dir, e.name)]
            : [],
      );
    const seen = new Set<string>();
    const todo = walk(join(src, "local"));
    while (todo.length > 0) {
      const file = todo.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+\.ts)["']/g)) {
        todo.push(join(file, "..", m[1] as string));
      }
    }
    assert.ok(seen.size > 50, "the walk found the local process's modules");
    assert.ok(seen.has(join(src, "files.ts")), "and followed them out of src/local/");
    assert.equal(seen.has(join(src, "confirm-key.ts")), false);
    assert.equal(seen.has(join(src, "cli", "passphrase.ts")), false);
  });
});

describe("5.11's test vectors (docs/zh-CN/research/lan-hub-test-vectors.md)", () => {
  const JWK = {
    kty: "EC",
    crv: "P-256",
    x: "MABhM-DznPgP4GHR3hA7eiL-mSqqAiLrRjXW6IjHJ40",
    y: "fOmpGIPk-PyPa-vsQo1_vSBVnssuKYzS3VSnx_I4iKk",
    d: "JLaIP8TveBVjUU3ucWm7Ju6vXScuq1FU6aN41VaOpQU",
  };
  const NETWORK = "KVrsSNp9NlJ0DwjypEVtbA";
  const HASH = Buffer.from(
    "d7428c716520da5e302610d92b0773336e37123b069a24553cc023f76bb9e034",
    "hex",
  );
  const NONCE = "gAnHLzdgRfoi2V__YDm4PS-OXmlVSw3lgr9NdSzaqfU";
  const VECTORS = {
    confirm: {
      preimage:
        "6261746f6c696e2d6c616e2d636f6e6669726d2d763100295aec48da7d3652740f08f2a4456d6cd7428c716520da5e302610d92b0773336e37123b069a24553cc023f76bb9e0348009c72f376045fa22d95fff6039b83d2f8e5e69554b0de582bf4d752cdaa9f5",
      signature:
        "33spN3nV86Lhkso37jszfc-rs32BjN-cIC8gnbgT7mDMpc_vxXNttZrQOk81CF_hWbobJPsWWjz8fmCLHRyBfQ",
    },
    reject: {
      preimage:
        "6261746f6c696e2d6c616e2d72656a6563742d763100295aec48da7d3652740f08f2a4456d6cd7428c716520da5e302610d92b0773336e37123b069a24553cc023f76bb9e0348009c72f376045fa22d95fff6039b83d2f8e5e69554b0de582bf4d752cdaa9f5",
      signature:
        "Mkm3nKrk_ud1IeSIgMA5_jbpUqlC0pS_zESyRTRdLXxrxncbtkUQkcjstkpc7I5VXETKBjVOvWTanOHkRkOpXQ",
    },
  } as const;

  // Fails if the preimage is not the vectors' bytes, the vectors' signatures do not verify over
  // it with their public key, or a signature made here does not.
  it("the preimages byte for byte; their signatures, and ours, verify", () => {
    const pub = {
      key: publicKeyOf({ kty: "EC", crv: "P-256", x: JWK.x, y: JWK.y }),
      dsaEncoding: "ieee-p1363" as const,
    };
    const key = createPrivateKey({ key: JWK, format: "jwk" });
    for (const kind of ["confirm", "reject"] as const) {
      const v = VECTORS[kind];
      const pre = confirmationPreimage(kind, NETWORK, HASH, NONCE);
      assert.equal(pre.toString("hex"), v.preimage, kind);
      assert.equal(verify("sha256", pre, pub, Buffer.from(v.signature, "base64url")), true, kind);
      const ours = signConfirmation(key, kind, NETWORK, HASH, NONCE);
      assert.equal(verify("sha256", pre, pub, Buffer.from(ours, "base64url")), true, kind);
    }
  });
});
