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
import { styleText } from "node:util";
import { RequestError } from "../../client.ts";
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
import { pickOne, yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { hubKnowsNot } from "../doctor-lan.ts";
import { viaHub } from "../hub-connection.ts";
import type { Question } from "../look.ts";
import { whyNoKey } from "../no-confirm-key.ts";
import { askAboutOwnLines, isTheirs } from "../own-lines.ts";
import { askPassphrase, keyTrouble } from "../passphrase.ts";
import { visible } from "../picker.ts";
import { secretCodeGiven } from "../secret-code-asked.ts";
import { isSession } from "../setup-run.ts";
import { personLooks, waiting } from "../waiting.ts";
import { emitsBroken, lineBreaks, note } from "../window-lines.ts";
import { inARow, type Language } from "../words/catalogue.ts";
import { type JoinWords, joinWords } from "../words/device-join.ts";
import { menuWords } from "../words/menu.ts";
import { type InviteDeps, joinInvited } from "./device-join-invite.ts";
import { whoseLines } from "./device-lines.ts";
import { type Asked, accountName, askAboutInvites } from "./invites.ts";

/** How long to wait for the local process to connect, by default (seconds). */
export const CONNECT_WAIT_S = 60;
/** How often local.status is asked while waiting. */
const STATUS_POLL_MS = 500;

/** cloud.state values after which waiting is pointless (4.14). */
/** The states that do not become a connection by themselves (device-join.ts words `then_…`). */
const GIVE_UP = ["revoked", "not_admitted", "reregister_required", "replaced"] as const;

/** What the command uses that tests replace. */
export interface JoinDeps extends Pick<InviteDeps, "pick" | "sure"> {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: JoinOptions["sleep"];
  /** The poll between local.status requests. */
  statusPollMs?: number;
  /** Tests only: called when the device is approved, after the command has noted it. */
  onApproved?: () => void;
  /** For a command this one is a part of (start --several), which says itself what is next. */
  onAsked?: (asked: Asked) => void;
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
      "[--passphrase-file <path>] [--timeout <seconds>]\n" +
      "       batolin device join --invite <invitation> [--show]",
    options: {
      invite: { type: "string" },
      show: { type: "boolean" },
      name: { type: "string" },
      "join-key": { type: "string" },
      timeout: { type: "string" },
      lan: { type: "boolean" },
      pair: { type: "string" },
      rejoin: { type: "boolean" },
      account: { type: "string" },
      "passphrase-file": { type: "string" },
    },
    chinese: true,
    async run(ctx, { values, positionals }) {
      if (typeof values["invite"] === "string" || values["show"] === true) {
        // The one form a session runs too: it takes no passphrase and confirms nothing (5.11).
        const { invite, show = false, ...others } = values;
        const alone = positionals.length === 0 && Object.keys(others).length === 0;
        return joinInvited(ctx, String(invite ?? ""), alone, show === true, deps);
      }
      const emit = await emitsBroken(ctx);
      // What is asked and refused goes to the terminal by standard error, the result by the other.
      const w = await wordsOf(ctx);
      const { language, say, result } = w;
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
        if (!lan && values[o] !== undefined) throw new UsageError(say("lan_only", { option: o }));
      }
      if (lan) return joinLanCommand(ctx, values, positionals, deps, w);
      if (positionals.length !== 1) throw new UsageError(say("cloud_address"));
      let address: ReturnType<typeof cloudAddress>;
      try {
        address = cloudAddress(positionals[0] as string);
      } catch (err) {
        // Not echoed: it may be a join key given in the wrong place.
        if (err instanceof CloudAddressError) {
          throw new UsageError(say("cloud_form"));
        }
        throw err;
      }
      const name = (typeof values["name"] === "string" ? values["name"] : hostname()).trim();
      const problem = deviceNameProblem(name, language);
      if (problem !== null) throw new UsageError(say("give_name", { problem }));
      const keyFlag = values["join-key"];
      if (keyFlag !== undefined && keyFlag !== "-") {
        throw new UsageError(say("key_from_stdin"));
      }
      const timeoutS = values["timeout"] === undefined ? CONNECT_WAIT_S : Number(values["timeout"]);
      if (!Number.isSafeInteger(timeoutS) || timeoutS < 0) {
        throw new UsageError(say("timeout_form"));
      }
      // The line's end taken off (4.13), nothing else.
      const joinKey = keyFlag === "-" ? (await ctx.readStdin()).replace(/\r?\n$/, "") : null;
      if (joinKey === "") throw new UsageError(say("no_key"));
      const home = prepareHome(resolveHome(ctx.env)).path;
      const joined = await joinCloud({
        home,
        address,
        name,
        joinKey,
        signal: ctx.signal,
        language,
        onPending: (p) => emit({ state: "pending", ...p }, () => pendingText(p, result)),
        ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
        ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      });
      const { origin, device_id: deviceId, device_name: deviceName } = joined.file;
      if (joined.already) {
        await note(ctx, `batolin: ${say("already_cloud", { cloud: origin })}`);
        if (name !== deviceName) {
          await note(ctx, `batolin: ${say("name_stays", { name: w.named(deviceName) })}`);
        }
      }
      await waiting(ctx, say("connecting"), () =>
        waitConnected(ctx, deviceId, timeoutS * 1000, deps, language),
      );
      emit({ state: "connected", origin, device_id: deviceId, device_name: deviceName }, () =>
        result("registered", { cloud: origin, name: w.shown(deviceName), id: deviceId }),
      );
      return EXIT.ok;
    },
  };
}

export const deviceJoin: Command = deviceJoinCommand();

function pendingText(p: Pending, say: JoinWords): string {
  return [
    say("open_page", { url: String(p.verification_uri), code: p.user_code }),
    ...(p.verification_uri_complete === p.verification_uri
      ? []
      : [say("or_open", { url: String(p.verification_uri_complete) })]),
    say("page_code", { code: p.check_code }),
    say("page_wait"),
  ].join("\n");
}

/** A command's words for what it asks and refuses, and for its result; names as each has them. */
interface Words {
  language: Language;
  say: JoinWords;
  result: JoinWords;
  /** The language of the result. */
  out: Language;
  named: (name: string) => string;
  shown: (name: string) => string;
}

async function wordsOf(ctx: CommandContext): Promise<Words> {
  const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
  const inQuotes = (l: Language) => (l === "zh" ? (name: string) => quoted(name) : inCurly);
  return {
    ...{ language, out, say: joinWords(language), result: joinWords(out) },
    ...{ named: inQuotes(language), shown: inQuotes(out) },
  };
}

/**
 * Waits until the local process says it is connected to the cloud (local.status's cloud.state,
 * 4.14), starting it if it is not running; `ms` 0 waits without a limit. Throws RequestError: a
 * state after which it never connects (revoked, not_admitted, reregister_required, replaced), a hub
 * that has no such device, or timeout. Only what it says of `device`: it may not have read the
 * registration just made, and tell of the one before.
 */
async function waitConnected(
  ctx: CommandContext,
  device: string,
  ms: number,
  deps: JoinDeps,
  language: Language,
): Promise<void> {
  const say = joinWords(language);
  const now = deps.now ?? Date.now;
  // 0: no limit (4.13, as batolin wait).
  const deadline = ms === 0 ? Number.POSITIVE_INFINITY : now() + ms;
  const client = await ctx.connect();
  let last = "none";
  for (;;) {
    const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      cloud?: { state?: unknown; origin?: unknown; device_id?: unknown; not_known?: unknown };
    };
    const cloud = status.cloud?.device_id === device ? status.cloud : undefined;
    const state = typeof cloud?.state === "string" ? cloud.state : "none";
    if (state === "connected") return;
    const gone = GIVE_UP.find((s) => s === state);
    if (gone !== undefined) throw new RequestError({ code: state, message: say(`then_${gone}`) });
    if (cloud?.not_known === true) {
      const at = visible(String(cloud.origin));
      throw new RequestError({ code: "not_allowed", message: hubKnowsNot(at, language) });
    }
    last = state;
    if (now() >= deadline) {
      throw new RequestError({
        code: "timeout",
        message: say("not_yet", { state: last }),
      });
    }
    // Interrupted (Ctrl-C) at once, not at the timeout.
    await abortableSleep(deps.statusPollMs ?? STATUS_POLL_MS, ctx.signal);
  }
}

/** The question which hub to join, here and in batolin start --several. */
export const whichHub = (language: Language): Question => {
  const say = joinWords(language);
  return { title: say("which"), before: [say("answered")] };
};

/** The LAN hubs found nearby (mDNS): each one's address and what a person is shown of it. */
export async function nearbyHubs(
  ctx: CommandContext,
  language: Language,
  deps: Pick<JoinDeps, "discover"> = {},
  /** In a run of steps: what its lines begin with. */
  bar = "",
): Promise<{ address: string; label: string }[]> {
  const say = joinWords(language);
  const look = deps.discover ?? (() => discover({ signal: ctx.signal }));
  const hubs = await waiting(ctx, say("looking"), look, { bar });
  return hubs.map((h) => {
    const address = h.address.includes(":") ? `[${h.address}]:${h.port}` : `${h.address}:${h.port}`;
    return {
      address,
      label: say("hub_row", {
        address: visible(address),
        print: visible(h.fingerprint10),
        id: visible(h.networkId.slice(0, 10)),
      }),
    };
  });
}

/**
 * The hub to join, found nearby (5.11 "发现"): listed by address and the first 10 characters of
 * the certificate fingerprint for the person to choose; a wrong choice shows up as a check code
 * that does not match. Nothing found, or not in a terminal: said, and the address asked for.
 */
async function chooseHub(
  ctx: CommandContext,
  deps: JoinDeps,
  { language, say }: Words,
): Promise<string | null> {
  if (deps.choose === undefined && !isTerminal(ctx)) {
    throw new UsageError(say("no_terminal_hub"));
  }
  const hubs = await nearbyHubs(ctx, language, deps);
  if (hubs.length === 0) {
    throw new RequestError({
      code: "not_found",
      message: say("none_nearby"),
    });
  }
  const choose =
    deps.choose ??
    ((c: CommandContext, l: string[]) =>
      pickOne(
        c,
        whichHub(language),
        l.map((label) => ({ label })),
        language,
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
function lanOrigin(given: string, say: JoinWords): string {
  let url: URL;
  try {
    url = new URL(`https://${given}`);
  } catch {
    throw new UsageError(say("hub_form"));
  }
  if (
    url.username !== "" ||
    url.password !== "" ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search !== "" ||
    url.hash !== "" ||
    given.includes("://")
  ) {
    throw new UsageError(say("hub_form"));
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
function rejoining(home: string, language: Language): UsableRegistration {
  const say = joinWords(language);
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
      message: say("not_joined"),
    });
  }
  if (readConfirmKey(dir) === null) {
    throw new RequestError({
      code: "not_found",
      message: whyNoKey(dir, language, say("no_confirm_key")),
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
  w: Words,
): Promise<number> {
  const emit = await emitsBroken(ctx);
  const { language, say, result } = w;
  if (values["join-key"] !== undefined) throw new UsageError(say("key_is_cloud"));
  const rejoin = values["rejoin"] === true;
  const pair = values["pair"] === undefined ? null : await pairCode(ctx, values, say);
  if (rejoin && (values["account"] !== undefined || values["name"] !== undefined)) {
    throw new UsageError(say("rejoin_keeps"));
  }
  if (positionals.length > 1) throw new UsageError(say("one_address"));
  // No address: the hubs nearby, found by mDNS, for the person to choose (5.11 "发现").
  const origin =
    positionals.length === 0
      ? await chooseHub(ctx, deps, w)
      : lanOrigin(positionals[0] as string, say);
  if (origin === null) {
    await note(ctx, `batolin: ${say("nothing_chosen")}`);
    return EXIT.ok;
  }
  let account = typeof values["account"] === "string" ? values["account"] : null;
  if (account !== null && !LAN_ACCOUNT.test(account)) {
    throw new UsageError(say("account_form"));
  }
  const tty = isTerminal(ctx);
  if (!tty && account === null && !rejoin && pair === null) {
    throw new UsageError(say("no_terminal_account"));
  }
  // A rejoin keeps the name it joined with (cloud.json's): this machine's name is not asked.
  const name = rejoin
    ? ""
    : (typeof values["name"] === "string" ? values["name"] : hostname()).trim();
  const problem = rejoin ? null : deviceNameProblem(name, language);
  if (problem !== null) throw new UsageError(say("give_name", { problem }));
  const timeoutS = values["timeout"] === undefined ? CONNECT_WAIT_S : Number(values["timeout"]);
  if (!Number.isSafeInteger(timeoutS) || timeoutS < 0) {
    throw new UsageError(say("timeout_form"));
  }
  const home = prepareHome(resolveHome(ctx.env)).path;
  // A rejoin (5.11 "移交中枢"): this device as it joined, with its confirm key; nothing made.
  const had = rejoin ? rejoining(home, language) : undefined;
  // Its keys with it: those of a registration there already are never another's (0043).
  const dir = had?.dir ?? newRegistrationDir(home);
  // The hub known by the code before anything is asked for or sent (5.11).
  const pin = pair === null ? null : await hubOfCode(origin, pair, ctx.signal, language);
  // Joined already, or to another hub: said before any passphrase is asked or key made.
  // In --json the steps are likely run off a terminal, where the account must be said.
  const into = account ?? (ctx.json ? "lan:<name>" : null);
  const already = rejoin ? null : joinedAlready(home, origin, into, language);
  let joined: LanJoined;
  // Of this command alone: what they may confirm right after with it (askAboutInvites).
  let passphrase: string | null = null;
  if (already !== null) {
    joined = already;
  } else {
    const file =
      typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined;
    const key = await confirmKeyFor(ctx, dir, file, language);
    if (key === null) {
      await note(ctx, `batolin: ${say("nothing_sent")}`);
      return EXIT.ok;
    }
    passphrase = key.passphrase;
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
          language,
          signal: ctx.signal,
          onRegistered: () => {
            approved = true;
          },
          ...(deps.now === undefined ? {} : { now: deps.now }),
        });
        joined = { file: by.file, already: false };
        account = by.account;
      } else {
        joined = await joinLan({
          home,
          origin,
          name,
          confirmJwk: key.jwk,
          account,
          ...(had === undefined ? {} : { rejoin: had }),
          recognize: async (approvedInto) => {
            return yesNoIn(language)(ctx, say("yours", { account: approvedInto }));
          },
          signal: ctx.signal,
          language,
          onPending: (p) => emit({ state: "pending", ...p }, () => lanPendingText(p, w.out)),
          onApproved: () => {
            approved = true;
            deps.onApproved?.();
          },
          // A withdrawal through a hub handing over waits (up to 30 minutes, 5.11): said each time.
          withdrawing: (why) => void note(ctx, `batolin: ${why}`),
          // A withdrawal begun on Ctrl-C stops on the next one (5.11).
          ...(ctx.again === undefined ? {} : { again: ctx.again }),
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
        });
      }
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
    emit(
      { state: "registered", hub_here: true, origin, device_id: deviceId, device_name: deviceName },
      () => result("hub_here"),
    );
    return EXIT.ok;
  }
  if (joined.already) {
    await note(ctx, `batolin: ${say("already_hub", { hub: origin })}`);
  }
  await waiting(ctx, say("connecting"), () =>
    waitConnected(ctx, deviceId, timeoutS * 1000, deps, language),
  );
  const own = pair === null || joined.already ? null : await ownDevices(ctx, language);
  const checked = own === null ? null : checkCode(deviceId);
  emit(
    {
      ...{ state: "connected", origin, device_id: deviceId, device_name: deviceName },
      ...(own === null ? {} : { account, check_code: checked, devices: own }),
    },
    () =>
      [
        result("joined", { hub: origin, name: w.shown(deviceName), id: deviceId }),
        ...(own === null ? [] : pairedLines(account ?? "", checked ?? "", own, w.out)),
      ].join("\n"),
  );
  let asked: Asked = { inviters: [], joined: [] };
  try {
    // This computer's own lines that were chosen for it on another (5.0): asked about here.
    await askAboutOwnLines(ctx, {
      terminal: tty && !ctx.json,
      language,
      whose: (client) => whoseLines(ctx, client, language),
      ...(passphrase !== null ? {} : { sure: () => isTheirs(ctx, language) }),
    });
    if (pair !== null && passphrase !== null) {
      const terminal = tty && values["passphrase-file"] === undefined;
      asked = await askAboutInvites(ctx, passphrase, { terminal, language });
    }
  } finally {
    deps.onAsked?.(asked);
    // Last, where it is seen, whatever became of the questions: nothing else tells whose computer
    // this is. --json has it already.
    if (checked !== null && !ctx.json) {
      const broken = await lineBreaks(ctx, "stdout");
      const next = deps.onAsked === undefined ? asked : { ...asked, joined: [] };
      const lines = checkCodeLines(checked, next, w.out, await personLooks(ctx));
      ctx.stdout.write(`\n${broken(lines.join("\n"))}\n`);
    }
  }
  return EXIT.ok;
}

/** The check code of the computer that just joined, whom to read it to, and what is next. */
export function checkCodeLines(
  code: string,
  { inviters, joined }: Asked,
  language: Language,
  drawn = false,
): string[] {
  const say = joinWords(language);
  const shown = visible(code);
  const who = inviters.map(accountName);
  return [
    say("check_code", {
      code: drawn ? styleText("bold", shown, { validateStream: false }) : shown,
    }),
    who.length === 0 ? say("read_to_admin") : say("read_to", { owner: inARow(who, language) }),
    ...joined.map((l) => say("next", { line: l.line, prefix: visible(l.prefix) })),
  ];
}

/**
 * The code of --pair, given on the command line or, with -, on standard input. Said first, as the hub
 * is another person's: what they can read and do. Nothing is made or reached yet, so that Ctrl-C
 * leaves nothing behind.
 */
async function pairCode(
  ctx: CommandContext,
  values: Record<string, unknown>,
  say: JoinWords,
): Promise<SecretCode> {
  for (const option of ["account", "rejoin"]) {
    if (values[option] !== undefined) throw new UsageError(say("pair_alone", { option }));
  }
  await note(ctx, `${say("pair_who_reads")}\n`);
  const given = await secretCodeGiven(ctx, String(values["pair"]), {
    asked: say("pair_asked"),
    notHidden: say("pair_not_hidden"),
  });
  const code = readSecretCode(given);
  // Not echoed: it may be most of a code that is good.
  if (code === null) throw new UsageError(say("pair_whole"));
  return code;
}

interface OwnDevice {
  id?: unknown;
  name?: unknown;
  check_code?: unknown;
  created?: unknown;
}

/** The account's devices as the hub has them (5.11: said to who came in by a code). */
async function ownDevices(ctx: CommandContext, language: Language): Promise<OwnDevice[]> {
  const listed = await viaHub(ctx, await ctx.connect(), "cloud.devices", {}, language);
  return Array.isArray(listed) ? (listed as OwnDevice[]) : [];
}

/** Whose account it is now, and any device not one's own. */
export function pairedLines(
  account: string,
  code: string,
  devices: OwnDevice[],
  language: Language,
): string[] {
  const say = joinWords(language);
  const others = devices.filter((d) => d.check_code !== code);
  const names = others.map((d) => quoted(d.name));
  return [
    say("paired", { account: visible(account) }),
    others.length === 0
      ? say("paired_only")
      : say("paired_others", { devices: inARow(names, language) }),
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
  language: Language,
): Promise<{ jwk: PublicJwk; made: boolean; passphrase: string } | null> {
  const say = joinWords(language);
  let had: ReturnType<typeof readConfirmKey>;
  try {
    had = readConfirmKey(dir);
  } catch (e) {
    if (e instanceof ConfirmKeyError) {
      throw new RequestError({
        code: "bad_request",
        message: say("not_sent", { why: keyTrouble(e, language) }),
      });
    }
    throw e;
  }
  if (had !== null) {
    const passphrase = await askPassphrase(ctx, {
      language,
      prompt: say("passphrase"),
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
          message: say("forgotten", { why: keyTrouble(e, language) }),
        });
      }
      throw e;
    }
    return { jwk: had.public_jwk, made: false, passphrase };
  }
  const passphrase = await askPassphrase(ctx, {
    language,
    prompt: say("new_passphrase"),
    fresh: true,
    file,
    option: "--passphrase-file",
  });
  if (passphrase === null) return null;
  const problem = passphraseProblem(passphrase, language);
  if (problem !== null) throw new UsageError(problem);
  try {
    return { jwk: createConfirmKey(dir, passphrase), made: true, passphrase };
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
export function lanPendingText(p: Pending, language: Language): string {
  const say = joinWords(language);
  return [
    menuWords(language)("check_code"),
    "",
    say("compare", { code: visible(p.check_code) }),
    say("where"),
    `  batolin device approve ${visible(p.user_code)}`,
    say("only_same"),
  ].join("\n");
}
