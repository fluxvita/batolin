// `batolin device lines`, `device lines add <line>`, `device lines remove <line>` (4.13, 5.10
// device.lines, device.lines.leave): the lines on the cloud this device takes part in, listed;
// one added, confirmed by the person the device belongs to; or one left, here at once and without
// a passphrase, the hub told when it is reached (decision record 0035).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { RequestError } from "../../client.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { cloudLines, proposeAndWait, pulledHere, timeoutOf } from "../cloud-lines.ts";
import { cameAlong, cameAlongText, comingAlong, willComeAlong } from "../coming-along.ts";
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

/** `device lines add`, its waits replaceable by tests (5.10 device.lines, confirmed). */
export function deviceLinesChangeCommand(change: "add", deps: WaitDeps = {}): Command {
  return {
    name: `device lines ${change}`,
    summary: "have this device take part in a line on the cloud or LAN hub",
    usage: `batolin device lines ${change} <line> [--timeout <seconds>] [--passphrase-file <path>]`,
    options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
    async run(ctx, { values, positionals }) {
      if (positionals.length !== 1) throw new UsageError("takes one line");
      const line = positionals[0] as string;
      if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
      timeoutOf(values);
      const client = await operator(ctx, `batolin device lines ${change}`);
      const { device, lines } = await cloudLines(ctx, client);
      if (lines.includes(line)) {
        throw new RequestError({
          code: "bad_request",
          message: `this device takes part in ${line} already`,
        });
      }
      // The whole list, with this line added (5.10 device.lines).
      const wanted = [...lines, line].sort();
      const at = upstreamForEnv(ctx.env);
      const along = await comingAlong(ctx, line);
      // The line's rules are the hub's, not known here yet: not said which sources they refuse.
      for (const l of willComeAlong(along, line, at)) ctx.stderr.write(`${l}\n`);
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
            doing: `have this device take part in ${line}`,
            what: `taking part in ${line}`,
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
      // Added: once its rules are pulled here (what is in effect on it then is the cloud's).
      const seen = await pulledHere(ctx, client, line, deps);
      const came = seen ? await cameAlong(ctx, along, line, deps) : null;
      ctx.emit({ state: "confirmed", proposal_id: id, lines: wanted, seen, ...came }, () =>
        [
          `this device takes part in ${line} (confirmed)`,
          ...(came === null ? [] : cameAlongText(came, at)),
        ].join("\n"),
      );
      return EXIT.ok;
    },
  };
}

export const deviceLinesAdd: Command = deviceLinesChangeCommand("add");
/**
 * `device lines remove <line>` (4.13, decision record 0035): left here at once, with no proposal
 * and no passphrase, the hub there or not; the hub is told now, or when it is reached.
 */
export const deviceLinesRemove: Command = {
  name: "device lines remove",
  summary: "have this device stop taking part in a line on the cloud or LAN hub, at once",
  usage: "batolin device lines remove <line>",
  // Taken and not used: what scripts written before 0035 pass (no passphrase is asked now, and
  // nothing is waited for).
  options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one line");
    const line = positionals[0] as string;
    if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
    const client = await operator(ctx, "batolin device lines remove");
    const r = (await client.request("cloud.leave", { line }, { signal: ctx.signal })) as {
      told: boolean;
    };
    ctx.emit({ line, state: "left", told: r.told }, () =>
      r.told
        ? `this device no longer takes part in ${line}; its names there are released`
        : `this device no longer takes part in ${line} here; ${upstreamForEnv(ctx.env)} is told when it is reached, and releases its names there then`,
    );
    return EXIT.ok;
  },
};
