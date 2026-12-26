// Writes into each Chinese text of the catalogues (src/cli/words) which English it is of, once
// somebody has read the Chinese again:  node scripts/words.ts <catalogue>.<key>...  (in
// packages/local); `new` in place of keys: those that have none yet (""). test/words.test.ts says
// which are due. It names the keys on purpose: to do them all unread is what the test is against.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { type English, hashOf } from "../src/cli/words/catalogue.ts";

const dir = new URL("../src/cli/words/", import.meta.url);
const wanted = process.argv.slice(2);
if (wanted.length === 0) throw new Error("name the keys, as <catalogue>.<key>, or new");
for (const file of readdirSync(dir).filter((f) => f !== "catalogue.ts")) {
  const { en } = (await import(new URL(file, dir).href)) as { en: Record<string, English> };
  const path = new URL(file, dir);
  const text = readFileSync(path, "utf8");
  const at = text.indexOf("export const zh");
  let chinese = text.slice(at);
  for (const [key, english] of Object.entries(en)) {
    const name = `${file.replace(/\.ts$/, "")}.${key}`;
    const old = wanted.includes("new") ? '""' : wanted.includes(name) ? '"[0-9a-f]*"' : null;
    if (old === null) continue;
    chinese = chinese.replace(
      new RegExp(`(\\n {2}${key}: \\[\\s*)${old}`),
      (_, before: string) => `${before}"${hashOf(english)}"`,
    );
  }
  writeFileSync(path, text.slice(0, at) + chinese);
}
