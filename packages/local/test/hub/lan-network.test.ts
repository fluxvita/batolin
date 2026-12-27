import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubDir, hubStatus } from "../../src/hub/lan/control.ts";
import { type Computer, computer, freePort, joinTo } from "./lan-network.ts";

// The helper for several computers of a LAN network on one machine (#188), on the first steps of
// a network's life: the hub started on one computer with `batolin hub start`, another joining
// with `batolin device join --lan` and approved on the first with `batolin device approve`.

describe("several computers of a LAN network on one machine (#188's helper)", () => {
  // Fails if the helper's computers cannot carry a network's first steps through the command
  // line: hub start (its real process; the computer's local process connected to it over
  // 127.0.0.1), device join --lan on another, device approve on the first, both connected.
  it("hub start on one; another joins, approved on the first", { timeout: 120_000 }, async (t) => {
    const a = await computer(t, "box");
    const started = await a.cli([
      "hub",
      "start",
      "--listen",
      "127.0.0.1:0",
      "--admin",
      "julian",
      "--passphrase-file",
      a.passFile,
      "--same-user",
    ]);
    assert.equal(started.code, EXIT.ok, started.stderr);
    assert.ok(await a.connected(), `box: ${a.cloudState()}`);
    const status = await hubStatus(hubDir(a.home));
    assert.ok(status?.running);
    assert.deepEqual(a.hubPids(), [status.pid], "the hub's pid noted when it started");
    const b = await computer(t, "laptop");
    const approvals: Promise<Record<string, unknown>>[] = [];
    const joined = await b.cli(
      [
        "device",
        "join",
        "--lan",
        `127.0.0.1:${status.port}`,
        "--account",
        "lan:julian",
        "--name",
        "laptop",
        "--passphrase-file",
        b.passFile,
        "--timeout",
        "30",
        "--json",
      ],
      {
        onLine: (line) => {
          const f = JSON.parse(line) as Record<string, unknown>;
          if (f["state"] === "pending") approvals.push(a.approve(f["user_code"] as string));
        },
      },
    );
    assert.equal(joined.code, EXIT.ok, joined.stderr + joined.stdout);
    assert.deepEqual(
      (await Promise.all(approvals)).map((r) => r["state"]),
      ["confirmed"],
    );
    assert.ok(await b.connected(), `laptop: ${b.cloudState()}`);
    assert.equal(b.cloudFile()?.fingerprint, a.cloudFile()?.fingerprint, "pinned to the same hub");
    assert.equal((await hubStatus(hubDir(a.home)))?.online_devices, 2);
  });

  // Fails if the computer a device was approved on warns of it, or of its confirm key; or if any
  // other computer of the account does not, that one included for a device approved elsewhere.
  it("a device approved: announced everywhere but where it was approved", {
    timeout: 120_000,
  }, async (t) => {
    const port = await freePort();
    const box = await computer(t, "box");
    const listen = ["--listen", `127.0.0.1:${port}`, "--admin", "julian", "--same-user"];
    const started = await box.cli(["hub", "start", ...listen, "--passphrase-file", box.passFile]);
    assert.equal(started.code, EXIT.ok, started.stderr);
    assert.ok(await box.connected(), box.cloudState());
    const [laptop, desk, pad] = [
      await computer(t, "laptop"),
      await computer(t, "desk"),
      await computer(t, "pad"),
    ];
    /** What `c` is told of since it was last asked: each of `names` that comes up. */
    const told = async (c: Computer, names: string[]) => {
      const { stderr } = await c.cli(["log", "--json"], { terminal: true });
      return names.filter((x) => stderr.includes(`“${x}”`));
    };
    /** Whether it comes up within a while. Asked no more once it has: each is shown once. */
    const tells = async (c: Computer, name: string) => {
      for (let i = 0; i < 100; i++) {
        if ((await told(c, [name])).length > 0) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    await joinTo(box, laptop, port, "laptop");
    assert.deepEqual(await told(box, ["laptop"]), []);
    await joinTo(box, desk, port, "desk");
    assert.deepEqual(await told(box, ["desk"]), []);
    assert.ok(await tells(laptop, "desk"), "laptop is told of desk");
    await joinTo(laptop, pad, port, "pad");
    assert.deepEqual(await told(laptop, ["pad"]), []);
    assert.ok(await tells(box, "pad"), "box is told of pad");
    // Kept and acknowledged all the same: in the run log.
    assert.match((await box.cli(["log", "--json"])).stdout, /device\.added/);
  });
});
