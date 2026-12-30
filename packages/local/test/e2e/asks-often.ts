// Loaded by the processes of a device (Device.also) in place of one-lan.ts, which it loads: a session's
// `device join --invite` asks how things stand all the time and not every 2 s, so that it always hears
// that it is let in before the line is here (#1219).

import { registerHooks } from "node:module";

await import("./one-lan.ts");
registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/cli/commands/device-join-invite.ts")) return r;
    const text = String(r.source);
    const source = text.replace(/LOOK_MS = 2000\b/, "LOOK_MS = 20");
    if (source === text) throw new Error("asks-often: no LOOK_MS in device-join-invite.ts");
    return { ...r, source };
  },
});
