import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ClaudeCodeAdapter } from "../src/adapters/claude-code/adapter.ts";
import type { HostCommand } from "../src/adapters/claude-code/launch.ts";
import type { Host } from "../src/adapters/claude-code/link.ts";
import type { HostSession } from "../src/adapters/claude-code/sessions.ts";
import { connectAdapter, settingsWriter } from "../src/adapters/claude-code/wire.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, until } from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

// The Claude Code adapter's own loop against a real local process (4.8, 4.14 "适配器"): the
// launcher starts a declared seat through it, a session a person opened is claimed, the launcher
// stops the instance and the adapter reports it exited. Only the host is played (FakeHost below):
// `claude --bg` adds a session to its list, `claude stop` removes it.

/** A host whose sessions live in memory, in one configuration directory. */
class FakeHost implements Host {
  sessions: HostSession[] = [];
  readonly commands: HostCommand[] = [];
  /** What the next `claude --bg` starts. */
  next: HostSession | null = null;

  async run(command: HostCommand): Promise<string> {
    this.commands.push(command);
    if (command.args[0] === "stop") {
      this.sessions = this.sessions.filter((s) => s.shortId !== command.args[1]);
      return `stopped ${command.args[1]}\n`;
    }
    if (command.args.includes("--bg") && this.next !== null) {
      const s = this.next;
      this.next = null;
      this.sessions.push(s);
      return `backgrounded · ${s.shortId} · ${s.name}\n`;
    }
    return "";
  }
  async list(): Promise<HostSession[]> {
    return this.sessions.map((s) => ({ ...s }));
  }
  async version(): Promise<string | null> {
    return "2.1.330";
  }
  async writeInbox(): Promise<{ status: "written" }> {
    return { status: "written" };
  }
}

describe("a real adapter loop against the local process (4.8, 4.14)", () => {
  // Fails if any leg of launch, started, sessions, claim, stop and exited does not go through
  // between the adapter's loop and the local process.
  it("launch, started, claim, stop, exited", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "rules"), { mode: 0o700 });
    const write = (path: string, doc: unknown) =>
      writeFileSync(join(sb.home, path), JSON.stringify(doc), { mode: 0o600 });
    write("rules/default.json", { version: 1 });
    write("config.json", {
      version: 1,
      seats: [
        {
          line: "default",
          name: "dev",
          kind: "claude-code",
          run: "always",
          start: { argv: ["claude"], cwd: sb.home },
        },
      ],
    });
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const store = local.store as Store;
    const host = new FakeHost();
    host.next = {
      sessionId: "s-dev",
      pid: 4242,
      kind: "background",
      name: "default:dev",
      status: "busy",
      state: "working",
      shortId: "abc12345",
    };
    const logs: string[] = [];
    const adapter = new ClaudeCodeAdapter({
      connect: (hello) => connectAdapter(hello, { home: sb.home }),
      host,
      writeSettings: settingsWriter(sb.home),
      home: sb.home,
      batolinArgv: [process.execPath, "/opt/batolin/cli.js"],
      env: { HOME: sb.home, PATH: "/usr/bin" },
      version: "0.0.0",
      pid: process.pid,
      // No scan of its own: the test scans when it wants a list (the exit below must come from
      // adapter.exited, not from lists missing the session).
      scanIntervalMs: 3_600_000,
      pollIntervalMs: 10,
      launchBudgetMs: 10_000,
      backoffMinMs: 10,
      backoffMaxMs: 50,
      log: (line) => logs.push(line),
      timers: {
        setInterval: (fn, ms) => setInterval(fn, ms).unref(),
        clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
      },
    });
    const running = adapter.run();
    t.after(async () => {
      adapter.stop();
      await running;
    });
    const seat = (name: string) => store.identities.seat("default", name)?.instance ?? null;

    // The launcher starts dev through the adapter; adapter.started binds the instance.
    await until(() => seat("dev")?.sessionId === "s-dev", 10_000);
    const dev = seat("dev");
    assert.equal(dev?.hostPid, 4242);
    assert.equal(dev?.hostId, "abc12345");
    assert.ok(
      host.commands.some((c) => c.args.includes("--bg")),
      "started with --bg",
    );
    // Its sessions report reaches the seat's state.
    const op = await sb.raw();
    t.after(() => op.close());
    await op.hello();
    await until(async () => {
      await adapter.scanOnce();
      const o = (
        ok(await op.request("status.get", { seat: "dev" })) as unknown as Record<string, unknown>[]
      )[0];
      return o?.["state"] === "working";
    }, 10_000);
    assert.equal(local.adapters?.byPid(4242)?.claimed?.seat, "dev");

    // A session a person opened, named by the convention, is claimed.
    host.sessions.push({
      sessionId: "s-pal",
      pid: 4343,
      kind: "interactive",
      name: "default:pal",
      status: "idle",
      state: null,
      shortId: null,
    });
    await until(async () => {
      await adapter.scanOnce();
      return seat("pal")?.sessionId === "s-pal";
    }, 10_000);
    assert.ok(store.events().some((e) => e.type === "claimed" && e.seat === "pal"));

    // The launcher stops dev; the adapter stops it with the host, and its next scan reports it
    // exited. One scan: one list missing it, not the two that would end it without the report.
    ok(await op.request("seat.stop", { seat: "dev" }));
    await until(() => host.commands.some((c) => c.args[0] === "stop"), 10_000);
    await adapter.scanOnce();
    assert.notEqual(seat("dev")?.ended, null, "ended by adapter.exited");
    assert.equal(seat("pal")?.ended, null, "no list judged anything");
    assert.ok(host.commands.some((c) => c.args[0] === "stop" && c.args[1] === "abc12345"));
    assert.ok(
      store.events().some((e) => e.type === "exited" && e.seat === "dev"),
      JSON.stringify(logs),
    );
  });
});
