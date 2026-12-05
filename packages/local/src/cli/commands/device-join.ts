// `batolin device join <cloud address>` (4.13, 5.10): registers this device with a cloud, by the
// device code flow (the user code, the address to enter it at and the check code printed for
// the person) or, with `--join-key -`, by a join key read from standard input (never from the
// command line, where it would stay in the shell's history and the process list). Once the
// token proves the device registered, cloud.json is written (4.15) and the command waits for the
// local process to be connected to the cloud (local.status's cloud.state, 4.14) before it
// reports success.

import { hostname } from "node:os";
import { RequestError } from "../../client.ts";
import { CloudAddressError, cloudAddress } from "../../cloud/address.ts";
import {
  abortableSleep,
  deviceNameProblem,
  type JoinOptions,
  joinCloud,
  type Pending,
} from "../../cloud/join.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";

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
}

export function deviceJoinCommand(deps: JoinDeps = {}): Command {
  return {
    name: "device join",
    summary: "register this device with a cloud (the device code flow, or a join key)",
    usage:
      "batolin device join <cloud address> [--name <name>] [--join-key -] [--timeout <seconds>]",
    options: {
      name: { type: "string" },
      "join-key": { type: "string" },
      timeout: { type: "string" },
    },
    async run(ctx, { values, positionals }) {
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
          ctx.stderr.write(`batolin: its name stays the registered one, “${deviceName}”\n`);
        }
      }
      await waitConnected(ctx, timeoutS * 1000, deps);
      ctx.emit(
        { state: "connected", origin, device_id: deviceId, device_name: deviceName },
        () => `registered with ${origin} as “${deviceName}” (${deviceId}); connected`,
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
