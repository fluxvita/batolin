// `batolin doctor`, the local part (4.13): the data directory and endpoint pass the checks of
// 4.2 (connecting does them), the local process answers, and the rules files and config.json.
// The adapters' part comes once the local process lists its adapters (local.status); `doctor
// --probe` is not here.

import type { LocalStatus } from "../../local/admin.ts";
import { type Command, UsageError } from "../command.ts";
import { type CheckResult, checkExit, formatProblems } from "./rules.ts";

export const doctor: Command = {
  name: "doctor",
  summary: "check the data directory, the local process, the rules files and config.json",
  usage: "batolin doctor",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    // Connecting checks the data directory and the endpoint (4.2): a failure exits 4 with the
    // reason. It starts the local process if needed: whether it can start is part of the check.
    const client = await ctx.connect();
    const local = (await client.request("local.status")) as LocalStatus;
    const rules = (await client.request("rules.check")) as CheckResult;
    ctx.emit({ local, rules }, () =>
      [
        `data directory: ${local.data_dir} (checks passed)`,
        `local process: pid ${local.pid}, version ${local.version}, started ${local.started_at}`,
        `rules and config.json: ${rules.ok ? "ok" : "problems"}`,
        ...formatProblems(rules)
          .split("\n")
          .map((l) => `  ${l}`),
      ].join("\n"),
    );
    return checkExit(rules);
  },
};
