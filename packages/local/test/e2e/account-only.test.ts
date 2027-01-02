import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { LATEST, released, withoutTag } from "./release.ts";

// Only the account named is set up (4.13 `start --account`, #1278), on a computer with two.

// Fails if setting batolin up in the second account, or going back to the release before and
// starting that one, changes a byte of the first one.
it("--account: the default account stays as it is, in the release before too", {
  skip: NOT_AMONG_FEW,
  timeout: 120_000,
}, async (t) => {
  const all = devices(t);
  const box = all.device("box");
  const [own, work] = [".claude", ".claude-work"].map((d) => join(box.userHome, d)) as [
    string,
    string,
  ];
  for (const d of [own, work]) {
    mkdirSync(join(d, "projects"), { recursive: true });
    writeFileSync(join(d, "settings.json"), '{ "model":"x" }');
  }
  const filesOf = (dir: string) =>
    (readdirSync(dir, { recursive: true }) as string[])
      .sort()
      .map((f) => [f, statSync(join(dir, f)).isFile() ? readFileSync(join(dir, f), "utf8") : null]);
  const before = filesOf(own);
  const taken = async () =>
    (
      await box.json<{ configured_accounts: { host: string; config_dir: string }[] }>([
        "local",
        "status",
      ])
    ).configured_accounts.filter((a) => a.host === "claude-code");
  await all.step("the one named, and no other", async () => {
    await box.cli(["start", "--yes", "--account", work]);
    assert.match(readFileSync(join(work, "settings.json"), "utf8"), /hook claude-code/);
    assert.deepEqual((await taken()).length, 1);
    assert.deepEqual(filesOf(own), before);
  });
  for (const [what, src] of withoutTag(LATEST)
    ? []
    : ([
        [LATEST, released(all.root, LATEST)],
        ["this version", null],
      ] as const)) {
    await all.step(`${what} installed and started`, async () => {
      await box.ok(["local", "stop"]);
      box.runs(src);
      await box.cli(["start", "--yes"]);
      assert.deepEqual((await taken()).length, 1);
      assert.deepEqual(filesOf(own), before);
    });
  }
  all.done();
});
