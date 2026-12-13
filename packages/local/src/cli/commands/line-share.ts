// `batolin line share <line>` (4.13, 5.10 line.create): a line of this device's own put on the
// cloud, its rules file as its first rules, this device taking part in it from its creation.

import { join } from "node:path";
import { DEFAULT_LINE, isName } from "@fluxvita/batolin-protocol/names.ts";
import { boundDevice, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { RequestError } from "../../client.ts";
import { readOwnFile } from "../../files.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { LINES_DIR } from "../../local/line-files.ts";
import { cloudLines, linesBecome, proposeAndWait, timeoutOf } from "../cloud-lines.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import type { WaitDeps } from "../proposal-wait.ts";
import { formatProblems } from "./rules.ts";

/** The longest first rules the control plane takes (5.10 "交给控制面的规则", initial value). */
export const RULES_TEXT_MAX_BYTES = 256 * 1024;

/** How long this device's taking part is waited for after the confirmation (lines.changed). */
const JOINED_TRIES = 80;
const JOINED_EVERY_MS = 250;

/**
 * The rules file of `line` as the control plane will check it (5.10 "交给控制面的规则"), as far as
 * this device can: valid by 4.15 as the file alone (rules check's, no cross-file checks), at most
 * 256 KiB, the line a name and not `default`, the hub bound by `devices`. Whether each device in
 * `devices` is the owner's, not revoked, is the hub's to say. Throws RequestError bad_request,
 * with the problems for a file 4.15 refuses.
 */
export function checkShared(line: string, text: string): void {
  if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
  if (line === DEFAULT_LINE) {
    throw new RequestError({
      code: "bad_request",
      message: "the default line is every device's own: it is not shared",
    });
  }
  if (Buffer.byteLength(text) > RULES_TEXT_MAX_BYTES) {
    throw new RequestError({
      code: "bad_request",
      message: `the rules file of ${line} is longer than ${RULES_TEXT_MAX_BYTES / 1024} KiB`,
    });
  }
  const validated = validateRules(text, line, `lines/${line}/rules.json`);
  const errors = validated.problems.filter((p) => p.severity === "error");
  if (validated.rules === null || errors.length > 0) {
    throw new RequestError({
      code: "bad_request",
      message: `the rules file of ${line} is not valid (4.15): nothing submitted`,
      problems: validated.problems,
    });
  }
  const star = validated.rules.star;
  if (star !== null && boundDevice(validated.rules, star.hub) === null) {
    throw new RequestError({
      code: "bad_request",
      message: `/star/hub: the hub ${star.hub} must be bound to a device in devices (5.0)`,
    });
  }
}

/** `line share`, its waits replaceable by tests. */
export function lineShareCommand(deps: WaitDeps = {}): Command {
  return {
    name: "line share",
    summary: "put a line of this device's own on the cloud, this device taking part in it",
    usage: "batolin line share <line> [--timeout <seconds>] [--passphrase-file <path>]",
    options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
    async run(ctx, { values, positionals }) {
      if (positionals.length !== 1) throw new UsageError("takes one line");
      const line = positionals[0] as string;
      timeoutOf(values);
      const client = await ctx.connect();
      if ((await cloudLines(ctx, client)).lines.includes(line)) {
        throw new RequestError({
          code: "bad_request",
          message: `line ${line} is on the cloud already: its rules change with rules push`,
        });
      }
      // The rules file as it is (4.2: opened as the owner's file only); rules.read is the web
      // page's (0.1.1). Not a line of this device's own without one.
      const path = join(prepareHome(resolveHome(ctx.env)).path, LINES_DIR, line, "rules.json");
      const text = isName(line) ? readOwnFile(path) : null;
      if (text === null) {
        throw new RequestError({
          code: "bad_request",
          message: `line ${line} has no rules file to share (lines/${line}/rules.json)`,
        });
      }
      try {
        checkShared(line, text);
      } catch (err) {
        if (!ctx.json && err instanceof RequestError && Array.isArray(err.details["problems"])) {
          const problems = err.details["problems"] as Parameters<
            typeof formatProblems
          >[0]["problems"];
          ctx.stderr.write(`${formatProblems({ ok: false, problems })}\n`);
        }
        throw err;
      }
      const id = await proposeAndWait(
        ctx,
        client,
        {
          command: "batolin line share",
          kind: "line.create",
          params: { name: line, rules: text },
          doing: `put ${line} on the cloud`,
          what: `putting ${line} on the cloud`,
          unchanged: `${line} stays this device's own`,
          values,
        },
        deps,
      );
      // Taking part in it now (line.create's joining), once the hub's lines.changed has come;
      // the local process then makes the rules file the draft, based on these rules (5.0).
      const joined = await linesBecome(ctx, client, (l) => l.includes(line), deps);
      ctx.emit({ state: "confirmed", proposal_id: id, joined }, () =>
        joined
          ? `${line} is on the cloud, and this device takes part in it (confirmed); lines/${line}/rules.json is now the draft of its rules`
          : `${line} is on the cloud (confirmed); this device takes part in it once its local process hears of it`,
      );
      return EXIT.ok;
    },
  };
}

export const lineShare: Command = lineShareCommand();
