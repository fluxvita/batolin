// dsh, for hosts.test.ts (host.ts). Its program is one named with pnpm beside it, which puts plugins
// in; without that no seat starts, which looks as if nobody were signed in:
//
//   npm install --global --prefix <dir> @deepseek-ai/dsh@<version> pnpm@10
//   BL_TEST_DSH=<dir>/bin/dsh
//
// No login and no quota: real-dsh.ts.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { devices } from "../devices.ts";
import { modelEnv, playedModel, realDsh, refused, dsh as run } from "../real-dsh.ts";
import { localsUp, seat } from "../steps.ts";
import { later, type RealHost } from "./host.ts";

const KEY = { DEEPSEEK_API_KEY: "made-up" };

// Fails if dsh, or what it runs, could reach another computer: its person's account, or a registry.
export async function contained(t: TestContext): Promise<void> {
  const all = devices(t);
  const box = all.device("box");
  const model = await playedModel(t);
  const reach = async (url: string) => {
    const script = `fetch(${JSON.stringify(url)}).then((r) => console.log(r.status), (e) => console.log(e.cause?.message))`;
    return (await run(box, ["--run-node", "-e", script])).stdout.trim();
  };
  assert.equal(await reach(`${model.url}/v1/messages`), "200");
  // An address for documentation (RFC 5737), and a name that no one has: nobody's, if it failed.
  assert.match(await reach("https://192.0.2.7/"), /only this computer in these tests/);
  assert.match(await reach("https://dsh.example.test/"), /only this computer in these tests/);
  assert.deepEqual([...new Set(refused(box))].sort(), ["192.0.2.7", "dsh.example.test"]);
  all.done();
}

// Fails if a seat that has no way to a model is said to be started, or its message to be handed over;
// if status or doctor does not say why; or if the message, once there is a key, does not come, or
// comes twice.
async function notSignedIn(t: TestContext): Promise<void> {
  const all = devices(t);
  const model = await playedModel(t);
  const heardOf = (word: string) => model.heard.filter((m) => m.includes(word));
  const box = all.device("box");
  realDsh(box);
  const work = join(box.userHome, "work");
  mkdirSync(work);
  await run(box, ["--profile", "batolin", "--from-default-profile", "sdk"]);
  const configure = (key: Record<string, string>) => {
    const declared = (name: string, provider: string) => ({
      ...{ line: "team", name, kind: "dsh", run: "on_message" },
      start: {
        ...{ argv: ["dsh", "--profile", "batolin"], cwd: work, permission_mode: "read-only" },
        ...{
          options: { provider, model: "deepseek-flash" },
          env: { ...modelEnv(model.url), ...key },
        },
      },
    });
    box.configure({
      adapters: { dsh: { claim: "launched", env: { DSH_HOME: join(box.userHome, ".dsh") } } },
      seats: [declared("no-key", "deepseek-official"), declared("no-sign-in", "deepseek-account")],
    });
  };
  configure({});
  await localsUp(all, [box]);
  const ops = await seat(box, "ops");
  for (const [name, why] of [
    ["no-key", /not_logged_in: dsh has no API key for this seat's provider/],
    ["no-sign-in", /not_logged_in: dsh is not signed in to DeepSeek/],
  ] as const) {
    await box.ok(["send", name, "-", "--line", "team"], { ...ops, input: `say word-${name}` });
    for (const command of [["status", "team"], ["doctor"]]) {
      await all.wait(`${command[0]} says why ${name} does not start`, async () =>
        // Not a refusal's code alone: doctor ends otherwise when it has a warning.
        why.test((await box.cli(command)).all) ? true : null,
      );
    }
    const queued = await box.json<{ stage: string }[]>(["queue", name, "--line", "team"]);
    assert.deepEqual(
      queued.map((q) => q.stage),
      ["queued"],
      name,
    );
  }
  assert.deepEqual(model.heard, [], "no model was asked");
  configure(KEY);
  const heard = await all.wait("the message that waited, once there is a key", async () => {
    return heardOf("word-no-key")[0] ?? null;
  });
  assert.equal(heard.split("say word-no-key").length, 2, "once");
  await all.wait("nothing more is queued", async () =>
    (await box.json<unknown[]>(["queue", "no-key", "--line", "team"])).length === 0 ? true : null,
  );
  // Another one after it: by then a second time would have come.
  await box.ok(["send", "no-key", "-", "--line", "team"], { ...ops, input: "say word-after" });
  const later = await all.wait("one sent after it", async () => heardOf("word-after")[0] ?? null);
  assert.equal(later.split("say word-no-key").length, 2, "and not again");
  all.done();
}

export const dsh: RealHost = {
  variable: "BL_TEST_DSH",
  contained,
  passed: "0.3.0-rc.5",
  answers: {
    ...{ recognized: later, unchanged: later, "whole way": later, "errors said": later },
    "not signed in": { run: notSignedIn },
  },
};
