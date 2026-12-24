// Loaded by the processes of a device (Device.also) on which a dsh session a person closed keeps
// its seat from another that joins it for 3 s, not 3 minutes (4.2 "接手一个关着的会话的席位").

import { registerHooks } from "node:module";

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/local/closed-holders.ts")) return r;
    const text = String(r.source);
    const source = text.replace("CLOSED_TAKEN_MS = 3 * 60_000", "CLOSED_TAKEN_MS = 3_000");
    if (source === text) throw new Error("closed-soon: no CLOSED_TAKEN_MS in closed-holders.ts");
    return { ...r, source };
  },
});
