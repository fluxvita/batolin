// `batolin line share <line>` (4.13, 5.10 line.create): a line of this device's own put on the
// cloud, its rules file as its first rules, this device taking part in it from its creation.

import { join } from "node:path";
import { DEFAULT_LINE, isName } from "@fluxvita/batolin-protocol/names.ts";
import { boundDevice, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { type Client, RequestError } from "../../client.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { UnsafeFileError } from "../../files.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { LINES_DIR } from "../../local/line-files.ts";
import { quoted } from "../../names.ts";
import { RULES_TEXT_MAX_BYTES, RulesTooLarge, readRulesFile } from "../../rules-text.ts";
import { cloudLines, proposeAndWait, pulledHere, timeoutOf } from "../cloud-lines.ts";
import { cameAlong, cameAlongText, comingAlong, willComeAlong } from "../coming-along.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import type { WaitDeps } from "../proposal-wait.ts";
import { operator } from "./account.ts";
import type { LineWords } from "./line-describe.ts";
import { formatProblems } from "./rules.ts";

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
      message: `the rules file of ${line} is not valid: nothing submitted`,
      problems: validated.problems,
    });
  }
  const star = validated.rules.star;
  if (star !== null && boundDevice(validated.rules, star.hub) === null) {
    throw new RequestError({
      code: "bad_request",
      message: `/star/hub: the hub ${star.hub} must be bound to a device in devices`,
    });
  }
}

/**
 * The line's name and description, which go with it (0058): said in full before it is confirmed, as
 * everyone on the line will read them. Null when it has none (or the batolin that runs, an older
 * one, knows of none).
 */
async function wordsAlong(
  ctx: CommandContext,
  client: Client,
  line: string,
): Promise<{ at: string; said: string[] } | null> {
  let w: LineWords;
  try {
    w = (await client.request("line.describe", { line }, { signal: ctx.signal })) as LineWords;
  } catch (err) {
    if (err instanceof RequestError && err.code === "unknown_op") return null;
    throw err;
  }
  if (w.at === null || (w.title === null && w.about === null)) return null;
  return {
    at: w.at,
    said: [
      `When you share ${line}, its name and description go along. Everyone who takes part in the line sees them:`,
      ...(w.title === null ? [] : [`  name: ${quoted(w.title)}`]),
      ...(w.about === null ? [] : [`  about: ${quoted(w.about)}`]),
      `To change them, do not confirm this: run batolin line describe ${line}, then share it again.`,
    ],
  };
}

/** `line share`, its waits replaceable by tests. */
export function lineShareCommand(deps: WaitDeps = {}): Command {
  return {
    name: "line share",
    summary:
      "put a line of this device's own on the cloud or LAN hub it joined, this device taking part in it",
    usage: "batolin line share <line> [--timeout <seconds>] [--passphrase-file <path>]",
    options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
    async run(ctx, { values, positionals }) {
      if (positionals.length !== 1) throw new UsageError("takes one line");
      const line = positionals[0] as string;
      if (!isName(line)) throw new UsageError(`${JSON.stringify(line)} is not a line name`);
      timeoutOf(values);
      // Operators only: refused in a session from its environment first (4.13).
      const client = await operator(ctx, "batolin line share");
      const { device, lines } = await cloudLines(ctx, client);
      if (lines.includes(line)) {
        throw new RequestError({
          code: "bad_request",
          message: `line ${line} is on ${upstreamForEnv(ctx.env)} already: its rules change with rules push`,
        });
      }
      // The rules file as it is (4.2: opened as the owner's file only); rules.read is the web
      // page's (0.1.1). Not a line of this device's own without one.
      const path = join(prepareHome(resolveHome(ctx.env)).path, LINES_DIR, line, "rules.json");
      let text: string | null;
      try {
        // Its size looked at before it is read (5.10: at most 256 KiB).
        text = readRulesFile(path);
      } catch (err) {
        if (err instanceof RulesTooLarge) {
          throw new RequestError({
            code: "bad_request",
            message: `the rules file of ${line} is longer than ${RULES_TEXT_MAX_BYTES / 1024} KiB`,
          });
        }
        // A symbolic link, another's file, not a regular file (4.2): refused, nothing submitted.
        if (err instanceof UnsafeFileError) {
          throw new RequestError({ code: "bad_request", message: err.message });
        }
        throw err;
      }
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
      const at = upstreamForEnv(ctx.env);
      const along = await comingAlong(ctx, line);
      const rules = validateRules(text, line, `lines/${line}/rules.json`).rules;
      for (const l of willComeAlong(along, line, at, rules, device)) ctx.stderr.write(`${l}\n`);
      const words = await wordsAlong(ctx, client, line);
      for (const l of words?.said ?? []) ctx.stderr.write(`${l}\n`);
      const id = await proposeAndWait(
        ctx,
        client,
        {
          command: "batolin line share",
          kind: "line.create",
          params: { name: line, rules: text },
          ...(words === null ? {} : { described: words.at }),
          doing: `put ${line} on ${upstreamForEnv(ctx.env)}`,
          what: `putting ${line} on ${upstreamForEnv(ctx.env)}`,
          unchanged: `${line} stays this device's own`,
          values,
        },
        deps,
      );
      // Taking part in it now (line.create's joining), once the hub's lines.changed has come and
      // its rules are pulled: the local process has then made the rules file the draft, based on
      // these rules (5.0), so a change can be pushed at once.
      const joined = await pulledHere(ctx, client, line, deps);
      const came = joined ? await cameAlong(ctx, along, line, deps) : null;
      ctx.emit({ state: "confirmed", proposal_id: id, joined, ...came }, () =>
        came !== null
          ? [
              `${line} is on ${at}, and this device takes part in it (confirmed); lines/${line}/rules.json is now the draft of its rules`,
              ...cameAlongText(came, at),
            ].join("\n")
          : `${line} is on ${at} (confirmed); this device takes part in it once its local process hears of it`,
      );
      return EXIT.ok;
    },
  };
}

export const lineShare: Command = lineShareCommand();
