// `batolin hub stop` and `batolin hub status` (5.11 "中枢进程"). Only an operator may use them
// (a person in a terminal, a script of their own): a session, by its variables or its process
// tree, is refused (4.2).

import { RequestError } from "../../client.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { hubDir, hubStatus, STOP_WAIT_MS, stopHub } from "../../hub/lan/control.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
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
