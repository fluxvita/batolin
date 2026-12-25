// `batolin device join <cloud address>` (4.13, 5.10): registers this device with a cloud, by the
// device code flow (the user code, the address to enter it at and the check code printed for
// the person) or, with `--join-key -`, by a join key read from standard input (never from the
// command line, where it would stay in the shell's history and the process list). Once the
// token proves the device registered, cloud.json is written (4.15) and the command waits for the
// local process to be connected to the cloud (local.status's cloud.state, 4.14) before it
// reports success.

import { unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { AbortedError, RequestError } from "../../client.ts";
import { CloudAddressError, cloudAddress } from "../../cloud/address.ts";
import {
  abortableSleep,
  deviceNameProblem,
  type JoinOptions,
  joinCloud,
  type Pending,
} from "../../cloud/join.ts";
import { joinedAlready, joinLan, type LanJoined } from "../../cloud/lan-join.ts";
import { hubOfCode, joinByCode } from "../../cloud/pair-join.ts";
import {
  newRegistrationDir,
  theRegistration,
  type UsableRegistration,
} from "../../cloud/registrations.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  createConfirmKey,
  type PublicJwk,
  passphraseProblem,
  readConfirmKey,
  unlockConfirmKey,
} from "../../confirm-key.ts";
import { readDeviceKey } from "../../device-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { checkCode } from "../../hub/device/register.ts";
import { DEFAULT_PORT } from "../../hub/lan/addresses.ts";
import { discover, type Found } from "../../hub/lan/mdns/service.ts";
import { readSecretCode, type SecretCode } from "../../hub/lan/secret-code.ts";
import { inCurly, quoted } from "../../names.ts";
import { CHECK_CODE, pickOne, yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import type { Question } from "../look.ts";
import { askPassphrase } from "../passphrase.ts";
import { readSecret, type Terminal, visible } from "../picker.ts";
import { isSession } from "../setup-run.ts";
import { waiting } from "../waiting.ts";

/** How long to wait for the local process to connect, by default (seconds). */
export const CONNECT_WAIT_S = 60;
/** How often local.status is asked while waiting. */
const STATUS_POLL_MS = 500;

/** cloud.state values after which waiting is pointless (4.14). */
const GIVE_UP: Record<string, string> = {
  revoked: "this device is revoked",
  not_admitted: "this device's user is not on the cloud's admission list",
  reregister_required: "this device must register again",
  replaced: "another connection took this device's place: batolin device connect",
};

/** What the command uses that tests replace. */
export interface JoinDeps {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: JoinOptions["sleep"];
  /** The poll between local.status requests. */
  statusPollMs?: number;
  /** Tests only: called when the device is approved, after the command has noted it. */
  onApproved?: () => void;
  /** Tests only: the hubs found nearby (mdns/service.ts discover by default). */
  discover?: () => Promise<Found[]>;
  /** Tests only: the person's choice among `lines` (in a terminal by default); null: none. */
  choose?: (ctx: CommandContext, lines: string[]) => Promise<number | null>;
}

export function deviceJoinCommand(deps: JoinDeps = {}): Command {
  return {
    name: "device join",
    summary: "register this device with a cloud (the device code flow, or a join key) or a LAN hub",
    usage:
      "batolin device join <cloud address> [--name <name>] [--join-key -] [--timeout <seconds>]\n" +
      "       batolin device join --lan [<address>[:<port>]] [--account lan:<name>] [--name <name>] " +
      "[--passphrase-file <path>] [--timeout <seconds>]\n" +
      "       batolin device join --lan [<address>[:<port>]] --pair <code|-> [--name <name>] " +
      "[--passphrase-file <path>] [--timeout <seconds>]",
    options: {
      name: { type: "string" },
      "join-key": { type: "string" },
      timeout: { type: "string" },
      lan: { type: "boolean" },
      pair: { type: "string" },
      rejoin: { type: "boolean" },
      account: { type: "string" },
      "passphrase-file": { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      // Operators only (4.13 "接入命令": the device commands). On a LAN hub, a session that made
      // the confirm key would know its passphrase and confirm anything in the person's name.
      if (await isSession(ctx, null)) {
        throw new RequestError({
          code: "not_allowed",
          message: "batolin device join is for operators: run it in your own terminal",
        });
      }
      const lan = values["lan"] === true;
      // 5.11: --pair and --rejoin are a LAN hub's; --account and the passphrase are its too.
      for (const o of ["pair", "rejoin", "account", "passphrase-file"]) {
        if (!lan && values[o] !== undefined) throw new UsageError(`--${o} goes with --lan`);
      }
      if (lan) return joinLanCommand(ctx, values, positionals, deps);
      if (positionals.length !== 1) throw new UsageError("takes the cloud's address");
      let address: ReturnType<typeof cloudAddress>;
      try {
        address = cloudAddress(positionals[0] as string);
      } catch (err) {
        // Not echoed: it may be a join key given in the wrong place.
        if (err instanceof CloudAddressError) {
          throw new UsageError("the cloud's address is https://host[:port]");
        }
        throw err;
      }
      const name = (typeof values["name"] === "string" ? values["name"] : hostname()).trim();
      const problem = deviceNameProblem(name);
      if (problem !== null) throw new UsageError(`${problem} (give one with --name)`);
      const keyFlag = values["join-key"];
      if (keyFlag !== undefined && keyFlag !== "-") {
        throw new UsageError(
          "--join-key takes - and reads the key from standard input: on the command line it " +
            "would stay in the shell's history and the process list",
        );
      }
      const timeoutS = values["timeout"] === undefined ? CONNECT_WAIT_S : Number(values["timeout"]);
      if (!Number.isSafeInteger(timeoutS) || timeoutS < 0) {
        throw new UsageError("--timeout is whole seconds");
      }
      // The line's end taken off (4.13), nothing else.
      const joinKey = keyFlag === "-" ? (await ctx.readStdin()).replace(/\r?\n$/, "") : null;
      if (joinKey === "") throw new UsageError("no join key on standard input");
      const home = prepareHome(resolveHome(ctx.env)).path;
      const joined = await joinCloud({
        home,
        address,
        name,
        joinKey,
        signal: ctx.signal,
        onPending: (p) => ctx.emit({ state: "pending", ...p }, () => pendingText(p)),
        ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
        ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      });
      const { origin, device_id: deviceId, device_name: deviceName } = joined.file;
      if (joined.already) {
        ctx.stderr.write(`batolin: this device is registered with ${origin} already\n`);
        if (name !== deviceName) {
          ctx.stderr.write(`batolin: its name stays the registered one, ${inCurly(deviceName)}\n`);
        }
      }
      await waiting(ctx, "Connecting this computer", () =>
        waitConnected(ctx, timeoutS * 1000, deps),
      );
      ctx.emit(
        { state: "connected", origin, device_id: deviceId, device_name: deviceName },
        () => `registered with ${origin} as ${inCurly(deviceName)} (${deviceId}); connected`,
      );
      return EXIT.ok;
    },
  };
}

export const deviceJoin: Command = deviceJoinCommand();

function pendingText(p: Pending): string {
  return [
    `To register this device, open ${p.verification_uri} and enter the code ${p.user_code}`,
    ...(p.verification_uri_complete === p.verification_uri
      ? []
      : [`  (or open ${p.verification_uri_complete})`]),
    `Check that the page shows this check code: ${p.check_code}`,
    "If it shows another, refuse there. Waiting for the confirmation…",
  ].join("\n");
}

/**
 * Waits until the local process says it is connected to the cloud (local.status's cloud.state,
 * 4.14), starting it if it is not running; `ms` 0 waits without a limit. Throws RequestError: a
 * state after which it never connects (revoked, not_admitted, reregister_required, replaced), or
 * timeout.
 */
async function waitConnected(ctx: CommandContext, ms: number, deps: JoinDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  // 0: no limit (4.13, as batolin wait).
  const deadline = ms === 0 ? Number.POSITIVE_INFINITY : now() + ms;
  const client = await ctx.connect();
  let last = "none";
  for (;;) {
    const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      cloud?: { state?: unknown };
    };
    const state = typeof status.cloud?.state === "string" ? status.cloud.state : "none";
    if (state === "connected") return;
    const why = GIVE_UP[state];
    if (why !== undefined) {
      throw new RequestError({ code: state, message: `cloud.json is written, but ${why}` });
    }
    last = state;
    if (now() >= deadline) {
      throw new RequestError({
        code: "timeout",
        message:
          `cloud.json is written, but the local process is not connected yet (${last}); it ` +
          "keeps trying (batolin doctor shows how it goes)",
      });
    }
    // Interrupted (Ctrl-C) at once, not at the timeout.
    await abortableSleep(deps.statusPollMs ?? STATUS_POLL_MS, ctx.signal);
  }
}

/** The question which hub to join, here and in batolin start --several. */
export const WHICH_HUB: Question = {
  title: "Which hub do you want to join?",
  before: ["These answered on the local network. A check code is compared next."],
};

/** The LAN hubs found nearby (mDNS): each one's address and what a person is shown of it. */
export async function nearbyHubs(
  ctx: CommandContext,
  deps: Pick<JoinDeps, "discover"> = {},
  /** In a run of steps: what its lines begin with. */
  bar = "",
): Promise<{ address: string; label: string }[]> {
  const look = deps.discover ?? (() => discover({ signal: ctx.signal }));
  const hubs = await waiting(ctx, "Looking for hubs on the local network", look, { bar });
  return hubs.map((h) => {
    const address = h.address.includes(":") ? `[${h.address}]:${h.port}` : `${h.address}:${h.port}`;
    return {
      address,
      label: `${visible(address)}  certificate ${visible(h.fingerprint10)}…  network ${visible(h.networkId.slice(0, 10))}…`,
    };
  });
}

/**
 * The hub to join, found nearby (5.11 "发现"): listed by address and the first 10 characters of
 * the certificate fingerprint for the person to choose; a wrong choice shows up as a check code
 * that does not match. Nothing found, or not in a terminal: said, and the address asked for.
 */
async function chooseHub(ctx: CommandContext, deps: JoinDeps): Promise<string | null> {
  if (deps.choose === undefined && !isTerminal(ctx)) {
    throw new UsageError(
      "not in a terminal: give the hub's address: batolin device join --lan <address>[:<port>]",
    );
  }
  const hubs = await nearbyHubs(ctx, deps);
  if (hubs.length === 0) {
    throw new RequestError({
      code: "not_found",
      message:
        "no LAN hub answered nearby: give its address (batolin device join --lan <address>[:<port>])",
    });
  }
  const choose =
    deps.choose ??
    ((c: CommandContext, l: string[]) =>
      pickOne(
        c,
        WHICH_HUB,
        l.map((label) => ({ label })),
      ));
  const picked = await choose(
    ctx,
    hubs.map((h) => h.label),
  );
  const hub = picked === null ? undefined : hubs[picked];
  return hub === undefined ? null : `https://${hub.address}`;
}

/** A local account (5.11 "人"), as --account names it. */
const LAN_ACCOUNT = /^lan:[a-z0-9][a-z0-9._-]{0,31}$/;

/** `<address>[:<port>]` as https://host:port (the hub's port by default). */
function lanOrigin(given: string): string {
  let url: URL;
  try {
    url = new URL(`https://${given}`);
  } catch {
    throw new UsageError("the hub's address is <address>[:<port>]");
  }
  if (
    url.username !== "" ||
    url.password !== "" ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search !== "" ||
    url.hash !== "" ||
    given.includes("://")
  ) {
    throw new UsageError("the hub's address is <address>[:<port>]");
  }
  return `https://${url.hostname}:${url.port === "" ? DEFAULT_PORT : url.port}`;
}

const isTerminal = (ctx: CommandContext) =>
  (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
  (ctx.stdout as { isTTY?: boolean }).isTTY === true;

/**
 * What a rejoin starts from: this device's cloud.json for a LAN hub, its key the one it names,
 * and a confirm key (the one the hub has for it). Else a refusal: nothing is sent.
 */
function rejoining(home: string): UsableRegistration {
  const { dir, cloud: state } = theRegistration(home);
  const key = readDeviceKey(dir);
  if (
    state.kind !== "present" ||
    state.file.mode !== "lan" ||
    key.kind !== "present" ||
    state.file.device_id !== key.key.thumbprint
  ) {
    throw new RequestError({
      code: "not_found",
      message:
        "this device has not joined a LAN hub: nothing to rejoin (batolin device join --lan)",
    });
  }
  if (readConfirmKey(dir) === null) {
    throw new RequestError({
      code: "not_found",
      message: "this device has no confirm key: it joins anew (batolin device join --lan)",
    });
  }
  return { dir, file: state.file };
}

/**
 * `batolin device join --lan` (4.13, 5.11 "设备加入"): the confirm key first (confirm-key.json's,
 * unlocked once to show it is the person's; else a new one under a new passphrase), then the
 * join with a committed check code (cloud/lan-join.ts), then the wait for the local process. A
 * confirm key made here is taken away again if the join ends before the device is approved.
 */
async function joinLanCommand(
  ctx: CommandContext,
  values: Record<string, unknown>,
  positionals: string[],
  deps: JoinDeps,
): Promise<number> {
  if (values["join-key"] !== undefined) throw new UsageError("--join-key is a public cloud's");
  const rejoin = values["rejoin"] === true;
  const pair = values["pair"] === undefined ? null : await pairCode(ctx, values);
  if (rejoin && (values["account"] !== undefined || values["name"] !== undefined)) {
    throw new UsageError("--rejoin keeps the device's name and account: no --name, no --account");
  }
  if (positionals.length > 1) throw new UsageError("takes one address");
  // No address: the hubs nearby, found by mDNS, for the person to choose (5.11 "发现").
  const origin =
    positionals.length === 0 ? await chooseHub(ctx, deps) : lanOrigin(positionals[0] as string);
  if (origin === null) {
    ctx.stderr.write("batolin: nothing chosen, nothing sent\n");
    return EXIT.ok;
  }
  let account = typeof values["account"] === "string" ? values["account"] : null;
  if (account !== null && !LAN_ACCOUNT.test(account)) {
    throw new UsageError("--account is lan:<name>, the account as the hub names it");
  }
  const tty = isTerminal(ctx);
  if (!tty && account === null && !rejoin && pair === null) {
    throw new UsageError(
      "not in a terminal: say which account this device is to be approved into, with --account lan:<name>",
    );
  }
  // A rejoin keeps the name it joined with (cloud.json's): this machine's name is not asked.
  const name = rejoin
    ? ""
    : (typeof values["name"] === "string" ? values["name"] : hostname()).trim();
  const problem = rejoin ? null : deviceNameProblem(name);
  if (problem !== null) throw new UsageError(`${problem} (give one with --name)`);
  const timeoutS = values["timeout"] === undefined ? CONNECT_WAIT_S : Number(values["timeout"]);
  if (!Number.isSafeInteger(timeoutS) || timeoutS < 0) {
    throw new UsageError("--timeout is whole seconds");
  }
  const home = prepareHome(resolveHome(ctx.env)).path;
  // A rejoin (5.11 "移交中枢"): this device as it joined, with its confirm key; nothing made.
  const had = rejoin ? rejoining(home) : undefined;
  // Its keys with it: those of a registration there already are never another's (0043).
  const dir = had?.dir ?? newRegistrationDir(home);
  // The hub known by the code before anything is asked for or sent (5.11).
  const pin = pair === null ? null : await hubOfCode(origin, pair, ctx.signal);
  // Joined already, or to another hub: said before any passphrase is asked or key made.
  // In --json the steps are likely run off a terminal, where the account must be said.
  const into = account ?? (ctx.json ? "lan:<name>" : null);
  const already = rejoin ? null : joinedAlready(home, origin, into);
  let joined: LanJoined;
  if (already !== null) {
    joined = already;
  } else {
    const file =
      typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined;
    const key = await confirmKeyFor(ctx, dir, file);
    if (key === null) {
      ctx.stderr.write("batolin: nothing sent\n");
      return EXIT.ok;
    }
    let approved = false;
    try {
      if (pair !== null && pin !== null) {
        const by = await joinByCode({
          dir,
          origin,
          name,
          confirmJwk: key.jwk,
          code: pair,
          pin,
          signal: ctx.signal,
          onRegistered: () => {
            approved = true;
          },
          ...(deps.now === undefined ? {} : { now: deps.now }),
        });
        joined = { file: by.file, already: false };
        account = by.account;
      } else
        joined = await joinLan({
          home,
          origin,
          name,
          confirmJwk: key.jwk,
          account,
          ...(had === undefined ? {} : { rejoin: had }),
          recognize: async (approvedInto) => {
            return yesNo(
              ctx,
              `This device was approved into the account ${approvedInto}. Is it yours?`,
            );
          },
          signal: ctx.signal,
          onPending: (p) => ctx.emit({ state: "pending", ...p }, () => lanPendingText(p)),
          onApproved: () => {
            approved = true;
            deps.onApproved?.();
          },
          // A withdrawal through a hub handing over waits (up to 30 minutes, 5.11): said each time.
          withdrawing: (why) => ctx.stderr.write(`batolin: ${why}\n`),
          // A withdrawal begun on Ctrl-C stops on the next one (5.11).
          ...(ctx.again === undefined ? {} : { again: ctx.again }),
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
        });
    } catch (err) {
      // Made here and the device never approved: taken away (5.11). Approved (the hub has its
      // public half), it stays, whatever failed after.
      if (key.made && !approved) removeConfirmKey(dir, key.jwk);
      throw err;
    }
  }
  const { device_id: deviceId, device_name: deviceName } = joined.file;
  if (joined.here === true) {
    // The hub's own computer: the command was meant for another one. Nothing to wait for.
    ctx.emit(
      { state: "registered", hub_here: true, origin, device_id: deviceId, device_name: deviceName },
      () =>
        "this computer is that hub, and is registered to it already: nothing changed. Run this command on the computer that is to join it, then batolin device approve here",
    );
    return EXIT.ok;
  }
  if (joined.already) {
    ctx.stderr.write(`batolin: this device has joined ${origin} already\n`);
  }
  await waiting(ctx, "Connecting this computer", () => waitConnected(ctx, timeoutS * 1000, deps));
  const own = pair === null || joined.already ? null : await ownDevices(ctx);
  const checked = own === null ? null : checkCode(deviceId);
  ctx.emit(
    {
      ...{ state: "connected", origin, device_id: deviceId, device_name: deviceName },
      ...(own === null ? {} : { account, check_code: checked, devices: own }),
    },
    () =>
      [
        `joined the LAN hub ${origin} as ${inCurly(deviceName)} (${deviceId}); connected`,
        ...(own === null ? [] : pairedLines(account ?? "", checked ?? "", own)),
      ].join("\n"),
  );
  return EXIT.ok;
}

/** The code of --pair, given on the command line or, with -, on standard input. */
async function pairCode(ctx: CommandContext, values: Record<string, unknown>): Promise<SecretCode> {
  for (const o of ["account", "rejoin"]) {
    if (values[o] !== undefined) throw new UsageError(`--pair says the account: no --${o}`);
  }
  const given = values["pair"] === "-" ? await askedCode(ctx) : String(values["pair"]);
  const code = readSecretCode(given);
  // Not echoed: it may be most of a code that is good.
  if (code === null) {
    throw new UsageError("--pair takes the whole pairing code the administrator gave you");
  }
  return code;
}

/** --pair -: asked for in a terminal, not echoed; else the whole of standard input. */
async function askedCode(ctx: CommandContext): Promise<string> {
  if (!isTerminal(ctx)) return ctx.readStdin();
  const term = { input: ctx.stdin as Terminal["input"], output: ctx.stdout, signal: ctx.signal };
  const r = await readSecret(term, "The pairing code (what you paste is not shown): ");
  if (r === null || r === "interrupted" || r === "eof") {
    throw new AbortedError("the pairing code's prompt", ctx.signal.reason);
  }
  if (r === "no_raw") {
    throw new UsageError(
      "this terminal cannot hide what is typed: put the code in a file, and give that as standard input to --pair - (with --passphrase-file)",
    );
  }
  return r;
}

interface OwnDevice {
  id?: unknown;
  name?: unknown;
  check_code?: unknown;
  created?: unknown;
}

/** The account's devices as the hub has them (5.11: said to who came in by a code). */
async function ownDevices(ctx: CommandContext): Promise<OwnDevice[]> {
  const listed = await viaHub(ctx, await ctx.connect(), "cloud.devices");
  return Array.isArray(listed) ? (listed as OwnDevice[]) : [];
}

/** Whose account it is now, what to answer the administrator, and any device not one's own. */
export function pairedLines(account: string, code: string, devices: OwnDevice[]): string[] {
  const others = devices.filter((d) => d.check_code !== code);
  return [
    `This computer is ${visible(account)}'s. Tell the administrator its check code, ${visible(code)}, so that they know it is you (batolin device list shows it again).`,
    ...(others.length === 0
      ? ["It is the account's only device."]
      : [
          `The account has other devices too: ${others.map((d) => quoted(d.name)).join(", ")}. One you do not know: tell the administrator at once.`,
        ]),
  ];
}

/**
 * The confirm key a join registers (5.11 "设备加入" step 0): confirm-key.json's when there is
 * one, unlocked once (a key its person can no longer unlock is not registered); else a new one
 * under a new passphrase. Null when the person gives up.
 */
async function confirmKeyFor(
  ctx: CommandContext,
  dir: string,
  file: string | undefined,
): Promise<{ jwk: PublicJwk; made: boolean } | null> {
  let had: ReturnType<typeof readConfirmKey>;
  try {
    had = readConfirmKey(dir);
  } catch (e) {
    if (e instanceof ConfirmKeyError) {
      throw new RequestError({ code: "bad_request", message: `${e.message}: nothing sent` });
    }
    throw e;
  }
  if (had !== null) {
    const passphrase = await askPassphrase(ctx, {
      prompt: "Your batolin passphrase on this computer",
      file,
      option: "--passphrase-file",
    });
    if (passphrase === null) return null;
    try {
      unlockConfirmKey(had, passphrase);
    } catch (e) {
      if (e instanceof ConfirmKeyError) {
        throw new RequestError({
          code: "bad_request",
          message:
            `${e.message}: nothing sent. A passphrase forgotten: on another device of yours, ` +
            "batolin device revoke <this device>; then here batolin device reset-key and batolin " +
            "device join --lan again. With no other device, on the hub's machine as its " +
            "administrator: batolin device confirm-key reset --local",
        });
      }
      throw e;
    }
    return { jwk: had.public_jwk, made: false };
  }
  const passphrase = await askPassphrase(ctx, {
    prompt: "New batolin passphrase for this computer",
    fresh: true,
    file,
    option: "--passphrase-file",
  });
  if (passphrase === null) return null;
  const problem = passphraseProblem(passphrase);
  if (problem !== null) throw new UsageError(problem);
  try {
    return { jwk: createConfirmKey(dir, passphrase), made: true };
  } catch (e) {
    if (e instanceof ConfirmKeyError) {
      throw new RequestError({ code: "bad_request", message: e.message });
    }
    throw e;
  }
}

/**
 * Takes away the confirm key this join made: only if confirm-key.json is still that key (another
 * join, run meanwhile, may have made its own).
 */
function removeConfirmKey(dir: string, jwk: PublicJwk): void {
  let now: ReturnType<typeof readConfirmKey>;
  try {
    now = readConfirmKey(dir);
  } catch {
    return;
  }
  if (now === null || now.public_jwk.x !== jwk.x || now.public_jwk.y !== jwk.y) return;
  try {
    unlinkSync(join(dir, CONFIRM_KEY_FILE));
  } catch {
    // Gone already.
  }
}

/** What the person reads: the hub's user code shown as data (checked by joinLan too). */
export function lanPendingText(p: Pending): string {
  return [
    CHECK_CODE,
    "",
    `Check code (compare it there, do not type it): ${visible(p.check_code)}`,
    "Look at the hub's computer: if batolin start waits there, it asks about this device now. If nothing asks there, run on that computer, or on another device of yours:",
    `  batolin device approve ${visible(p.user_code)}`,
    "Approve it only if the check code shown there is this one. Waiting for the approval…",
  ].join("\n");
}
