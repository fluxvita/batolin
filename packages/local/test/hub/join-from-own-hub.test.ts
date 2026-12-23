import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubDir, runningHub } from "../../src/hub/lan/control.ts";
import { type Computer, computer, freePort } from "./lan-network.ts";

// A computer that ran a hub of its own, now to join another's (4.13 `device join`): what it is
// told, and that what it is told works. Two hubs as their real processes, on loopback only.

/** `c` with a hub of its own, on a port returned. */
async function ownHub(c: Computer, admin: string): Promise<number> {
  const port = await freePort();
  const listen = ["--listen", `127.0.0.1:${port}`, "--admin", admin, "--same-user"];
  const r = await c.cli(["hub", "start", ...listen, "--passphrase-file", c.passFile]);
  assert.equal(r.code, EXIT.ok, r.stderr);
  assert.ok(await c.connected(30_000), c.cloudState());
  return port;
}

/** device join --lan on `c`, approved on `by` if it comes to that. */
async function joinTo(c: Computer, by: Computer, address: string) {
  const approvals: Promise<Record<string, unknown>>[] = [];
  const pass = ["--passphrase-file", c.passFile, "--timeout", "30", "--json"];
  const argv = ["device", "join", "--lan", address, "--account", "lan:julian", ...pass];
  const r = await c.cli([...argv, "--name", c.name], {
    onLine: (line) => {
      const f = JSON.parse(line) as Record<string, unknown>;
      if (f["state"] === "pending") approvals.push(by.approve(f["user_code"] as string));
    },
  });
  await Promise.all(approvals);
  return { ...r, approvals: approvals.length };
}

const cloudOf = (c: Computer) => readFileSync(join(c.home, "cloud.json"), "utf8");

/** The commands the advice gives: its indented lines. */
const commandsIn = (lines: string[]) =>
  lines.flatMap((l) => (/^ {2}batolin /.test(l) ? [l.trim().split(" ").slice(1)] : []));

describe("a computer with a hub of its own, joining another's", () => {
  // Fails if what it is told to do does not work, run as it is told (the hub refuses to revoke
  // its administrator's last device: reset-key alone goes nowhere), if what it means is not said,
  // or not true: the line shared here stays, no longer synced, and the other hub's line of the
  // same name can be taken part in; or if anything is changed before the person does it.
  it("told the way that works, and what it means", { timeout: 120_000 }, async (t) => {
    const a = await computer(t, "a");
    const b = await computer(t, "b");
    const portA = await ownHub(a, "julian");
    await ownHub(b, "maria");
    for (const c of [a, b]) {
      await c.request("line.init", { line: "team" });
      const r = await c.cli(["line", "share", "team", "--passphrase-file", c.passFile]);
      assert.equal(r.code, EXIT.ok, r.stderr);
    }
    const address = `127.0.0.1:${portA}`;
    const was = cloudOf(b);
    const told = await joinTo(b, a, address);
    assert.equal(told.code, EXIT.error);
    assert.equal(cloudOf(b), was, "nothing changed");
    const { message, advice } = JSON.parse(told.stdout).error as {
      message: string;
      advice: string[];
    };
    assert.match(message, /has a hub of its own/);
    assert.match(advice.join(" "), /no longer connect.*no longer synced.*batolin hub handover/);
    const steps = commandsIn(advice);
    assert.deepEqual(steps.at(-1), [
      ...["device", "join", "--lan", address],
      ...["--account", "lan:julian"],
    ]);
    const alone = await b.cli(["device", "reset-key", "--passphrase-file", b.passFile]);
    assert.match(alone.stderr, /administrator's last device/, "why not reset-key alone");
    for (const argv of steps.slice(0, -1)) {
      const r = await b.cli(argv);
      assert.equal(r.code, EXIT.ok, `${argv.join(" ")}: ${r.stderr}`);
      assert.doesNotMatch(r.stdout, /join again with: .*127\.0\.0\.1/, "not back to its own hub");
    }
    const joined = await joinTo(b, a, address);
    assert.deepEqual([joined.code, joined.approvals], [EXIT.ok, 1], joined.stderr);
    // Again as a new process: the old hub is not started along, the new one is connected to.
    b.stopLocal();
    await b.startLocal();
    assert.ok(await b.connected(30_000), b.cloudState());
    assert.equal(await runningHub(hubDir(b.home)), null);
    const team = async () =>
      ((await b.request("line.list")) as { line: string; joined: boolean }[]).find(
        (l) => l.line === "team",
      );
    assert.equal((await team())?.joined, false, "still here, no longer synced");
    const add = await b.cli(["device", "lines", "add", "team", "--passphrase-file", b.passFile]);
    assert.equal(add.code, EXIT.ok, add.stderr);
    assert.equal((await team())?.joined, true);
  });

  // Fails if the hub's own computer, given its hub by another address than cloud.json's
  // 127.0.0.1, is told to leave it (its network would lose its hub) instead of that it is
  // that hub; if it is asked or waits for anything, the hub stopped too; or if the same port
  // elsewhere is taken for it.
  it("its own hub by its other address: told so, nothing changed", async (t) => {
    const port = await freePort("127.0.0.1", "::1").catch(() => null);
    if (port === null) return t.skip("no ::1 here");
    const c = await computer(t, "box");
    const listen = ["--listen", `[::1]:${port}`, "--admin", "julian", "--same-user"];
    const r = await c.cli(["hub", "start", ...listen, "--passphrase-file", c.passFile]);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const was = cloudOf(c);
    const own = async () => {
      const hosts = ["[::1]", "127.0.0.1", "127.0.0.2", "127.1.2.3", "localhost"];
      for (const address of hosts.map((h) => `${h}:${port}`)) {
        const j = await c.cli(["device", "join", "--lan", address, "--account", "lan:julian"]);
        assert.equal(j.code, EXIT.ok, j.stderr);
        assert.match(j.stdout, /this computer is that hub.*nothing changed/);
      }
    };
    await own();
    assert.equal((await c.cli(["hub", "stop"])).code, EXIT.ok);
    await own();
    const other = await c.cli([
      "device",
      "join",
      "--lan",
      `192.0.2.7:${port}`,
      "--account",
      "lan:x",
    ]);
    assert.equal(other.code, EXIT.error);
    assert.match(other.stderr, /has a hub of its own/);
    const next = await c.cli([
      ...["device", "join", "--lan", `127.0.0.1:${port + 1}`, "--account", "lan:x"],
    ]);
    assert.match(next.stderr, /has a hub of its own/, "another port here: not this hub");
    assert.equal(cloudOf(c), was);
  });
});
