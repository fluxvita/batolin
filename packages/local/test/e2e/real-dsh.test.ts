// What only a real dsh shows, and no other host has (4.11 "dsh"): its sessions' titles. The
// stand-in (fake-dsh.ts) had some of a real one's ways wrong, and its tests passed (#867, #870).
// What every host is asked is in hosts.test.ts, dsh among them (hosts/dsh.ts). Run by hand, and
// before a release, where BL_TEST_DSH names a dsh 0.3 with pnpm beside it:
//
//   npm install --global --prefix <dir> @deepseek-ai/dsh@<version> pnpm@10
//   BL_TEST_DSH=<dir>/bin/dsh node --test ... test/e2e/real-dsh.test.ts
//
// No login and no quota: the model is played on loopback, and dsh reaches nothing else
// (real-dsh.ts).

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { devices } from "./devices.ts";
import { contained } from "./hosts/dsh.ts";
import { DSH, dsh, dshWeb, modelEnv, playedModel } from "./real-dsh.ts";
import { localsUp } from "./steps.ts";

const KEY = { DEEPSEEK_API_KEY: "made-up" };

/** Of each test, not of them all: so that each is counted as skipped. */
const skip = DSH === null && "NOT RUN: BL_TEST_DSH names no dsh";

describe("a real dsh, its model played", () => {
  /** Whether it was seen to reach this computer alone: what is after it is red without. */
  let kept = false;
  it("is kept to this computer", { skip, timeout: 120_000 }, async (t) => {
    await contained(t);
    kept = true;
  });

  // Fails if a session open in dsh is listed without its title or its directory; if a new title is
  // not the one listed next; if the one chosen by its title cannot be given a seat; or if the title
  // of one that is no seat is in a file of batolin's.
  it("sessions open in it: listed by title and directory, asked anew, kept nowhere", {
    skip,
    timeout: 240_000,
  }, async (t) => {
    assert.ok(kept, "not run: it was not seen to be kept to this computer");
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
