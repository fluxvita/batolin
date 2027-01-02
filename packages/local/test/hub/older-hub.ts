// A data directory with a hub from before an upgrade changes the form of its storage (0066).

import { chmodSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { initNetwork, LAN_CHAIN } from "../../src/hub/lan/accounts.ts";
import { keepHubBefore } from "../../src/hub/lan/before-upgrade.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { CONTROL_MIGRATIONS, migrateChain, RELAY_MIGRATIONS } from "../../src/hub/storage.ts";
import { openDatabase } from "../../src/sqlite.ts";
import { removeTree } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { NETWORK } from "./lan-rig.ts";

/** The LAN steps of OLDER_DATA (test/e2e/release.ts), whose hub `older` makes. */
export const LAN_THEN = 11;
const listen = { address: null, explicit: false, interface: null, network: null, gateway: null };

/** A data directory with a hub whose storage is `lan` steps along its own chain. */
export function older(t: TestContext, lan = LAN_THEN) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-before-")));
  chmodSync(home, 0o700);
  t.after(() => removeTree(home));
  const dir = join(home, "hub");
  mkdirSync(dir, { mode: 0o700 });
  initHub(dir, { networkId: NETWORK, port: 0, listen });
  const path = join(dir, "control.db");
  const control = openDatabase(path, { migrations: CONTROL_MIGRATIONS });
  migrateChain(control, path, { ...LAN_CHAIN, steps: LAN_CHAIN.steps.slice(0, lan) });
  const device = { id: "A".repeat(43), name: "box", confirmKey: confirmJwk() };
  initNetwork(control, { admin: "joseph", device });
  control.close();
  openDatabase(join(dir, "relay.db"), { migrations: RELAY_MIGRATIONS }).close();
  const copy = join(home, "before-upgrade", "hub");
  return { home, dir, copy, keep: (o = {}) => keepHubBefore(dir, { home, to: "0.7.0", ...o }) };
}
