// The host-dependent checks of 4.15 applied by the local process: a host whose settings in
// config.json fail the checks against what its adapter declared has its seats held back and shown
// as failed (launcher host_settings_invalid), rules.check names the item, and fixing config.json
// is enough for the seat to start: no seat clear. The check goes by the latest declaration the
// store keeps, so it is the same before and after a restart, with the adapter online or not.
// Wired as runLocalProcess wires it.

import assert from "node:assert/strict";
import { mkdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { declaration } from "../src/adapters/claude-code/declaration.ts";
import type { AdapterHello } from "../src/adapters/claude-code/link.ts";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import type { AdapterPort, InstanceRef, LaunchEvent } from "../src/launcher/driver.ts";
import { localParts } from "../src/local/process.ts";
import {
  identity,
  inProcessWithStore,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";

const seat = (permission_mode: string) => ({
  line: "default",
  name: "dev",
  kind: "claude-code",
  run: "always",
  start: { argv: ["claude"], cwd: "/srv", permission_mode },
});

describe("host settings that fail the adapter's checks (4.15)", () => {
  // Fails if the seat is started anyway, is not shown failed with host_settings_invalid, the
  // problem is missing from rules.check, or fixing config.json does not let it start.
  it("hold the host's seats back as failed until config.json is fixed", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    let generation = 0;
    const writeConfig = (mode: string) => {
      const path = join(sb.home, "config.json");
      writeFileSync(path, JSON.stringify({ version: 1, seats: [seat(mode)] }), { mode: 0o600 });
      const at = new Date(Date.now() + 1000 * ++generation);
      utimesSync(path, at, at);
    };
    writeConfig("nope");
    const launches: LaunchEvent[] = [];
    const port: AdapterPort = {
      online: () => true,
      launch: (_kind, e) => launches.push(e),
      stop: (_kind: string, _ref: InstanceRef) => {},
    };
    const local = inProcessWithStore(t, sb, (store) => {
      const parts = localParts(sb.paths, store, () => {}, port);
      // The adapter declared itself before: its permission modes do not include "nope".
      parts.declarations.record(testDeclaration("claude-code", { permission_modes: ["auto"] }));
      return parts;
    });
    await local.start(identity(sb.home));
    const op = await sb.raw();
    t.after(() => op.close());
    await op.hello();
    assert.deepEqual(launches, [], "not started");
    const status = async () =>
      ((await op.request("status.get", { seat: "dev" }))["result"] as Record<string, unknown>[])[0];
    const failed = await status();
    assert.equal(failed?.["state"], "failed");
    assert.deepEqual(failed?.["launcher"], { code: "host_settings_invalid", kind: "claude-code" });
    const check = (await op.request("rules.check"))["result"] as {
      problems: { path: string; severity: string }[];
    };
    assert.ok(
      check.problems.some(
        (p) => p.path === "/seats/0/start/permission_mode" && p.severity === "error",
      ),
      JSON.stringify(check.problems),
    );

    writeConfig("auto");
    local.launcher?.poke();
    await until(() => launches.length === 1);
    const fixed = await status();
    assert.notEqual(fixed?.["state"], "failed");
    assert.notEqual(
      (fixed?.["launcher"] as { code?: string } | null)?.code,
      "host_settings_invalid",
    );
  });

  // Fails if an adapter's hello does not lead the launcher to plan again with its declaration
  // (the seat stays no_adapter), or after a restart with the adapter offline the seat is
  // no_adapter instead of host_settings_invalid, or rules.check no longer reports the item.
  it("from a real hello, and the same after a restart with the adapter offline", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({ version: 1, seats: [seat("nope")] }),
      {
        mode: 0o600,
      },
    );
    const view = async () => {
      const op = await sb.raw();
      try {
        await op.hello();
        const status = (
          (await op.request("status.get", { seat: "dev" }))["result"] as {
            launcher: { code: string } | null;
          }[]
        )[0];
        const check = (await op.request("rules.check"))["result"] as {
          problems: { path: string; severity: string }[];
        };
        return {
          code: status?.launcher?.code,
          flagged: check.problems.some(
            (p) => p.path === "/seats/0/start/permission_mode" && p.severity === "error",
          ),
        };
      } finally {
        op.close();
      }
    };

    const first = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await first.start(identity(sb.home));
    assert.deepEqual(await view(), { code: "no_adapter", flagged: false }, "nothing declared yet");
    const hello: AdapterHello = {
      op: "hello",
      v: 1,
      client: { kind: "adapter", version: "0.0.0" },
      pid: process.pid,
      adapter: declaration("2.1.330"),
    };
    const link = await connectAdapter(hello, { home: sb.home });
    await until(async () => (await view()).code === "host_settings_invalid");
    assert.deepEqual(await view(), { code: "host_settings_invalid", flagged: true });
    link.close();
    first.stop();

    const second = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await second.start(identity(sb.home));
    assert.deepEqual(await view(), { code: "host_settings_invalid", flagged: true });
  });

  // Fails if a session-only variable an adapter declared once, and left out of its latest
  // declaration, may be passed with env_pass without an error: the instance would not get it
  // (4.11: every one declared is cleared), and the user would not be told.
  it("env_pass of a variable an earlier declaration made session-only: an error", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    const dev = seat("auto");
    dev.start = { ...dev.start, env_pass: ["EXAMPLE_SESSION_MARK"] } as typeof dev.start;
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats: [dev] }), {
      mode: 0o600,
    });
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const decl = declaration("2.1.330");
    const hello: AdapterHello = {
      op: "hello",
      v: 1,
      client: { kind: "adapter", version: "0.0.0" },
      pid: process.pid,
      adapter: { ...decl, session_only_env: [...decl.session_only_env, "EXAMPLE_SESSION_MARK"] },
    };
    (await connectAdapter(hello, { home: sb.home })).close();
    // Its latest declaration leaves the variable out.
    (await connectAdapter({ ...hello, adapter: decl }, { home: sb.home })).close();
    const op = await sb.raw();
    t.after(() => op.close());
    await op.hello();
    const check = (await op.request("rules.check"))["result"] as {
      problems: { path: string; severity: string; message: string }[];
    };
    assert.deepEqual(
      check.problems.map((p) => [p.path, p.severity, p.message]),
      [
        [
          "/seats/0/start/env_pass/0",
          "error",
          "EXAMPLE_SESSION_MARK belongs to a host session and cannot be passed",
        ],
      ],
    );
    await until(async () => {
      const o = (
        (await op.request("status.get", { seat: "dev" }))["result"] as {
          launcher: { code: string } | null;
        }[]
      )[0];
      return o?.launcher?.code === "host_settings_invalid";
    });
  });
});
