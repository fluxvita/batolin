// Preloaded (NODE_OPTIONS, helpers.ts) into the Node processes a test starts, a real local process
// among them: the test that started them is where the process tree begins, wherever the test run
// itself is (inside a host's session, often). See processTableForTests.

import { fileURLToPath } from "node:url";
import { processTableForTests } from "../src/local/proctree.ts";

const root = Number(process.env["BL_TEST_ROOT_PID"]);
if (Number.isInteger(root) && root > 1) processTableForTests.root = root;

// A local process, run from source: the steps of its start are written down (start-trace.ts).
const home = process.env["BATOLIN_HOME"];
if (
  home !== undefined &&
  process.argv[1] === fileURLToPath(new URL("../src/local/main.ts", import.meta.url))
) {
  (await import("./start-trace.ts")).trace(home);
}
