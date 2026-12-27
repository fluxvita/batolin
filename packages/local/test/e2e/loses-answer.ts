// Loaded by the processes of a device (Device.also): the hub's first answer to a pairing code is lost
// on the way (5.11 "配对码"). The hub has recorded the device; the device is told that nobody
// answered. Once: the next answer arrives.

import { existsSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";

const HERE = '  if (reply.kind !== "ok") throw refused(reply, joinWords(o.language));\n';
const LOST = `  if (globalThis.loseTheAnswer()) throw refused({ kind: "unreachable", reason: "socket hang up" }, joinWords(o.language));\n${HERE}`;

(globalThis as Record<string, unknown>)["loseTheAnswer"] = () => {
  const lost = join(process.env["BATOLIN_HOME"] as string, "answer-lost");
  if (existsSync(lost)) return false;
  writeFileSync(lost, "");
  return true;
};

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/cloud/pair-join.ts")) return r;
    const text = String(r.source);
    const source = text.replace(HERE, LOST);
    if (source === text) throw new Error(`loses-answer: its place is not in ${url}`);
    return { ...r, source };
  },
});
