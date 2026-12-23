// Loaded into a hub's process by the tests (NODE_OPTIONS --import): the same hub, saying it is of
// the version BL_TEST_VERSION, or, for "unsaid", saying none on its status (as before 0.2.1).
import { registerHooks } from "node:module";

const version = process.env.BL_TEST_VERSION ?? "unsaid";
const swap = (text, from, to) => {
  if (!from.test(text)) throw new Error(`other-version: ${from} is not there`);
  return text.replace(from, to);
};
registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    const own = url.endsWith("/src/version.ts") && version !== "unsaid";
    const said = url.endsWith("/src/hub/lan/start.ts") && version === "unsaid";
    if (!own && !said) return r;
    const text = String(r.source);
    const source = own
      ? swap(text, /VERSION = "[^"]*"/, `VERSION = "${version}"`)
      : swap(text, /\n {8}version: VERSION,\n( {8}\/\/ The epoch this process)/, "\n$1");
    return { ...r, source };
  },
});
