// Loaded by the processes of a device that is removing a line (Device.also): its local process is
// killed as by a power cut when the removal has come to the step BL_E2E_DIES_AT and that is
// recorded (4.13 "清掉什么"), before anything of the next one.

import { registerHooks } from "node:module";

const at = process.env["BL_E2E_DIES_AT"];
if (!/^(begun|let_go|cleared|undeclared|moved)$/.test(at ?? "")) {
  throw new Error("dies-removing: not set up");
}

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/local/line-removal.ts")) return r;
    const text = String(r.source);
    const source = text.replace(
      "switch (r.step) {",
      `if (r.step === ${JSON.stringify(at)}) process.kill(process.pid, "SIGKILL");\n$&`,
    );
    if (source === text) throw new Error("dies-removing: no steps in line-removal.ts");
    return { ...r, source };
  },
});
