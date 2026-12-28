// Loaded by the processes of a device on the network of one-lan.ts that restores a hub from its
// backup (Device.also): `batolin hub restore` is killed as by a power cut at BL_E2E_DIES_AT: the
// hub `made`, and not in its place yet; the one there `aside`; the new one `installed`; this
// computer `registered` with it, and nothing started.

import { registerHooks } from "node:module";
import "./one-lan.ts";

const POINTS: Readonly<Record<string, string>> = {
  made: "  const aside = here === null ? null : await putAside(",
  aside: "  installRestored(home);",
  installed: "  writeCloudFile(place, {",
  registered: "  const started = await spawnHub(home, ctx.env);",
};
const before = POINTS[process.env["BL_E2E_DIES_AT"] ?? ""];
if (before === undefined) throw new Error("dies-restoring: not set up");

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/cli/commands/hub-restore.ts")) return r;
    const text = String(r.source);
    if (text.split(before).length !== 2) throw new Error(`dies-restoring: not once: ${before}`);
    return {
      ...r,
      source: text.replace(before, () => `process.kill(process.pid, "SIGKILL");\n${before}`),
    };
  },
});
