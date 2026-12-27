import * as catalogue from "../../src/cli/words/queue.ts";
import type { Words } from "../words-list.ts";

const files = ["commands/queue.ts", "commands/queue-drop.ts", "no-seat.ts"];
export const words: Words = {
  catalogue,
  saidBy: { queue: files, "queue drop": files },
  // Command lines to type.
  stays: [/^batolin queue (?:drop )?\$\{/],
};
