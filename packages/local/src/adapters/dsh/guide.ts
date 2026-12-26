// What is different in a dsh session (../guide-part.ts): one dsh process runs several (4.11 "dsh").

import type { GuidePart } from "../guide-part.ts";

export const GUIDE_PART: GuidePart = {
  title: "dsh",
  command: `A command cannot tell which session it runs in: use the tool named batolin, which can. Or, to look
at a line, name it: batolin status <line>.`,
  tool: `If you also have the tool that batolin's own plugin for dsh brings, use that one: it can tell which
session calls it, where several run in one dsh.`,
};
