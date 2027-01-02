// Writes into each Chinese text of the catalogues (src/cli/words) which English it is of, once
// somebody has read the Chinese again:  node scripts/words.ts <catalogue>.<key>...  (in
// packages/local); `new` in place of keys: those that have none yet (""). test/words.test.ts says
// which are due. It names the keys on purpose: to do them all unread is what the test is against.
// `guide-host.<host>` is a host's page of batolin guide, beside its adapter.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { GUIDE_PARTS } from "../src/cli/guide-parts.ts";
import { type English, hashOf } from "../src/cli/words/catalogue.ts";

const dir = new URL("../src/cli/words/", import.meta.url);
const uiDir = new URL("../src/ui/page/", import.meta.url);
const wanted = process.argv.slice(2);
if (wanted.length === 0) throw new Error("name the keys, as <catalogue>.<key>, or new");

async function stampDir(base: URL, files: string[], ext: string) {
  for (const file of files) {
    const { en } = (await import(new URL(file, base).href)) as { en: Record<string, English> };
    const path = new URL(file, base);
    const text = readFileSync(path, "utf8");
    const at = text.indexOf("export const zh");
    if (at === -1) continue;
    let chinese = text.slice(at);
    const stem = file.slice(0, -ext.length);
    for (const [key, english] of Object.entries(en)) {
      const name = `${stem}.${key}`;
      const old = wanted.includes("new") ? '""' : wanted.includes(name) ? '"[0-9a-f]*"' : null;
      if (old === null) continue;
      const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      chinese = chinese.replace(
        new RegExp(`(\\n {2}(?:"${escapedKey}"|${escapedKey}): \\[\\s*)${old}`),
        (_, before: string) => `${before}"${hashOf(english)}"`,
      );
    }
    writeFileSync(path, text.slice(0, at) + chinese);
  }
}

await stampDir(
  dir,
  readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "catalogue.ts"),
  ".ts",
);
await stampDir(
  uiDir,
  readdirSync(uiDir).filter((f) => /^words-[a-z0-9-]+\.js$/.test(f)),
  ".js",
);
for (const [host, { person }] of Object.entries(GUIDE_PARTS)) {
  const due = wanted.includes("new") ? person.zh[0] === "" : wanted.includes(`guide-host.${host}`);
  if (!due) continue;
  const path = new URL(`../src/adapters/${host}/guide.ts`, import.meta.url);
  const text = readFileSync(path, "utf8");
  writeFileSync(
    path,
    text.replace(/(\n {4}zh: \[\s*)"[0-9a-f]*"/, (_, b: string) => `${b}"${hashOf(person.en)}"`),
  );
}
