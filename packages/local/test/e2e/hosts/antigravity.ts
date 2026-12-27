// Antigravity, for hosts.test.ts (host.ts).

import { allLater, type RealHost } from "./host.ts";

export const antigravity: RealHost = {
  variable: "BL_TEST_ANTIGRAVITY",
  contained: null,
  passed: null,
  answers: allLater,
};
