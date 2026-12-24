import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { declaration as dsh } from "../src/adapters/dsh/declaration.ts";
import { otherPlugins } from "../src/cli/loaded-plugins.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, connect, identity, inProcessWithStore, Sandbox } from "./helpers.ts";

assertNotRoot();

const plugin = (o: object = {}) => ({
  ...{ host: "dsh", version: "0.2.1", profile: "web", home: "/home/alice/.dsh", refused: false },
  ...o,
});

describe("an open dsh with another version of batolin's plugin", () => {
  // Fails if one that has this version is told of, two of the same are told twice, one that did not
  // say its profile is not told apart by its directory, or one turned away is said to work.
  it("what is said of each", () => {
    const said = otherPlugins(
      {
        host_plugins: [
          plugin(),
          plugin(),
          plugin({ version: "0.2.4" }),
          plugin({ profile: null }),
          plugin({ version: "1.0.0", profile: "tui", refused: true }),
        ],
      },
      "0.2.4",
    );
    assert.deepEqual(said, [
      {
        refused: false,
        message: "dsh (profile web) still runs batolin's plugin 0.2.1: restart it to load 0.2.4",
      },
      {
        refused: false,
        message:
          "a dsh with /home/alice/.dsh still runs batolin's plugin 0.2.1: restart it to load 0.2.4",
      },
      {
        refused: true,
        message:
          "dsh (profile tui) still runs batolin's plugin 1.0.0, which does not work with batolin 0.2.4: no message reaches its sessions until you restart it",
      },
    ]);
    // An older local process does not say.
    assert.deepEqual(otherPlugins({}, "0.2.4"), []);
  });

  /** An adapter of dsh attached to a local process of the test's own. */
  async function attached(t: TestContext) {
    const sb = new Sandbox(t);
    const config = { version: 1, adapters: { dsh: { scan: [{ DSH_HOME: "/work" }] } } };
    writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const conn = await sb.raw();
    t.after(() => conn.close());
    const hello = { client: { kind: "adapter", version: "1" }, adapter: dsh() };
    assert.equal((await conn.helloReply(hello))["ok"], true);
    assert.equal((await conn.request("adapter.attach"))["ok"], true);
    const status = async () => {
      const c = await connect(sb.home);
      const r = (await c.request("local.status")) as { host_plugins?: unknown };
      c.close();
      return r.host_plugins;
    };
    return { conn, status };
  }

  // Fails if local.status does not give what the adapter last reported, keeps it once the adapter
  // has gone, or one malformed entry costs the report (sessions with it).
  it("local.status: as last reported, while the adapter is there", async (t) => {
    const { conn, status } = await attached(t);
    const report = (host_plugins: unknown) =>
      conn.request("adapter.sessions", { sessions: [], listed: [], host_plugins });
    const { host: _host, ...one } = plugin();
    assert.equal((await report([one, "no", { version: 2 }]))["ok"], true);
    assert.deepEqual(await status(), [plugin()]);
    assert.equal((await report(undefined))["ok"], true);
    assert.deepEqual(await status(), []);
    await report([one]);
    conn.close();
    for (let i = 0; i < 100 && JSON.stringify(await status()) !== "[]"; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.deepEqual(await status(), []);
  });
});
