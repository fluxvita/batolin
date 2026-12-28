// Loaded by the processes of a device (Device.also): a line removed on another computer is cleared
// here ENDS_MS after this one learns of it, not in 7 days (5.0 "line 被删除"), and looked for often.

import { registerHooks } from "node:module";

const ENDS_MS = 6_000;
const SHORT: Readonly<Record<string, [RegExp, string]>> = {
  "/src/local/line-removal.ts": [/ENDING_KEEP_MS = [^;]+;/, `ENDING_KEEP_MS = ${ENDS_MS};`],
  "/src/local/ending-lines.ts": [/ENDING_CHECK_MS = [^;]+;/, "ENDING_CHECK_MS = 500;"],
};

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    const short = Object.entries(SHORT).find(([file]) => url.endsWith(file))?.[1];
    if (short === undefined) return r;
    const text = String(r.source);
    const source = text.replace(...short);
    if (source === text) throw new Error(`ends-soon: ${short[0]} is not in ${url}`);
    return { ...r, source };
  },
});
