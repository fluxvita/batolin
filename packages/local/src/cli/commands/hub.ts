// `batolin hub start`, `batolin hub stop` and `batolin hub status` (5.11 "中枢进程"). Only an
// operator may use them (a person in a terminal, a script of their own): a session, by its
// variables or its process tree, is refused (4.2).

import { unlinkSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { LocalUnavailable, RequestError } from "../../client.ts";
import {
  certificateFingerprint,
  MAX_DEVICE_NAME_BYTES,
  readCloudFile,
  writeCloudFile,
} from "../../cloud/cloud-file.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  createConfirmKey,
  readConfirmKey,
} from "../../confirm-key.ts";
import { deviceKey } from "../../device-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { LAN_NAME } from "../../hub/lan/accounts.ts";
import { candidates, DEFAULT_PORT, isPrivateIPv4, parseListen } from "../../hub/lan/addresses.ts";
import {
  enableHub,
  hubDir,
  hubStatus,
  initializeHub,
  runningHub,
  STOP_WAIT_MS,
  spawnHub,
  stopHub,
} from "../../hub/lan/control.ts";
import { type Listen, readHub } from "../../hub/lan/hub-data.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askPassphrase } from "../passphrase.ts";
import { isSession } from "../setup-run.ts";

function noArguments(positionals: string[]): void {
  if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
}

/** The hub's directory, once the caller is known to be an operator. */
async function operatorHubDir(ctx: CommandContext, what: string): Promise<string> {
  if (await isSession(ctx, null)) {
    throw new RequestError({
      code: "not_allowed",
      message: `${what} is for an operator: run it in a terminal not started from a session`,
    });
  }
  return hubDir(prepareHome(resolveHome(ctx.env)).path);
}

export const hubStop: Command = {
  name: "hub stop",
  summary: "stop the LAN hub on this machine; it is not started again until hub start",
  usage: "batolin hub stop",
  async run(ctx, { positionals }) {
    noArguments(positionals);
    const r = await stopHub(await operatorHubDir(ctx, "hub stop"));
    switch (r.state) {
      case "not_running":
        ctx.emit(r, () => "the hub is not running; it will not be started again until hub start");
        return EXIT.ok;
      case "stopped":
        ctx.emit(r, () => `stopped the hub (pid ${r.pid})`);
        return EXIT.ok;
      case "timeout":
        ctx.emit(r, () => `the hub (pid ${r.pid}) has not exited within ${STOP_WAIT_MS / 1000} s`);
        return EXIT.error;
    }
  },
};

export const hubStatusCommand: Command = {
  name: "hub status",
  summary: "show the LAN hub: running, addresses, fingerprint, network, administrator, devices",
  usage: "batolin hub status",
  async run(ctx, { positionals }) {
    noArguments(positionals);
    const s = await hubStatus(await operatorHubDir(ctx, "hub status"));
    if (s === null) {
      ctx.emit({ initialized: false }, () => "no hub on this machine: batolin hub start makes one");
      return EXIT.ok;
    }
    ctx.emit(s, () =>
      [
        s.running ? `running (pid ${s.pid})` : `not running${s.enabled ? "" : " (stopped)"}`,
        `listening on: ${s.listen.join(", ")}`,
        `certificate fingerprint: ${s.fingerprint}`,
        `network: ${s.network_id}, epoch ${s.epoch}`,
        `administrator: ${s.admin ?? "none yet"}`,
        ...(s.online_devices === null ? [] : [`devices connected: ${s.online_devices}`]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

/** A line typed on the terminal after `question` (on stderr); null at the input's end. */
async function readLine(ctx: CommandContext, question: string): Promise<string | null> {
  ctx.stderr.write(question);
  return new Promise<string | null>((done) => {
    let text = "";
    const onData = (chunk: Buffer | string) => {
      text += chunk.toString();
      if (text.includes("\n")) finish(text.slice(0, text.indexOf("\n")));
    };
    const onEnd = () => finish(text === "" ? null : text);
    const onAbort = () => finish(null);
    const finish = (a: string | null) => {
      ctx.stdin.off("data", onData);
      ctx.stdin.off("end", onEnd);
      ctx.signal.removeEventListener("abort", onAbort);
      ctx.stdin.pause();
      done(a === null ? null : a.trim());
    };
    ctx.stdin.on("data", onData);
    ctx.stdin.on("end", onEnd);
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    ctx.stdin.resume();
  });
}

function interactive(ctx: CommandContext): boolean {
  return (
    (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
    (ctx.stderr as { isTTY?: boolean }).isTTY === true
  );
}

/** The address and port to listen on (5.11 "地址与监听"): --listen, or a candidate. */
async function chooseListen(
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
    ctx.stderr.write(
      `${found.map((c, i) => `  ${i + 1}. ${c.address} on ${c.interface} (${c.network})`).join("\n")}\n`,
    );
    const answer = await readLine(ctx, `Listen on which address? [1-${found.length}] `);
    const n = answer === null ? Number.NaN : Number(answer);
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

/** The command other devices run to join (5.11: printed whole, the port only when not 7443). */
function joinCommand(listen: string[], port: number): string | null {
  const lan = listen.slice(1)[0];
  if (lan === undefined) return null;
  const host = lan.slice(0, lan.lastIndexOf(":"));
  return `batolin device join ${host}${port === DEFAULT_PORT ? "" : `:${port}`}`;
}

/** This machine's name as a device name: at most MAX_DEVICE_NAME_BYTES bytes. */
function machineName(): string {
  let name = hostname().replace(/\.local$/, "") || "hub";
  while (Buffer.byteLength(name) > MAX_DEVICE_NAME_BYTES) name = name.slice(0, -1);
  return name;
}

export const hubStart: Command = {
  name: "hub start",
  summary: "start the LAN hub on this machine (the first time: set it up, with its administrator)",
  usage:
    "batolin hub start [--listen <address>[:<port>]] [--admin <name>] [--same-user] [--passphrase-file <path>]",
  options: {
    listen: { type: "string" },
    admin: { type: "string" },
    "same-user": { type: "boolean" },
    "passphrase-file": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    noArguments(positionals);
    const dir = await operatorHubDir(ctx, "hub start");
    const home = prepareHome(resolveHome(ctx.env)).path;
    if (readHub(prepareHome(dir, undefined, { socket: false }).path) === null) {
      const r = await firstStart(ctx, home, values);
      if (r !== EXIT.ok) return r;
    } else {
      enableHub(dir);
      const pid = await runningHub(dir);
      if (pid !== null) {
        ctx.emit({ state: "running", pid }, () => `the hub is running already (pid ${pid})`);
        return EXIT.ok;
      }
    }
    const started = await spawnHub(home, ctx.env);
    if (!started.ok) {
      throw new RequestError({
        code: "internal",
        message: `the hub did not start: ${started.reason}`,
      });
    }
    const s = await hubStatus(dir);
    if (s === null)
      throw new RequestError({ code: "internal", message: "the hub's files are gone" });
    // The hub machine's own device reaches its hub through 127.0.0.1 (5.11), its certificate
    // pinned: cloud.json written once the port is known (the system's pick, for port 0).
    const hub = readHub(dir);
    const key = deviceKey(home);
    const cloud = readCloudFile(home);
    if (hub !== null && cloud.kind === "absent") {
      writeCloudFile(home, {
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
    const join = joinCommand(s.listen, s.port);
    ctx.emit({ state: "started", ...s, join_command: join }, () =>
      [
        `the hub is running (pid ${s.pid}), listening on ${s.listen.join(", ")}`,
        `certificate fingerprint: ${s.fingerprint}`,
        join === null
          ? "it listens on 127.0.0.1 only: no other device can join (use --listen to give an address)"
          : `other devices join with: ${join}`,
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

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
): Promise<number> {
  // One cloud per device (5.10): a device already joined elsewhere does not become a hub.
  const cloud = readCloudFile(home);
  if (cloud.kind === "present") {
    throw new RequestError({
      code: "not_allowed",
      message: `this device is joined to ${cloud.file.origin}: batolin device reset-key first, then hub start`,
    });
  }
  if (readConfirmKey(home) !== null) {
    throw new RequestError({
      code: "not_allowed",
      message:
        "this device has a confirm key already (it joined a LAN hub before): batolin device reset-key first",
    });
  }
  if (values["same-user"] !== true && (await attachedToHost(ctx))) {
    const consequence =
      "the hub's data will be in this user's data directory, and this user's sessions (attached to a host account) can change it directly: approve devices, change rules (8.1). A separate operating system user for the hub is recommended.";
    if (!interactive(ctx)) {
      throw new UsageError(`${consequence} To go on anyway, give --same-user.`);
    }
    const answer = await readLine(ctx, `${consequence} Go on? [y/N] `);
    if (answer === null || !["y", "yes"].includes(answer.toLowerCase())) {
      ctx.stderr.write("batolin: nothing changed\n");
      return EXIT.ok;
    }
  }
  const where = await chooseListen(ctx, values["listen"] as string | undefined);
  let admin = values["admin"] as string | undefined;
  if (admin === undefined) {
    if (!interactive(ctx)) throw new UsageError("not in a terminal: give --admin <name>");
    admin = (await readLine(ctx, "The administrator's account name: ")) ?? undefined;
    if (admin === undefined) {
      ctx.stderr.write("batolin: nothing changed\n");
      return EXIT.ok;
    }
  }
  if (!LAN_NAME.test(admin)) {
    throw new UsageError(
      `${JSON.stringify(admin)} is not an account name: 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first`,
    );
  }
  const passphrase = await askPassphrase(ctx, {
    prompt: "Passphrase for this device's confirm key",
    fresh: true,
    file: values["passphrase-file"] as string | undefined,
    option: "--passphrase-file",
  });
  if (passphrase === null) {
    ctx.stderr.write("batolin: nothing changed\n");
    return EXIT.ok;
  }
  const key = deviceKey(home);
  let confirmKey: unknown;
  try {
    confirmKey = createConfirmKey(home, passphrase);
  } catch (err) {
    if (err instanceof ConfirmKeyError) throw new UsageError(err.message);
    throw err;
  }
  try {
    initializeHub(home, {
      port: where.port,
      listen: where.listen,
      admin,
      device: { id: key.thumbprint, name: machineName(), confirmKey },
    });
  } catch (err) {
    removeConfirmKey(home);
    throw err;
  }
  return EXIT.ok;
}

/** Removes a confirm key just made and registered nowhere (a first start that failed). */
function removeConfirmKey(home: string): void {
  try {
    unlinkSync(join(home, CONFIRM_KEY_FILE));
  } catch {
    // Gone already.
  }
}

/**
 * Whether this user's local process has a host account attached (4.13 "接入命令"): its
 * configured accounts, from local.status (the local process started if it is not running: the
 * hub machine's device needs it anyway). The hub's data directory is under this user's.
 */
async function attachedToHost(ctx: CommandContext): Promise<boolean> {
  try {
    const client = await ctx.connect();
    const s = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      configured_accounts?: unknown[] | null;
    };
    return Array.isArray(s.configured_accounts) && s.configured_accounts.length > 0;
  } catch (err) {
    // Unreachable: nothing known to be attached; the hub's own device connects later.
    if (err instanceof LocalUnavailable) return false;
    throw err;
  }
}
