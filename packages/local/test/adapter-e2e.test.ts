import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bgSession, claudeCodeRig, FakeHost } from "./claude-code-rig.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

// The Claude Code adapter's own loop against a real local process (4.8, 4.14 "适配器"): the
// launcher starts a declared seat through it, a session a person opened is claimed, the launcher
// stops the instance and the adapter reports it exited. Only the host is played (FakeHost):
// `claude --bg` adds a session to its list, `claude stop` removes it.

describe("a real adapter loop against the local process (4.8, 4.14)", () => {
  // Fails if any leg of launch, started, sessions, claim, stop and exited does not go through
  // between the adapter's loop and the local process.
  it("launch, started, claim, stop, exited", async (t) => {
    const prepared = new FakeHost();
    prepared.next = { ...bgSession("s-dev", 4242, "default:dev", "busy"), shortId: "abc12345" };
    const {
      local,
      store,
      host,
      adapter,
      logs,
      instance: seat,
      op,
      status,
    } = await claudeCodeRig(
      t,
      (home) => [
        {
          line: "default",
          name: "dev",
          kind: "claude-code",
          run: "always",
          start: { argv: ["claude"], cwd: home },
        },
      ],
      { host: prepared },
    );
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
    await until(async () => {
      await adapter.scanOnce();
      return (await status("dev"))?.["state"] === "working";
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
