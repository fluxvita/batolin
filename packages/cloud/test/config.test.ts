import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, isLoopback, parseConfig } from "../src/config.ts";

const ok = {
  version: 1,
  data_dir: "/srv/batolin-cloud",
  listen: { host: "127.0.0.1", port: 8080 },
};

function refused(value: unknown, pattern: RegExp, text = JSON.stringify(value)): void {
  assert.throws(
    () => parseConfig(text, "cloud.json"),
    (err: unknown) => err instanceof ConfigError && pattern.test(err.message),
    text,
  );
}

test("a valid configuration", () => {
  assert.deepEqual(parseConfig(JSON.stringify(ok), "cloud.json"), {
    dataDir: "/srv/batolin-cloud",
    host: "127.0.0.1",
    port: 8080,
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
    assert.equal(parseConfig(JSON.stringify({ ...ok, listen: { host, port: 1 } }), "c").host, host);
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
