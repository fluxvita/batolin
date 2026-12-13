// `batolin device lines`, `device lines add <line>`, `device lines remove <line>` (4.13, 5.10
// device.lines): the lines on the cloud this device takes part in, listed, or one added or taken
// away, confirmed by the person the device belongs to.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { RequestError } from "../../client.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { cloudLines, linesBecome, proposeAndWait, pulledHere, timeoutOf } from "../cloud-lines.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import type { WaitDeps } from "../proposal-wait.ts";
import { operator } from "./account.ts";

export const deviceLines: Command = {
  name: "device lines",
  summary: "list the lines on the cloud or LAN hub this device takes part in",
  usage: "batolin device lines",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments (add or remove a line)");
    // Operators only: refused in a session from its environment first (4.13).
    const client = await operator(ctx, "batolin device lines");
    const { lines } = await cloudLines(ctx, client);
    ctx.emit({ lines }, () =>
      lines.length === 0
        ? `this device takes part in no line on ${upstreamForEnv(ctx.env)}`
        : lines.join("\n"),
    );
    return EXIT.ok;
  },
};

/** `device lines add` or `remove`, its waits replaceable by tests. */
export function deviceLinesChangeCommand(change: "add" | "remove", deps: WaitDeps = {}): Command {
  return {
    name: `device lines ${change}`,
    summary:
      change === "add"
        ? "have this device take part in a line on the cloud or LAN hub"
        : "have this device stop taking part in a line on the cloud or LAN hub",
    usage: `batolin device lines ${change} <line> [--timeout <seconds>] [--passphrase-file <path>]`,
    options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
    async run(ctx, { values, positionals }) {
      if (positionals.length !== 1) throw new UsageError("takes one line");
      const line = positionals[0] as string;
      if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
      timeoutOf(values);
      const client = await operator(ctx, `batolin device lines ${change}`);
      const { device, lines } = await cloudLines(ctx, client);
      const has = lines.includes(line);
      if (change === "add" ? has : !has) {
        throw new RequestError({
          code: "bad_request",
          message:
            change === "add"
              ? `this device takes part in ${line} already`
              : `this device does not take part in ${line}`,
        });
      }
      // The whole list, with this line added or taken away (5.10 device.lines).
      const wanted = change === "add" ? [...lines, line].sort() : lines.filter((l) => l !== line);
      let id: string;
      try {
        id = await proposeAndWait(
          ctx,
          client,
          {
            command: `batolin device lines ${change}`,
            kind: "device.lines",
            // base: the lines as they are now (cloud.lines, 0029): changed before it is confirmed,
            // it fails (lines_changed) and is run again.
            params: { device, lines: wanted, base: lines },
            doing:
              change === "add"
                ? `have this device take part in ${line}`
                : `take this device out of ${line}`,
            what: change === "add" ? `taking part in ${line}` : `leaving ${line}`,
            unchanged: "this device's lines stay as they are",
            values,
          },
          deps,
        );
      } catch (err) {
        // Its lines changed before it was confirmed (0029): nothing changed; run again, it is
        // then made against the lines as they are.
        if (err instanceof RequestError && err.details["reason"] === "lines_changed") {
          throw new RequestError({
            code: err.code,
            reason: "lines_changed",
            message: `this device's lines changed before it was confirmed; nothing changed: run batolin device lines ${change} ${line} again`,
          });
        }
        throw err;
      }
      // Added: once its rules are pulled here (what is in effect on it then is the cloud's);
      // removed: once it is gone from this device's lines.
      const seen =
        change === "add"
          ? await pulledHere(ctx, client, line, deps)
          : await linesBecome(ctx, client, (now) => !now.includes(line), deps);
      ctx.emit({ state: "confirmed", proposal_id: id, lines: wanted, seen }, () =>
        change === "add"
          ? `this device takes part in ${line} (confirmed)`
          : `this device no longer takes part in ${line} (confirmed); its names there are released`,
      );
      return EXIT.ok;
    },
  };
}

export const deviceLinesAdd: Command = deviceLinesChangeCommand("add");
export const deviceLinesRemove: Command = deviceLinesChangeCommand("remove");
