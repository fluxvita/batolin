import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { declaration as dsh, HOST_PROCESS } from "../src/adapters/dsh/declaration.ts";
import { PLUGIN_SINCE } from "../src/adapters/dsh/plugin-files.ts";
import { openDshs, otherPlugins, pluginsAtEnd } from "../src/cli/loaded-plugins.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, connect, identity, inProcessWithStore, Sandbox } from "./helpers.ts";

assertNotRoot();
process.env["TZ"] = "UTC";

const plugin = (o: object = {}) => ({
  ...{ host: "dsh", version: "0.2.1", profile: "web", home: "/home/alice/.dsh", refused: false },
  ...{ pid: null, started_at: null },
  ...o,
});

describe("an open dsh with another version of batolin's plugin", () => {
  // Fails if one that has this version is told of, two of the same are told twice, or two that are
  // open are not told apart; if the plugin on disk is said to be up to date where it was not read to
  // be; if a restart is asked for that would load an old one; or if one turned away is said to work.
  it("what is said of each", () => {
    const opened = { pid: 4242, started_at: Date.parse("2026-12-20T09:05:00.000Z") };
    const said = (disk: string | null | undefined, ...host_plugins: ReturnType<typeof plugin>[]) =>
      otherPlugins("en", { host_plugins }, "0.2.4", () => disk).map((n) => n.message);
    assert.deepEqual(said("0.2.4", plugin(opened), plugin({ ...opened, pid: 4300 })), [
      "the plugin is up to date (0.2.4), but dsh (profile web), open since 2026-12-20 09:05 (process 4242), still runs the older 0.2.1. Only that one needs a restart",
      "the plugin is up to date (0.2.4), but dsh (profile web), open since 2026-12-20 09:05 (process 4300), still runs the older 0.2.1. Only that one needs a restart",
    ]);
    assert.deepEqual(said("0.2.4", plugin(), plugin(), plugin({ version: "0.2.4" })), [
      "the plugin is up to date (0.2.4), but dsh (profile web), which is open, still runs the older 0.2.1: restart it",
    ]);
    assert.deepEqual(said("0.2.2", plugin(opened)), [
      "the plugin of dsh (profile web) is an older one, 0.2.2, on disk too: run batolin start, which brings it up to date, then restart that dsh",
    ]);
    const unread = "dsh (profile web) still runs batolin's plugin 0.2.1: restart it to load 0.2.4";
    for (const disk of [null, undefined])
      assert.deepEqual(said(disk, plugin(opened)), [unread], String(disk));
    // Which profile it is was not said, so neither is what that has on disk.
    assert.match(
      said("0.2.4", plugin({ ...opened, profile: null }))[0] ?? "",
      /^a dsh with \/home/,
    );
    const refused = { ...{ version: "1.0.0", profile: "tui", refused: true } };
    assert.deepEqual(said("0.2.4", plugin({ ...refused, ...opened }), plugin(refused)), [
      "no message reaches dsh (profile tui), open since 2026-12-20 09:05 (process 4242): it still runs the older plugin 1.0.0, which does not work with batolin 0.2.4. The plugin is up to date (0.2.4); only that one needs a restart",
      "no message reaches the sessions of dsh (profile tui): it still runs the older plugin 1.0.0, which does not work with batolin 0.2.4. The plugin is up to date (0.2.4); restart it",
    ]);
    const all = [plugin({ ...refused, ...opened })];
    assert.equal(otherPlugins("en", { host_plugins: all }, "0.2.4")[0]?.refused, true);
    // Fails if a restart is asked for that loads nothing new (#1072), or not where it does.
    const of = (version: string, refused = false) =>
      otherPlugins("en", { host_plugins: [plugin({ version, refused })] }, "99.1.0").length;
    assert.deepEqual(
      [PLUGIN_SINCE, "99.0.9", "99.1.0"].map((v) => of(v)),
      [0, 0, 0],
    );
    const others = ["0.3.0", `${PLUGIN_SINCE}-rc.1`, "99.1.1", "no version"];
    assert.deepEqual(
      others.map((v) => of(v)),
      [1, 1, 1, 1],
    );
    assert.equal(of("99.0.9", true), 1, "turned away, whatever it is");
    // An older local process does not say.
    assert.deepEqual(otherPlugins("en", {}, "0.2.4"), []);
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

describe("start's word on an open dsh after an upgrade", () => {
  /** local.status, asked again and again: nobody back until the `n`th time, then `plugins`. */
  const after = (n: number, ...plugins: ReturnType<typeof plugin>[]) => {
    let asked = 0;
    return async () => ({ host_plugins: ++asked >= n ? plugins : [] });
  };
  const at = (o: Partial<Parameters<typeof pluginsAtEnd>[1]>) =>
    pluginsAtEnd("en", {
      ...{ ask: after(1), version: "0.2.4", upgraded: true, open: 1, until: Date.now() + 5_000 },
      replacedSame: false,
      ...o,
    });
  const OLD = "dsh (profile web) still runs batolin's plugin 0.2.1: restart it to load 0.2.4";
  const MAY =
    "the plugin is up to date (0.2.4), but a dsh that is open may still run the older one: restart it";

  // Fails if a dsh that is still connecting again, as after every upgrade, is taken for none: the
  // person would believe the new plugin to be in use.
  it("one that comes back late: waited for", async () => {
    assert.deepEqual(await at({ ask: after(4, plugin()) }), [OLD]);
    assert.deepEqual(await at({ ask: after(4, plugin({ version: "0.2.4" })) }), []);
  });

  // Fails if one that does not come back in time is passed over in silence; also beside one that
  // did, and has the new plugin.
  it("one that never comes back: said that it may be old", async () => {
    const until = Date.now() + 300;
    assert.deepEqual(await at({ ask: after(1_000), until }), [MAY]);
    const one = after(1, plugin({ version: "0.2.4" }));
    assert.deepEqual(await at({ ask: one, open: 2, until }), [MAY]);
    // Not when the plugin put in is the one there was (#1072); one that comes back old is told of.
    assert.deepEqual(await at({ ask: after(1_000), until, replacedSame: true }), []);
    assert.deepEqual(await at({ ask: after(4, plugin()), replacedSame: true }), [OLD]);
  });

  // Fails if start waits, or speaks of restarting, with no dsh open or nothing upgraded.
  it("none open, or nothing upgraded: no wait and no word", async () => {
    let asks = 0;
    const count = (fn: () => Promise<{ host_plugins?: unknown }>) => async () => {
      asks++;
      return fn() as ReturnType<ReturnType<typeof after>>;
    };
    const check = async (o: Partial<Parameters<typeof pluginsAtEnd>[1]>, expected: string[]) => {
      asks = 0;
      assert.deepEqual(await at(o), expected);
      assert.equal(asks, 1, "asked once without polling");
    };
    await check({ open: 0, ask: count(after(1)) }, []);
    await check({ upgraded: false, ask: count(after(1)) }, []);
    await check({ upgraded: false, ask: count(after(1, plugin())) }, [OLD]);
  });

  // Fails if another person's dsh, or a program of another name, counts as one that is open.
  it("the dsh that are open, by the process table", () => {
    const row = (uid: number, args: string) => ({ ppid: 1, uid, start: null, exe: "node", args });
    const dshs = "node /x/node_modules/@deepseek-ai/dsh/lib/bin.js --profile web";
    const table = new Map([
      [11, row(501, dshs)],
      [12, row(502, dshs)],
      [13, row(501, "node server.js")],
    ]);
    assert.equal(openDshs(table, 501, HOST_PROCESS), 1);
    assert.equal(openDshs(null, 501, HOST_PROCESS), 0);
  });
});
