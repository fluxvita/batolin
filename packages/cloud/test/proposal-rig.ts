// The proposals tests' rig: a cloud on 127.0.0.1 with one identity provider, users with a web
// session and a passkey registered through the pages, devices by fake keys, and the page's
// script steps (options, then an assertion). Nothing here talks to a real provider or device.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import { FakeDevice } from "@fluxvita/batolin/test/hub/fake-device.ts";
import { RULES_VERSIONS } from "@fluxvita/batolin-protocol/rules.ts";
import { type Cloud, startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { Accounts } from "../src/web/accounts.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import { PasskeyStore } from "../src/web/passkey-store.ts";
import { FakeAuthenticator, type Faults } from "./fake-authenticator.ts";

export const ORIGIN = "https://batolin.example.com";
export type T = { after: (fn: () => void | Promise<void>) => void };

export async function rig(t: T, o: { clientIpHeader?: string; graceMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bl-proposals-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  /** Writes the configuration (replaced whole, as an edit would), with this admission list. */
  const admit = (admission: unknown) => {
    writeFileSync(
      `${file}.tmp`,
      JSON.stringify({
        version: 1,
        data_dir: join(dir, "data"),
        listen: { host: "127.0.0.1", port: 0 },
        origin: ORIGIN,
        providers: [
          {
            id: "corp",
            kind: "oidc",
            issuer: "https://idp.example.com",
            client_id: "c",
            client_secret_env: "S",
          },
        ],
        ...(admission === undefined ? {} : { admission }),
        ...(o.clientIpHeader === undefined ? {} : { client_ip_header: o.clientIpHeader }),
      }),
    );
    renameSync(`${file}.tmp`, file);
  };
  admit(undefined);
  let now = Date.now();
  const logs: string[] = [];
  const config = parseConfig(readFileSync(file, "utf8"), file);
  const cloud = await startCloud(config, {
    configFile: file,
    log: (l) => logs.push(l),
    now: () => now,
    secrets: new Map([["corp", "s"]]),
    ...(o.graceMs === undefined ? {} : { graceMs: o.graceMs }),
  });
  t.after(() => cloud.close());
  const clock = () => now;
  const accounts = new Accounts(cloud.stores.control, clock, config.providers);
  const store = new PasskeyStore(cloud.stores.control, clock);
  const decided: string[] = [];
  const devices = new Map<string, string>();
  const tag = (device: string) => devices.get(device) ?? device;
  cloud.proposals.onDecided((device, id, d) =>
    decided.push(`${tag(device)}:${id}:${d.state}${d.reason === undefined ? "" : `:${d.reason}`}`),
  );
  /** A user with a session and a registered passkey. */
  const user = async (subject: string) => {
    const id = accounts.login({
      issuer: "https://idp.example.com",
      subject,
      provider: "corp",
      displayName: `User ${subject}`,
      email: null,
      emailVerified: false,
      orgs: [],
    });
    const session = accounts.createSession(id);
    const authenticator = new FakeAuthenticator();
    const o = await post(cloud, "/passkeys/register/options", {}, session);
    const options = o.body as { challenge: string; rp: { id: string }; user: { id: string } };
    const response = authenticator.create({
      challenge: options.challenge,
      rpId: options.rp.id,
      origin: ORIGIN,
      userId: options.user.id,
    });
    const done = await post(cloud, "/passkeys/register", { response }, session);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return { id, session, authenticator };
  };
  /** A device of the user, by a fake device's key. */
  const device = async (userId: string, name: string) => {
    const d = await FakeDevice.create(clock);
    cloud.control.addDevice({ id: d.id, user: userId, name });
    devices.set(d.id, name);
    return d;
  };
  /** A submission's payload with the claims 5.10 asks for, for `kind` and `params`. */
  const payload = (kind: string, params: unknown, extra: Record<string, unknown> = {}) => {
    const iat = Math.floor(now / 1000);
    return {
      kind,
      params,
      aud: ORIGIN,
      iat,
      exp: iat + 900,
      jti: createHash("sha256").update(`${Math.random()}`).digest("base64url"),
      ...extra,
    };
  };
  /** Submitted by a device that reads `versions` of the rules (its hello; all of them). */
  const submit = async (
    d: FakeDevice,
    kind: string,
    params: unknown,
    versions: readonly number[] = RULES_VERSIONS,
  ) => cloud.proposals.submitProposal(d.id, await d.submission(payload(kind, params)), versions);
  return {
    cloud,
    dir,
    accounts,
    store,
    logs,
    clock,
    decided,
    user,
    device,
    payload,
    submit,
    admit,
    advance: (ms: number) => (now += ms),
  };
}

export async function post(
  cloud: Cloud,
  path: string,
  body: unknown,
  session: string | null,
  origin: string | null = ORIGIN,
) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (session !== null) headers["cookie"] = `${SESSION_COOKIE}=${session}`;
  if (origin !== null) headers["origin"] = origin;
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

export async function get(cloud: Cloud, path: string, session: string | null) {
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`, {
    headers: session === null ? {} : { cookie: `${SESSION_COOKIE}=${session}` },
    redirect: "manual",
  });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

/** The page's script: options, then the authenticator's assertion over them. */
export async function assertion(
  cloud: Cloud,
  id: string,
  session: string,
  a: FakeAuthenticator,
  f: Faults = {},
) {
  const o = await post(cloud, `/confirm/${id}/options`, {}, session);
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const options = o.body as { challenge: string; rpId: string };
  return a.get({ challenge: options.challenge, rpId: options.rpId, origin: ORIGIN }, f);
}

export async function confirm(
  cloud: Cloud,
  id: string,
  session: string,
  a: FakeAuthenticator,
  f: Faults = {},
) {
  const response = await assertion(cloud, id, session, a, f);
  return post(cloud, `/confirm/${id}`, { response }, session);
}

export const revokedAt = (cloud: Cloud, device: string) =>
  (
    cloud.stores.control.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(device) as {
      revoked_at: string | null;
    }
  ).revoked_at;

/** The ControlError a submission was refused with, by its code. */
export async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ControlError) return err.code;
    throw err;
  }
  return "accepted";
}
