// What only a real dsh shows (4.11 "dsh"): its own events, its session's fields, its codes. The
// stand-in (fake-dsh.ts) had some of them wrong, and its tests passed (#867, #870). Run by hand,
// and before a release, where BL_TEST_DSH names a dsh 0.3 with pnpm beside it:
//
//   npm install --global --prefix <dir> @deepseek-ai/dsh@<version> pnpm@10
//   BL_TEST_DSH=<dir>/bin/dsh node --test ... test/e2e/real-dsh.test.ts
//
// No login and no quota: the model is played on loopback, and dsh reaches nothing else
// (real-dsh.ts).

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { devices } from "./devices.ts";
import { DSH, dsh, dshWeb, modelEnv, playedModel, realDsh, refused } from "./real-dsh.ts";
import { localsUp, seat } from "./steps.ts";

const KEY = { DEEPSEEK_API_KEY: "made-up" };

/** Of each test, not of them all: so that each is counted as skipped. */
const skip = DSH === null && "NOT RUN: BL_TEST_DSH names no dsh";

describe("a real dsh, its model played", () => {
  // Fails if dsh, or what it runs, could reach another computer: its person's account, or a
  // registry.
  it("is kept to this computer", { skip }, async (t) => {
    const all = devices(t);
    const box = all.device("box");
    const model = await playedModel(t);
    const reach = async (url: string) => {
      const script = `fetch(${JSON.stringify(url)}).then((r) => console.log(r.status), (e) => console.log(e.cause?.message))`;
      return (await dsh(box, ["--run-node", "-e", script])).stdout.trim();
    };
    assert.equal(await reach(`${model.url}/v1/messages`), "200");
    // An address for documentation (RFC 5737), and a name that no one has: nobody's, if it failed.
    assert.match(await reach("https://192.0.2.7/"), /only this computer in these tests/);
    assert.match(await reach("https://dsh.example.test/"), /only this computer in these tests/);
    assert.deepEqual([...new Set(refused(box))].sort(), ["192.0.2.7", "dsh.example.test"]);
    all.done();
  });

  // Fails if a seat that has no way to a model is said to be started, or its message to be handed
  // over; if status or doctor does not say why; or if the message, once there is a key, does not
  // come, or comes twice.
  it("nobody signed in: said, and the message waits; then it comes, once", {
    skip,
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const model = await playedModel(t);
    const heardOf = (word: string) => model.heard.filter((m) => m.includes(word));
    const box = all.device("box");
    realDsh(box);
    const work = join(box.userHome, "work");
    mkdirSync(work);
    await dsh(box, ["--profile", "batolin", "--from-default-profile", "sdk"]);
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
        seats: [
          declared("no-key", "deepseek-official"),
          declared("no-sign-in", "deepseek-account"),
        ],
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
  });

  // Fails if a session open in dsh is listed without its title or its directory; if a new title is
  // not the one listed next; if the one chosen by its title cannot be given a seat; or if the title
  // of one that is no seat is in a file of batolin's.
  it("sessions open in it: listed by title and directory, asked anew, kept nowhere", {
    skip,
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const model = await playedModel(t, { payroll: "Fix the payroll export", 中文: "整理中文指南" });
    const box = all.device("box");
    const env = { ...modelEnv(model.url), ...KEY };
    await dsh(box, ["--profile", "web", "--dump-config"], env);
    const dshHome = join(box.userHome, ".dsh");
    box.configure({ adapters: { dsh: { env: { DSH_HOME: dshHome } } } });
    await localsUp(all, [box]);
    await box.ok(["line", "init", "team"]);
    await box.ok(["account", "add", dshHome, "--host", "dsh", "--profile", "web", "--yes"]);
    // The plugin finds batolin where a person's is: told here, as the test's is elsewhere.
    const web = await dshWeb(all, box, { ...env, BATOLIN_HOME: box.home });
    const open = async (text: string) => {
      const { sessionId } = await web.call("session/create", { cwd: box.userHome });
      await web.call("session/prompt", {
        ...{ requestId: text, sessionId, mode: "queue" },
        content: [{ type: "text", text }],
      });
      return sessionId as string;
    };
    const [payroll, guide] = [await open("fix the payroll export"), await open("把中文指南理一遍")];
    interface Listed {
      session_id: string;
      session_name: string | null;
      cwd: string | null;
      seat: { line: string; seat: string } | null;
    }
    const listed = async (id: string) =>
      (await box.json<{ sessions: Listed[] }>(["session", "ls"])).sessions.find(
        (s) => s.session_id === id,
      );
    const titled = (id: string, title: string) =>
      all.wait(`${title}, in session ls`, async () => {
        const s = await listed(id);
        return s?.session_name === title ? s : null;
      });
    assert.equal((await titled(payroll, "Fix the payroll export")).cwd, box.userHome);
    assert.equal((await titled(guide, "整理中文指南")).cwd, box.userHome);
    await web.call("session/rename", { sessionId: guide, title: "The guide, second try" });
    await titled(guide, "The guide, second try");
    await box.ok(["seat", "register", "team:dev"]);
    await box.ok(["seat", "rebind", "dev", payroll, "--line", "team"]);
    assert.deepEqual((await listed(payroll))?.seat, { line: "team", seat: "dev" });
    const files = readdirSync(box.home, { recursive: true, encoding: "utf8" })
      .map((f) => join(box.home, f))
      .filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile() === true);
    for (const title of ["整理中文指南", "The guide, second try"]) {
      const kept = files.filter((f) => readFileSync(f).includes(Buffer.from(title)));
      assert.deepEqual(kept, [], title);
    }
    all.done();
  });
});
