// The link every built-in adapter runs on (claude-code/wire.ts), on a real local process: what is
// said when an adapter's own code fails at an event.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { AdapterEvent } from "../src/adapters/claude-code/link.ts";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  identity,
  inProcessWithStore,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";

// Fails if a launch at which the adapter throws is lost: the seat stays stopped, and neither the
// run log nor batolin status says a word.
test("an adapter that throws at a launch: the launch has failed, and it is said why", async (t) => {
  const sb = new Sandbox(t);
  const start = { argv: ["x"], cwd: sb.home, prompt: "p" };
  const seats = [{ line: "default", name: "dev", kind: "x", run: "always", start }];
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats }), {
    mode: 0o600,
  });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const client = { kind: "adapter" as const, version: "0" };
  const link = await connectAdapter(
    { client, pid: process.pid, adapter: testDeclaration("x") } as never,
    { home: sb.home },
  );
  t.after(() => link.close());
  // The adapter's log is its standard error, which a person reads in a terminal.
  let log = "";
  const write = t.mock.method(process.stderr, "write", (text: string) => {
    log += text;
    return true;
  });
  const seen: string[] = [];
  // Also when it throws before it has a promise to give.
  await link.attach((event: AdapterEvent) => {
    seen.push(event.event);
    if (event.event === "launch") throw new TypeError("no \u001b[2Jsuch thing");
    return Promise.reject(new Error("another"));
  });
  const store = local.store as Store;
  const said = () => store.events().filter((e) => JSON.stringify(e).includes("such thing"));
  await until(() => said().length > 0);
  write.mock.restore();
  assert.match(log, / launch: no \?\[2Jsuch thing\n/);
  assert.ok(seen.includes("instances") && seen.includes("launch"), seen.join());
  assert.match(JSON.stringify(said()[0]), /an error in batolin's adapter: no .*such thing/);
  assert.equal(JSON.stringify(store.events()).includes("another"), false);
});
