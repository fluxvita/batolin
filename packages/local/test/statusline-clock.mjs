// Loaded into a `batolin statusline run` of the tests (node --import): its time limit goes by
// what happened, not by the clock, so a busy machine changes nothing. The start-up takes no
// time; a timer goes off once the file BL_TEST_LIMIT_ONCE names has something in it, or, with
// none named, long after everything is over. Each that goes off is written to BL_TEST_FIRED.

import { appendFileSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";

const { setTimeout: after, setInterval: every, clearInterval: stop } = globalThis;
const once = process.env.BL_TEST_LIMIT_ONCE;
const fired = process.env.BL_TEST_FIRED;

performance.now = () => 0;

globalThis.setTimeout = (fn, ms, ...args) => {
  const fire = () => {
    appendFileSync(fired, `${ms}\n`);
    fn(...args);
  };
  if (once === undefined) return after(fire, 30_000);
  const poll = every(() => {
    if ((statSync(once, { throwIfNoEntry: false })?.size ?? 0) === 0) return;
    stop(poll);
    // What was printed before the file was written is in the pipe: read first.
    setImmediate(() => setImmediate(fire));
  }, 20);
  return poll;
};
