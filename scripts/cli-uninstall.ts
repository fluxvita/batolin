// `pnpm cli:uninstall [--bin-dir <directory>]`: removes the `batolin` and `btl` commands
// cli:install put there, and nothing else (scripts/cli-shim.ts, decision record 0015).

import { parseArgs } from "node:util";
import { defaultBinDir, uninstall } from "./cli-shim.ts";

const { values } = parseArgs({
  options: { "bin-dir": { type: "string" }, help: { type: "boolean", short: "h" } },
  strict: true,
});
if (values.help === true) {
  console.log("usage: pnpm cli:uninstall [--bin-dir <directory>]   (default: ~/.local/bin)");
  process.exit(0);
}
const outcome = uninstall(values["bin-dir"] ?? defaultBinDir());
for (const line of outcome.lines) (outcome.ok ? console.log : console.error)(line);
process.exit(outcome.ok ? 0 : 1);
