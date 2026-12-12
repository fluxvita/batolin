// The cloud process (decision 0009): one process per data directory, holding the control plane,
// the relay and the entry. This is its skeleton: the data directory checked as the local
// process checks its own, the single-instance lock, the two databases, and an HTTP server with
// a health check only.

import { randomBytes } from "node:crypto";
import { unlinkSync } from "node:fs";
import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { readOwnFile, replaceOwnFile, sweepReplaceTemps } from "@fluxvita/batolin/src/files.ts";
import { prepareHome } from "@fluxvita/batolin/src/home.ts";
import { ControlPlane } from "@fluxvita/batolin/src/hub/control/plane.ts";
import { DeviceAuth } from "@fluxvita/batolin/src/hub/device/auth.ts";
import { Notices } from "@fluxvita/batolin/src/hub/device/notices.ts";
import { Registration } from "@fluxvita/batolin/src/hub/device/registration.ts";
import { DeviceServer } from "@fluxvita/batolin/src/hub/device/server.ts";
import { TokenEndpoint } from "@fluxvita/batolin/src/hub/device/token-endpoint.ts";
import { Proposals } from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import { Relay } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { acquirePidLock, releasePidLock } from "@fluxvita/batolin/src/local/lock.ts";
import { AdmissionList, admissionWarning, userAdmission } from "./admission.ts";
import type { CloudConfig, ProviderConfig } from "./config.ts";
import { ConfirmPages } from "./proposals/confirm-pages.ts";
import { InvitePages } from "./proposals/invite-pages.ts";
import { StartPages } from "./proposals/start-pages.ts";
import { checkProviderIds, configuredProviders } from "./provider-ids.ts";
import { type CloudStores, openStores } from "./storage.ts";
import { Accounts } from "./web/accounts.ts";
import { DevicePages } from "./web/device-pages.ts";
import { securityHeaders } from "./web/http.ts";
import { Login } from "./web/login.ts";
import {
  type Endpoints,
  FEISHU,
  FeishuProvider,
  GITHUB,
  GitHubProvider,
} from "./web/oauth-plain.ts";
import { OidcProvider } from "./web/oidc.ts";
import { Pages } from "./web/pages.ts";
import { passkeyKinds } from "./web/passkey-kinds.ts";
import { PasskeyStore } from "./web/passkey-store.ts";
import { PasskeyPages } from "./web/passkeys.ts";
import type { IdentityProvider } from "./web/providers.ts";

/** How often devices whose user left the admission list are looked for. */
export const ADMISSION_SWEEP_MS = 10_000;

/** How often decisions made by another process are looked for, to tell their devices. */
export const ANNOUNCE_MS = 1_000;

/** The health check's path. */
export const HEALTH_PATH = "/healthz";

/**
 * The address the running process listens on, recorded in the data directory once it listens:
 * `{pid, host, port, token}`. A process judging the lock asks the health check there, not at
 * the address in its own configuration, and takes the holder for alive only if the answer
 * names the lock's pid and this token: another service answering 200 does not count.
 */
export const ADDR_FILE = "cloud.addr";

/** How long a health check of the lock's holder may take; no answer in time counts as alive. */
export const HOLDER_PROBE_MS = 1000;

/** The cloud process cannot start: a refusal, with the reason. */
export class CloudStartError extends Error {}

export interface Cloud {
  /** The data directory's real path. */
  dataDir: string;
  /** The port listened on (the configured one, or the one picked for 0). */
  port: number;
  stores: CloudStores;
  /** Devices' tokens and authentication: what the device connection's handshake uses. */
  deviceAuth: DeviceAuth;
  /** The control plane: lines, names, devices' lines; what a confirmed proposal performs. */
  control: ControlPlane;
  /** Proposals: devices submit them (proposal.submit, proposal.get, proposal.decided). */
  proposals: Proposals;
  /** Notices for a user's devices: hello's notices, pushing them, notice.ack. */
  notices: Notices;
  close(): Promise<void>;
}

export interface CloudOptions {
  log?: (line: string) => void;
  /**
   * The configuration file `config` was read from: its admission list is looked at again on
   * every check, so an edit takes effect at once (5.10). Without it the list stays as given.
   */
  configFile?: string;
  /** The clock (tests). */
  now?: () => number;
  /** Each provider's client secret by provider id (config.ts providerSecrets). */
  secrets?: ReadonlyMap<string, string>;
  /** Tests only: how long a request to an identity provider may take (default 10 s). */
  providerTimeoutMs?: number;
  /** Tests only: GitHub's or Feishu's endpoints by provider id, in place of the real ones. */
  endpoints?: ReadonlyMap<string, Endpoints>;
  /** Tests only: how often the sweeps run (default ADMISSION_SWEEP_MS). */
  sweepMs?: number;
  /** Tests only: how long a device may be gone before it is lost (default GRACE_MS, 5.5). */
  graceMs?: number;
}

/**
 * Starts the cloud process. Refuses (throws) when the data directory fails its check, another
 * cloud process holds `cloud.pid`, a database fails to open (its files, its settings read back,
 * a version newer than this code), or the address cannot be listened on. Nothing is left held
 * after a refusal.
 */
export async function startCloud(config: CloudConfig, options: CloudOptions = {}): Promise<Cloud> {
  const log = options.log ?? ((line: string) => process.stderr.write(`batolin-cloud: ${line}\n`));
  const checked = prepareHome(config.dataDir, undefined, { socket: false });
  const lockPath = join(checked.path, "cloud.pid");
  // Nothing is written in the data directory before the lock is ours.
  const locked = await acquirePidLock({
    path: lockPath,
    answers: (pid) => holderAnswers(checked.path, pid),
  });
  if (!locked) throw new CloudStartError(`another cloud process holds ${lockPath}`);
  sweepReplaceTemps(checked.path, ADDR_FILE);
  const token = randomBytes(16).toString("hex");
  let stores: CloudStores;
  try {
    stores = openStores(checked.path);
  } catch (err) {
    releasePidLock(lockPath);
    throw err;
  }
  // Each provider id once used still means the same identity source (5.10 providers).
  let wrongProviders: string[];
  try {
    wrongProviders = checkProviderIds(stores.control, config.providers);
  } catch (err) {
    stores.close();
    releasePidLock(lockPath);
    throw err;
  }
  if (wrongProviders.length > 0) {
    stores.close();
    releasePidLock(lockPath);
    throw new CloudStartError(
      `the identity providers do not match what was used: ${wrongProviders.join("; ")}`,
    );
  }
  const warning = admissionWarning(config);
  if (warning !== null) log(`warning: ${warning}`);
  if (config.clientIpHeader === null) {
    log(
      "warning: client_ip_header is not set: source addresses are the connection's, and behind " +
        "a reverse proxy the per-address limits apply to everyone at once",
    );
  }
  const accounts = new Accounts(stores.control, options.now, config.providers);
  const admission = new AdmissionList(config, options.configFile ?? null, log);
  const pages = new Pages({ origin: config.origin, accounts, admission, log });
  const passkeyStore = new PasskeyStore(stores.control, options.now);
  const deviceAuth = new DeviceAuth({
    origin: config.origin,
    db: stores.control,
    admission: userAdmission(accounts, admission),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  // Events to devices go through the connection layer, made below once the server is.
  let devices: DeviceServer | null = null;
  const control = new ControlPlane({
    db: stores.control,
    log,
    toDevice: (device, event) => devices?.deliver(device, event),
    providers: configuredProviders(stores.control, config.providers),
    admits: (user) => {
      const account = accounts.account(user);
      return account !== null && admission.admits(account);
    },
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const notices = new Notices(stores.control, options.now, log);
  const proposals = new Proposals({
    db: stores.control,
    passkeys: passkeyKinds(stores.control, options.now),
    origin: config.origin,
    control,
    log,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const passkeys = new PasskeyPages({
    origin: config.origin,
    db: stores.control,
    store: passkeyStore,
    pages,
    admission,
    proposals,
    log,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const startPages = new StartPages({
    origin: config.origin,
    db: stores.control,
    proposals,
    pages,
  });
  const invitePages = new InvitePages({
    origin: config.origin,
    db: stores.control,
    proposals,
    pages,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const registration = new Registration({
    origin: config.origin,
    db: stores.control,
    auth: deviceAuth,
    control,
    proposals,
    clientIpHeader: config.clientIpHeader,
    log,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const devicePages = new DevicePages({
    origin: config.origin,
    pages,
    registration,
    clientIpHeader: config.clientIpHeader,
  });
  const tokens = new TokenEndpoint(deviceAuth, options.now, registration);
  const confirmPages = new ConfirmPages({
    db: stores.control,
    origin: config.origin,
    proposals,
    store: passkeyStore,
    pages,
    log,
  });
  let providers: IdentityProvider[];
  try {
    providers = config.providers.map((p) =>
      identityProvider(
        p,
        options.secrets?.get(p.id),
        options.providerTimeoutMs,
        options.endpoints?.get(p.id),
        log,
      ),
    );
  } catch (err) {
    stores.close();
    releasePidLock(lockPath);
    throw err;
  }
  const login = new Login({
    origin: config.origin,
    db: stores.control,
    providers,
    accounts,
    admission,
    sessionCookie: (userId) => pages.sessionCookie(userId),
    log,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const relay = new Relay({
    db: stores.relay,
    view: control,
    log,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  devices = new DeviceServer({
    authenticate: (req) => deviceAuth.authenticate(req),
    auth: deviceAuth,
    proposals: {
      submit: (device, jws) => proposals.submitProposal(device, jws),
      state: async (device, id) => proposals.proposalState(device, id),
      onDecided: (listener) => proposals.onDecided(listener),
    },
    control,
    channel: control,
    relay,
    notices,
    log,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
  });
  const server = createServer((req, res) => {
    void handle(req, res, token, [
      (q, r) => pages.handle(q, r),
      (q, r) => login.handle(q, r),
      (q, r) => passkeys.handle(q, r),
      (q, r) => confirmPages.handle(q, r),
      (q, r) => startPages.handle(q, r),
      (q, r) => invitePages.handle(q, r),
      (q, r) => registration.handle(q, r),
      (q, r) => devicePages.handle(q, r),
      (q, r, path) => tokens.handle(q, r, path),
    ]);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.port, config.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (err) {
    stores.close();
    releasePidLock(lockPath);
    throw new CloudStartError(
      `cannot listen on ${config.host}:${config.port}: ${(err as Error).message}`,
    );
  }
  devices.attach(server);
  const port = (server.address() as AddressInfo).port;
  try {
    const addr = { pid: process.pid, host: config.host, port, token };
    replaceOwnFile(checked.path, ADDR_FILE, `${JSON.stringify(addr)}\n`);
  } catch (err) {
    server.close();
    stores.close();
    releasePidLock(lockPath);
    throw err;
  }
  log(`listening on http://${hostForUrl(config.host)}:${port}, data directory ${checked.path}`);
  // Devices whose user left the admission list end their connections (5.10), soon after an edit;
  // proposals past their time are recorded as expired and their devices told, old ones go.
  const sweeping = setInterval(() => {
    // Each on its own: one failing does not keep the others from running.
    const sweeps: [string, () => void][] = [
      ["devices", () => deviceAuth.sweep()],
      ["proposals", () => proposals.sweep()],
      ["notices", () => notices.purge()],
      ["relay", () => relay.sweep()],
      ["registration", () => registration.sweep()],
    ];
    for (const [name, sweep] of sweeps) {
      try {
        sweep();
      } catch (err) {
        log(`sweep (${name}): ${String(err)}`);
      }
    }
  }, options.sweepMs ?? ADMISSION_SWEEP_MS);
  sweeping.unref();
  // Decisions another process made (a passkey reset's cancellations): told within a second.
  const announcing = setInterval(() => {
    try {
      proposals.announceDecided();
    } catch (err) {
      log(`announcing decisions: ${String(err)}`);
    }
  }, ANNOUNCE_MS);
  announcing.unref();
  let closing: Promise<void> | null = null;
  return {
    dataDir: checked.path,
    port,
    stores,
    deviceAuth,
    control,
    proposals,
    notices,
    close() {
      clearInterval(sweeping);
      clearInterval(announcing);
      proposals.close();
      devices?.close();
      closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }).finally(() => {
        stores.close();
        removeOwnAddr(checked.path, token);
        releasePidLock(lockPath);
      });
      return closing;
    },
  };
}

/** The adapter of a configured provider (5.1). */
function identityProvider(
  p: ProviderConfig,
  secret: string | undefined,
  timeoutMs: number | undefined,
  endpoints: Endpoints | undefined,
  log: (line: string) => void,
): IdentityProvider {
  if (secret === undefined) throw new CloudStartError(`provider ${p.id}: no client secret given`);
  switch (p.kind) {
    case "oidc":
      return new OidcProvider(p, secret, timeoutMs);
    case "github":
      return new GitHubProvider(p, secret, endpoints ?? GITHUB, timeoutMs, log);
    case "feishu":
      return new FeishuProvider(p, secret, endpoints ?? FEISHU, timeoutMs, log);
  }
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  routes: ((
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ) => boolean | Promise<boolean>)[],
): Promise<void> {
  let path: string;
  try {
    path = new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    // A request line that is not an address (GET http://[ HTTP/1.1): refused, never thrown.
    reply(res, 400, { error: "bad_request" });
    return;
  }
  if (req.method === "GET" && path === HEALTH_PATH) {
    reply(res, 200, { ok: true, pid: process.pid, token });
    return;
  }
  try {
    for (const route of routes) if (await route(req, res, path)) return;
  } catch (err) {
    // A database that failed, say: this request fails, the process goes on.
    if (!res.headersSent) reply(res, 500, { error: "internal" });
    else res.destroy();
    process.stderr.write(`batolin-cloud: ${req.method} ${path}: ${String(err)}\n`);
    return;
  }
  reply(res, 404, { error: "not_found" });
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

/** Removes the recorded address if it is still this process's (its token). */
function removeOwnAddr(dir: string, token: string): void {
  const path = join(dir, ADDR_FILE);
  try {
    if (readOwnFile(path)?.includes(`"token":"${token}"`)) unlinkSync(path);
  } catch {
    // Gone, or not ours.
  }
}

/**
 * Whether the cloud process holding the lock, `pid`, answers: its recorded address (ADDR_FILE)
 * names that pid and its health check there gives that pid and the recorded token. Nothing
 * recorded (it has not listened yet, or an older process's), a refused connection, another
 * answer or a mismatch count as not answering; a connection that gets no answer within
 * HOLDER_PROBE_MS counts as answering (busy, not gone): the lock is then left alone.
 */
export async function holderAnswers(dir: string, pid: number): Promise<boolean> {
  const text = readOwnFile(join(dir, ADDR_FILE));
  if (text === null) return false;
  let addr: { pid?: unknown; host?: unknown; port?: unknown; token?: unknown };
  try {
    addr = JSON.parse(text);
  } catch {
    return false;
  }
  const { host, port, token } = addr;
  if (addr.pid !== pid || typeof host !== "string" || typeof token !== "string") return false;
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0) return false;
  return new Promise((resolve) => {
    const req = get({ host, port, path: HEALTH_PATH, timeout: HOLDER_PROBE_MS }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => {
        body += c;
      });
      res.on("end", () => {
        let got: { pid?: unknown; token?: unknown } = {};
        try {
          got = JSON.parse(body);
        } catch {
          // Not our answer.
        }
        resolve(res.statusCode === 200 && got.pid === pid && got.token === token);
      });
      res.on("error", () => resolve(false));
    });
    req.once("timeout", () => {
      resolve(true);
      req.destroy();
    });
    req.once("error", (err) => {
      resolve((err as NodeJS.ErrnoException).code !== "ECONNREFUSED");
    });
  });
}

function hostForUrl(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}
