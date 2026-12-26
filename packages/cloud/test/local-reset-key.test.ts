// `batolin device reset-key` (4.13, 5.10) with the real pieces: a device joined to this cloud,
// its local process running with its cloud link (CloudLink), the command talking to that local
// process over the local protocol. The revocation's proposal is signed by the local process,
// submitted on its control channel, confirmed on the pages with a passkey, polled to confirmed;
// then cloud.json is removed and the key replaced.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { CommandContext } from "@fluxvita/batolin/src/cli/command.ts";
import { deviceResetKeyCommand } from "@fluxvita/batolin/src/cli/commands/device-reset-key.ts";
import { Client } from "@fluxvita/batolin/src/client.ts";
import { cloudAddress } from "@fluxvita/batolin/src/cloud/address.ts";
import { CloudLink, realLink } from "@fluxvita/batolin/src/cloud/cloud-link.ts";
import { joinCloud } from "@fluxvita/batolin/src/cloud/join.ts";
import { readDeviceKey } from "@fluxvita/batolin/src/device-key.ts";
import { pathsFor, prepareHome } from "@fluxvita/batolin/src/home.ts";
import { LocalProcess } from "@fluxvita/batolin/src/local/process.ts";
import { LocalLog } from "@fluxvita/batolin/src/log.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import "./process-root.ts";
import { confirm, ORIGIN, rig } from "./proposal-rig.ts";

/** The cloud's https address reached on its loopback port. */
function toCloud(port: number): typeof fetch {
  return (input, init) => fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${port}`), init);
}

async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`not ${what} within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// Fails if reset-key does not go all the way with the real pieces: the proposal submitted by
// the local process on its control channel for this device, the person's confirmation on the
// pages revoking it on the cloud, the command seeing confirmed only then, cloud.json removed and
// the key replaced afterwards (not before), the local process's link left with no cloud.
test("device reset-key: the command, the local process with its cloud link, this cloud", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const reach = toCloud(r.cloud.port);
  // Joined with a join key issued on the pages (as local-join.test.ts does).
  const issued = await fetch(`http://127.0.0.1:${r.cloud.port}/join-keys/new`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${SESSION_COOKIE}=${alice.session}`,
      origin: ORIGIN,
    },
    body: new URLSearchParams({ device_name: "build-box", expires_in: "3600" }),
    redirect: "manual",
  });
  const issuing = (issued.headers.get("location") ?? "").replace("/confirm/", "");
  const joinKey = (await confirm(r.cloud, issuing, alice.session, alice.authenticator)).body[
    "join_key"
  ] as string;
  // A short path: the local protocol's socket lives in it.
  const dir = mkdtempSync(join(tmpdir(), "bl-rk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checked = prepareHome(join(dir, "h"), undefined, { socket: false });
  const home = checked.path;
  const joined = await joinCloud({
    home,
    address: cloudAddress(ORIGIN),
    name: "build-box",
    joinKey,
    language: "en",
    signal: new AbortController().signal,
    onPending: () => assert.fail("no user code with a join key"),
    fetch: reach,
    now: r.clock,
  });
  const oldId = joined.file.device_id;

  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    makeLink: (p) =>
      realLink(p, { connect: { host: "127.0.0.1", port: r.cloud.port, tls: false }, fetch: reach }),
  });
  const paths = pathsFor(home);
  const local = new LocalProcess(paths, new LocalLog(paths.log), { cloud: link });
  const cwd = process.cwd();
  t.after(() => {
    local.stop();
    process.chdir(cwd);
  });
  await local.start(checked);
  await until(() => link.status().state === "connected", 10_000, "connected");

  const out: Record<string, unknown>[] = [];
  const filesWhilePending: (string | null)[] = [];
  let confirmed: Promise<void> | null = null;
  const read = (name: string) => {
    try {
      return readFileSync(join(home, name), "utf8");
    } catch {
      return null;
    }
  };
  const keyBefore = read("device-key.json");
  const ctx: CommandContext = {
    env: { BATOLIN_HOME: home },
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
    language: async () => "en",
    connect: () => Client.connect({ client: { kind: "test" }, home, autospawn: false }),
    emit: (result) => {
      const o = result as Record<string, unknown>;
      out.push(o);
      if (o["state"] === "pending") {
        filesWhilePending.push(read("cloud.json"), read("device-key.json"));
        const id = String(o["proposal_id"]);
        assert.equal(o["confirm_url"], `${ORIGIN}/confirm/${id}`);
        // The person, meanwhile: the proposal confirmed with a passkey on the pages.
        confirmed = (async () => {
          const res = await confirm(r.cloud, id, alice.session, alice.authenticator);
          assert.equal(res.status, 200);
        })();
      }
    },
    readStdin: async () => "",
  };
  const code = await deviceResetKeyCommand({ pollMs: 20 }).run(ctx, {
    values: { timeout: "30" },
    positionals: [],
  });
  assert.equal(code, 0);
  await confirmed;
  assert.equal(out[0]?.["state"], "pending");
  assert.notEqual(filesWhilePending[0], null, "cloud.json kept until confirmed");
  assert.equal(filesWhilePending[1], keyBefore, "the key kept until confirmed");
  // The cloud revoked the old device; the device has a new key and no cloud.json.
  const row = r.cloud.stores.control
    .prepare("SELECT revoked_at FROM devices WHERE id = ?")
    .get(oldId) as { revoked_at: unknown };
  assert.notEqual(row.revoked_at, null, "revoked on the cloud");
  const last = out.at(-1);
  assert.equal(last?.["state"], "reset");
  const now = readDeviceKey(home);
  assert.ok(now.kind === "present");
  assert.equal(last?.["device_id"], now.key.thumbprint);
  assert.notEqual(now.key.thumbprint, oldId);
  assert.equal(read("cloud.json"), null);
  await until(() => link.status().state === "none", 10_000, "left the cloud");
});
