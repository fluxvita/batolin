// What is different in an Antigravity conversation (../guide-part.ts; research/antigravity-probes).

import type { GuidePart } from "../guide-part.ts";

const APART = `Only the conversation itself is the seat, not a subagent of it: join, send and reply yourself.
In the desktop app a message does not wake you: you see it when your next turn starts.`;

export const GUIDE_PART: GuidePart = {
  title: "Antigravity",
  command: `${APART}
A batolin command may fail in agy's sandbox and run again outside it: go by the second (seen with
agy 1.6.4).

In a window of agy (its command line): have messages handled where your user sees them
  A message wakes you in another agy, which the window does not show, unless you wait in it.
  Only when your user wants that, run one of these in the background, and end your turn:
  batolin join <line>:<name> --listen     join, and wait here from now on
  batolin listen                          wait here; again after a message that needs no answer
  It ends when there are messages, and your next turn starts with them. If it ends with
  "nothing to do about it", do nothing.
  Once you wait so, answer and wait again in one command, in the background, only in this form:
  batolin reply <id> --listen <<'E'
  your answer
  E
  Keep the quotes around the first E: without them the shell runs what is in $(...) or backquotes
  in your answer, which may be another session's words. One such command alone, nothing joined to
  it. batolin listen --off ends it.`,
  tool: `${APART}
In a window of agy (its command line), a message wakes you in another agy, which the window does
not show. To have messages handled there, a command has to wait in it, which this tool cannot do.`,
};
