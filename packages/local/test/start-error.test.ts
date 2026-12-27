import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runBatch as acp } from "../src/adapters/acp/batch.ts";
import { runBatch as antigravity } from "../src/adapters/antigravity/batch.ts";
import { runBatch as codex } from "../src/adapters/codex/batch.ts";
import { runBatch as dsh } from "../src/adapters/dsh/batch.ts";
import { startFailure } from "../src/cli/text.ts";
import { removeTree } from "./helpers.ts";

// A seat whose directory is gone, or whose host's program is (4.8, #944): Node.js has one error for
// both, and a person has to be told which it is. Each adapter's own way to start its host.

const ID = "0b8f5f0e-3c1d-4b52-9a55-0f7f5b1c2d3e";
type Start = (exe: string, cwd: string) => Promise<{ error: string | null }>;
const COMMON = { env: { PATH: "/usr/bin:/bin" }, prompt: "hello", timeoutMs: 20_000 };
const STARTS: Record<string, Start> = {
  dsh: (exe, cwd) =>
    dsh({
      ...{ ...COMMON, exe, cwd, sessionId: `session-${ID}`, first: true },
      ...{ provider: "example", model: "example", permissionMode: null },
    } as unknown as Parameters<typeof dsh>[0]),
  codex: (exe, cwd) =>
    codex({ ...COMMON, exe, cwd, resume: null, sandbox: "read-only", model: null }),
  acp: (exe, cwd) => acp({ ...COMMON, exe, cwd, resume: null, version: "0" }),
  antigravity: (exe, cwd) =>
    antigravity({ ...COMMON, exe, cwd, conversation: null } as unknown as Parameters<
      typeof antigravity
    >[0]),
};

describe("a host that cannot be started", () => {
  const here = realpathSync(mkdtempSync(join(tmpdir(), "bl-start-")));
  process.once("exit", () => removeTree(here));
  const gone = join(here, "gone");
  for (const [name, start] of Object.entries(STARTS)) {
    // Fails if a directory that is not there is told as a program that is not, or the other way
    // round.
    it(`${name}: which of the two is missing`, async () => {
      const noDir = await start(process.execPath, gone);
      assert.equal(noDir.error, `its directory ${gone} does not exist`);
      const noProgram = await start(join(here, "no-program"), here);
      assert.match(noProgram.error ?? "", /^spawn \S*no-program ENOENT$/);
      const neither = await start(join(here, "no-program"), gone);
      assert.equal(neither.error, `its directory ${gone} does not exist`);
    });
  }

  // Fails if whoever reads Chinese gets that sentence in English, or a path other than the seat's.
  it("status and doctor: in the person's language", () => {
    const l = { at: "2026-12-27T01:00:00.000Z", code: "start_failed", reason: "not_started" };
    const message = `its directory ${gone} does not exist`;
    const said = (language: "en" | "zh", m: string) =>
      startFailure({ ...l, message: m }, "dev", "team", language) ?? "";
    assert.ok(said("en", message).includes(`not_started: ${message}`));
    assert.ok(said("zh", message).includes(`not_started: 它的目录 ${gone} 不存在`));
    assert.ok(said("zh", "its directory was full").includes("its directory was full"));
    const exe = join(here, "its program", "opencode");
    const notThere = `its program ${exe} is not there`;
    assert.ok(said("en", notThere).includes(`not_started: ${notThere}`));
    assert.ok(said("zh", notThere).includes(`not_started: 它的程序 ${exe} 不在那里`));
    const why = (a: string, b: string) =>
      `its program ${a} does not run: ${b} --version in a terminal shows why`;
    assert.ok(said("en", why(exe, exe)).includes(why(exe, exe)));
    const zh = `它的程序 ${exe} 跑不起来。在终端里执行 ${exe} --version，看是什么原因`;
    assert.ok(said("zh", why(exe, exe)).includes(zh));
    // Two that are not the same: none of these sentences, so left as it is.
    assert.ok(said("zh", why("/a/b", "/a/c")).includes(why("/a/b", "/a/c")));
  });
});
