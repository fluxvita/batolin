// `batolin rules check`, `rules explain <seat>`, `rules forget <line>`, and on a line on the
// cloud `rules pull <line>` and `rules push <line>` (4.13; 4.14 rules.*).

import type { Problem } from "@fluxvita/batolin-protocol/rules.ts";
import { RequestError } from "../../client.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { seen } from "../../seen.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askInTerminal, confirmHere, inTerminal, tellPending } from "../confirming.ts";
import {
  confirmWhere,
  LeftPending,
  type Submitted,
  showable,
  type WaitDeps,
  waitForProposal,
} from "../proposal-wait.ts";
import { onLine } from "../text.ts";

export interface CheckResult {
  ok: boolean;
  problems: (Problem & { line?: number; column?: number })[];
}

/** Exit 5 when a check found error-level problems; warnings alone are 0 (4.13). */
export function checkExit(r: CheckResult): number {
  return r.problems.some((p) => p.severity === "error") ? EXIT.problems : EXIT.ok;
}

/** One problem per line: `file[:line:column]: severity: [path: ]message`. */
export function formatProblems(r: CheckResult): string {
  if (r.problems.length === 0) return "ok: no problems in the rules files or config.json";
  const lines = r.problems.map((p) => {
    const at = p.line !== undefined ? `:${p.line}:${p.column ?? 1}` : "";
    const path = p.path === "" ? "" : `${p.path}: `;
    return seen(`${p.file}${at}: ${p.severity}: ${path}${p.message}`);
  });
  const errors = r.problems.filter((p) => p.severity === "error").length;
  const warnings = r.problems.length - errors;
  lines.push(
    `${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`,
  );
  return lines.join("\n");
}

function one(positionals: string[], what: string): string {
  if (positionals.length !== 1) throw new UsageError(`takes one ${what}`);
  return positionals[0] as string;
}

export const rulesCheck: Command = {
  name: "rules check",
  summary: "check the rules files and config.json",
  usage: "batolin rules check",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const client = await ctx.connect();
    const r = (await client.request("rules.check")) as CheckResult;
    ctx.emit(r, () => formatProblems(r));
    return checkExit(r);
  },
};

export const rulesExplain: Command = {
  name: "rules explain",
  summary: "explain what the rules let a seat do",
  usage: "batolin rules explain <seat> [--line <line>]",
  async run(ctx, { positionals }) {
    const seat = one(positionals, "seat");
    const client = await ctx.connect();
    const r = (await client.request("rules.explain", { seat })) as { text: string };
    ctx.emit(r, () => onLine(client, r.text));
    return EXIT.ok;
  },
};

export const rulesForget: Command = {
  name: "rules forget",
  summary: "forget that a line's rules file was adopted (it then counts as never adopted)",
  usage: "batolin rules forget <line>",
  async run(ctx, { positionals }) {
    const line = one(positionals, "line");
    const client = await ctx.connect();
    const r = await client.request("rules.forget", { line });
    ctx.emit(r, () => `forgot that lines/${line}/rules.json was adopted`);
    return EXIT.ok;
  },
};

export const rulesPull: Command = {
  name: "rules pull",
  summary: "on a line on the cloud or LAN hub: write its current rules into the draft",
  usage: "batolin rules pull <line>",
  async run(ctx, { positionals }) {
    const line = one(positionals, "line");
    const client = await ctx.connect();
    const r = (await client.request("rules.pull", { line }, { signal: ctx.signal })) as {
      rules_version: string;
      backup: string | null;
    };
    ctx.emit(r, () =>
      [
        `wrote ${upstreamForEnv(ctx.env)}'s rules of ${line} into lines/${line}/rules.json (rules version ${r.rules_version})`,
        ...(r.backup === null
          ? []
          : [`the draft there before is in ${r.backup} (an earlier one there is replaced)`]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

/** `rules push`, its wait replaceable by tests. */
export function rulesPushCommand(deps: WaitDeps = {}): Command {
  return {
    name: "rules push",
    summary:
      "on a line on the cloud or LAN hub: submit the draft as a rule change, and wait for it",
    usage: "batolin rules push <line> [--timeout <seconds>] [--passphrase-file <path>]",
    options: { timeout: { type: "string" }, "passphrase-file": { type: "string" } },
    async run(ctx, { values, positionals }) {
      const line = one(positionals, "line");
      // 0, the default: until it is decided (the proposal expires by itself in 15 minutes).
      const timeoutS = values["timeout"] === undefined ? 0 : Number(values["timeout"]);
      if (!Number.isSafeInteger(timeoutS) || timeoutS < 0) {
        throw new UsageError("--timeout is whole seconds");
      }
      const client = await ctx.connect();
      let submitted: Submitted;
      try {
        submitted = (await client.request(
          "rules.push",
          { line },
          { signal: ctx.signal },
        )) as Submitted;
      } catch (err) {
        showProblems(ctx, err);
        throw err;
      }
      if (!showable(submitted)) {
        throw new RequestError({
          code: "internal",
          message: "the local process's answer to rules.push cannot be shown",
        });
      }
      const file = values["passphrase-file"];
      const passphraseFile = typeof file === "string" ? file : undefined;
      const ask = deps.ask ?? (inTerminal(ctx) ? (q: string) => askInTerminal(ctx, q, "en") : null);
      tellPending(ctx, submitted, { ask, passphraseFile }, () =>
        [
          `To change the rules of ${line}, confirm at:`,
          `  ${confirmWhere(submitted, "en")}`,
          "Waiting for the confirmation… (the rules in effect stay until then)",
        ].join("\n"),
      );
      // On a LAN hub, confirmed right here when this account confirms it (4.13); left pending (by
      // the person, or nothing to confirm it with here): not waited for.
      const done = await confirmHere(ctx, {
        language: "en",
        command: "batolin rules push",
        submitted,
        kind: "line.rules",
        passphraseFile,
        ask,
      });
      if (done === "leave" || done === "left") throw new LeftPending(submitted);
      await waitForProposal(
        ctx,
        client,
        submitted.proposal_id,
        {
          language: "en",
          what: "the rule change",
          unchanged: "the rules in effect stay",
          ms: timeoutS * 1000,
          timeoutMessage:
            "the rule change is not confirmed yet; the rules in effect stay (the proposal can " +
            "still be confirmed: once it is, the draft can be changed again without a pull)",
        },
        deps,
      );
      ctx.emit(
        { state: "confirmed", proposal_id: submitted.proposal_id },
        () => `the rules of ${line} are changed (confirmed); they take effect here once pulled`,
      );
      return EXIT.ok;
    },
  };
}

export const rulesPush: Command = rulesPushCommand();

/** A draft refused for its problems (bad_request with `problems`): shown as rules check does. */
function showProblems(ctx: CommandContext, err: unknown): void {
  if (ctx.json || !(err instanceof RequestError) || !Array.isArray(err.details["problems"])) return;
  const problems = err.details["problems"] as CheckResult["problems"];
  ctx.stderr.write(`${formatProblems({ ok: false, problems })}\n`);
}

/**
 * What a default that only leaving the key out can say means (4.15 "不写时"), for rules show. Said
 * as "not set": a key written empty ("seats": []) means the same as one left out.
 */
const ABSENT_MEANS: Record<string, string> = {
  "/names": "names is not set: any seat name may register or be claimed",
  "/sources": "sources is not set: no source may publish",
  "/star": "star is not set: no hub",
  "/seats":
    "seats is not set: every seat may publish to seat.* and t.> and subscribe to t.> and $sys.seat.*",
  "/subscriptions": "subscriptions is not set: no static subscriptions",
  "/manage": "manage is not set: no seat manages others",
  "/devices": "devices is not set: no name is bound to a device",
  // A collaborator's own grant (4.15 `grants`), in a view.
  "/grants/*/publish": "publish is not set: your seats may publish to seat.* only, no Threads",
  "/grants/*/subscribe":
    "subscribe is not set: your seats may subscribe to t.>, and to the state of the seats you see",
  "/grants/*/caps": "caps is not set: no delivery cap beyond the line's",
  "/grants/*/limits": "limits is not set: the line's limits apply",
  "/grants/*/sources": "sources is not set: you have no source that may publish",
};

/** What a defaulted path means: by itself, or as a grant's key whatever its index. */
function absentMeans(path: string): string {
  return (
    ABSENT_MEANS[path] ??
    ABSENT_MEANS[path.replace(/^\/grants\/\d+\//, "/grants/*/")] ??
    "not written: its default"
  );
}

export const rulesShow: Command = {
  name: "rules show",
  summary: "show the rules a line goes by now, its defaults filled in and explained",
  usage: "batolin rules show [<line>]",
  async run(ctx, { positionals }) {
    if (positionals.length > 1) throw new UsageError("takes at most one line");
    const line = positionals[0];
    const client = await ctx.connect(line === undefined ? {} : { line });
    const r = (await client.request("rules.show", line === undefined ? {} : { line }, {
      signal: ctx.signal,
    })) as {
      line: string;
      source: string;
      rules: Record<string, unknown> | null;
      defaulted: { path: string; written: boolean }[];
    };
    ctx.emit(r, () => {
      if (r.rules === null) {
        return `line ${r.line} has no valid rules: everything on it is refused (see batolin rules check)`;
      }
      const from =
        r.source === "cloud"
          ? `${upstreamForEnv(ctx.env)}'s rules`
          : r.source === "view"
            ? `the view of ${upstreamForEnv(ctx.env)}'s rules you get as a collaborator (the rest is not visible to you)`
            : r.source === "stale"
              ? "the last valid version (the current rules cannot be used; see batolin rules check)"
              : r.source === "default"
                ? `the defaults (there is no lines/${r.line}/rules.json)`
                : `lines/${r.line}/rules.json`;
      const filled = r.defaulted.filter((d) => d.written).map((d) => d.path);
      const absent = r.defaulted.filter((d) => !d.written);
      return [
        `line ${r.line}, from ${from}:`,
        JSON.stringify(r.rules, null, 2),
        ...(filled.length === 0 ? [] : [`initial values filled in: ${filled.join(", ")}`]),
        ...absent.map((d) => `${d.path}: ${absentMeans(d.path)}`),
      ].join("\n");
    });
    return EXIT.ok;
  },
};
