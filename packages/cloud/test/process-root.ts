// Imported by the tests that run batolin's local process in their own: the test is where the
// process tree begins, wherever the test run itself is (inside a host's session, often, which
// would make every caller in it a session). As packages/local's test helpers do.

import { processTableForTests } from "@fluxvita/batolin/src/local/proctree.ts";

processTableForTests.root = process.pid;
