// `pnpm cli:install [--bin-dir <directory>]`: puts a `batolin` command on PATH that runs this
// checkout's command line with this Node.js, and `btl`, its short name, beside it
// (scripts/cli-shim.ts, decision record 0015).

import { parseArgs } from "node:util";
import { CLI_MAIN, defaultBinDir, install, REPO } from "./cli-shim.ts";

const { values } = parseArgs({
  options: { "bin-dir": { type: "string" }, help: { type: "boolean", short: "h" } },
  strict: true,
});
if (values.help === true) {
  console.log("usage: pnpm cli:install [--bin-dir <directory>]   (default: ~/.local/bin)");
  process.exit(0);
}
const outcome = install({
  binDir: values["bin-dir"] ?? defaultBinDir(),
  node: process.execPath,
  nodeVersion: process.versions.node,
  main: CLI_MAIN,
  repo: REPO,
  path: process.env["PATH"] ?? "",
});
for (const line of outcome.lines) (outcome.ok ? console.log : console.error)(line);
process.exit(outcome.ok ? 0 : 1);
