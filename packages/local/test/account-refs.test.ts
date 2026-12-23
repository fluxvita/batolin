import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext, test } from "node:test";
import {
  AccountRefs,
  type ConfiguredAccount,
  derivedLabel,
  labelProblem,
} from "../src/local/account-refs.ts";
import { accountStatuses } from "../src/local/admin.ts";

// The accounts' identifiers and display names (4.13 "账号的标识和显示名", decision record
// 0033): a random account_ref per account taken in, kept in accounts.json across restarts,
// changed when the account is taken out and in again; a display name given or made.

function dir(t: TestContext): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "bl-refs-")));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

const HOME = "/home/alice";
const DEFAULT: ConfiguredAccount = {
  host: "claude-code",
  config_dir: `${HOME}/.claude`,
  default: true,
};
const WORK: ConfiguredAccount = {
  host: "claude-code",
  config_dir: `${HOME}/.claude-accounts/work`,
  default: false,
};
const AG: ConfiguredAccount = { host: "antigravity", config_dir: null, default: true };

const refsOf = (r: AccountRefs, accounts: ConfiguredAccount[]) =>
  accounts.map((a) => AccountRefs.of(r.sync(accounts), a.host, a.config_dir));

describe("accounts.json (4.13)", () => {
  // Fails if an identifier is not random base64url of 128 bits, two accounts share one, or one is
  // not the same after a restart (a new AccountRefs on the same file).
  it("random identifiers, one per account, kept across restarts", (t) => {
    const d = dir(t);
    const first = refsOf(new AccountRefs(d, { home: HOME }), [DEFAULT, WORK, AG]);
    for (const r of first) assert.match(r?.account_ref ?? "", /^[A-Za-z0-9_-]{22}$/);
    assert.equal(new Set(first.map((r) => r?.account_ref)).size, 3);
    const again = refsOf(new AccountRefs(d, { home: HOME }), [DEFAULT, WORK, AG]);
    assert.deepEqual(again, first);
    const file = JSON.parse(readFileSync(join(d, "accounts.json"), "utf8"));
    assert.equal(file.version, 1);
    assert.deepEqual(
      file.accounts.map((a: Record<string, unknown>) => [a["host"], a["config_dir"], a["label"]]),
      [
        ["claude-code", `${HOME}/.claude`, "default"],
        ["claude-code", `${HOME}/.claude-accounts/work`, "work"],
        ["antigravity", null, "antigravity"],
      ],
    );
  });

  // Fails if an account taken out keeps its identifier (taking it in again must give a new one:
  // 4.13), or the others' change.
  it("taken out and in again: a new identifier; the others kept", (t) => {
    const r = new AccountRefs(dir(t), { home: HOME });
    const [d1, w1] = refsOf(r, [DEFAULT, WORK]);
    refsOf(r, [DEFAULT]);
    const [d2, w2] = refsOf(r, [DEFAULT, WORK]);
    assert.equal(d2?.account_ref, d1?.account_ref);
    assert.notEqual(w2?.account_ref, w1?.account_ref);
  });

  // Fails if a display name given is not kept (across a restart too), or is set for an account
  // not in the file.
  it("setLabel: kept; not for an account not there", (t) => {
    const d = dir(t);
    const r = new AccountRefs(d, { home: HOME });
    r.sync([DEFAULT, WORK]);
    assert.equal(r.setLabel("claude-code", WORK.config_dir, "work (alice)"), true);
    assert.equal(r.setLabel("claude-code", "/nowhere", "x"), false);
    const [, w] = refsOf(new AccountRefs(d, { home: HOME }), [DEFAULT, WORK]);
    assert.equal(w?.label, "work (alice)");
  });

  // Fails if a file not in its form is used as it is instead of being started afresh, or an entry
  // with an identifier that is not one (short, or not base64url) is kept.
  it("a file not in its form: started afresh; a bad entry dropped", (t) => {
    const d = dir(t);
    writeFileSync(join(d, "accounts.json"), "not json", { mode: 0o600 });
    const [a] = refsOf(new AccountRefs(d, { home: HOME }), [DEFAULT]);
    assert.match(a?.account_ref ?? "", /^[A-Za-z0-9_-]{22}$/);
    writeFileSync(
      join(d, "accounts.json"),
      JSON.stringify({
        version: 1,
        accounts: [{ ...DEFAULT, account_ref: "abc", label: "default" }],
      }),
      { mode: 0o600 },
    );
    const [b] = refsOf(new AccountRefs(d, { home: HOME }), [DEFAULT]);
    assert.notEqual(b?.account_ref, "abc");
  });
});

// Fails if a display name made from the directory is not default for the default account, the
// name under ~/.claude-accounts, the last part elsewhere, or the host for one login.
it("derivedLabel", () => {
  assert.equal(derivedLabel(DEFAULT, HOME), "default");
  assert.equal(derivedLabel(WORK, HOME), "work");
  assert.equal(
    derivedLabel({ host: "claude-code", config_dir: "/srv/claude-ops", default: false }, HOME),
    "claude-ops",
  );
  assert.equal(derivedLabel(AG, HOME), "antigravity");
});

// Fails if an empty label, one over 64 bytes or one with unseen characters is taken.
it("labelProblem", () => {
  assert.equal(labelProblem("work"), null);
  assert.equal(labelProblem("x".repeat(64)), null);
  assert.match(labelProblem("") ?? "", /empty/);
  assert.match(labelProblem("é".repeat(33)) ?? "", /64 bytes/);
  assert.match(labelProblem("a\u001b[2Jb") ?? "", /not seen/);
  assert.match(labelProblem("a\ud800b") ?? "", /not seen/, "a lone surrogate (the hub refuses it)");
});

// Fails if local.status's accounts give anyone but an operator the directory, list an account
// twice, or leave out the quota (unknown until read).
it("accountStatuses: config_dir for operators only; quota unknown", () => {
  const configured = [
    { host: "claude-code", env: {}, config_dir: "/c", account_ref: "R1", account_label: "default" },
    { host: "claude-code", env: {}, config_dir: "/c", account_ref: "R1", account_label: "default" },
  ];
  assert.deepEqual(accountStatuses(configured, true), [
    {
      account_ref: "R1",
      host: "claude-code",
      account_label: "default",
      config_dir: "/c",
      quota: { state: "unknown", reason: "not_read" },
    },
  ]);
  assert.equal(accountStatuses(configured, false)[0]?.config_dir, null);
});

// Fails if an entry written before profiles existed is dropped or read as having some, a bad
// profile list is taken, or a profile is recorded twice (4.11 "dsh", 4.15).
test("profiles: absent reads as none; recorded once; a bad list drops the entry", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-refs-p-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = { host: "dsh", config_dir: "/h/.dsh", account_ref: "a".repeat(22), label: "default" };
  writeFileSync(join(dir, "accounts.json"), JSON.stringify({ version: 1, accounts: [old] }), {
    mode: 0o600,
  });
  const refs = new AccountRefs(dir);
  assert.deepEqual(refs.profilesOf("dsh", "/h/.dsh"), []);
  assert.equal(refs.addProfile("dsh", "/h/.dsh", "web"), true);
  assert.equal(refs.addProfile("dsh", "/h/.dsh", "web"), true);
  assert.equal(refs.addProfile("dsh", "/h/.dsh", "../x"), false);
  assert.equal(refs.addProfile("dsh", "/elsewhere", "web"), false, "not an account");
  assert.deepEqual(refs.profilesOf("dsh", "/h/.dsh"), ["web"]);
  const saved = JSON.parse(readFileSync(join(dir, "accounts.json"), "utf8"));
  assert.deepEqual(saved.accounts[0], { ...old, profiles: ["web"] });
  writeFileSync(
    join(dir, "accounts.json"),
    JSON.stringify({ version: 1, accounts: [{ ...old, profiles: ["../x"] }] }),
    { mode: 0o600 },
  );
  assert.deepEqual(new AccountRefs(dir).profilesOf("dsh", "/h/.dsh"), [], "dropped, not trusted");
});

// Fails if the dsh that put the plugin there is not recorded with the profile, a later one does
// not replace it, a relative path is taken, or an entry with a relative dsh is trusted (4.13).
test("dsh: recorded with a profile, the latest kept; relative refused", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-refs-d-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = { host: "dsh", config_dir: "/h/.dsh", account_ref: "a".repeat(22), label: "default" };
  writeFileSync(join(dir, "accounts.json"), JSON.stringify({ version: 1, accounts: [old] }), {
    mode: 0o600,
  });
  const refs = new AccountRefs(dir);
  assert.equal(refs.dshOf("dsh", "/h/.dsh"), null);
  assert.equal(refs.addProfile("dsh", "/h/.dsh", "web", "/a/bin/dsh"), true);
  assert.equal(refs.addProfile("dsh", "/h/.dsh", "web", "/b/bin/dsh"), true);
  assert.equal(refs.addProfile("dsh", "/h/.dsh", "tui", "bin/dsh"), false);
  assert.equal(refs.addProfile("dsh", "/h/.dsh", "tui", "/a/bin/evil"), false, "named dsh only");
  assert.equal(refs.dshOf("dsh", "/h/.dsh"), "/b/bin/dsh");
  assert.deepEqual(refs.profilesOf("dsh", "/h/.dsh"), ["web"]);
  writeFileSync(
    join(dir, "accounts.json"),
    JSON.stringify({ version: 1, accounts: [{ ...old, profiles: ["web"], dsh: "dsh" }] }),
    { mode: 0o600 },
  );
  assert.deepEqual(new AccountRefs(dir).profilesOf("dsh", "/h/.dsh"), [], "dropped, not trusted");
});
