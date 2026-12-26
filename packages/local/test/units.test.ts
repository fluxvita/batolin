import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FrameDecoder } from "@fluxvita/batolin-protocol/frame.ts";
import { withoutSessionVariables } from "../src/env.ts";
import { table } from "../src/render.ts";
import { ulid } from "../src/ulid.ts";
import { assertNotRoot, ps } from "./helpers.ts";

describe("units", () => {
  // Fails if ids generated in the same millisecond, or after a clock step back, do not sort in
  // order.
  it("ulid is monotonic", () => {
    const t = Date.now();
    const ids = [ulid(t), ulid(t), ulid(t), ulid(t - 1000), ulid(t + 1)];
    assert.deepEqual([...ids].sort(), ids);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  // Fails if frames split across chunks are mangled, or an oversized frame is not cut off.
  it("frame decoder reassembles and enforces the limit", () => {
    const frames: (string | null)[] = [];
    let overflowed = false;
    const d = new FrameDecoder(
      10,
      (f) => frames.push(f),
      () => {
        overflowed = true;
      },
    );
    d.push(Buffer.from("ab"));
    d.push(Buffer.from("c\nde\n中"));
    d.push(Buffer.from("文\n"));
    assert.deepEqual(frames, ["abc", "de", "中文"]);
    d.push(Buffer.from("01234567890"));
    assert.equal(overflowed, true);
    d.push(Buffer.from("x\n"));
    assert.deepEqual(frames, ["abc", "de", "中文"], "nothing is decoded after an overflow");
  });

  // Fails if columns are not aligned to the widest cell, or trailing spaces are kept.
  it("table aligns columns", () => {
    assert.equal(
      table(
        ["NAME", "STATE"],
        [
          ["a", "idle"],
          ["longer", "x"],
        ],
      ),
      "NAME    STATE\na       idle\nlonger  x\n",
    );
    // By the columns a terminal gives them: a Chinese character takes two.
    assert.equal(
      table(
        ["NAME", "STATE"],
        [
          ["登录页", "idle"],
          ["longer", "x"],
        ],
      ),
      "NAME    STATE\n登录页  idle\nlonger  x\n",
    );
  });

  // Fails if a per-session host variable survives, or a user's own variable is dropped.
  it("drops the calling session's variables and keeps the user's", () => {
    const env = withoutSessionVariables({
      CLAUDECODE: "1",
      CLAUDE_CODE_CHILD_NOTES_DIR: "/n",
      CLAUDE_CODE_CHILD_SESSION: "1",
      CLAUDE_CODE_SESSION_ID: "s",
      CLAUDE_CODE_MESSAGING_SOCKET: "/x.sock",
      CLAUDE_CODE_MESSAGING_TOKEN: "t",
      CLAUDE_CODE_SESSION_ATTENDED: "0",
      CLAUDE_JOB_DIR: "/j",
      CLAUDE_PID: "1",
      CLAUDE_CONFIG_DIR: "/cfg",
      PATH: "/bin",
    });
    assert.deepEqual(env, { CLAUDE_CONFIG_DIR: "/cfg", PATH: "/bin" });
  });

  // Fails if the guard lets permission tests run as root, or trips for an ordinary user.
  it("the root guard refuses euid 0", (t) => {
    const real = process.geteuid;
    if (real === undefined) return t.skip("no user ids on this platform");
    t.after(() => {
      process.geteuid = real;
    });
    process.geteuid = () => 0;
    assert.throws(() => assertNotRoot(), /must not run as root/);
    process.geteuid = () => 501;
    assertNotRoot();
  });

  // Fails if a ps output over the buffer is truncated silently, or the error carries the
  // output (other processes' environments) into the test log.
  it("ps fails loudly and without its output when it overflows", () => {
    assert.throws(
      () => ps(["-A", "-o", "pid=,command="], 16),
      (err: unknown) =>
        err instanceof Error &&
        /^ps -A -o pid=,command= failed \(ENOBUFS\); its output is not shown$/.test(err.message) &&
        !("stdout" in err) &&
        !("output" in err),
    );
  });
});
