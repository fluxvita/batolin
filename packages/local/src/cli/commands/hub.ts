// `batolin hub start`, `batolin hub stop` and `batolin hub status` (5.11 "中枢进程"). Only an
// operator may use them (a person in a terminal, a script of their own): a session, by its
// variables or its process tree, is refused (4.2).

import { existsSync, rmSync, unlinkSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { AdvisedError, RequestError } from "../../client.ts";
import {
  certificateFingerprint,
  MAX_DEVICE_NAME_BYTES,
  writeCloudFile,
} from "../../cloud/cloud-file.ts";
import { newRegistrationDir, theRegistration } from "../../cloud/registrations.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  createConfirmKey,
  passphraseProblem,
} from "../../confirm-key.ts";
import { readResetFile } from "../../confirm-key-reset.ts";
import { deviceKey } from "../../device-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { readAcceptRecord } from "../../hub/lan/accept-record.ts";
import { LAN_NAME } from "../../hub/lan/accounts.ts";
import { candidates, DEFAULT_PORT, isPrivateIPv4, parseListen } from "../../hub/lan/addresses.ts";
import type { AwakeState } from "../../hub/lan/awake.ts";
import {
  answered,
  enableHub,
  type HubStatus,
  handoverOf,
  hubDir,
  hubStatus,
  initializeHub,
  killHubProcess,
  runningHub,
  STOP_WAIT_MS,
  spawnHub,
  stopHub,
  userResetViaHub,
} from "../../hub/lan/control.ts";
import {
  handedOverHub,
  heldByHandedOver,
  leftBehind,
  notSeenSince,
  setAsideDir,
} from "../../hub/lan/hand-back.ts";
import { HANDED_OVER_FILE, type HandedOver, readHandedOver } from "../../hub/lan/handed-over.ts";
import { type Listen, readHub, setAllowIdleSleep, writeHubFile } from "../../hub/lan/hub-data.ts";
import { certificateCode } from "../../hub/lan/join-check-code.ts";
import { listenProblemNow } from "../../local/hub-accept.ts";
import { hubStanding, leftHub } from "../../local/hub-standing.ts";
import { quoted } from "../../names.ts";
import { drawn, readLine, yesNo, yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import { decide, inTerminal, pendingContent } from "../confirming.ts";
import { otherVersion } from "../doctor-lan.ts";
import {
  askWith,
  connectedWithin,
  forHub,
  oldHubWithin,
  viaHub,
  waitText,
} from "../hub-connection.ts";
import { askPassphrase, keyTrouble } from "../passphrase.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { isSession } from "../setup-run.ts";
import { waiting } from "../waiting.ts";
import { CONFIRM_HANG, note } from "../window-lines.ts";
import { inARow, type Language } from "../words/catalogue.ts";
import { joinWords } from "../words/device-join.ts";
import { type HubWords, hubWords } from "../words/hub.ts";
import { personWords } from "../words/person.ts";
import { answerSuperseded, othersToAnswer } from "./hub-superseded.ts";
import { resetByAdministrator } from "./hub-user.ts";

function noArguments(positionals: string[], language: Language): void {
  if (positionals.length > 0) {
    throw new UsageError(hubWords(language)("unexpected", { given: String(positionals[0]) }));
  }
}

/** The hub's directory, once the caller is known to be an operator. */
export async function operatorHubDir(ctx: CommandContext, what: string): Promise<string> {
  if (await isSession(ctx, null)) {
    throw new RequestError({
      code: "not_allowed",
      message: `${what} is for an operator: run it in your own terminal`,
    });
  }
  return hubDir(prepareHome(resolveHome(ctx.env)).path);
}

/** What hub stop asks; replaced by tests. */
export const hubStopHooks: { ask: typeof yesNo | null; waitMs: number } = {
  ask: null,
  waitMs: STOP_WAIT_MS,
};

export const hubStop: Command = {
  name: "hub stop",
  summary: "stop the LAN hub on this machine; it is not started again until hub start",
  usage: "batolin hub stop [--force]",
  options: { force: { type: "boolean" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const language = await ctx.language("stderr");
    const [say, result] = [hubWords(language), hubWords(await ctx.language("stdout"))];
    noArguments(positionals, language);
    const dir = await operatorHubDir(ctx, "hub stop");
    const { waitMs } = hubStopHooks;
    const ask = hubStopHooks.ask ?? yesNoIn(language);
    const pidOf = (pid: number) => ({ pid: String(pid) });
    let r = await stopHub(dir, waitMs);
    if (r.state === "unsure" && r.is === "hub" && !ctx.json && inTerminal(ctx)) {
      // An older batolin's lock, or a changed clock: a person looks, whatever was given (5.11).
      const yes = await ask(ctx, say("unsure_ask", pidOf(r.pid)));
      if (yes) r = await stopHub(dir, waitMs, r.pid);
    }
    switch (r.state) {
      case "not_running":
        ctx.emit(r, () => result("was_not_running"));
        return EXIT.ok;
      case "stopped":
        ctx.emit(r, () => result("stopped", pidOf(r.pid)));
        return EXIT.ok;
      case "unsure": {
        const { pid } = r;
        ctx.emit(r, () => result("unsure", pidOf(pid)));
        return EXIT.error;
      }
      case "timeout": {
        const { pid, sure } = r;
        const its = { ...pidOf(pid), seconds: String(waitMs / 1000) };
        const end =
          (sure && values["force"] === true) ||
          (!ctx.json && inTerminal(ctx) && (await ask(ctx, say("force_ask", its))));
        if (end && (await killHubProcess(dir, pid, true))) {
          ctx.emit({ state: "killed", pid }, () => result("forced", pidOf(pid)));
          return EXIT.ok;
        }
        ctx.emit(r, () =>
          end
            ? result("not_forced", pidOf(pid))
            : result(sure ? "force_option" : "force_terminal", its),
        );
        return EXIT.error;
      }
    }
  },
};

export const hubStatusCommand: Command = {
  name: "hub status",
  summary: "show the LAN hub: running, addresses, fingerprint, network, administrator, devices",
  usage: "batolin hub status",
  chinese: true,
  async run(ctx, { positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const language = await ctx.language("stderr");
    const out = await ctx.language("stdout");
    const result = hubWords(out);
    noArguments(positionals, language);
    const dir = await operatorHubDir(ctx, "hub status");
    const s = await hubStatus(dir);
    if (s === null) {
      // No hub: one handed over from here and retired (5.11 step 4) says so.
      const handedOver = readHandedOver(dir);
      if (handedOver !== null) {
        ctx.emit({ initialized: false, handed_over: handedOver }, () =>
          handedOverLines(handedOver, out).join("\n"),
        );
        return EXIT.ok;
      }
      // No hub, but a hand-over to this machine whose files were removed half-way: said.
      const handover = handoverOf(dir);
      if (handover !== null) {
        ctx.emit({ initialized: false, handover }, () =>
          [result("none"), ...handoverLines(handover, out)].join("\n"),
        );
        return EXIT.ok;
      }
      ctx.emit({ initialized: false }, () => result("none_makes"));
      return EXIT.ok;
    }
    ctx.emit(s, () => hubStatusLines(s, dir, out).join("\n"));
    return EXIT.ok;
  },
};

/** How long hub start waits for this machine's local process to be connected to the hub. */
const CONNECT_WAIT_MS = 5_000;

/**
 * The hub runs here: this machine's own local process, started if it is not running, connects to
 * it now and is waited for a little: the next command (device approve, line share) goes through
 * it. What is in the way is said on standard error; the hub runs all the same.
 */
export async function connectHere(ctx: CommandContext, say: HubWords): Promise<void> {
  try {
    if (
      await connectedWithin(askWith(ctx, await ctx.connect()), CONNECT_WAIT_MS, { stopped: true })
    )
      return;
    ctx.stderr.write(`batolin: ${say("not_connected_yet")}\n`);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    ctx.stderr.write(`batolin: ${say("not_connected", { why: visible(why) })}\n`);
  }
}

/** What hub status says of the hub `s`, in `dir`, line by line. */
export function hubStatusLines(s: HubStatus, dir: string, language: Language): string[] {
  const say = hubWords(language);
  const other = otherVersion(s, dir, language);
  const waiting = s.pending_joins;
  return [
    stateLine(s, say),
    ...(other === null ? [] : [`  ${other}`]),
    ...movedAwayLines(s.moved_away, language),
    ...othersLines(s, say),
    say("listening", { addresses: s.listen.join(", ") }),
    say("fingerprint", { print: s.fingerprint }),
    say("code", { code: certificateCode(s.fingerprint) }),
    say("network", { id: s.network_id, epoch: String(s.epoch) }),
    s.admin !== null
      ? say("administrator", { account: s.admin })
      : say(s.storage_unread ? "administrator_unknown" : "administrator_none"),
    ...(s.storage_unread ? [say("unread")] : []),
    idleSleepLine(s.allow_idle_sleep, s.idle_sleep, say),
    ...(s.online_devices === null ? [] : [say("connected", { count: String(s.online_devices) })]),
    ...(waiting === null
      ? []
      : [say(waiting > 0 ? "joins" : "no_joins", { count: String(waiting) })]),
    s.last_backup === null
      ? say("no_backup")
      : say(s.last_backup.current ? "backed_up" : "backed_up_old", {
          time: localTime(s.last_backup.at),
        }),
    ...(s.handover === null ? [] : handoverLines(s.handover, language)),
    say("log", { path: s.log }),
  ];
}

/** It has seen another made with its key: the same question as hub superseded's (0052). */
const askWhose = (ctx: CommandContext, home: string, dir: string, language: Language) =>
  answerSuperseded(ctx, { home, dir, others: othersToAnswer(dir) }, {}, language);

/** What hub status says of other hubs made with this one's key (0052). */
function othersLines(s: HubStatus, say: HubWords): string[] {
  if (s.others.length === 0) return [];
  const unanswered = s.others.some((o) => !o.not_mine);
  return [
    say("others"),
    ...s.others.map((o) => {
      const what = { code: o.code, origin: o.origin, time: localTime(o.at * 1000) };
      return `  ${say(o.not_mine ? "other_not_yours" : "other_hub", what)}`;
    }),
    `  ${say(unanswered ? (s.running && !s.waiting ? "others_goes_on" : "others_waits") : "others_backup")}`,
  ];
}

/** Whether it runs, and which version. */
function stateLine(s: HubStatus, say: HubWords): string {
  if (s.running) {
    const pid = String(s.pid);
    if (s.version !== null) return say("runs", { pid, version: visible(s.version) });
    return say(answered(s) ? "runs_older" : "runs_silent", { pid });
  }
  if (s.not_answering !== null) return say("silent", { pid: String(s.not_answering.pid) });
  return say(s.enabled ? "not_running" : "not_running_stopped");
}

/** Whom a hub went to, and where. */
const wentTo = (device: string, address: string | null, say: HubWords): string =>
  address === null ? device : say("at_address", { device, address: visible(address) });

/** What hub status says on a machine whose hub was handed over and retired (5.11 step 4). */
export function handedOverLines(r: HandedOver, language: Language): string[] {
  const say = hubWords(language);
  const name = r.to.device_name;
  const device = name === null ? say("another_device") : say("device", { name: quoted(name) });
  return [
    say("retired", {
      to: wentTo(device, r.to.address, say),
      time: localTime(r.at * 1000),
      epoch: String(r.epoch),
      end: localTime(r.exp * 1000),
    }),
    say("member_now"),
  ];
}

/** What hub status says of this hub handed over to another device (5.11), first. */
export function movedAwayLines(m: HubStatus["moved_away"], language: Language): string[] {
  if (m === null) return [];
  const say = hubWords(language);
  const device =
    m.device_name === null
      ? say("device_id", { id: m.device })
      : say("device_both", { name: quoted(m.device_name), id: m.device });
  const its = { to: wentTo(device, m.address, say), epoch: String(m.epoch) };
  if (m.state === "moving") return [say("handing", its)];
  return [
    say("handed", its),
    m.exp === null ? say("tells") : say("tells_until", { time: localTime(m.exp * 1000) }),
  ];
}

/**
 * `batolin hub user reset <name> --local --key <file>` (5.11 "忘了口令", step 2): run by the owner
 * of the hub's data directory, with the reset file the member device on this machine wrote
 * (batolin device confirm-key reset --local). The running hub checks <name> is its administrator
 * and the file's device is theirs and connected from this machine, then revokes every confirm key
 * of the account and registers the new one. Operators only. Without --local: the administrator gives
 * another person a reset code (hub-user.ts).
 */
export const hubUserReset: Command = {
  name: "hub user reset",
  summary:
    "a reset code for a person who forgot every passphrase; --local: the administrator's own",
  usage:
    "batolin hub user reset <name> [--passphrase-file <path>] | <administrator> --local --key <reset file>",
  options: {
    local: { type: "boolean" },
    key: { type: "string" },
    "passphrase-file": { type: "string" },
  },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const [say, result] = [personWords(language), personWords(out)];
    if (positionals.length !== 1) throw new UsageError(say("one_account"));
    if (values["local"] !== true) {
      if (values["key"] !== undefined) throw new UsageError(say("key_with_local"));
      return resetByAdministrator(ctx, positionals[0] as string, values["passphrase-file"]);
    }
    const keyFile = values["key"];
    if (typeof keyFile !== "string") {
      throw new UsageError(say("key_names"));
    }
    const name = positionals[0] as string;
    const dir = await operatorHubDir(ctx, "hub user reset");
    const file = readResetFile(keyFile);
    if (typeof file === "string") {
      throw new RequestError({ code: "bad_request", message: `${keyFile}: ${file}` });
    }
    const answer = await userResetViaHub(dir, {
      name,
      device_id: file.device_id,
      public_jwk: file.public_jwk,
    });
    if (answer === null) {
      throw new RequestError({
        code: "unavailable",
        message: say("no_hub"),
      });
    }
    if (answer.status !== 200) {
      const code = typeof answer.body["error"] === "string" ? answer.body["error"] : "refused";
      const message =
        typeof answer.body["message"] === "string"
          ? answer.body["message"]
          : `HTTP ${answer.status}`;
      throw new RequestError({ code: visible(code), message: visible(message) });
    }
    ctx.emit({ state: "reset", name, device_id: file.device_id, ...answer.body }, () =>
      [
        result("reset_local", { name, device: file.device_id }),
        result("reset_local_now"),
        result("reset_local_others"),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

export function interactive(ctx: CommandContext): boolean {
  return (
    (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
    (ctx.stderr as { isTTY?: boolean }).isTTY === true
  );
}

/** The address and port to listen on (5.11 "地址与监听"): --listen, or a candidate. */
export async function chooseListen(
  ctx: CommandContext,
  given: string | undefined,
  language: Language,
): Promise<{ port: number; listen: Listen }> {
  const say = hubWords(language);
  if (given !== undefined) {
    const parsed = parseListen(given);
    if (parsed === null) {
      throw new UsageError(say("not_an_address", { given }));
    }
    // 127.0.0.1: the loopback only, which is listened on anyway.
    const loopback = parsed.address === "127.0.0.1";
    if (!loopback && parsed.address.includes(".") && !isPrivateIPv4(parsed.address)) {
      ctx.stderr.write(`batolin: ${say("not_private", { address: parsed.address })}\n`);
    }
    return {
      port: parsed.port,
      listen: {
        address: loopback ? null : parsed.address,
        explicit: true,
        interface: null,
        network: null,
        gateway: null,
      },
    };
  }
  const found = candidates(networkInterfaces());
  if (found.length === 0) {
    throw new RequestError({
      code: "not_found",
      message: say("no_address"),
    });
  }
  let pick = found[0];
  if (found.length > 1) {
    if (!interactive(ctx)) {
      const list = inARow(
        found.map((c) => say("address_short", { address: c.address, interface: c.interface })),
        language,
      );
      throw new UsageError(say("several_addresses", { list }));
    }
    const labels = found.map((c) =>
      say("address", { address: c.address, interface: c.interface, network: c.network }),
    );
    const at = await drawn(
      ctx,
      { title: say("which_address") },
      labels.map((label) => ({ label })),
      { language },
    );
    let n = typeof at === "number" ? at + 1 : Number.NaN;
    if (at === "no_raw") {
      ctx.stderr.write(`${labels.map((l, i) => `  ${i + 1}. ${l}`).join("\n")}\n`);
      const answer = await readLine(ctx, say("which_number", { most: String(found.length) }));
      n = answer === null ? Number.NaN : Number(answer);
    }
    if (!Number.isInteger(n) || n < 1 || n > found.length) {
      throw new UsageError(say("none_chosen"));
    }
    pick = found[n - 1];
  }
  const c = pick as (typeof found)[number];
  return {
    port: DEFAULT_PORT,
    listen: {
      address: c.address,
      explicit: false,
      interface: c.interface,
      network: c.network,
      gateway: null,
    },
  };
}

/**
 * The command other devices run to join (5.11: printed whole; `--lan`, never guessed from a
 * certificate; the port only when not 7443), from the addresses listened on (127.0.0.1 first,
 * then the LAN address, IPv6 in brackets); null when it listens on 127.0.0.1 only.
 */
export function joinCommand(listen: readonly string[], port: number): string | null {
  const lan = listen[1];
  if (lan === undefined) return null;
  const host = lan.slice(0, lan.lastIndexOf(":"));
  return `batolin device join --lan ${host}${port === DEFAULT_PORT ? "" : `:${port}`}`;
}

/** This machine's name as a device name: at most MAX_DEVICE_NAME_BYTES bytes. */
export function machineName(): string {
  let name = hostname().replace(/\.local$/, "") || "hub";
  while (Buffer.byteLength(name) > MAX_DEVICE_NAME_BYTES) name = name.slice(0, -1);
  return name;
}

export const hubStart: Command = {
  name: "hub start",
  summary: "start the LAN hub on this machine (the first time: set it up, with its administrator)",
  usage:
    "batolin hub start [--listen <address>[:<port>]] [--admin <name>] [--same-user] [--allow-idle-sleep] [--passphrase-file <path>]",
  options: {
    listen: { type: "string" },
    admin: { type: "string" },
    "same-user": { type: "boolean" },
    "allow-idle-sleep": { type: "boolean" },
    "passphrase-file": { type: "string" },
  },
  chinese: true,
  async run(ctx, { values, positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const language = await ctx.language("stderr");
    const [say, result] = [hubWords(language), hubWords(await ctx.language("stdout"))];
    noArguments(positionals, language);
    const dir = await operatorHubDir(ctx, "hub start");
    const home = prepareHome(resolveHome(ctx.env)).path;
    if (readHub(prepareHome(dir, undefined, { socket: false }).path) === null) {
      // Declined: nothing set up, so nothing to start.
      if (!(await firstStart(ctx, home, values, language))) return EXIT.ok;
    } else {
      const standing = hubStanding(home);
      if (standing.state === "left") {
        throw new AdvisedError(
          "not_allowed",
          say("not_started", { why: leftHub(standing, language) }),
          [say("not_wanted")],
        );
      }
      // Set at the first start: never ignored silently.
      for (const option of ["admin", "passphrase-file"]) {
        if (values[option] !== undefined) {
          throw new UsageError(say("set_up_already", { option }));
        }
      }
      // Another address (5.11 "地址与监听"): only while the hub is stopped.
      if (typeof values["listen"] === "string") {
        await relisten(ctx, home, dir, values["listen"], language);
      }
      enableHub(dir);
      const pid = await runningHub(dir);
      if ((await hubStatus(dir))?.waiting === true) return askWhose(ctx, home, dir, language);
      if (pid !== null) {
        const allow = values["allow-idle-sleep"] === true;
        const changed = setAllowIdleSleep(dir, allow);
        await connectHere(ctx, say);
        ctx.emit({ state: "running", pid, allow_idle_sleep: allow }, () =>
          [
            result("running_already", { pid: String(pid) }),
            ...(changed ? [result(allow ? "sleep_allowed_next" : "sleep_held_next")] : []),
          ].join("\n"),
        );
        return EXIT.ok;
      }
    }
    // This start's --allow-idle-sleep, the latest start's holding (5.11): followed by the process
    // started now, and when it is started alongside the local process.
    const allow = values["allow-idle-sleep"] === true;
    setAllowIdleSleep(dir, allow);
    const started = await spawnHub(home, ctx.env);
    if (!started.ok) {
      const there = (await hubStatus(dir))?.not_answering;
      if (there != null && there.pid !== started.pid) {
        throw new RequestError({
          code: "internal",
          message: say("start_before", { pid: String(there.pid) }),
        });
      }
      throw new RequestError({
        code: "internal",
        message: notStarted(started.reason, say),
      });
    }
    const s = await hubStatus(dir);
    if (s === null) throw new RequestError({ code: "internal", message: say("files_gone") });
    if (s.waiting) return askWhose(ctx, home, dir, language);
    // The hub machine's own device reaches its hub through 127.0.0.1 (5.11), its certificate
    // pinned: cloud.json written once the port is known (the system's pick, for port 0).
    const hub = readHub(dir);
    const { dir: place, cloud } = theRegistration(home);
    const key = deviceKey(place);
    // Only for a device the hub knows: with a new key since (device reset-key) it is none.
    const standing = hubStanding(home);
    const member = standing.state === "ours" ? standing.member : null;
    if (hub !== null && cloud.kind === "absent" && member === true) {
      writeCloudFile(place, {
        origin: `https://127.0.0.1:${s.port}`,
        device_id: key.thumbprint,
        device_name: machineName(),
        mode: "lan",
        certificate: hub.der.toString("base64url"),
        fingerprint: certificateFingerprint(hub.der),
        network_id: hub.file.network_id,
        epoch: hub.file.epoch,
      });
    }
    if (cloud.kind !== "absent" || member === true) await connectHere(ctx, say);
    const join = joinCommand(s.listen, s.port);
    ctx.emit({ state: "started", ...s, join_command: join }, () =>
      [
        result("started", { pid: String(s.pid), addresses: s.listen.join(", ") }),
        result("fingerprint", { print: s.fingerprint }),
        idleSleepLine(s.allow_idle_sleep, s.idle_sleep, result),
        join === null ? result("only_here") : result("join_with", { command: join }),
        ...(cloud.kind !== "absent" || member === true
          ? []
          : [
              member === false
                ? result("not_a_member", { port: String(s.port) })
                : result("member_unread"),
            ]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

/** Why the hub's process is not there: what the wait for it came to, or what it said itself. */
function notStarted(reason: string, say: HubWords): string {
  const seconds = /^it did not answer within ([\d.]+) s$/.exec(reason)?.[1];
  if (seconds !== undefined) return say("start_silent", { seconds });
  const code = /^exited with code (-?\d+)$/.exec(reason)?.[1];
  return code === undefined ? say("start_failed", { why: reason }) : say("start_exited", { code });
}

/**
 * `hub start --listen` on a hub set up already (5.11 "地址与监听"): refused while it runs (hub
 * stop first); stopped, the address checked as at the first start (a usage error otherwise,
 * nothing changed) and written into hub.json as one given (explicit, not followed), what was
 * recorded as lost dropped. The port stays unless given; given another, this machine's own
 * cloud.json (https://127.0.0.1:<port>) follows. The certificate, network id and epoch stay:
 * the other devices find it as an address changed (the same certificate).
 */
async function relisten(
  ctx: CommandContext,
  home: string,
  dir: string,
  given: string,
  language: Language,
): Promise<void> {
  const say = hubWords(language);
  const pid = (await runningHub(dir)) ?? (await hubStatus(dir))?.not_answering?.pid ?? null;
  if (pid !== null) {
    throw new RequestError({
      code: "not_allowed",
      message: say("stop_first", { pid: String(pid), given }),
    });
  }
  const hub = readHub(dir);
  if (hub === null) throw new RequestError({ code: "internal", message: say("files_gone") });
  const where = await chooseListen(ctx, given, language);
  // Without a port, the one it has (devices and printed join commands name it).
  const port = portGiven(given) ? where.port : hub.file.port;
  if (port === 0) {
    throw new UsageError(say("keeps_port"));
  }
  writeHubFile(dir, { ...hub.file, port, listen: where.listen });
  if (port !== hub.file.port) {
    const { dir: place, cloud } = theRegistration(home);
    const own = `https://127.0.0.1:${hub.file.port}`;
    if (cloud.kind === "present" && cloud.file.origin === own) {
      writeCloudFile(place, { ...cloud.file, origin: `https://127.0.0.1:${port}` });
    }
  }
}

/** Whether `--listen`'s value names a port ([<IPv6>]:<port>, <IPv4>:<port>). */
export function portGiven(value: string): boolean {
  return /^\[[^\]]+\]:\d+$/.test(value) || /^[^:[\]]+:\d+$/.test(value);
}

/**
 * The first `hub start` (5.11): the same-user consequence confirmed, the address, the
 * administrator's name, this device's confirmation key (its passphrase typed twice, or a file),
 * then the hub's files and database. A failure after the confirmation key is made removes it
 * again (it was registered nowhere).
 */
async function firstStart(
  ctx: CommandContext,
  home: string,
  values: Record<string, unknown>,
  language: Language,
): Promise<boolean> {
  const say = hubWords(language);
  // One cloud per device (5.10): a device already joined elsewhere does not become a hub.
  const cloud = theRegistration(home).cloud;
  if (cloud.kind === "present") {
    throw new AdvisedError(
      "not_allowed",
      say(cloud.file.mode === "lan" ? "belongs_hub" : "belongs_cloud", {
        origin: cloud.file.origin,
      }),
      [...(cloud.file.mode === "lan" ? [say("to_move")] : []), say("another_network")],
    );
  }
  // Any file there, usable or not: this device's key is not replaced here (a reset does that).
  const dir = newRegistrationDir(home);
  if (existsSync(join(dir, CONFIRM_KEY_FILE))) {
    throw new RequestError({
      code: "not_allowed",
      message: say("has_key"),
    });
  }
  if (!(await sameUserConfirmed(ctx, values, language))) return false;
  const where = await chooseListen(ctx, values["listen"] as string | undefined, language);
  let admin = values["admin"] as string | undefined;
  if (admin === undefined) {
    if (!interactive(ctx)) throw new UsageError(say("no_terminal_admin"));
    admin = (await readLine(ctx, say("admin"))) ?? undefined;
    if (admin === undefined) {
      ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
      return false;
    }
  }
  if (!LAN_NAME.test(admin)) {
    throw new UsageError(say("bad_admin", { given: JSON.stringify(admin) }));
  }
  const passphrase = await askPassphrase(ctx, {
    language,
    prompt: joinWords(language)("new_passphrase"),
    fresh: true,
    file: values["passphrase-file"] as string | undefined,
    option: "--passphrase-file",
  });
  if (passphrase === null) {
    ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
    return false;
  }
  // Looked at here, before anything is made: said in the person's language.
  const problem = passphraseProblem(passphrase, language);
  if (problem !== null) throw new UsageError(problem);
  const key = deviceKey(dir);
  let confirmKey: unknown;
  try {
    confirmKey = createConfirmKey(dir, passphrase);
  } catch (err) {
    if (err instanceof ConfirmKeyError) throw new UsageError(keyTrouble(err, language));
    throw err;
  }
  // A new network here (5.11): the record of a hub handed over from this machine goes first.
  rmSync(join(hubDir(home), HANDED_OVER_FILE), { force: true });
  try {
    initializeHub(home, {
      port: where.port,
      listen: where.listen,
      admin,
      device: { id: key.thumbprint, name: machineName(), confirmKey },
    });
  } catch (err) {
    removeConfirmKey(dir);
    throw err;
  }
  return true;
}

/** Removes a confirm key just made and registered nowhere (a first start that failed). */
export function removeConfirmKey(dir: string): void {
  try {
    unlinkSync(join(dir, CONFIRM_KEY_FILE));
  } catch {
    // Gone already.
  }
}

/**
 * The same-user consequence confirmed (5.11, hub start and hub accept alike): when this user's
 * local process has a host account attached (or that cannot be told), said and confirmed in a
 * terminal, else --same-user; a usage error without either off a terminal. False when the person
 * said no ("nothing changed" said).
 */
export async function sameUserConfirmed(
  ctx: CommandContext,
  values: Record<string, unknown>,
  language: Language,
): Promise<boolean> {
  const say = hubWords(language);
  if (values["same-user"] === true || !(await attachedToHost(ctx))) return true;
  const consequence = say("same_user");
  if (!interactive(ctx)) {
    throw new UsageError(say("same_user_option", { why: consequence }));
  }
  ctx.stderr.write(`${consequence}\n`);
  if (!(await yesNoIn(language)(ctx, say("go_on")))) {
    ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
    return false;
  }
  return true;
}

/**
 * Whether this user's local process has a host account attached (4.13 "接入命令"), by its
 * configured accounts (local.status). The hub's data directory is under this user's. When the
 * running local process cannot be asked (not running, disabled, or anything else), it cannot be
 * told: taken as attached, so the consequence is confirmed (the command line does not repeat the
 * local process's adoption of config.json to guess, and does not start it just to ask).
 */
async function attachedToHost(ctx: CommandContext): Promise<boolean> {
  try {
    const client = await ctx.connect({ autospawn: false });
    const s = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      configured_accounts?: unknown[] | null;
    };
    // null: config.json not adopted, nothing known: taken as attached too.
    if (!Array.isArray(s.configured_accounts)) return true;
    return s.configured_accounts.length > 0;
  } catch {
    return true;
  }
}

/** What the idle-sleep request is, in words (hub start, hub status). */
function idleSleepLine(allow: boolean, live: AwakeState | null, say: HubWords): string {
  if (live === null) return say(allow ? "sleep_allowed" : "sleep_held_runs");
  switch (live.state) {
    case "requested":
      return say("sleep_held");
    case "allowed":
      return say("sleep_allowed");
    case "unavailable":
      return say("sleep_not_held", { why: live.reason });
  }
}

/** Test-only: how hub accept finds the new hub's address and port free (listenProblemNow). */
export const hubAcceptHooks = { probe: listenProblemNow };

export const hubAccept: Command = {
  name: "hub accept",
  summary: "take a LAN hub over: confirm its hand-over to this device, then run it here",
  usage:
    "batolin hub accept [--listen <address>[:<port>]] [--same-user] [--passphrase-file <path>] [--] [<proposal_id>]\n" +
    "       batolin hub accept --abandon [--old-hub-gone] [<proposal_id>]",
  options: {
    listen: { type: "string" },
    "same-user": { type: "boolean" },
    "passphrase-file": { type: "string" },
    abandon: { type: "boolean" },
    "old-hub-gone": { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 1) throw new UsageError("takes at most one proposal id");
    const given = positionals[0];
    if (given !== undefined && !/^[A-Za-z0-9_-]{22}$/.test(given)) {
      throw new UsageError("a proposal id is 22 base64url characters");
    }
    if (values["abandon"] === true) {
      for (const other of ["listen", "same-user", "passphrase-file"]) {
        if (values[other] !== undefined) throw new UsageError(`--abandon takes no --${other}`);
      }
      await operatorHubDir(ctx, "hub accept");
      return abandon(ctx, given, values["old-hub-gone"] === true);
    }
    if (values["old-hub-gone"] !== undefined) {
      throw new UsageError("--old-hub-gone goes with --abandon");
    }
    const dir = await operatorHubDir(ctx, "hub accept");
    const home = prepareHome(resolveHome(ctx.env)).path;
    const { dir: place, cloud } = theRegistration(home);
    if (cloud.kind !== "present" || cloud.file.mode !== "lan" || !cloud.file.network_id) {
      throw new RequestError({
        code: "not_found",
        message: "this device has not joined a LAN hub",
      });
    }
    const me = cloud.file.device_id;
    // The same consequence as hub start's (5.11): the hub's data will be this user's.
    if (!(await sameUserConfirmed(ctx, values, "en"))) return EXIT.ok;
    // Where the new hub listens, found free now: before the hand-over is confirmed (the old hub
    // then freezes), a port taken is said and nothing done. 7443 unless --listen says (5.11:
    // the port goes into hub.moved; it is never changed for another).
    const where = await chooseListen(ctx, values["listen"] as string | undefined, "en");
    if (where.listen.address === null || where.port === 0) {
      throw new UsageError(
        "the new hub needs an address other devices reach and a port (not 0): --listen <address>[:<port>]",
      );
    }
    // Past the commit, the new hub's port is its own already: not probed (5.11).
    const left = readAcceptRecord(dir);
    if (left === null || left.stage === "initialized") {
      const busy = await hubAcceptHooks.probe(where.listen.address, where.port);
      // The hub handed over from here lets go of it when the network comes back (5.11).
      const own = busy !== null && (await heldByHandedOver(home, where.listen.address, where.port));
      if (busy !== null && !own) throw new UsageError(`${busy}: give another with --listen`);
    }
    const client = await ctx.connect();
    const control = async (op: string, params: Record<string, unknown> = {}) =>
      (await viaHub(ctx, client, "cloud.control", { operation: op, params }, "en")) as Record<
        string,
        unknown
      >;
    // Checked by the local process before anything is confirmed (the old hub freezes then): a
    // hub here already, a hand-over running or under way for another proposal, refused. One
    // under way for this proposal (its answer lost, say) goes on without confirming again.
    const { under_way: under } = (await client.request(
      "hub.accept",
      { check: true, ...(given === undefined ? {} : { proposal_id: given }) },
      { signal: ctx.signal },
    )) as { under_way: { proposal_id: string; stage: string } | null };
    let id = given ?? under?.proposal_id;
    if (under !== null) {
      const plain = `batolin: a hand-over is under way here (${visible(under.stage)}): waiting for the connection to the old hub, ${waitText()}\n`;
      await oldHubWithin(askWith(ctx, client), under, forHub(ctx, plain, "en"));
    }
    if (under === null) {
      id ??= await handoverToMe(control, me);
      if (id === undefined) {
        ctx.emit({ proposals: [] }, () => "no hand-over of the hub to this device to accept");
        return EXIT.error;
      }
      const content = await pendingContent(control, id, "confirm", "en");
      // Only a hand-over of the hub to this very device is confirmed here; anything else is
      // refused before the passphrase is asked, and nothing is sent.
      const refused =
        content["kind"] !== "hub.handover"
          ? "not a hand-over of the hub"
          : (content["params"] as { device?: unknown } | undefined)?.device !== me
            ? "a hand-over to another device than this one"
            : null;
      if (refused !== null) {
        throw new RequestError({ code: "not_allowed", message: `${refused}: nothing sent` });
      }
      await sayLeftBehind(ctx, control, dir);
      // Shown before the passphrase: what is typed for is what is on the screen.
      await note(ctx, confirmPage(content, "en").join("\n"), CONFIRM_HANG);
      const decided = await decide(
        ctx,
        { dir: place, networkId: cloud.file.network_id, control },
        {
          id,
          content,
          kind: "confirm",
          language: "en",
          passphraseFile:
            typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined,
        },
      );
      if (decided === null) {
        ctx.stderr.write("batolin: nothing sent\n");
        return EXIT.ok;
      }
      if (decided["state"] !== "confirmed") {
        ctx.emit(
          decided,
          () => `the hand-over is ${visible(String(decided["state"]))}: not taken over`,
        );
        return EXIT.error;
      }
    }
    // Coming back to the machine it was handed over from (5.11 "移回来"): when it went.
    const went = [hubDir(home), setAsideDir(home)].map(wentAt).find((at) => at !== null) ?? null;
    let r: { address: string; fingerprint: string; epoch: number; pid: number };
    try {
      r = (await waiting(ctx, "Taking the hub over from the other computer", () =>
        client.request(
          "hub.accept",
          { proposal_id: id, listen: where.listen, port: where.port },
          { signal: ctx.signal },
        ),
      )) as typeof r;
    } catch (err) {
      // Interrupted here: the local process is not, and goes on with it.
      if (ctx.signal.aborted) {
        ctx.stderr.write(
          "batolin: the local process goes on with the hand-over; batolin hub status shows where it stands\n",
        );
      }
      throw err;
    }
    const off =
      went === null
        ? []
        : notSeenSince(hubDir(home), went)
            .filter((d) => d.id !== me)
            .map((d) => d.name);
    ctx.emit({ state: "accepted", ...r, ...(went === null ? {} : { not_back_yet: off }) }, () =>
      [
        `this device is the hub now (pid ${r.pid}), at ${r.address}`,
        `certificate fingerprint: ${r.fingerprint}, epoch ${r.epoch}`,
        "the other devices follow it on their own (hub.moved)",
        "Your computers would not follow a hub restored from an earlier backup. Make a new one now: batolin hub backup <file>",
        ...(off.length === 0
          ? []
          : [
              `not seen since the hub went from here: ${off.map(visible).join(", ")}. They follow by themselves when they are next on, within 7 days; one with a batolin before 0.2.4 joins again (batolin device rejoin)`,
            ]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

/** When the hub in `dir` was handed over (Unix ms); null when it was not, or cannot be read. */
function wentAt(dir: string): number | null {
  try {
    const over = handedOverHub(dir);
    return over === null ? null : over.at * 1000;
  } catch {
    return null;
  }
}

/**
 * Before a hub comes back here for the second time in a few days: the devices that then have to
 * join again (hand-back.ts leftBehind), but for those the hub now says it has seen since. A person
 * can wait for them first.
 */
export async function sayLeftBehind(
  ctx: Pick<CommandContext, "stderr">,
  control: (op: string) => Promise<Record<string, unknown>>,
  dir: string,
): Promise<void> {
  if (wentAt(dir) === null) return;
  const off = leftBehind(dir);
  if (off.length === 0) return;
  const seen = new Set<unknown>();
  const { devices } = (await control("device.list")) as {
    devices?: { device?: unknown; last_seen?: unknown }[];
  };
  for (const d of Array.isArray(devices) ? devices : []) {
    if (typeof d.last_seen === "number" && d.last_seen >= (off[0]?.since ?? 0)) seen.add(d.device);
  }
  const names = off.filter((d) => !seen.has(d.id)).map((d) => visible(d.name));
  if (names.length === 0) return;
  ctx.stderr.write(
    `batolin: off since before the hub first came back here: ${names.join(", ")}. Once it is here again they have to join again (batolin device rejoin). To spare them that, have them on and connected first\n`,
  );
}

/** A hand-over to this machine, for hub status: its proposal and stage, and what to do next. */
function handoverLines(
  h: { proposal_id: string; stage: string; next: string | null },
  language: Language,
): string[] {
  const say = hubWords(language);
  return [
    say("taking", { id: visible(h.proposal_id), stage: visible(h.stage) }),
    ...(h.next === null ? [] : [`  ${say("next", { what: nextOf(h.stage, say) ?? h.next })}`]),
  ];
}

/** What a hand-over at `stage` waits for (accept-record.ts nextStep, in the same words). */
export function nextOf(stage: string, say: HubWords): string | null {
  switch (stage) {
    case "initialized":
    case "transferred":
      return say("next_begun");
    case "committing":
      return say("next_committing");
    case "committed":
      return say("next_committed");
    case "started":
      return say("next_done");
    default:
      return null;
  }
}

/** What follows if the old hub took the commit after all (5.11 "放弃接手"), said before asking. */
const GONE_CONSEQUENCE =
  "the old hub cannot be reached. Give the hand-over up only if the old hub is gone and the hand-over did not complete: if it did take the commit, the devices follow its hub.moved to a hub that no longer exists (this one, given up), and each has to join again.";

/**
 * Given up at these, the hub there is has stopped for the hand-over and does not know: it goes on
 * once its time is up. At `committing` it has gone on already, or is gone (5.11).
 */
const HUB_PAUSED_IN: ReadonlySet<string> = new Set(["initialized", "transferred"]);
const STILL_PAUSED =
  "the hub you have may still be paused for this hand-over: it goes on by itself within 10 minutes of when you confirmed it here. Messages between computers wait until then, and go out after it";

/**
 * batolin hub accept --abandon (5.11 "放弃接手"): the local process gives the hand-over up when
 * it may (before the commit, or once the old hub unfroze); the old hub not reached, the
 * consequence said and the person's word asked (or --old-hub-gone), then asked again with it.
 */
async function abandon(
  ctx: CommandContext,
  proposalId: string | undefined,
  oldHubGone: boolean,
): Promise<number> {
  const client = await ctx.connect();
  const ask = (gone: boolean) =>
    client.request(
      "hub.accept",
      {
        abandon: true,
        ...(proposalId === undefined ? {} : { proposal_id: proposalId }),
        ...(gone ? { old_hub_gone: true } : {}),
      },
      { signal: ctx.signal },
    ) as Promise<{ abandoned: { proposal_id: string; stage: string } }>;
  let r: { abandoned: { proposal_id: string; stage: string } };
  try {
    r = await ask(false);
  } catch (err) {
    if (!(err instanceof RequestError && err.code === "offline")) throw err;
    if (!oldHubGone) {
      if (!interactive(ctx)) {
        throw new UsageError(`${GONE_CONSEQUENCE} To give it up anyway, give --old-hub-gone.`);
      }
      ctx.stderr.write(`${GONE_CONSEQUENCE}\n`);
      if (!(await yesNo(ctx, "Give it up?"))) {
        ctx.stderr.write("batolin: nothing changed\n");
        return EXIT.ok;
      }
    } else {
      ctx.stderr.write(`batolin: ${GONE_CONSEQUENCE}\n`);
    }
    r = await ask(true);
  }
  const a = r.abandoned;
  ctx.emit({ state: "abandoned", ...a }, () =>
    [
      `the hand-over ${visible(a.proposal_id)} (${visible(a.stage)}) is given up: what it made here is removed`,
      ...(HUB_PAUSED_IN.has(a.stage) ? [STILL_PAUSED] : []),
    ].join("\n"),
  );
  return EXIT.ok;
}

/** The one pending hub.handover to this device, if there is exactly one; else undefined. */
async function handoverToMe(
  control: (op: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>,
  me: string,
): Promise<string | undefined> {
  const listed = (await control("proposal.list")) as unknown as {
    proposal_id: string;
    kind: string;
  }[];
  const mine: string[] = [];
  for (const p of Array.isArray(listed) ? listed : []) {
    if (p.kind !== "hub.handover") continue;
    // An id the hub lists is used only if it is one (as batolin confirm takes it).
    if (typeof p.proposal_id !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(p.proposal_id)) {
      throw new RequestError({
        code: "internal",
        message: "the hub listed a proposal id that is not one",
      });
    }
    const shown = await control("proposal.show", { proposal_id: p.proposal_id });
    const params = (shown["content"] as { params?: { device?: unknown } } | undefined)?.params;
    if (params?.device === me) mine.push(p.proposal_id);
  }
  return mine.length === 1 ? mine[0] : undefined;
}
