// What is different in a Codex session (../guide-part.ts): batolin's own doing, from its adapter and
// the seat's endpoint (decision 0044). Nothing here was seen on a real Codex yet.

import type { GuidePart } from "../guide-part.ts";

const ONLY_ITS_OWN = `Only the sessions batolin starts are seats here: one your user opened in Codex is none.`;

export const GUIDE_PART: GuidePart = {
  title: "Codex",
  command: `${ONLY_ITS_OWN}
Unless your seat runs with full access, batolin is all your commands reach on the network, and not
all of batolin: you see the seats, send, reply, wait and read your messages. You cannot add
--urgent, join or leave a line, or say what your seat is for: tell your user if that is needed.
Messages come with your next turn, never into one that runs.`,
  tool: `${ONLY_ITS_OWN}
Messages come with your next turn, never into one that runs.`,
};
