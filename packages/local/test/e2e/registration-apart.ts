// Loaded by the processes of a device (Device.also) whose registration is not in the data directory
// but in clouds/2/ of it, as a second one's will be (decision 0043, 4.15): what still looks for its
// files in the data directory finds none, and what makes one there is caught by the test.

import { registerHooks } from "node:module";

const PLACES: [string, string][] = [
  [
    "const first = { dir: home, cloud: readCloudFile(home) };",
    "const first = { dir: apart(home), cloud: readCloudFile(apart(home)) };",
  ],
  ["  return home;\n", "  return apart(home);\n"],
];
const APART = `
import { mkdirSync as mkdirApart } from "node:fs";
const apart = (home) => {
  const dir = home + "/clouds/2";
  mkdirApart(dir, { recursive: true, mode: 0o700 });
  return dir;
};
`;

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/cloud/registrations.ts")) return r;
    let source = String(r.source);
    for (const [from, to] of PLACES) {
      if (source.split(from).length !== 2) throw new Error(`registration-apart: no ${from}`);
      source = source.replace(from, to);
    }
    return { ...r, source: source + APART };
  },
});
