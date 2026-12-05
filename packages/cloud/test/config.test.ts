import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, isLoopback, parseConfig, providerSecrets } from "../src/config.ts";

const corp = {
  id: "corp",
  kind: "oidc",
  issuer: "https://idp.example.com",
  client_id: "batolin",
  client_secret_env: "BATOLIN_OIDC_CORP_SECRET",
};
const gh = { id: "gh", kind: "github", client_id: "Iv1.0", client_secret_env: "GH_SECRET" };
const ok = {
  version: 1,
  data_dir: "/srv/batolin-cloud",
  listen: { host: "127.0.0.1", port: 8080 },
  origin: "https://batolin.example.com",
  providers: [corp],
};

const parse = (value: unknown) => parseConfig(JSON.stringify(value), "cloud.json");

function refused(value: unknown, pattern: RegExp, text = JSON.stringify(value)): void {
  assert.throws(
    () => parseConfig(text, "cloud.json"),
    (err: unknown) => err instanceof ConfigError && pattern.test(err.message),
    text,
  );
}

test("a valid configuration", () => {
  assert.deepEqual(parse(ok), {
    dataDir: "/srv/batolin-cloud",
    host: "127.0.0.1",
    port: 8080,
    origin: "https://batolin.example.com",
    providers: [
      {
        id: "corp",
        kind: "oidc",
        issuer: "https://idp.example.com",
        clientId: "batolin",
        clientSecretEnv: "BATOLIN_OIDC_CORP_SECRET",
        orgClaim: null,
      },
    ],
    admission: null,
    clientIpHeader: null,
  });
});

// Fails if a configuration with an unknown, missing or ill-typed key, or a duplicate key, is
// accepted.
test("strict: unknown, missing, duplicate and ill-typed keys are refused", () => {
  refused({ ...ok, tls: null }, /cloud\.json: \/tls: unknown key "tls"/);
  refused({ ...ok, listen: { ...ok.listen, tls: true } }, /\/listen\/tls: unknown key/);
  refused({ version: 1, listen: ok.listen }, /\/data_dir: is missing/);
  refused({ ...ok, version: 2 }, /\/version: must be 1/);
  refused({ ...ok, data_dir: "relative/dir" }, /\/data_dir: must be an absolute path/);
  refused({ ...ok, listen: { ...ok.listen, port: 70000 } }, /\/listen\/port/);
  refused({ ...ok, listen: { ...ok.listen, port: "8080" } }, /\/listen\/port/);
  refused([], /cloud\.json: \/: must be an object/);
  refused(null, /duplicate|twice/i, '{"version":1,"version":1,"data_dir":"/d","listen":{}}');
  refused(null, /line 1, column/, "{");
});

// Fails if the cloud process could be made to listen in plain HTTP on anything but loopback.
test("plain HTTP: only a loopback address is accepted", () => {
  for (const host of ["127.0.0.1", "127.1.2.3", "::1", "0:0:0:0:0:0:0:1"]) {
    assert.ok(isLoopback(host), host);
    assert.equal(parse({ ...ok, listen: { host, port: 1 } }).host, host);
  }
  for (const host of [
    "0.0.0.0",
    "::",
    "192.0.2.1",
    "localhost",
    "",
    "::ffff:127.0.0.1",
    "::1%lo0",
  ]) {
    assert.ok(!isLoopback(host), host);
    refused({ ...ok, listen: { host, port: 1 } }, /\/listen\/host: must be a loopback address/);
  }
});

// Fails if the origin browsers reach the cloud at is not https only, or carries anything after
// the host and port (it is compared with request Origin headers exactly).
test("origin: https, host and port only, in normal form", () => {
  assert.equal(
    parse({ ...ok, origin: "https://Batolin.Example.com:443/" }).origin,
    "https://batolin.example.com",
  );
  assert.equal(
    parse({ ...ok, origin: "https://batolin.example.com:8443" }).origin,
    "https://batolin.example.com:8443",
  );
  for (const origin of [
    "http://batolin.example.com",
    "https://batolin.example.com/app",
    "https://batolin.example.com/?x=1",
    "https://user:pw@batolin.example.com",
    "batolin.example.com",
    42,
  ]) {
    refused({ ...ok, origin }, /\/origin/);
  }
  refused({ version: 1, data_dir: "/d", listen: ok.listen, providers: [] }, /\/origin: is missing/);
});

// Fails if a provider is accepted with an unknown kind, a reused id, a secret in the file, an
// issuer that is not https (but loopback), or a key of another kind.
test("providers: kinds, ids, the secret's variable, the issuer", () => {
  const both = parse({ ...ok, providers: [corp, gh, { ...gh, id: "fs", kind: "feishu" }] });
  assert.deepEqual(
    both.providers.map((p) => [p.id, p.kind, p.issuer]),
    [
      ["corp", "oidc", "https://idp.example.com"],
      ["gh", "github", "https://github.com"],
      ["fs", "feishu", "https://open.feishu.cn"],
    ],
  );
  assert.equal(
    parse({
      ...ok,
      providers: [{ ...corp, issuer: "http://127.0.0.1:9000/", org_claim: "groups" }],
    }).providers[0]?.issuer,
    "http://127.0.0.1:9000/",
    "kept exactly as written",
  );
  assert.equal(
    parse({ ...ok, providers: [{ ...corp, issuer: "https://idp.example.com/tenant/" }] })
      .providers[0]?.issuer,
    "https://idp.example.com/tenant/",
  );
  refused(
    { ...ok, providers: [{ ...corp, issuer: "http://localhost:9000" }] },
    /\/issuer: must be an https/,
  );
  refused(
    { ...ok, providers: [{ ...corp, kind: "saml" }] },
    /\/providers\/0\/kind: must be one of/,
  );
  refused({ ...ok, providers: [corp, corp] }, /\/providers\/1\/id: "corp" is used twice/);
  refused({ ...ok, providers: [{ ...corp, id: "Corp!" }] }, /\/providers\/0\/id/);
  refused(
    { ...ok, providers: [{ ...corp, client_secret: "s3cret" }] },
    /unknown key "client_secret"/,
  );
  refused(
    { ...ok, providers: [{ ...corp, client_secret_env: "not a name" }] },
    /client_secret_env/,
  );
  refused(
    { ...ok, providers: [{ ...corp, issuer: "http://idp.example.com" }] },
    /\/issuer: must be an https/,
  );
  refused({ ...ok, providers: [{ ...corp, issuer: undefined }] }, /\/issuer: is missing/);
  assert.equal(
    parse({ ...ok, providers: [{ ...gh, issuer: "https://github.com" }] }).providers[0]?.issuer,
    "https://github.com",
  );
  refused(
    { ...ok, providers: [{ ...gh, issuer: "https://gitlab.example.com" }] },
    /\/issuer: is always "https:\/\/github\.com" for github/,
  );
  refused(
    { ...ok, providers: [gh, { ...gh, id: "gh2" }] },
    /\/providers\/1\/issuer: "https:\/\/github\.com" is the issuer of another provider/,
  );
  refused(
    { ...ok, providers: [corp, { ...corp, id: "corp2" }] },
    /is the issuer of another provider/,
  );
  refused({ ...ok, providers: [{ ...gh, org_claim: "orgs" }] }, /unknown key "org_claim"/);
  refused({ ...ok, providers: {} }, /\/providers: must be an array/);
});

// Fails if an admission entry is accepted that names no configured provider, has not exactly one
// of account, org, email, or an email is not compared case-insensitively.
test("admission: entries of one kind each, naming configured providers", () => {
  assert.equal(parse(ok).admission, null, "no list: null (anyone may log in)");
  assert.deepEqual(parse({ ...ok, admission: [] }).admission, [], "an empty list: nobody");
  assert.deepEqual(
    parse({
      ...ok,
      providers: [corp, gh],
      admission: [
        { provider: "gh", account: "12345" },
        { provider: "gh", org: "67890" },
        { email: "A@Example.com" },
        { provider: "corp", email: "b@example.com" },
      ],
    }).admission,
    [
      { provider: "gh", account: "12345" },
      { provider: "gh", org: "67890" },
      { provider: null, email: "a@example.com" },
      { provider: "corp", email: "b@example.com" },
    ],
  );
  refused({ ...ok, admission: [{ provider: "nope", account: "1" }] }, /\/admission\/0\/provider/);
  refused({ ...ok, admission: [{ account: "1" }] }, /\/admission\/0\/provider: is missing/);
  refused({ ...ok, admission: [{ provider: "corp", account: "1", org: "x" }] }, /exactly one/);
  refused({ ...ok, admission: [{ provider: "corp" }] }, /exactly one/);
  refused(
    { ...ok, admission: [{ provider: "corp", account: "" }] },
    /\/account: must be a non-empty/,
  );
  refused({ ...ok, admission: [{ email: "a@example.com", note: "x" }] }, /unknown key "note"/);
});

// Fails if an entry of a kind its provider can never match is accepted (it would be silently
// ignored): tenant only for Feishu; org only for GitHub, or OIDC with org_claim.
test("admission: tenant for Feishu, org for GitHub or OIDC with org_claim", () => {
  const fs = { id: "fs", kind: "feishu", client_id: "cli_x", client_secret_env: "FS_SECRET" };
  const withClaim = {
    ...corp,
    id: "claimed",
    issuer: "https://idp2.example.com",
    org_claim: "groups",
  };
  const base = { ...ok, providers: [corp, gh, fs, withClaim] };
  assert.deepEqual(
    parse({
      ...base,
      admission: [
        { provider: "fs", tenant: "t-1" },
        { provider: "gh", org: "67890" },
        { provider: "claimed", org: "eng" },
      ],
    }).admission,
    [
      { provider: "fs", tenant: "t-1" },
      { provider: "gh", org: "67890" },
      { provider: "claimed", org: "eng" },
    ],
  );
  refused(
    { ...base, admission: [{ provider: "gh", tenant: "t-1" }] },
    /\/admission\/0\/tenant: is for a Feishu provider/,
  );
  refused(
    { ...base, admission: [{ provider: "fs", org: "t-1" }] },
    /\/admission\/0\/org: is for a GitHub provider/,
  );
  refused(
    { ...base, admission: [{ provider: "corp", org: "eng" }] },
    /\/org: is for a GitHub provider, or an OIDC provider with org_claim/,
  );
});

// Fails if a provider's client secret is taken from anywhere but the variable its configuration
// names, or a missing or empty one does not refuse the start.
test("client secrets come from the environment", () => {
  const config = parse({ ...ok, providers: [corp, gh] });
  assert.deepEqual(
    [...providerSecrets(config, { BATOLIN_OIDC_CORP_SECRET: "a", GH_SECRET: "b" }).entries()],
    [
      ["corp", "a"],
      ["gh", "b"],
    ],
  );
  for (const env of [
    { BATOLIN_OIDC_CORP_SECRET: "a" },
    { BATOLIN_OIDC_CORP_SECRET: "a", GH_SECRET: "" },
  ]) {
    assert.throws(
      () => providerSecrets(config, env),
      (err: unknown) => err instanceof ConfigError && /GH_SECRET/.test(err.message),
    );
  }
});
