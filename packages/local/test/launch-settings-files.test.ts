// The sessions' settings files (4.11) removed by the local process: the sweep itself, and the
// local process running it after a plan, against its own records.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, symlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { launchSettingsPath } from "../src/launch-settings.ts";
import type { AdapterPort, InstanceRef, LaunchEvent } from "../src/launcher/driver.ts";
import { sweepLaunchSettings } from "../src/local/launch-settings-files.ts";
import { localParts } from "../src/local/process.ts";
import { identity, inProcessWithStore, Sandbox, until, writeFileSync } from "./helpers.ts";

describe("removing the sessions' settings files (4.11)", () => {
  // Fails if a file of a live session goes, a file of another session stays, or anything that
  // is not a session's settings file (another name, a link, a directory) is removed.
  it("the sweep removes only settings files of sessions not live", (t) => {
    const sb = new Sandbox(t);
    const home = sb.home;
    const outside = new Sandbox(t, { config: false }).home;
    writeFileSync(join(home, "launch-live.json"), "{}");
    writeFileSync(join(home, "launch-dead.json"), "{}");
    writeFileSync(join(home, "config.json"), "{}");
    writeFileSync(join(home, ".launch-dead.json.42.0123456789ab.tmp"), "x");
    writeFileSync(join(outside, "target"), "keep");
    symlinkSync(join(outside, "target"), join(home, "launch-link.json"));
    mkdirSync(join(home, "launch-dir.json"));
    assert.deepEqual(sweepLaunchSettings(home, new Set(["live"])), ["dead"]);
    assert.deepEqual(readdirSync(home).sort(), [
      ".launch-dead.json.42.0123456789ab.tmp",
      "config.json",
      "launch-dir.json",
      "launch-link.json",
      "launch-live.json",
    ]);
    assert.deepEqual(readdirSync(outside), ["target"]);
  });

  // Fails if the local process does not remove, after a plan, the file of a first start that
  // failed and the leftover of a session it has no record of, or removes the file of a launch
  // still pending.
  it("the local process removes them after a plan", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({
        version: 1,
        seats: [
          {
            line: "default",
            name: "dev",
            kind: "claude-code",
            run: "always",
            start: { argv: ["claude"], cwd: "/srv" },
          },
        ],
      }),
      { mode: 0o600 },
    );
    // A leftover from an earlier local process.
    writeFileSync(join(sb.home, "launch-leftover.json"), "{}", { mode: 0o600 });
    const launches: LaunchEvent[] = [];
    const port: AdapterPort = {
      online: () => true,
      launch: (_kind, e) => {
        launches.push(e);
        // What the adapter writes for it.
        writeFileSync(launchSettingsPath(sb.home, e.first_launch), "{}", { mode: 0o600 });
      },
      stop: (_kind: string, _ref: InstanceRef) => {},
    };
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}, port));
    await local.start(identity(sb.home));
    await until(() => launches.length === 1);
    const first = launches[0] as LaunchEvent;
    local.launcher?.poke();
    await until(() => !readdirSync(sb.home).includes("launch-leftover.json"));
    assert.ok(readdirSync(sb.home).includes(`launch-${first.launch}.json`), "pending: kept");
    local.launcher?.failed({ launch: first.launch, reason: "the host refused" });
    await until(() => !readdirSync(sb.home).includes(`launch-${first.launch}.json`));
  });

  // Fails if the settings file of a seat's last session stays once the seat is removed from
  // config.json (it will not be resumed), or goes while the seat is still declared.
  it("a seat removed from config.json: its last session's file goes", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    let generation = 0;
    const writeSeats = (seats: unknown[]) => {
      const path = join(sb.home, "config.json");
      writeFileSync(path, JSON.stringify({ version: 1, seats }), { mode: 0o600 });
      const at = new Date(Date.now() + 1000 * ++generation);
      utimesSync(path, at, at);
    };
    const dev = {
      line: "default",
      name: "dev",
      kind: "claude-code",
      run: "always",
      start: { argv: ["claude"], cwd: "/srv" },
    };
    writeSeats([dev]);
    const launches: LaunchEvent[] = [];
    const port: AdapterPort = {
      online: () => true,
      launch: (_kind, e) => {
        launches.push(e);
        writeFileSync(launchSettingsPath(sb.home, e.first_launch), "{}", { mode: 0o600 });
      },
      stop: (_kind: string, _ref: InstanceRef) => {},
    };
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}, port));
    await local.start(identity(sb.home));
    await until(() => launches.length === 1);
    const first = launches[0] as LaunchEvent;
    const file = `launch-${first.launch}.json`;
    const launcher = local.launcher;
    assert.ok(launcher);
    const { instance } = launcher.started({
      launch: first.launch,
      host: "claude-code",
      session_id: "37e39487-0594-427d-901d-fde89620dd6d",
      pid: 4242,
    });
    // The session exits; the seat is still declared: its file stays (it may be resumed).
    writeSeats([{ ...dev, run: "manual" }]);
    local.launcher?.poke();
    local.launcher?.exited({ line: "default", seat: "dev", instance });
    local.launcher?.poke();
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(readdirSync(sb.home).includes(file), "still declared: kept");
    // The seat is removed from config.json.
    writeSeats([]);
    local.launcher?.poke();
    await until(() => !readdirSync(sb.home).includes(file));
  });
});
