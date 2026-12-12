import assert from "node:assert/strict";
import { verify } from "node:crypto";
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
  confirmationDigest,
  createConfirmKey,
  deriveKey,
  parseConfirmKey,
  publicKeyOf,
  readConfirmKey,
  signConfirmation,
  unlockConfirmKey,
} from "../src/confirm-key.ts";
import { prepareHome } from "../src/home.ts";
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
    const message = /the passphrase is not this device's, or the confirm key file was changed/;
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

  // Fails if the signature does not verify over 5.11's digest with the public key, or a
  // confirmation's signature passes as a rejection's.
  it("signatures over 5.11's digest; confirm and reject apart", (t) => {
    const h = home(t);
    createConfirmKey(h, PASS);
    const f = readConfirmKey(h);
    assert.ok(f);
    const key = unlockConfirmKey(f, PASS);
    const hash = Buffer.alloc(32, 7);
    const nonce = Buffer.alloc(32, 9).toString("base64url");
    const sig = Buffer.from(signConfirmation(key, "confirm", "net-1", hash, nonce), "base64url");
    assert.equal(sig.length, 64);
    const ok = (kind: "confirm" | "reject") =>
      verify(
        "sha256",
        confirmationDigest(kind, "net-1", hash, nonce),
        { key: publicKeyOf(f.public_jwk), dsaEncoding: "ieee-p1363" },
        sig,
      );
    assert.equal(ok("confirm"), true);
    assert.equal(ok("reject"), false);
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

  // Fails if a passphrase file others may read, a link, or one with no line is taken; or the
  // first line is not read with its line end taken off.
  it("from a file: owner only, not a link; its first line", (t) => {
    const dir = new Sandbox(t).home;
    const path = join(dir, "pass.txt");
    writeFileSync(path, `${PASS}\r\nsecond line\n`, { mode: 0o600 });
    assert.equal(passphraseFromFile(path), PASS);
    chmodSync(path, 0o640);
    assert.throws(() => passphraseFromFile(path), /may be read by others/);
    chmodSync(path, 0o600);
    symlinkSync(path, join(dir, "link.txt"));
    assert.throws(() => passphraseFromFile(join(dir, "link.txt")), /symbolic link/);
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
      askPassphrase(ctx, { prompt: "Passphrase", option: "--passphrase-file" }),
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
    const r = await cli([...args, "--new-passphrase-file", newFile], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const f = readConfirmKey(h);
    assert.ok(f);
    unlockConfirmKey(f, OTHER);
  });
});

describe("the local process never reads the confirm key (4.14 cloud.control)", () => {
  // Fails if any module of the local process imports the confirm key's module (the passphrase
  // and the private key are the command line's alone).
  it("no import of confirm-key.ts under src/local/", () => {
    const root = join(import.meta.dirname, "..", "src", "local");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
      );
    const importers = walk(root).filter(
      (f) => f.endsWith(".ts") && /confirm-key\.ts["']/.test(readFileSync(f, "utf8")),
    );
    assert.deepEqual(importers, []);
  });
});
