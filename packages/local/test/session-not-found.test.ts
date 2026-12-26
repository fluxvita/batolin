// A session in an account batolin does not look in becomes a seat by its marker alone, and nothing
// can be put into it (4.13 "加入", 4.14 `session_not_found`): the session is told as it joins, and
// status and doctor say it. Once its account is taken in, what waited goes in. The local process, the
// Claude Code adapter and the commands are real; the host is played.

import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { HostSession } from "../src/adapters/claude-code/sessions.ts";
import { seatChecks } from "../src/cli/commands/doctor.ts";
import { notTakenIn } from "../src/cli/commands/join.ts";
import { goesIn } from "../src/cli/commands/send.ts";
import { row, type StateObject } from "../src/cli/commands/status.ts";
import { main } from "../src/cli/main.ts";
import { claudeCodeRig, FakeHost } from "./claude-code-rig.ts";
import { ok } from "./world.ts";

/** Sessions open in more accounts than one: each listed only where it is asked for. */
class Accounts extends FakeHost {
  readonly open = new Map<string, HostSession[]>();
  /** The account whose sessions cannot be listed now. */
  unreadable: string | null = null;
  override async list(env: Record<string, string> = {}): Promise<HostSession[]> {
    const dir = env["CLAUDE_CONFIG_DIR"] ?? "";
    if (dir === this.unreadable) throw new Error("no list");
    return this.open.get(dir) ?? [];
  }
}

const session = (sessionId: string, pid: number): HostSession => ({
  ...{ sessionId, pid, kind: "interactive", name: null },
  ...{ status: "idle", state: null, shortId: null },
});

async function rig(t: TestContext) {
  const host = new Accounts();
  const r = await claudeCodeRig(t, () => [], { host });
  const work = join(realpathSync(r.sb.home), "claude work");
  mkdirSync(join(work, "projects"), { recursive: true });
  host.open.set(work, [session("s-review", process.pid)]);
  /** `batolin <argv>` in the session `id` of the account `dir` ("": the default one). */
  const cli = async (id: string, dir: string, argv: string[], input = "") => {
    const [out, err] = [new PassThrough(), new PassThrough()];
    let all = "";
    for (const s of [out, err]) {
      s.on("data", (d: Buffer) => {
        all += d.toString();
      });
    }
    const env = {
      ...{ BATOLIN_HOME: r.sb.home, CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id },
      ...(dir === "" ? {} : { CLAUDE_CONFIG_DIR: dir }),
    };
    const code = await main(argv, { env, stdin: Readable.from([input]), stdout: out, stderr: err });
    return { code, all };
  };
  /** Listed again, by a scan begun after what came before. */
  const scan = async () => {
    await new Promise((done) => setTimeout(done, 5));
    await r.adapter.scanOnce();
  };
  const seat = async (name: string) => (await r.status(name)) as unknown as StateObject;
  return { ...r, host, work, cli, scan, seat };
}

const NOTE = /batolin does not find its session, messages wait/;

describe("a session in an account not taken in", () => {
  // Fails if the session is not told what to do as it joins, or is told that it is merely not
  // remembered; if status or doctor says nothing while its message waits, or gives the directory away; if any of them still says
  // it once the account is taken in; or if the message does not go in then.
  it("said as it joins, by status and by doctor; what waited goes in once it is taken in", async (t) => {
    const r = await rig(t);
    const joined = await r.cli("s-review", r.work, ["join", "default:review"]);
    assert.equal(joined.code, 0, joined.all);
    assert.ok(joined.all.includes(`batolin account add '${r.work}'\n`), joined.all);
    assert.match(joined.all, /then join again.*batolin join default:review\n/);
    assert.doesNotMatch(joined.all, /it is not remembered as this seat/);
    ok(await r.op.request("msg.publish", { subject: "seat.review", body: "Please review" }));
    await r.scan();

    const o = await r.seat("review");
    assert.equal(o["undelivered"], 1);
    // Other seats of this computer can read this too: the fact, never the directory.
    assert.ok(!JSON.stringify(o).includes("claude work"), JSON.stringify(o));
    assert.match(row(o, "en").at(-1) as string, NOTE);
    assert.match(row(o, "zh").at(-1) as string, /batolin 找不到它的会话/);
    const found = seatChecks("en", [o as never]);
    assert.deepEqual(
      found.map((f) => [f.level, f.code]),
      [["warning", "session_not_found"]],
    );
    assert.match(found[0]?.message ?? "", /batolin account add <config directory>/);
    assert.equal(r.host.writes.length, 0);

    ok(
      await r.op.request("account.add", {
        ...{ host: "claude-code", env: { CLAUDE_CONFIG_DIR: r.work } },
      }),
    );
    await r.scan();
    const again = await r.cli("s-review", r.work, ["join", "default:review"]);
    assert.doesNotMatch(again.all, /not taken in|not remembered/, again.all);
    await r.scan();
    const now = await r.seat("review");
    assert.equal(now["session_not_found"], undefined);
    assert.doesNotMatch(row(now, "en").at(-1) as string, NOTE);
    const until = Date.now() + 5000;
    while (r.host.writes.length === 0 && Date.now() < until) await r.scan();
    assert.match(r.host.writes[0]?.text ?? "", /Please review/);
  });

  // Fails if a session that is found, or a seat with none, is said not to be found; if the marker
  // of another reason, one its environment made a seat, is taken for this one; or if it is said
  // before a list begun since could have it.
  // The default account is written nowhere here: it is looked in all the same.
  it("not said of one that is found, that is closed, or that no list was begun for yet", async (t) => {
    const r = await rig(t);
    // One not listed yet, in an account that is taken in: not remembered, but not for its account.
    const early = await r.cli("s-new", "", ["join", "default:new"]);
    assert.match(early.all, /it is not remembered as this seat/);
    assert.doesNotMatch(early.all, /not taken in/);
    r.host.open.set("", [session("s-orch", process.pid)]);
    await r.scan();
    const joined = await r.cli("s-orch", "", ["join", "default:orch"]);
    assert.doesNotMatch(joined.all, /not taken in/, joined.all);
    await r.scan();
    assert.equal((await r.seat("orch"))["session_not_found"], undefined);
    r.host.open.set("", []);
    await r.scan();
    await r.scan();
    const closed = await r.seat("orch");
    assert.deepEqual([closed.state, closed["session_not_found"]], ["stopped", undefined]);
    assert.deepEqual(seatChecks("en", [closed as never]), []);

    await r.cli("s-review", r.work, ["join", "default:review"]);
    assert.equal((await r.seat("review"))["session_not_found"], undefined);
    r.adapter.stop();
  });
});

describe("an account that is taken in, and cannot be listed for the moment", () => {
  // Fails if a session is said not to be found because its own account's list failed: the person
  // would be told to take in what is taken in.
  it("not said until every account is listed", async (t) => {
    const r = await rig(t);
    ok(
      await r.op.request("account.add", {
        ...{ host: "claude-code", env: { CLAUDE_CONFIG_DIR: r.work } },
      }),
    );
    r.host.open.set(r.work, []);
    r.host.unreadable = r.work;
    await r.cli("s-review", r.work, ["join", "default:review"]);
    await r.scan();
    await r.scan();
    assert.equal((await r.seat("review"))["session_not_found"], undefined);
    // Listed again, and without it: now it is so.
    r.host.unreadable = null;
    await r.scan();
    assert.equal((await r.seat("review"))["session_not_found"], true);
  });
});

describe("what a session is told", () => {
  // Fails if one that is no seat reads batolin's own word for it, or not what to do; or if a name
  // that is none comes without one that works, where a small change gives it.
  it("sending without being a seat; a name that is none", async (t) => {
    const r = await rig(t);
    const sent = await r.cli("s-1", "", ["send", "review", "-"], "hello");
    assert.equal(sent.code, 1);
    assert.match(sent.all, /this session is not a seat, .*batolin join <line>:<name>/);
    const named = await r.cli("s-1", "", ["join", "default:Dev"]);
    assert.match(named.all, /not "Dev"; for example: batolin join default:dev/);
    const none = await r.cli("s-1", "", ["join", "default:de v"]);
    assert.match(none.all, /a seat's name has only lowercase letters/);
    assert.doesNotMatch(none.all, /for example/);
  });

  // Fails if a directory's name could run something once pasted, or is left out unsaid.
  it("the command to paste: quoted, or its directory left to be filled in", () => {
    assert.match(notTakenIn("/a/$(b) c", "l:s"), /account add '\/a\/\$\(b\) c'\n/);
    assert.match(notTakenIn("/a/it's", "l:s"), /account add <its directory>\n/);
  });

  // Fails if a mode is printed bare, "now" above all, which reads as delivered already.
  it("send and reply: what comes next", () => {
    const said = ["now", "turn", "passive", "hold", null, "later"].map((mode) =>
      goesIn({ seat: "review", mode }),
    );
    assert.deepEqual(said, [
      "review: accepted, goes in as soon as it can",
      "review: accepted, goes in once it is idle",
      "review: accepted, it sees it at its next turn",
      "review: accepted, kept until it asks for it",
      "review: not accepted (its queue is full)",
      "review: accepted (later)",
    ]);
  });
});
