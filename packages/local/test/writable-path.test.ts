// PATH of a seat whose sandbox writes: nothing its session can write (4.11; local/writable.ts).

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { shortenedChecks } from "../src/cli/commands/doctor.ts";
import { builtinEnv } from "../src/local/builtin-adapters.ts";
import { builtinSeatFacts } from "../src/local/seat-session.ts";
import { absolutePath, NO_BATOLIN, seatEnv } from "../src/local/writable.ts";
import { writeFileSync } from "./helpers.ts";

const facts = builtinSeatFacts("dsh");

function place(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-path-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (...p: string[]) => join(root, ...p);
  for (const d of ["work/bin", "tools/bin", "scratch", "tmp"])
    mkdirSync(at(d), { recursive: true });
  // Temporary directories of its own: on Linux the places of this test are all in /tmp.
  const seat = (entries: string[], more: Record<string, string> = {}, mode: string | null = null) =>
    seatEnv(
      "dsh",
      { argv: ["/x/dsh"], cwd: at("work"), permission_mode: mode },
      { TMPDIR: at("scratch"), PATH: entries.join(":"), ...more },
      { facts, entryDir: at("work/data"), hostExe: null, tmp: at("tmp") },
    );
  return { at, seat };
}

/** As recorded, for a seat that finds no batolin. */
const listed = (entries: string[]) =>
  `${entries.map((e) => (e === "" ? "(an empty entry)" : e)).join(", ")}; ${NO_BATOLIN}`;

describe("PATH of a seat whose sandbox writes", () => {
  // Fails if an entry in the working directory or a temporary one stays, one that depends on where
  // it is looked up from does, one not made yet does, or another, or the order, is touched.
  it("without what its session can write, and what is not absolute", (t) => {
    const { at, seat } = place(t);
    const bad = [
      ...["", "bin", "./node_modules/.bin", "."],
      ...[at("work"), at("work/bin"), at("work/not/yet"), `${at("tools")}/../work/bin`],
      ...[at("tmp"), at("tmp/not-yet-there"), at("scratch/x")],
    ];
    const good = [at("tools/bin"), "/usr/bin", at("work-tools"), at("nowhere"), "/bin"];
    const mixed = [...bad.slice(0, 5), ...good.slice(0, 2), ...bad.slice(5), ...good.slice(2)];
    const { env, left } = seat(mixed);
    assert.deepEqual(env["PATH"]?.split(":"), good);
    assert.equal(left, listed(bad));
    for (const k of ["TMP", "TEMP"]) {
      // One the session may make itself; another that is not there either is no part of it.
      const kept = `${at("nowhere")}:/bin`;
      assert.equal(seat([at("other"), kept], { [k]: at("other") }).env["PATH"], kept);
    }
  });

  // Fails if a link into the working directory, one that lies in it (the session can turn it), or
  // the same directory in other capitals stays.
  it("by the directories themselves, links on the way too", (t) => {
    const { at, seat } = place(t);
    symlinkSync(at("work/bin"), at("into"));
    symlinkSync("../tools/bin", at("work/out"));
    symlinkSync(at("work/out"), at("through"));
    symlinkSync(at("tools"), at("fine"));
    // Up from where the link leads, not from where it lies.
    symlinkSync(at("work/bin"), at("tools/deep"));
    const bad = [at("into"), at("work/out"), at("through"), `${at("tools/deep")}/../bin`];
    // Links one after another, the last of which leads there.
    symlinkSync(at("into"), at("first"));
    symlinkSync(at("first"), at("zeroth"));
    bad.push(at("zeroth"));
    if (existsSync(at("WORK"))) bad.push(at("WORK/bin"));
    const good = [at("fine/bin"), "/bin"];
    assert.deepEqual(seat([...bad, ...good]), {
      env: { TMPDIR: at("scratch"), PATH: good.join(":") },
      left: listed(bad),
    });
  });

  // Fails if a loop of links hangs it, or nothing left makes PATH empty.
  it("nothing left: the system's own", (t) => {
    const { at, seat } = place(t);
    symlinkSync(at("b"), at("work/a"));
    symlinkSync(at("work/a"), at("b"));
    assert.equal(seat([at("b"), ""]).env["PATH"], "/usr/bin:/bin");
    assert.equal(seat([""]).env["PATH"], "/usr/bin:/bin");
  });

  // Fails if a seat that writes nothing, has no sandbox or is another host's loses its tools.
  it("others: as it was", (t) => {
    const { at, seat } = place(t);
    const entries = ["", "bin", at("work/bin"), "/bin"];
    for (const mode of ["read-only", "danger-full-access"]) {
      assert.equal(seat(entries, {}, mode).env["PATH"], entries.join(":"));
    }
    assert.equal(seat(entries, {}, "workspace-write").env["PATH"], "/bin");
    const start = { argv: ["x"], cwd: at("work"), permission_mode: null };
    const o = { facts, entryDir: at("tools"), hostExe: null, tmp: at("tmp") };
    const path = { PATH: entries.join(":") };
    const other = { ...o, facts: builtinSeatFacts("claude-code") };
    assert.deepEqual(seatEnv("claude-code", start, path, other), { env: path, left: "" });
    assert.deepEqual(seatEnv("dsh", start, { A: "1" }, o), { env: { A: "1" }, left: "" });
    // Codex reads only when no mode is written.
    const codex = { ...o, facts: builtinSeatFacts("codex") };
    assert.equal(seatEnv("codex", start, path, codex).left, "");
    const writes = { ...start, permission_mode: "workspace-write" };
    assert.match(seatEnv("codex", writes, path, codex).env["PATH"] ?? "", /^\/bin(:|$)/);
  });

  // Fails if an adapter still looks a host up from the directory batolin was first run in.
  it("an adapter's: absolute entries only", () => {
    assert.equal(absolutePath(":bin:/opt/x:./y:/bin:"), "/opt/x:/bin");
    assert.equal(absolutePath(""), "/usr/bin:/bin");
    const env = { PATH: "bin:/bin", A: "1" };
    const base = { A: "1", BATOLIN_HOME: "/data" };
    assert.deepEqual(builtinEnv({ home: "/data", env }), { ...base, PATH: "/bin" });
    assert.deepEqual(builtinEnv({ home: "/data", env: { A: "1" }, hostExe: "/x/dsh" }), {
      ...base,
      BATOLIN_HOST_EXE: "/x/dsh",
    });
  });

  // Fails if doctor says an older start's, or not what to do about it.
  it("doctor: the last start's, with the way out", () => {
    const e = (ts: string, message: string) => ({
      ...{ ts, type: "degraded", line: "ops", seat: "bot" },
      ...{ reason: "path_shortened", message },
    });
    const all = [e("2026-12-02", "/w/new"), e("2026-12-01", "/w/old")];
    const found = shortenedChecks("en", all);
    assert.equal(found.length, 1);
    assert.equal(found[0]?.level, "info");
    assert.match(found[0]?.message ?? "", /^seat bot on line ops .*: \/w\/new; .*pnpm exec/);
    // Nothing left out since: nothing said.
    assert.deepEqual(shortenedChecks("en", [...all, e("2026-12-03", "")]), []);
  });

  // Fails if a seat that no longer finds batolin does not get its fixed entry, last; gets it where
  // its session can write, or without need; or is not warned of when it cannot answer.
  it("batolin itself not found on what is left: its fixed entry, or a warning", (t) => {
    const { at } = place(t);
    mkdirSync(at("data/bin"), { recursive: true });
    mkdirSync(at("work/data"));
    for (const f of ["work/bin", "tools/bin", "data/bin", "work/data"]) {
      writeFileSync(at(f, "batolin"), "");
      chmodSync(at(f, "batolin"), 0o755);
    }
    const [inWork, tools, entry] = [at("work/bin"), at("tools/bin"), at("data/bin")];
    const got = (entries: string[], entryDir = entry, argv0 = "dsh", hostExe?: string) => {
      const start = { argv: [argv0], cwd: at("work"), permission_mode: null };
      const env = { PATH: entries.join(":") };
      const r = seatEnv("dsh", start, env, {
        facts,
        entryDir,
        hostExe: hostExe ?? null,
        tmp: at("tmp"),
      });
      return [r.env["PATH"], r.left];
    };
    assert.deepEqual(got(["/nowhere"]), ["/nowhere", ""], "nothing left out: as it was");
    assert.deepEqual(got([inWork, tools]), [tools, inWork]);
    assert.deepEqual(got([inWork, "/nowhere"]), [`/nowhere:${entry}`, inWork]);
    const mute = `${inWork}; ${NO_BATOLIN}`;
    assert.deepEqual(got([inWork, "/nowhere"], at("work/data")), ["/nowhere", mute]);
    // A colon in its path would split it.
    mkdirSync(at("odd:data"));
    writeFileSync(at("odd:data/batolin"), "");
    chmodSync(at("odd:data/batolin"), 0o755);
    assert.deepEqual(got([inWork, "/nowhere"], at("odd:data")), ["/nowhere", mute]);
    // No entry made there yet.
    assert.equal(got([inWork, "/nowhere"], at("data"))[1], mute);
    // Its host's directory comes first, for the bare name only.
    const dsh = join(tools, "dsh");
    assert.deepEqual(got([inWork, "/x"], entry, "dsh", dsh), ["/x", inWork]);
    assert.deepEqual(got([inWork, "/x"], entry, "/x/dsh", dsh), [`/x:${entry}`, inWork]);
    const event = { ts: "2026-12-02", type: "degraded", line: "ops", seat: "bot" };
    const [f] = shortenedChecks("en", [{ ...event, reason: "path_shortened", message: mute }]);
    assert.equal(f?.level, "warning");
    assert.match(f?.message ?? "", /cannot answer them: give it a working directory/);
  });
});
