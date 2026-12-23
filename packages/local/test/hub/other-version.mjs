// Loaded into a hub's process by the tests (NODE_OPTIONS --import): the same hub, saying it is of
// the version BL_TEST_VERSION, or, for "unsaid", saying none on its status (as before 0.2.1), or,
// for "silent", not answering for its status at all.
import { registerHooks } from "node:module";

const version = process.env.BL_TEST_VERSION ?? "unsaid";
const swap = (text, from, to) => {
  if (!from.test(text)) throw new Error(`other-version: ${from} is not there`);
  return text.replace(from, to);
};
registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    const own = url.endsWith("/src/version.ts") && version !== "unsaid" && version !== "silent";
    const said = url.endsWith("/src/hub/lan/start.ts") && !own && version.startsWith("un");
    const silent = url.endsWith("/src/hub/lan/start.ts") && version === "silent";
    if (!own && !said && !silent) return r;
    const text = String(r.source);
    const source = own
      ? swap(text, /VERSION = "[^"]*"/, `VERSION = "${version}"`)
      : silent
        ? swap(text, /sendJson\(res, 200, \{\n( {8}pid: process\.pid,)/, "sendJson(res, 503, {\n$1")
        : swap(text, /\n {8}version: VERSION,\n( {8}\/\/ The epoch this process)/, "\n$1");
    return { ...r, source };
  },
});
