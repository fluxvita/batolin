// Loaded by the processes of a device that runs the batolin after this one (Device.also): this
// checkout's, saying NEXT for its version. A release differs from the ones before it by what it
// says, and a checkout may still say the last one's.

import { registerHooks } from "node:module";

/** As upgrade.test.ts has it. */
const NEXT = "99.0.0";

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/packages/local/src/version.ts")) return r;
    const text = String(r.source);
    const source = text.replace(/VERSION = "[^"]*"/, `VERSION = "${NEXT}"`);
    if (source === text) throw new Error("next-version: no VERSION in version.ts");
    return { ...r, source };
  },
});
