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
import { CONFIRM_KEY_FILE, ConfirmKeyError, createConfirmKey } from "../../confirm-key.ts";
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
import { drawn, readLine, yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import { decide, inTerminal, pendingContent } from "../confirming.ts";
import { otherVersion } from "../doctor-lan.ts";
import { askWith, connectedWithin, oldHubWithin, viaHub, waitText } from "../hub-connection.ts";
import { askPassphrase } from "../passphrase.ts";
import { visible } from "../picker.ts";
import { isSession } from "../setup-run.ts";
import { answerSuperseded, othersToAnswer } from "./hub-superseded.ts";

function noArguments(positionals: string[]): void {
  if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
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
export const hubStopHooks = { ask: yesNo, waitMs: STOP_WAIT_MS };

export const hubStop: Command = {
  name: "hub stop",
  summary: "stop the LAN hub on this machine; it is not started again until hub start",
  usage: "batolin hub stop [--force]",
  options: { force: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    noArguments(positionals);
    const dir = await operatorHubDir(ctx, "hub stop");
    const { ask, waitMs } = hubStopHooks;
    let r = await stopHub(dir, waitMs);
    if (r.state === "unsure" && r.is === "hub" && !ctx.json && inTerminal(ctx)) {
      // An older batolin's lock, or a changed clock: a person looks, whatever was given (5.11).
      const yes = await ask(
        ctx,
        `process ${r.pid} does not answer. It runs a batolin hub, but its lock does not show for certain that it is this one (ps -p ${r.pid} -o lstart=,command= shows it). Stop it?`,
      );
      if (yes) r = await stopHub(dir, waitMs, r.pid);
    }
    switch (r.state) {
      case "not_running":
        ctx.emit(r, () => "the hub is not running; it will not be started again until hub start");
        return EXIT.ok;
      case "stopped":
        ctx.emit(r, () => `stopped the hub (pid ${r.pid})`);
        return EXIT.ok;
      case "unsure": {
        const { pid } = r;
        ctx.emit(
          r,
          () =>
            `process ${pid} holds the hub's lock and does not answer, and it is not certain that it is this hub: nothing was sent to it. See what it is (ps -p ${pid} -o lstart=,command=), and if it is the hub: kill ${pid}`,
        );
        return EXIT.error;
      }
      case "timeout": {
        const { pid, sure } = r;
        const waited = `the hub (pid ${pid}) has not exited within ${waitMs / 1000} s`;
        const end =
          (sure && values["force"] === true) ||
          (!ctx.json &&
            inTerminal(ctx) &&
            (await ask(
              ctx,
              `${waited}: it does not react. End it by force? Its data is safe, and the devices send again what was on its way.`,
            )));
        if (end && (await killHubProcess(dir, pid))) {
          ctx.emit({ state: "killed", pid }, () => `ended the hub by force (pid ${pid})`);
          return EXIT.ok;
        }
        ctx.emit(r, () =>
          end
            ? `the hub (pid ${pid}) could not be ended by force: see ps -p ${pid} -o lstart=,command=`
            : `${waited}; to end it by force: batolin hub stop${sure ? " --force" : ", in your own terminal"}`,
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
  async run(ctx, { positionals }) {
    noArguments(positionals);
    const dir = await operatorHubDir(ctx, "hub status");
    const s = await hubStatus(dir);
    if (s === null) {
      // No hub: one handed over from here and retired (5.11 step 4) says so.
      const handedOver = readHandedOver(dir);
      if (handedOver !== null) {
        ctx.emit({ initialized: false, handed_over: handedOver }, () =>
          handedOverLines(handedOver).join("\n"),
        );
        return EXIT.ok;
      }
      // No hub, but a hand-over to this machine whose files were removed half-way: said.
      const handover = handoverOf(dir);
      if (handover !== null) {
        ctx.emit({ initialized: false, handover }, () =>
          ["no hub on this machine", ...handoverLines(handover)].join("\n"),
        );
        return EXIT.ok;
      }
      ctx.emit({ initialized: false }, () => "no hub on this machine: batolin hub start makes one");
      return EXIT.ok;
    }
    ctx.emit(s, () => hubStatusLines(s).join("\n"));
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
export async function connectHere(ctx: CommandContext): Promise<void> {
  try {
    if (
      await connectedWithin(askWith(ctx, await ctx.connect()), CONNECT_WAIT_MS, { stopped: true })
    )
      return;
    ctx.stderr.write(
      "batolin: this computer has not connected to its hub yet; batolin status shows when it has\n",
    );
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    ctx.stderr.write(`batolin: this computer is not connected to its hub: ${visible(why)}\n`);
  }
}

/** What hub status says of the hub `s`, line by line. */
export function hubStatusLines(s: HubStatus): string[] {
  return [
    s.running
      ? `running (pid ${s.pid}), version ${s.version !== null ? visible(s.version) : answered(s) ? "not known (an older batolin's)" : "not known (it does not answer now)"}`
      : s.not_answering !== null
        ? `not answering (pid ${s.not_answering.pid}): its process is there, busy or stuck. If it stays so: batolin hub stop, then batolin hub start`
        : `not running${s.enabled ? "" : " (stopped)"}`,
    ...(otherVersion(s) === null ? [] : [`  ${otherVersion(s)}`]),
    ...movedAwayLines(s.moved_away),
    ...othersLines(s),
    `listening on: ${s.listen.join(", ")}`,
    `certificate fingerprint: ${s.fingerprint}`,
    `certificate code: ${certificateCode(s.fingerprint)}`,
    `network: ${s.network_id}, epoch ${s.epoch}`,
    `administrator: ${s.admin ?? (s.storage_unread ? "not known" : "none yet")}`,
    ...(s.storage_unread
      ? [
          "its storage could not be read (another process has it locked, or it is damaged): whether it is being handed over is not known",
        ]
      : []),
    `idle sleep: ${idleSleep(s.allow_idle_sleep, s.idle_sleep)}`,
    ...(s.online_devices === null ? [] : [`devices connected: ${s.online_devices}`]),
    ...(s.pending_joins === null
      ? []
      : [
          `joins waiting for approval: ${s.pending_joins}${s.pending_joins > 0 ? " (batolin device approve --list)" : ""}`,
        ]),
    `last backup: ${
      s.last_backup === null
        ? "none (batolin hub backup <file>)"
        : `${visible(s.last_backup.at)}${s.last_backup.current ? "" : ", of an earlier certificate: of no use now"}`
    }`,
    ...(s.handover === null ? [] : handoverLines(s.handover)),
    `log: ${s.log}`,
  ];
}

/** It has seen another made with its key: the same question as hub superseded's (0052). */
const askWhose = (ctx: CommandContext, home: string, dir: string) =>
  answerSuperseded(ctx, { home, dir, others: othersToAnswer(dir) }, {});

/** What hub status says of other hubs made with this one's key (0052). */
function othersLines(s: HubStatus): string[] {
  if (s.others.length === 0) return [];
  const unanswered = s.others.some((o) => !o.not_mine);
  return [
    "another hub of this network was seen, made with this one's key:",
    ...s.others.map(
      (o) =>
        `  certificate ${o.code}, at ${o.origin}, since ${new Date(o.at * 1000).toISOString()} by its own word${o.not_mine ? "; not yours, you said" : ""}`,
    ),
    unanswered
      ? `  ${s.running && !s.waiting ? "This one goes on as it was" : "This one waits for your answer, and takes nothing until then"}: batolin hub superseded`
      : "  Somebody has a backup of this hub: batolin hub rekey, on a device of the administrator",
  ];
}

/** What hub status says on a machine whose hub was handed over and retired (5.11 step 4). */
export function handedOverLines(r: HandedOver): string[] {
  const to = r.to.device_name === null ? "another device" : `device ${quoted(r.to.device_name)}`;
  return [
    `no hub on this machine: it was handed over to ${to}${r.to.address === null ? "" : ` at ${visible(r.to.address)}`} at ${new Date(r.at * 1000).toISOString()} (epoch ${r.epoch}), and retired at ${new Date(r.exp * 1000).toISOString()}`,
    "this device is now a member of that hub; batolin hub start here makes a new network",
  ];
}

/** What hub status says of this hub handed over to another device (5.11), first. */
export function movedAwayLines(m: HubStatus["moved_away"]): string[] {
  if (m === null) return [];
  const to = `device ${m.device_name === null ? "" : `${quoted(m.device_name)} `}(${m.device})`;
  const where = m.address === null ? "" : ` at ${visible(m.address)}`;
  return m.state === "moving"
    ? [`handing over to ${to}${where}, epoch ${m.epoch}: this hub is frozen meanwhile`]
    : [
        `handed over to ${to}${where}, epoch ${m.epoch}: this hub is frozen`,
        `it only tells devices still to come where the network went (hub.moved), until ${m.exp === null ? "its move expires" : new Date(m.exp * 1000).toISOString()}`,
      ];
}

/**
 * `batolin hub user reset <name> --local --key <file>` (5.11 "忘了口令", step 2): run by the owner
 * of the hub's data directory, with the reset file the member device on this machine wrote
 * (batolin device confirm-key reset --local). The running hub checks <name> is its administrator
 * and the file's device is theirs and connected from this machine, then revokes every confirm key
 * of the account and registers the new one. Operators only. Without --local (user.reset, a reset
 * code) is 0.4.0's.
 */
export const hubUserReset: Command = {
  name: "hub user reset",
  summary:
    "reset the LAN hub administrator's confirm key on this machine (every passphrase forgotten)",
  usage: "batolin hub user reset <name> --local --key <reset file>",
  options: { local: { type: "boolean" }, key: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes the administrator's name");
    if (values["local"] !== true) {
      throw new UsageError(
        "only --local is in this version: the administrator, on the hub's machine",
      );
    }
    const keyFile = values["key"];
    if (typeof keyFile !== "string") {
      throw new UsageError(
        "--key names the reset file batolin device confirm-key reset --local wrote",
      );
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
        message:
          "no hub runs on this machine: start it first (batolin hub start), then run this again",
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
        `${name}'s confirm keys are revoked; the new one is registered for the device ${file.device_id}.`,
        "That device confirms with its new passphrase now. The administrator's other devices confirm",
        "nothing until they are revoked and join again (batolin device join --lan).",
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
): Promise<{ port: number; listen: Listen }> {
  if (given !== undefined) {
    const parsed = parseListen(given);
    if (parsed === null) {
      throw new UsageError(
        `--listen ${given}: not an address of this machine to listen on ([<IPv6>]:<port> or <IPv4>[:<port>]; not 0.0.0.0 or ::)`,
      );
    }
    // 127.0.0.1: the loopback only, which is listened on anyway.
    const loopback = parsed.address === "127.0.0.1";
    if (!loopback && parsed.address.includes(".") && !isPrivateIPv4(parsed.address)) {
      ctx.stderr.write(
        `batolin: warning: ${parsed.address} is not a private address: the hub will be reachable wherever that address is\n`,
      );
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
      message:
        "no private IPv4 address on this machine's Ethernet or wireless interfaces: give one with --listen <address>[:<port>] (127.0.0.1 for this machine only)",
    });
  }
  let pick = found[0];
  if (found.length > 1) {
    if (!interactive(ctx)) {
      throw new UsageError(
        `several addresses could be listened on (${found.map((c) => `${c.address} on ${c.interface}`).join(", ")}): choose one with --listen`,
      );
    }
    const labels = found.map((c) => `${c.address} on ${c.interface} (${c.network})`);
    const at = await drawn(
      ctx,
      { title: "Listen on which address?" },
      labels.map((label) => ({ label })),
    );
    let n = typeof at === "number" ? at + 1 : Number.NaN;
    if (at === "no_raw") {
      ctx.stderr.write(`${labels.map((l, i) => `  ${i + 1}. ${l}`).join("\n")}\n`);
      const answer = await readLine(ctx, `Listen on which address? [1-${found.length}] `);
      n = answer === null ? Number.NaN : Number(answer);
    }
    if (!Number.isInteger(n) || n < 1 || n > found.length) {
      throw new UsageError("no address chosen: give one with --listen");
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
  async run(ctx, { values, positionals }) {
    noArguments(positionals);
    const dir = await operatorHubDir(ctx, "hub start");
    const home = prepareHome(resolveHome(ctx.env)).path;
    if (readHub(prepareHome(dir, undefined, { socket: false }).path) === null) {
      // Declined: nothing set up, so nothing to start.
      if (!(await firstStart(ctx, home, values))) return EXIT.ok;
    } else {
      const standing = hubStanding(home);
      if (standing.state === "left") {
        throw new AdvisedError("not_allowed", `not started: ${leftHub(standing)}`, [
          "A hub nobody is connected to would run. If the old one is not wanted: batolin hub remove",
        ]);
      }
      // Set at the first start: never ignored silently.
      for (const option of ["admin", "passphrase-file"]) {
        if (values[option] !== undefined) {
          throw new UsageError(
            `the hub is set up already: --${option} is for its first start (its administrator and this device's confirm key stay as they are; batolin hub status shows them)`,
          );
        }
      }
      // Another address (5.11 "地址与监听"): only while the hub is stopped.
      if (typeof values["listen"] === "string") {
        await relisten(ctx, home, dir, values["listen"]);
      }
      enableHub(dir);
      const pid = await runningHub(dir);
      if ((await hubStatus(dir))?.waiting === true) return askWhose(ctx, home, dir);
      if (pid !== null) {
        const allow = values["allow-idle-sleep"] === true;
        const changed = setAllowIdleSleep(dir, allow);
        await connectHere(ctx);
        ctx.emit({ state: "running", pid, allow_idle_sleep: allow }, () =>
          [
            `the hub is running already (pid ${pid})`,
            ...(changed
              ? [
                  `idle sleep will be ${allow ? "allowed" : "held off"} from its next start (batolin hub stop, then hub start)`,
                ]
              : []),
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
          message: `the hub did not start: its process from before (pid ${there.pid}) is there still and does not answer. batolin hub stop ends it; then batolin hub start`,
        });
      }
      throw new RequestError({
        code: "internal",
        message: `the hub did not start: ${started.reason}`,
      });
    }
    const s = await hubStatus(dir);
    if (s === null)
      throw new RequestError({ code: "internal", message: "the hub's files are gone" });
    if (s.waiting) return askWhose(ctx, home, dir);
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
    if (cloud.kind !== "absent" || member === true) await connectHere(ctx);
    const join = joinCommand(s.listen, s.port);
    ctx.emit({ state: "started", ...s, join_command: join }, () =>
      [
        `the hub is running (pid ${s.pid}), listening on ${s.listen.join(", ")}`,
        `certificate fingerprint: ${s.fingerprint}`,
        `idle sleep: ${idleSleep(s.allow_idle_sleep, s.idle_sleep)}`,
        join === null
          ? "it listens on 127.0.0.1 only: no other device can join (use --listen to give an address)"
          : `other devices join with: ${join}`,
        ...(cloud.kind !== "absent" || member === true
          ? []
          : member === false
            ? [
                `this computer itself is not one of its devices any more: batolin device join --lan 127.0.0.1:${s.port}, approved on one that still is`,
              ]
            : [
                "whether this computer is one of its devices could not be read: run batolin hub start again",
              ]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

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
): Promise<void> {
  const pid = (await runningHub(dir)) ?? (await hubStatus(dir))?.not_answering?.pid ?? null;
  if (pid !== null) {
    throw new RequestError({
      code: "not_allowed",
      message: `the hub is running (pid ${pid}): batolin hub stop first, then batolin hub start --listen ${given}`,
    });
  }
  const hub = readHub(dir);
  if (hub === null)
    throw new RequestError({ code: "internal", message: "the hub's files are gone" });
  const where = await chooseListen(ctx, given);
  // Without a port, the one it has (devices and printed join commands name it).
  const port = portGiven(given) ? where.port : hub.file.port;
  if (port === 0) {
    throw new UsageError("the hub's port is kept once chosen: give a port other than 0");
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
): Promise<boolean> {
  // One cloud per device (5.10): a device already joined elsewhere does not become a hub.
  const cloud = theRegistration(home).cloud;
  if (cloud.kind === "present") {
    throw new AdvisedError(
      "not_allowed",
      `this device belongs to ${cloud.file.mode === "lan" ? "the hub" : "the cloud"} at ${cloud.file.origin}, and a device belongs to one: no hub is set up`,
      [
        ...(cloud.file.mode === "lan"
          ? [
              "To move that network's hub to this computer: its administrator runs, on their device, batolin hub handover <this device>; then here batolin hub accept. No device has to join again.",
            ]
          : []),
        "To set up another network here: batolin device reset-key first. This device then leaves the one it is in: its seats' names there are let go, it is out of the shared lines, and to come back it has to join again. Its own seats and sessions stay.",
      ],
    );
  }
  // Any file there, usable or not: this device's key is not replaced here (a reset does that).
  const dir = newRegistrationDir(home);
  if (existsSync(join(dir, CONFIRM_KEY_FILE))) {
    throw new RequestError({
      code: "not_allowed",
      message:
        "this device has a confirm key already (it joined a LAN hub before): batolin device reset-key first",
    });
  }
  if (!(await sameUserConfirmed(ctx, values))) return false;
  const where = await chooseListen(ctx, values["listen"] as string | undefined);
  let admin = values["admin"] as string | undefined;
  if (admin === undefined) {
    if (!interactive(ctx)) throw new UsageError("not in a terminal: give --admin <name>");
    admin = (await readLine(ctx, "The administrator's account name: ")) ?? undefined;
    if (admin === undefined) {
      ctx.stderr.write("batolin: nothing changed\n");
      return false;
    }
  }
  if (!LAN_NAME.test(admin)) {
    throw new UsageError(
      `${JSON.stringify(admin)} is not an account name: 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first`,
    );
  }
  const passphrase = await askPassphrase(ctx, {
    prompt: "New batolin passphrase for this computer",
    fresh: true,
    file: values["passphrase-file"] as string | undefined,
    option: "--passphrase-file",
  });
  if (passphrase === null) {
    ctx.stderr.write("batolin: nothing changed\n");
    return false;
  }
  const key = deviceKey(dir);
  let confirmKey: unknown;
  try {
    confirmKey = createConfirmKey(dir, passphrase);
  } catch (err) {
    if (err instanceof ConfirmKeyError) throw new UsageError(err.message);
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
): Promise<boolean> {
  if (values["same-user"] === true || !(await attachedToHost(ctx))) return true;
  const consequence =
    "Sessions of this user can change the hub's data directly: approve devices, change rules. Safer: run the hub as a separate user of this computer.";
  if (!interactive(ctx)) {
    throw new UsageError(`${consequence} To go on anyway, give --same-user.`);
  }
  ctx.stderr.write(`${consequence}\n`);
  if (!(await yesNo(ctx, "Go on?"))) {
    ctx.stderr.write("batolin: nothing changed\n");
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
function idleSleep(allow: boolean, live: AwakeState | null): string {
  if (live === null) return allow ? "allowed (--allow-idle-sleep)" : "held off while it runs";
  switch (live.state) {
    case "requested":
      return "held off";
    case "allowed":
      return "allowed (--allow-idle-sleep)";
    case "unavailable":
      return `not held off: ${live.reason}`;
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
    if (!(await sameUserConfirmed(ctx, values))) return EXIT.ok;
    // Where the new hub listens, found free now: before the hand-over is confirmed (the old hub
    // then freezes), a port taken is said and nothing done. 7443 unless --listen says (5.11:
    // the port goes into hub.moved; it is never changed for another).
    const where = await chooseListen(ctx, values["listen"] as string | undefined);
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
      (await viaHub(ctx, client, "cloud.control", { operation: op, params })) as Record<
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
      await oldHubWithin(askWith(ctx, client), under, () =>
        ctx.stderr.write(
          `batolin: a hand-over is under way here (${visible(under.stage)}): waiting for the connection to the old hub, ${waitText()}\n`,
        ),
      );
    }
    if (under === null) {
      id ??= await handoverToMe(control, me);
      if (id === undefined) {
        ctx.emit({ proposals: [] }, () => "no hand-over of the hub to this device to accept");
        return EXIT.error;
      }
      const content = await pendingContent(control, id, "confirm");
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
      ctx.stderr.write(`${confirmPage(content).join("\n")}\n`);
      const decided = await decide(
        ctx,
        { dir: place, networkId: cloud.file.network_id, control },
        {
          id,
          content,
          kind: "confirm",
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
      r = (await client.request(
        "hub.accept",
        { proposal_id: id, listen: where.listen, port: where.port },
        { signal: ctx.signal },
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
        "Backups made before are of no use any more. Make a new one now: batolin hub backup <file>",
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
function handoverLines(h: { proposal_id: string; stage: string; next: string | null }): string[] {
  return [
    `hand-over to this machine: ${visible(h.proposal_id)}, ${visible(h.stage)}`,
    ...(h.next === null ? [] : [`  next: ${h.next}`]),
  ];
}

/** What follows if the old hub took the commit after all (5.11 "放弃接手"), said before asking. */
const GONE_CONSEQUENCE =
  "the old hub cannot be reached. Give the hand-over up only if the old hub is gone and the hand-over did not complete: if it did take the commit, the devices follow its hub.moved to a hub that no longer exists (this one, given up), and each has to join again.";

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
  ctx.emit(
    { state: "abandoned", ...a },
    () =>
      `the hand-over ${visible(a.proposal_id)} (${visible(a.stage)}) is given up: what it made here is removed`,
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
