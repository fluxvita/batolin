// Loaded into a hub's process by the tests (NODE_OPTIONS --import): the same hub, saying it is of
// the version BL_TEST_VERSION, or, for "unsaid", saying none on its status (as before 0.2.1), or,
// for "silent", not answering for its status at all. BL_TEST_STOP: "never", told to stop it goes on,
// as one before 0.7.2 that waits for a device (#1249); "stuck", what it closes is never closed;
// "fades", asked for its status while its directory holds a file "fade", it says it that once, and no
// more where it listens: it cannot be told by its answer then.
import { registerHooks } from "node:module";

const version = process.env.BL_TEST_VERSION ?? "unsaid";
const swap = (text, from, to) => {
  if (!from.test(text)) throw new Error(`other-version: ${from} is not there`);
  return text.replace(from, to);
};
const stop = process.env.BL_TEST_STOP;
registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (stop !== undefined && stop !== "fades" && url.endsWith("/src/hub/main.ts")) {
      const source =
        stop === "never"
          ? swap(String(r.source), /const stop = \(\) => \{/, "const stop = () => {\n  return;")
          : swap(String(r.source), /void hub\.close\(\)\.then/, "void new Promise(() => {}).then");
      return { ...r, source };
    }
    if (stop === "fades" && url.endsWith("/src/hub/lan/start.ts")) {
      const last = `if (process.getBuiltinModule("node:fs").existsSync(checked.path + "/fade"))
        removeOwnAddr(checked.path, key);
      `;
      const from = /(sendJson\(res, 200, \{\n {8}pid: process\.pid,)/;
      return { ...r, source: swap(String(r.source), from, `${last}$1`) };
    }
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
