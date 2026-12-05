// The admission list (5.1, 5.10): matched on stable identifiers, email only when verified, and a
// change to the configuration file in effect at the next check.

import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AdmissionList, admissionWarning, admitted, type Identity } from "../src/admission.ts";
import { parseConfig } from "../src/config.ts";

const alice: Identity = {
  provider: "gh",
  issuer: "https://github.com",
  subject: "12345",
  email: "Alice@Example.com",
  emailVerified: true,
  orgs: ["67890"],
};

// Fails if an entry matches anything but its stable identifier at its provider, an unverified
// email matches, or no list is not open to everyone.
test("matching: account, organisation, verified email; each at its provider", () => {
  assert.ok(admitted(null, alice), "no list: anyone");
  assert.ok(!admitted([], alice), "an empty list: nobody");
  assert.ok(admitted([{ provider: "gh", account: "12345" }], alice));
  assert.ok(!admitted([{ provider: "corp", account: "12345" }], alice), "same id, other provider");
  assert.ok(!admitted([{ provider: "gh", account: "1234" }], alice));
  assert.ok(admitted([{ provider: "gh", org: "67890" }], alice));
  assert.ok(!admitted([{ provider: "corp", org: "67890" }], alice));
  assert.ok(!admitted([{ provider: "gh", org: "6789" }], alice));
  assert.ok(admitted([{ provider: null, email: "alice@example.com" }], alice), "any provider");
  assert.ok(admitted([{ provider: "gh", email: "alice@example.com" }], alice));
  assert.ok(!admitted([{ provider: "corp", email: "alice@example.com" }], alice));
  const unverified = { ...alice, emailVerified: false };
  assert.ok(!admitted([{ provider: null, email: "alice@example.com" }], unverified));
  assert.ok(!admitted([{ provider: null, email: "alice@example.com" }], { ...alice, email: null }));
  // A Feishu tenant, by its tenant_key, at its provider.
  const bob: Identity = {
    ...alice,
    provider: "fs",
    issuer: "https://open.feishu.cn",
    orgs: ["t-1"],
  };
  assert.ok(admitted([{ provider: "fs", tenant: "t-1" }], bob));
  assert.ok(!admitted([{ provider: "fs", tenant: "t-2" }], bob));
  assert.ok(!admitted([{ provider: "gh", tenant: "t-1" }], bob));
});

test("the warning at start", () => {
  const base = {
    version: 1,
    data_dir: "/d",
    listen: { host: "127.0.0.1", port: 1 },
    origin: "https://batolin.example.com",
    providers: [{ id: "gh", kind: "github", client_id: "x", client_secret_env: "S" }],
  };
  const of = (extra: object) =>
    admissionWarning(parseConfig(JSON.stringify({ ...base, ...extra }), "c"));
  assert.match(of({}) ?? "", /no admission list: anyone/);
  assert.match(of({ admission: [] }) ?? "", /empty: nobody/);
  assert.equal(of({ admission: [{ provider: "gh", account: "1" }] }), null);
});

// Fails if an edit of the configuration file is not in effect at the next check (a boundary:
// removing someone must not wait for a restart), or if a file that no longer parses keeps
// admitting anyone.
test("the list as the file holds it now; a broken file admits nobody", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-adm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  const write = (admission: unknown, raw?: string) => {
    const doc = {
      version: 1,
      data_dir: "/d",
      listen: { host: "127.0.0.1", port: 1 },
      origin: "https://batolin.example.com",
      providers: [{ id: "gh", kind: "github", client_id: "x", client_secret_env: "S" }],
      ...(admission === undefined ? {} : { admission }),
    };
    // Written beside and renamed over, as an editor or a deployment tool would.
    writeFileSync(`${file}.tmp`, raw ?? JSON.stringify(doc));
    renameSync(`${file}.tmp`, file);
  };
  write([{ provider: "gh", account: "12345" }]);
  const logs: string[] = [];
  const list = new AdmissionList(parseConfig(readText(file), file), file, (l) => logs.push(l));
  assert.ok(list.admits(alice));
  write([{ provider: "gh", account: "99999" }]);
  assert.ok(!list.admits(alice), "removed: refused at the next check");
  write([{ provider: "gh", org: "67890" }]);
  assert.ok(list.admits(alice), "added back through the organisation");
  write(null, "{ not json");
  assert.ok(!list.admits(alice), "a broken file admits nobody");
  assert.ok(
    logs.some((l) => /no longer parses; nobody is admitted/.test(l)),
    logs.join("\n"),
  );
  write(undefined);
  assert.ok(list.admits(alice), "fixed, with no list: anyone");
  assert.ok(logs.some((l) => /parses again/.test(l)));
  assert.ok(logs.some((l) => /reloaded: no admission list/.test(l)));
  // Without a file the list stays as given.
  const fixed = new AdmissionList(parseConfig(readText(file), file), null, () => {});
  write([]);
  assert.ok(fixed.admits(alice));
});

/** A configuration file in a fresh directory, written by `write` (renamed into place). */
function configFile(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "bl-adm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  const text = (admission: unknown, providers?: unknown) =>
    JSON.stringify({
      version: 1,
      data_dir: "/d",
      listen: { host: "127.0.0.1", port: 1 },
      origin: "https://batolin.example.com",
      providers: providers ?? [
        { id: "gh", kind: "github", client_id: "x", client_secret_env: "S" },
      ],
      ...(admission === undefined ? {} : { admission }),
    });
  const write = (admission: unknown, providers?: unknown) => {
    writeFileSync(`${file}.tmp`, text(admission, providers));
    renameSync(`${file}.tmp`, file);
  };
  return { file, text, write };
}

// Fails if an edit made between the start reading the configuration and the list existing is
// missed until the next edit (the person removed would stay admitted).
test("an edit made while the process starts is not missed", (t) => {
  const c = configFile(t);
  c.write([{ provider: "gh", account: "12345" }]);
  const config = parseConfig(readText(c.file), c.file);
  c.write([{ provider: "gh", account: "99999" }]); // alice removed while the process starts
  const list = new AdmissionList(config, c.file, () => {});
  assert.ok(!list.admits(alice));
});

// Fails if a rewrite in place that keeps the file's size and modification time (cp -p, rsync -t,
// touch -r, a coarse clock) is not seen.
test("an edit in place, same size, same modification time, is seen", (t) => {
  const c = configFile(t);
  c.write([{ provider: "gh", account: "12345" }]);
  const list = new AdmissionList(parseConfig(readText(c.file), c.file), c.file, () => {});
  assert.ok(list.admits(alice));
  const before = statSync(c.file);
  const edited = c.text([{ provider: "gh", account: "12346" }]);
  assert.equal(edited.length, before.size, "the same size");
  writeFileSync(c.file, edited); // in place: same inode
  utimesSync(c.file, before.atime, before.mtime);
  assert.equal(statSync(c.file).ino, before.ino);
  assert.ok(!list.admits(alice), "seen though nothing but the content changed");
});

// Fails if an identity from a provider the configuration no longer has, or from another issuer
// than the provider's now, is admitted (an account entry is for the provider as configured now).
test("an identity from a provider no longer configured, or from another issuer, is refused", (t) => {
  const c = configFile(t);
  const corp = (issuer: string) => [
    { id: "corp", kind: "oidc", issuer, client_id: "x", client_secret_env: "S" },
  ];
  c.write([{ provider: "corp", account: "x" }], corp("https://new-idp.example.com"));
  const list = new AdmissionList(parseConfig(readText(c.file), c.file), c.file, () => {});
  const fromNew: Identity = {
    provider: "corp",
    issuer: "https://new-idp.example.com",
    subject: "x",
    email: null,
    emailVerified: false,
    orgs: [],
  };
  assert.ok(list.admits(fromNew));
  assert.ok(
    !list.admits({ ...fromNew, issuer: "https://old-idp.example.com" }),
    "the same subject at the old issuer",
  );
  assert.ok(!list.admits({ ...fromNew, provider: "gone" }), "a provider no longer configured");
  const open = new AdmissionList(
    parseConfig(c.text(undefined, corp("https://new-idp.example.com")), "c"),
    null,
    () => {},
  );
  assert.ok(!open.admits({ ...fromNew, provider: "gone" }), "even with no list");
});

function readText(file: string): string {
  return readFileSync(file, "utf8");
}
