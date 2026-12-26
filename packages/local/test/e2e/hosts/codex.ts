// Codex, for hosts.test.ts (host.ts).

import { allLater, type RealHost } from "./host.ts";

export const codex: RealHost = {
  variable: "BL_TEST_CODEX",
  contained: null,
  passed: null,
  answers: allLater,
};
