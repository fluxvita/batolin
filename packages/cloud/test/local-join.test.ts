// `batolin device join`'s side (packages/local) against this cloud (5.10): the check code the
// device prints is the one the confirmation page shows, and the device code flow and the join
// key grant run end to end between the two, the person's part done through the pages.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { CommandContext } from "@fluxvita/batolin/src/cli/command.ts";
import { deviceJoinCommand } from "@fluxvita/batolin/src/cli/commands/device-join.ts";
import type { Client } from "@fluxvita/batolin/src/client.ts";
import { cloudAddress } from "@fluxvita/batolin/src/cloud/address.ts";
import { CloudLink, realLink } from "@fluxvita/batolin/src/cloud/cloud-link.ts";
import {
  checkCode as deviceCheckCode,
  joinCloud,
  type Pending,
} from "@fluxvita/batolin/src/cloud/join.ts";
import { prepareHome } from "@fluxvita/batolin/src/home.ts";
import { checkCode } from "@fluxvita/batolin/src/hub/device/register.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import { confirm, get, ORIGIN, rig } from "./proposal-rig.ts";

type T = { after: (fn: () => void | Promise<void>) => void };

function deviceHome(t: T): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-localjoin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return prepareHome(join(dir, "home"), undefined, { socket: false }).path;
}

/** The cloud's https address reached on its loopback port. */
function toCloud(port: number): typeof fetch {
  return (input, init) => fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${port}`), init);
}

/** The person's part: the user code entered at /device; the proposal it made. */
async function enter(port: number, session: string, code: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/device`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${SESSION_COOKIE}=${session}`,
      origin: ORIGIN,
    },
    body: new URLSearchParams({ user_code: code }),
    redirect: "manual",
  });
  const id = /^\/confirm\/([A-Za-z0-9_-]{22})$/.exec(res.headers.get("location") ?? "")?.[1];
  assert.ok(id, `no proposal: ${res.status}`);
  return id;
}

// Fails if the device's check code and the cloud's differ for any thumbprint.
test("the check code: the device's and the cloud's page agree", () => {
  for (let i = 0; i < 200; i++) {
    const thumbprint = randomBytes(32).toString("base64url");
    assert.equal(deviceCheckCode(thumbprint), checkCode(thumbprint), thumbprint);
  }
});

// Fails if the device code flow does not run end to end between the device's side and this
// cloud: the device's request taken, the code it shows entered, the page showing its check
// code, its poll answered pending then with its token, cloud.json written for the device the
// cloud recorded.
test("the device code flow, the device's side against this cloud", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const home = deviceHome(t);
  let shown: Pending | null = null;
  let approved: Promise<void> | null = null;
  const joined = await joinCloud({
    home,
    address: cloudAddress(ORIGIN),
    name: "build-box",
    joinKey: null,
    language: "en",
    signal: new AbortController().signal,
    onPending: (p) => {
      shown = p;
      // The person, meanwhile: the code entered, the page read, confirmed with a passkey.
      approved = (async () => {
        const id = await enter(r.cloud.port, alice.session, p.user_code);
        const page = (await get(r.cloud, `/confirm/${id}`, alice.session)).body;
        assert.ok(page.includes(p.check_code), "the page shows the device's check code");
        assert.equal((await confirm(r.cloud, id, alice.session, alice.authenticator)).status, 200);
      })();
    },
    fetch: toCloud(r.cloud.port),
    now: r.clock,
    // The device's wait: the cloud's clock moves with it; the first waits for the person.
    sleep: async (ms) => {
      if (approved !== null) await approved;
      r.advance(ms);
    },
  });
  assert.ok(shown !== null);
  const id = joined.file.device_id;
  assert.equal(joined.file.origin, ORIGIN);
  const row = r.cloud.stores.control.prepare("SELECT user, name FROM devices WHERE id = ?").get(id);
  assert.deepEqual({ ...row }, { user: alice.id, name: "build-box" });
  assert.deepEqual(JSON.parse(readFileSync(join(home, "cloud.json"), "utf8")), {
    version: 1,
    ...joined.file,
  });
});

// Fails if a join key issued on the pages is not redeemed by the device's side for its own key,
// or the device is not recorded as the issuer's.
test("the join key, the device's side against this cloud", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const res = await fetch(`http://127.0.0.1:${r.cloud.port}/join-keys/new`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${SESSION_COOKIE}=${alice.session}`,
      origin: ORIGIN,
    },
    body: new URLSearchParams({ device_name: "ci-runner", expires_in: "3600" }),
    redirect: "manual",
  });
  const proposal = (res.headers.get("location") ?? "").replace("/confirm/", "");
  const key = (await confirm(r.cloud, proposal, alice.session, alice.authenticator)).body[
    "join_key"
  ] as string;
  const home = deviceHome(t);
  const joined = await joinCloud({
    home,
    address: cloudAddress(ORIGIN),
    name: "ci-runner",
    joinKey: key,
    language: "en",
    signal: new AbortController().signal,
    onPending: () => assert.fail("no user code with a join key"),
    fetch: toCloud(r.cloud.port),
    now: r.clock,
  });
  const row = r.cloud.stores.control
    .prepare("SELECT user, name FROM devices WHERE id = ?")
    .get(joined.file.device_id);
  assert.deepEqual({ ...row }, { user: alice.id, name: "ci-runner" });
});

// Fails if `batolin device join` does not go all the way with the real pieces: the device code
// flow against this cloud (the person's part on the pages), cloud.json written, the local
// process's cloud link (CloudLink, as the local process runs it) seeing it and connecting with
// the key join made, and the command reporting success only once local.status says connected.
// Only the local socket between the command and the local process is stood in for: the status
// it answers is the link's own.
test("device join to connected: the command, this cloud and the local process's link", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const home = deviceHome(t);
  const reach = toCloud(r.cloud.port);
  const link = new CloudLink({
    home,
    version: "0.0.0-test",
    log: () => {},
    checkMs: 50,
    makeLink: (p) =>
      realLink(p, { connect: { host: "127.0.0.1", port: r.cloud.port, tls: false }, fetch: reach }),
  });
  t.after(() => link.stop());
  link.start();
  let approved: Promise<void> | null = null;
  const out: Record<string, unknown>[] = [];
  const input = new PassThrough();
  input.end();
  const ctx: CommandContext = {
    env: { BATOLIN_HOME: home },
    stdin: input,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
    language: async () => "en",
    connect: async () =>
      ({
        request: async (op: string) => {
          assert.equal(op, "local.status");
          return { cloud: link.status() };
        },
      }) as unknown as Client,
    emit: (result) => {
      const o = result as Record<string, unknown>;
      out.push(o);
      if (o["state"] === "pending") {
        approved = (async () => {
          const id = await enter(r.cloud.port, alice.session, o["user_code"] as string);
          assert.equal(
            (await confirm(r.cloud, id, alice.session, alice.authenticator)).status,
            200,
          );
        })();
      }
    },
    readStdin: async () => "",
  };
  const cmd = deviceJoinCommand({
    fetch: reach,
    now: r.clock,
    sleep: async (ms) => {
      if (approved !== null) await approved;
      r.advance(ms);
    },
    statusPollMs: 50,
  });
  assert.equal(link.status().state, "none", "not joined yet");
  const code = await cmd.run(ctx, { values: { name: "build-box" }, positionals: [ORIGIN] });
  assert.equal(code, 0);
  const last = out.at(-1);
  assert.equal(last?.["state"], "connected");
  assert.equal(link.status().state, "connected");
  assert.equal(link.status().device_id, last?.["device_id"]);
  const row = r.cloud.stores.control
    .prepare("SELECT user, name FROM devices WHERE id = ?")
    .get(last?.["device_id"] as string);
  assert.deepEqual({ ...row }, { user: alice.id, name: "build-box" });
});
