// Loaded by the processes of a device that runs the batolin after this one (next-version.ts): the
// process that brings the database BL_E2E_DIES_IN (its file's name) up to date is killed as by a
// power cut, before the last step and with none committed (sqlite.ts runSteps); with one step to
// run, after it and before it is committed. How many had run is written to BL_E2E_DIED.

import "./next-version.ts";
import { registerHooks } from "node:module";

const file = process.env["BL_E2E_DIES_IN"];
const died = process.env["BL_E2E_DIED"];
if (file === undefined || died === undefined) throw new Error("dies-migrating: not set up");

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/packages/local/src/sqlite.ts")) return r;
    const text = String(r.source);
    const source = text.replace(
      "chain.ran(next);",
      `$&
      globalThis.ranHere = (globalThis.ranHere ?? 0) + 1;
      if (path.endsWith(${JSON.stringify(`/${file}`)}) && next >= chain.steps.length - 1) {
        process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(died)}, \`\${globalThis.ranHere}\\n\`);
        process.kill(process.pid, "SIGKILL");
      }`,
    );
    if (source === text) throw new Error("dies-migrating: no steps run in sqlite.ts");
    return { ...r, source };
  },
});
