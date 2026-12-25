// Checks the types of the page's scripts (src/ui/page/*.js, tsconfig.page.json), which the package's
// own tsconfig does not: they run in a browser, whose names the rest is not to use.
//
// NOT_YET are those still with problems (#813). A problem in any other file fails, and so does a
// file named here that has none left. Once the list is empty, `tsc -p tsconfig.page.json` does.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const NOT_YET: readonly string[] = [
  ...["app.js", "collab.js", "constellation.js", "drawer-compose.js", "graph.js", "ops-view.js"],
  ...["overlay.js", "overview.js", "seat-drawer.js", "seat-form.js", "threads.js"],
];

// Run by the package's `typecheck`: pnpm has tsc on the PATH.
const { error, status, stdout, stderr } = spawnSync(
  "tsc",
  // Nothing written, whatever becomes of the configuration.
  ["-p", "tsconfig.page.json", "--noEmit", "--pretty", "false"],
  { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" },
);
if (error !== undefined) throw error;
// A problem's first line names its file; what is indented under it goes on about it.
const inFile = /^src\/ui\/page\/([^(]+)\(\d+,\d+\): error /;
const found = new Set<string>();
const wrong: string[] = [];
let shown = false;
for (const line of `${stdout}${stderr}`.split("\n").filter((l) => l !== "")) {
  const file = inFile.exec(line)?.[1];
  if (file !== undefined) found.add(file);
  // Whatever names no file of the page (the configuration, say) is not passed over.
  if (!line.startsWith(" ")) shown = file === undefined || !NOT_YET.includes(file);
  if (shown) wrong.push(line);
}
if (status !== 0 && found.size === 0 && wrong.length === 0)
  wrong.push("tsc failed, and said nothing");
for (const file of NOT_YET.filter((f) => !found.has(f)))
  wrong.push(`${file}: no problem left: take it off the list in scripts/check-page.ts`);
if (wrong.length > 0) {
  console.error(wrong.join("\n"));
  process.exitCode = 1;
}
