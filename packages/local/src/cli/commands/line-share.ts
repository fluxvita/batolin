// `batolin line share <line>` (4.13, 5.10 line.create): a line of this device's own put on the
// cloud, its rules file as its first rules, this device taking part in it from its creation.

import { join } from "node:path";
import { DEFAULT_LINE, isName } from "@fluxvita/batolin-protocol/names.ts";
import { boundDevice, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { type Client, RequestError } from "../../client.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { ownHub, shownAddress } from "../../cloud/own-hub.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { UnsafeFileError } from "../../files.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { isAsLinesStart } from "../../hub/proposals/as-lines-start.ts";
import { LINES_DIR } from "../../local/line-files.ts";
import { quoted } from "../../names.ts";
import { RULES_TEXT_MAX_BYTES, RulesTooLarge, readRulesFile } from "../../rules-text.ts";
import { yesNoIn } from "../asking.ts";
import { cloudLines, proposeAndWait, pulledHere, timeoutOf } from "../cloud-lines.ts";
import { cameAlong, cameAlongText, comingAlong, willComeAlong } from "../coming-along.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { inTerminal } from "../confirming.ts";
import type { WaitDeps } from "../proposal-wait.ts";
import { shownUpstream } from "../proposal-wait.ts";
import type { Language } from "../words/catalogue.ts";
import { linesWords } from "../words/lines.ts";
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
export function checkShared(line: string, text: string, language: Language): void {
  const say = linesWords(language);
  if (!isName(line)) throw new UsageError(say("bad_line", { given: JSON.stringify(line) }));
  if (line === DEFAULT_LINE) {
    throw new RequestError({
      code: "bad_request",
      message: say("default_stays"),
    });
  }
  if (Buffer.byteLength(text) > RULES_TEXT_MAX_BYTES) {
    throw new RequestError({
      code: "bad_request",
      message: say("long_rules", { line, kib: String(RULES_TEXT_MAX_BYTES / 1024) }),
    });
  }
  const validated = validateRules(text, line, `lines/${line}/rules.json`);
  const errors = validated.problems.filter((p) => p.severity === "error");
  if (validated.rules === null || errors.length > 0) {
    throw new RequestError({
      code: "bad_request",
      message: say("bad_rules", { line }),
      problems: validated.problems,
    });
  }
  const star = validated.rules.star;
  if (star !== null && boundDevice(validated.rules, star.hub) === null) {
    throw new RequestError({
      code: "bad_request",
      message: say("star_unbound", { seat: star.hub }),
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
  language: Language,
): Promise<{ at: string; said: string[] } | null> {
  const say = linesWords(language);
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
      say("goes_along", { line }),
      ...(w.title === null ? [] : [say("its_name", { title: quoted(w.title) })]),
      ...(w.about === null ? [] : [say("its_about", { about: quoted(w.about) })]),
      say("change_first", { line }),
    ],
  };
}

/** Where the hub is, as it is given to join it; null: it runs on this computer. */
function hubAt(env: CommandContext["env"]): string | null {
  const home = resolveHome(env);
  const { cloud } = theRegistration(home);
  if (cloud.kind !== "present") return null;
  return ownHub(home, cloud.file) === null ? shownAddress(cloud.file.origin) : null;
}

/** `line share`, its waits replaceable by tests. */
export function lineShareCommand(deps: WaitDeps = {}): Command {
  return {
    name: "line share",
    summary:
      "put a line of this device's own on the cloud or LAN hub it joined, this device taking part in it",
    usage: "batolin line share <line> [--timeout <seconds>] [--passphrase-file <path>]",
    options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
    chinese: true,
    async run(ctx, { values, positionals }) {
      // What is asked and refused goes to the terminal by standard error, the result by the other.
      const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
      const [say, result] = [linesWords(language), linesWords(out)];
      if (positionals.length !== 1) throw new UsageError(say("one_line"));
      const line = positionals[0] as string;
      if (!isName(line)) throw new UsageError(say("bad_line", { given: JSON.stringify(line) }));
      timeoutOf(values, language);
      const upstream = upstreamForEnv(ctx.env);
      const at = shownUpstream(upstream, language);
      // Operators only: refused in a session from its environment first (4.13).
      const client = await operator(ctx, "batolin line share");
      const { device, lines } = await cloudLines(ctx, client, language);
      if (lines.includes(line)) {
        throw new RequestError({
          code: "bad_request",
          message: say("shared_already", { line, at }),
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
            message: say("long_rules", { line, kib: String(RULES_TEXT_MAX_BYTES / 1024) }),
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
          message: say("no_rules", { line }),
        });
      }
      try {
        checkShared(line, text, language);
      } catch (err) {
        if (!ctx.json && err instanceof RequestError && Array.isArray(err.details["problems"])) {
          const problems = err.details["problems"] as Parameters<
            typeof formatProblems
          >[0]["problems"];
          ctx.stderr.write(`${formatProblems({ ok: false, problems })}\n`);
        }
        throw err;
      }
      const along = await comingAlong(ctx, line);
      const rules = validateRules(text, line, `lines/${line}/rules.json`).rules;
      for (const l of willComeAlong(along, line, at, language, rules, device))
        ctx.stderr.write(`${l}\n`);
      const words = await wordsAlong(ctx, client, line, language);
      for (const l of words?.said ?? []) ctx.stderr.write(`${l}\n`);
      // On one's own hub, with the rules a line starts with, that question is all there is (0064).
      // Whether it is one's own is the hub's to say: on another's the passphrase is asked for too.
      const withoutKey =
        upstream === "the hub" &&
        isAsLinesStart(text) &&
        values["passphrase-file"] === undefined &&
        (deps.putIt !== undefined || inTerminal(ctx));
      if (withoutKey) {
        const ask = deps.putIt ?? ((q: string) => yesNoIn(language)(ctx, q, true));
        const where = hubAt(ctx.env);
        const question =
          where === null ? say("put_here", { line }) : say("put_there", { line, address: where });
        if (!(await ask(question))) {
          ctx.stderr.write(`${say("not_put")}\n`);
          return EXIT.ok;
        }
      }
      const notDone = (reason: string | null) =>
        reason === "line_taken"
          ? say("put_taken", { line })
          : reason === "bad_request"
            ? say("put_rules")
            : say("put_failed");
      const id = await proposeAndWait(
        ctx,
        client,
        {
          command: "batolin line share",
          kind: "line.create",
          params: { name: line, rules: text },
          withoutKey,
          needsKey: say("needs_key"),
          notDone,
          ...(words === null ? {} : { described: words.at }),
          toConfirm: result("share_at", { line, at: shownUpstream(upstream, out) }),
          language,
          what: say("sharing", { line, at }),
          unchanged: say("stays_own", { line }),
          values,
        },
        deps,
      ).catch((err: unknown) => {
        // Refused as it was submitted: the name is looked at first.
        const taken = err instanceof RequestError && err.code === "line_taken";
        if (!withoutKey || !taken) throw err;
        throw new RequestError({ code: "line_taken", message: notDone("line_taken") });
      });
      // Taking part in it now (line.create's joining), once the hub's lines.changed has come and
      // its rules are pulled: the local process has then made the rules file the draft, based on
      // these rules (5.0), so a change can be pushed at once.
      const joined = await pulledHere(ctx, client, line, language, deps);
      const came = joined ? await cameAlong(ctx, along, line, deps) : null;
      ctx.emit({ state: "confirmed", proposal_id: id, joined, ...came }, () =>
        came !== null
          ? [
              result("shared", { line, at: shownUpstream(upstream, out) }),
              ...cameAlongText(came, shownUpstream(upstream, out), out),
            ].join("\n")
          : result("shared_soon", { line, at: shownUpstream(upstream, out) }),
      );
      if (withoutKey && !ctx.json) ctx.stderr.write(`${say("ask_somebody", { line })}\n`);
      return EXIT.ok;
    },
  };
}

export const lineShare: Command = lineShareCommand();
