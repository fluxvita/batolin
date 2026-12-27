// Antigravity, for hosts.test.ts (host.ts). There is no model to play: it takes one of Google's alone,
// with a login the system's keychain keeps. So nothing of it is run here.

import type { Answer, RealHost } from "./host.ts";

const byHand: Answer = {
  unseen: "it takes no other model, and its login is the person's: for a person to see",
  by: "4.11",
};

export const antigravity: RealHost = {
  variable: "BL_TEST_ANTIGRAVITY",
  contained: null,
  passed: null,
  answers: {
    ...{ recognized: byHand, unchanged: byHand, "not signed in": byHand },
    ...{ "whole way": byHand, "errors said": byHand },
  },
};
