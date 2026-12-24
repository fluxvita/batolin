// Loaded by the processes of a device (Device.also) on which a session that joined, and that its
// adapter's list leaves out, counts as closed at once, not only 75 s after the adapter came (4.2).

import { registerHooks } from "node:module";

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/local/joined-sessions.ts")) return r;
    const text = String(r.source);
    const source = text.replace("SETTLE_MS = 75_000", "SETTLE_MS = 0");
    if (source === text) throw new Error("settled-soon: no SETTLE_MS in joined-sessions.ts");
    return { ...r, source };
  },
});
