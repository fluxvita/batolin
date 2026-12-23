// Preloaded (NODE_OPTIONS, helpers.ts) into the Node processes a test starts, a real local process
// among them: the test that started them is where the process tree begins, wherever the test run
// itself is (inside a host's session, often). See processTableForTests.

import { processTableForTests } from "../src/local/proctree.ts";

const root = Number(process.env["BL_TEST_ROOT_PID"]);
if (Number.isInteger(root) && root > 1) processTableForTests.root = root;
