// Loaded by the processes of a device (Device.also): the hub's first answer to a reset code is lost
// on the way (5.11 "忘了口令"). The hub has registered the key; the command is told that the
// connection went after it was sent. Once: the next answer arrives.

import { existsSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";

const HERE = "      await give(key.jwk);\n    } catch (err) {\n      if (made";
const LOST = `      await give(key.jwk);\n      if (globalThis.loseTheAnswer()) throw new RequestError({ code: "offline", message: "the connection went", sent: true });\n    } catch (err) {\n      if (made`;

(globalThis as Record<string, unknown>)["loseTheAnswer"] = () => {
  const lost = join(process.env["BATOLIN_HOME"] as string, "answer-lost");
  if (existsSync(lost)) return false;
  writeFileSync(lost, "");
  return true;
};

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/cli/confirm-key-by-code.ts")) return r;
    const text = String(r.source);
    const source = text.replace(HERE, LOST);
    if (source === text) throw new Error(`loses-reset-answer: its place is not in ${url}`);
    return { ...r, source };
  },
});
