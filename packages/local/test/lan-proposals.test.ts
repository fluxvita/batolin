import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { confirmWhere, showable } from "../src/cli/proposal-wait.ts";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { deviceKey } from "../src/device-key.ts";
import { addLanDevice, initNetwork } from "../src/hub/lan/accounts.ts";
import { initHub } from "../src/hub/lan/hub-data.ts";
import { openLanStores, startLanHub } from "../src/hub/lan/start.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { connect, identity, inProcessWithStore, Sandbox } from "./helpers.ts";
import { confirmJwk } from "./hub/confirm-jwk.ts";
import { FakeDevice } from "./hub/fake-device.ts";

// Proposals a device submits to a LAN hub (5.11): signed for the network (aud lan:<network_id>,
// not an address), and confirmed on a device, not on a page: proposal.submit's confirm_url is
// null and the command line says batolin confirm <id>. Against a LAN hub started in this process
// and this device's local process linked to it.

const NETWORK = "LCwsLCwsLCwsLCwsLCwsLA";

function tempDir(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until(f: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return f();
}

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** This device, the administrator's, linked to a LAN hub; their other device `spare`. */
async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  const key = deviceKey(sb.home);
  const spare = await FakeDevice.create();
  const dir = tempDir(t, "bl-hub-");
  const loopback = {
    address: null,
    explicit: false,
    interface: null,
    network: null,
    gateway: null,
  };
  const hub = initHub(dir, { networkId: NETWORK, port: 0, listen: loopback });
  const stores = openLanStores(dir);
  const { user } = initNetwork(stores.control, {
    admin: "julian",
    device: { id: key.thumbprint, name: "box", confirmKey: confirmJwk() },
  });
  addLanDevice(stores.control, { id: spare.id, user, name: "spare" });
  stores.relay.close();
  stores.control.close();
  const running = await startLanHub(dir, { log: () => {} });
  t.after(() => running.close());
  writeCloudFile(sb.home, {
    origin: `https://127.0.0.1:${running.port}`,
    device_id: key.thumbprint,
    device_name: "box",
    mode: "lan",
    certificate: hub.der.toString("base64url"),
    fingerprint: certificateFingerprint(hub.der),
    network_id: NETWORK,
    epoch: 1,
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    // This process, not a session's: an operator (4.2).
    snapshots: new ProcessSnapshots({
      read: async () => `${process.pid} 1 ${process.geteuid?.() ?? 0} x`,
    }),
    envReader: async () => null,
  }));
  await local.start(identity(sb.home));
  const cloud = local.cloud;
  assert.ok(cloud !== null);
  assert.ok(await until(() => cloud.status().state === "connected", 15_000));
  const client = await connect(sb.home);
  t.after(() => client.close());
  /** The administrator's proposal to revoke `spare`, submitted from this device: its id. */
  const propose = async () =>
    (
      (await client.request("cloud.propose", {
        kind: "device.revoke",
        params: { device: spare.id },
      })) as { proposal_id: string }
    ).proposal_id;
  const state = async (id: string) =>
    ((await client.request("cloud.proposal", { proposal_id: id })) as { state: string }).state;
  const env = { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" };
  /** The proposal as the hub has it: its state, or null. */
  const onHub = (id: string) => {
    const s = openLanStores(dir);
    try {
      const row = s.control.prepare("SELECT state FROM proposals WHERE id = ?").get(id) as
        | { state: string }
        | undefined;
      return row?.state ?? null;
    } finally {
      s.relay.close();
      s.control.close();
    }
  };
  return { sb, client, propose, state, onHub, env, spare, key };
}

describe("proposals submitted to a LAN hub (5.11)", () => {
  // Fails if the local process signs a LAN hub's proposal for an address (the hub refuses its
  // aud), or the hub gives a confirmation page, or the local process takes one.
  it("aud lan:<network_id>; confirm_url null", async (t) => {
    const r = await rig(t);
    const made = (await r.client.request("cloud.propose", {
      kind: "device.revoke",
      params: { device: r.spare.id },
    })) as { proposal_id: string; confirm_url: unknown };
    assert.match(made.proposal_id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(made.confirm_url, null);
    assert.equal(await r.state(made.proposal_id), "pending");
  });

  // Fails if a command that submits a proposal on a LAN hub refuses the reply (no page to show),
  // or does not say where to confirm it.
  it("the command line says batolin confirm <id>", async (t) => {
    const r = await rig(t);
    const forced = await cli(["device", "reset-key", "--force"], r.env);
    assert.equal(forced.code, EXIT.ok, forced.stderr);
    const id = /batolin confirm (?:-- )?([A-Za-z0-9_-]{22})/.exec(forced.stdout)?.[1];
    assert.ok(id !== undefined, forced.stdout);
    // --force: cloud.json is gone after; the hub has the proposal.
    assert.equal(r.onHub(id), "pending");
  });
});

describe("where a proposal is confirmed (4.13)", () => {
  // Fails if a LAN hub's null page is not shown as batolin confirm <id>, or a page with
  // whitespace or a control character goes to the terminal.
  it("a page, or batolin confirm <id>", () => {
    const id = "A".repeat(22);
    assert.equal(
      confirmWhere({ proposal_id: id, confirm_url: null }, "en"),
      `batolin confirm ${id} (on one of your devices)`,
    );
    assert.equal(
      confirmWhere({ proposal_id: id, confirm_url: "https://c.example/confirm/x" }, "en"),
      "https://c.example/confirm/x",
    );
    // An id starting with "-" goes after "--", or it would be taken for an option.
    const dash = `-${"A".repeat(21)}`;
    assert.equal(
      confirmWhere({ proposal_id: dash, confirm_url: null }, "en"),
      `batolin confirm -- ${dash} (on one of your devices)`,
    );
    assert.ok(showable({ proposal_id: id, confirm_url: null }));
    assert.ok(!showable({ proposal_id: id, confirm_url: "https://c.example/\u001b[2J" }));
    assert.ok(!showable({ proposal_id: "a b", confirm_url: null }));
  });
});
