// `batolin rules check`, `rules explain <seat>`, `rules forget <line>` (4.13; 4.14 rules.*).

import type { Problem } from "@fluxvita/batolin-protocol/rules.ts";
import { type Command, EXIT, UsageError } from "../command.ts";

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
    return `${p.file}${at}: ${p.severity}: ${path}${p.message}`;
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
    ctx.emit(r, () => r.text);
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
    ctx.emit(r, () => `forgot that rules/${line}.json was adopted`);
    return EXIT.ok;
  },
};
