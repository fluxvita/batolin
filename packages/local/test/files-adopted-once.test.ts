// A changed configuration or rules file is recorded once (4.14 run log `files`, reason
// adopted), with the local process wired as it runs: adopting it plans again at once, and that
// planning reads the file again, which must find it adopted already.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

const SEAT = {
  line: "default",
  name: "dev",
  kind: "claude-code",
  run: "manual",
};

async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [SEAT] }), {
    mode: 0o600,
  });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const op = await sb.raw();
  t.after(() => op.close());
  await op.hello();
  const store = local.store as Store;
  const adopted = (file: string) =>
    store
      .events()
      .filter((e) => e.type === "files" && e.file === file)
      .map((e) => e.reason);
  return { sb, op, adopted };
}

// Fails if one change of config.json, read by a request (local.status reads it), leaves more
// than one adopted entry in the run log.
it("config.json changed once: one files adopted", async (t) => {
  const s = await serve(t);
  await s.op.request("local.status", {});
  const before = s.adopted("config.json").length;
  writeFileSync(
    join(s.sb.home, "config.json"),
    JSON.stringify({ version: 1, seats: [SEAT, { ...SEAT, name: "qa" }] }),
    { mode: 0o600 },
  );
  await s.op.request("local.status", {});
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(s.adopted("config.json").slice(before), ["adopted"]);
});

// Fails if one change of a rules file, read by a request on its line, leaves more than one
// adopted entry in the run log.
it("a rules file changed once: one files adopted", async (t) => {
  const s = await serve(t);
  await s.op.request("line.list", {});
  const before = s.adopted("lines/default/rules.json").length;
  writeFileSync(
    join(s.sb.home, "lines/default/rules.json"),
    JSON.stringify({ version: 1, limits: { seat_hour: 20 } }),
    { mode: 0o600 },
  );
  await s.op.request("line.list", {});
  await s.op.request("status.get", {});
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(s.adopted("lines/default/rules.json").slice(before), ["adopted"]);
});
