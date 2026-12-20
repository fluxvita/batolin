import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { CONFIRM_KEY_FILE } from "../../src/confirm-key.ts";
import { hubDir, hubStatus } from "../../src/hub/lan/control.ts";
import { type Computer, computer } from "./lan-network.ts";

// A device back on the network after its key is replaced (5.11, #231's follow-up): device
// reset-key retires the confirm key with the old device (revoked on the hub, and a public key is
// registered only once), and device join --lan makes a new one under a new passphrase. Through
// the command line, on loopback only.

const NEW_PASS = "a new passphrase, never the old one";

/** `b` joins the hub at `port` as `name` with the passphrase in `passFile`, approved on `a`. */
async function joinTo(a: Computer, b: Computer, port: number, name: string, passFile: string) {
  const approvals: Promise<Record<string, unknown>>[] = [];
  const joined = await b.cli(
    [
      "device",
      "join",
      "--lan",
      `127.0.0.1:${port}`,
      "--account",
      "lan:julian",
      "--name",
      name,
      "--passphrase-file",
      passFile,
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
  assert.ok(await b.connected(), `${name}: ${b.cloudState()}`);
}

/** box's hub (hub start), laptop joined and approved on box. */
async function network(t: TestContext) {
  const box = await computer(t, "box");
  const started = await box.cli([
    "hub",
    "start",
    "--listen",
    "127.0.0.1:0",
    "--admin",
    "julian",
    "--passphrase-file",
    box.passFile,
    "--same-user",
  ]);
  assert.equal(started.code, EXIT.ok, started.stderr);
  assert.ok(await box.connected(), `box: ${box.cloudState()}`);
  const port = (await hubStatus(hubDir(box.home)))?.port as number;
  const laptop = await computer(t, "laptop");
  await joinTo(box, laptop, port, "laptop", laptop.passFile);
  const newPass = join(laptop.home, "..", `${laptop.name}-new-pass`);
  writeFileSync(newPass, `${NEW_PASS}\n`, { mode: 0o600 });
  return { box, laptop, port, newPass };
}

/** Its key replaced: the confirm key retired (kept renamed), none in its place. */
async function resetKey(c: Computer, extra: string[] = []) {
  const reset = await c.cli(["device", "reset-key", "--timeout", "30", "--json", ...extra]);
  assert.equal(reset.code, EXIT.ok, reset.stderr);
  const retired = (
    JSON.parse(reset.stdout.trim().split("\n").at(-1) as string) as {
      confirm_key_retired: string | null;
    }
  ).confirm_key_retired;
  assert.match(String(retired), /^confirm-key\.replaced-/);
  assert.ok(!existsSync(join(c.home, CONFIRM_KEY_FILE)), "no confirm-key.json");
  assert.ok(readdirSync(c.home).includes(retired as string), "the old one kept");
}

/** `c` confirms a proposal with the passphrase in `passFile`: line share, on the spot. */
async function confirmsWith(c: Computer, passFile: string) {
  mkdirSync(join(c.home, "lines", "own"), { recursive: true, mode: 0o700 });
  writeFileSync(join(c.home, "lines", "own", "rules.json"), '{"version": 1}\n', { mode: 0o600 });
  const shared = await c.cli([
    "line",
    "share",
    "own",
    "--passphrase-file",
    passFile,
    "--timeout",
    "15",
  ]);
  assert.equal(shared.code, EXIT.ok, shared.stderr);
}

describe("joining again after device reset-key (5.11)", () => {
  // Fails if a device revoked from another one cannot join again after reset-key: its old
  // confirm key kept as confirm-key.json (never registrable again: refused at the join), or the
  // new one not made under the new passphrase, or not confirming with it once approved.
  it("revoked from another device: reset-key, join with a new passphrase, confirm", {
    timeout: 180_000,
  }, async (t) => {
    const { box, laptop, port, newPass } = await network(t);
    // A leave not with the hub yet (0035): a revoked device has none left to tell it.
    const leavingFile = join(laptop.home, "leaving.json");
    writeFileSync(leavingFile, `${JSON.stringify({ version: 1, lines: ["gone"] })}\n`, {
      mode: 0o600,
    });
    const revoked = await box.cli([
      "device",
      "revoke",
      "laptop",
      "--passphrase-file",
      box.passFile,
      "--timeout",
      "15",
    ]);
    assert.equal(revoked.code, EXIT.ok, revoked.stderr);
    // laptop sees it is revoked (its connection ended with revoked), then replaces its key.
    const seen = await (async () => {
      for (let i = 0; i < 200; i++) {
        if (laptop.cloudState() === "revoked") return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return false;
    })();
    assert.ok(seen, `laptop: ${laptop.cloudState()}`);
    assert.deepEqual(JSON.parse(readFileSync(leavingFile, "utf8")).lines, [], "leaves forgotten");
    await resetKey(laptop);
    await joinTo(box, laptop, port, "laptop", newPass);
    await confirmsWith(laptop, newPass);
  });

  // Fails if a device that replaces its own key (its revocation confirmed on the spot with its
  // old passphrase) cannot join again with a new one and confirm with it.
  it("its own reset-key: join with a new passphrase, confirm", { timeout: 180_000 }, async (t) => {
    const { box, laptop, port, newPass } = await network(t);
    await resetKey(laptop, ["--passphrase-file", laptop.passFile]);
    await joinTo(box, laptop, port, "laptop", newPass);
    await confirmsWith(laptop, newPass);
  });
});
