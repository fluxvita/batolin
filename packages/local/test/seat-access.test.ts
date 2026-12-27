// Whether a sandboxed seat's session reaches batolin, and why not (4.11, 4.14, decision 0044;
// local/seat-access.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedFinding, blockedNote } from "../src/cli/reply-blocked.ts";
import {
  needsEndpoint,
  othersOn,
  type SandboxedLaunch,
  SeatAccess,
} from "../src/local/seat-access.ts";
import type { NoEndpoint } from "../src/local/seat-endpoints.ts";

function rig(over: { platform?: NodeJS.Platform; start?: NoEndpoint; tool?: string } = {}) {
  const open = new Map<string, string>();
  const shared = new Set<string>();
  const unsure = new Set<string>();
  const closed: string[] = [];
  const reopened: string[] = [];
  const changed: string[] = [];
  const failed: string[] = [];
  let n = 0;
  const access = new SeatAccess({
    endpoints: {
      start: (launch) => {
        if (over.start !== undefined) return over.start;
        open.set(launch, `/s/${++n}.sock`);
        return { path: open.get(launch) as string };
      },
      stop: (launch) => void open.delete(launch),
      path: (launch) => open.get(launch) ?? null,
    },
    needs: (host, mode) =>
      host === over.tool || (host === "codex" && mode !== "danger-full-access"),
    ...(over.tool === undefined ? {} : { forTool: (host) => host === over.tool }),
    others: (line) => (unsure.has(line) ? null : shared.has(line)),
    platform: over.platform ?? "darwin",
    onClosed: (l, why) => closed.push(`${l.line}/${l.seat} ${why}`),
    onReopened: (l) => reopened.push(`${l.line}/${l.seat}`),
    onChanged: (host) => changed.push(host),
    onFailed: (l, cause) => failed.push(`${l.line}/${l.seat} ${cause}`),
  });
  const l = (launch: string, more: Partial<SandboxedLaunch> = {}): SandboxedLaunch => ({
    ...{ launch, line: "own", seat: "coder", kind: "codex", permission_mode: null, options: {} },
    ...more,
  });
  return { access, open, shared, unsure, closed, reopened, changed, failed, l };
}
const option = (batolin_socket: string) => ({ options: { batolin_socket } });

// Fails if a sandboxed seat gets none on a line of one's own, or one is opened for a seat that
// reaches batolin as it is.
test("on a line of one's own: an endpoint, the same for each batch", () => {
  const { access, open, l } = rig();
  const first = access.open(l("L1"));
  assert.deepEqual(first, { socket: "/s/1.sock", blocked: null });
  assert.deepEqual(access.open(l("L1")), first);
  assert.equal(access.open(l("L2", { permission_mode: "danger-full-access" })), null);
  assert.equal(access.open(l("L3", { kind: "dsh" })), null);
  assert.deepEqual([...open.keys()], ["L1"]);
});

// Fails if one is opened where other people are, or it is not known that there are none, unless the
// declaration says so; or one is where it says not to.
test("with other people on the line: none, but where the seat's declaration allows it", () => {
  const { access, shared, open, l } = rig();
  shared.add("team");
  const team = { line: "team" };
  assert.deepEqual(access.open(l("L1", team)), { socket: null, blocked: "collaborators" });
  assert.equal(access.open(l("L2", { ...team, ...option("allow") }))?.blocked, null);
  assert.deepEqual(access.open(l("L3", option("deny"))), { socket: null, blocked: "declared" });
  // A word that is neither is the default, never more.
  assert.equal(access.open(l("L4", { ...team, ...option("yes") }))?.blocked, "collaborators");
  assert.deepEqual([...open.keys()], ["L2"]);
  assert.deepEqual(
    ["L1", "L2", "L3", "L9"].map((x) => access.blocked(x)),
    [...["collaborators", null, "declared", null]],
  );
});

// Fails if one is open where it has not been measured, whatever is declared, or why there is none
// is not said.
test("where it cannot be: the reason", () => {
  const linux = rig({ platform: "linux" });
  assert.equal(linux.access.open(linux.l("L1", option("allow")))?.blocked, "platform");
  const long = rig({ start: { blocked: "socket_path" } });
  assert.deepEqual(long.access.open(long.l("L1")), { socket: null, blocked: "socket_path" });
  assert.deepEqual(long.failed, []);
  // Told once with its cause, and tried again at the next launch only.
  const broken = rig({ start: { blocked: "socket_failed", cause: "no room" } });
  for (let i = 0; i < 2; i++) {
    const got = broken.access.open(broken.l("L1"));
    assert.deepEqual(got, { socket: null, blocked: "socket_failed" });
  }
  assert.deepEqual(broken.failed, ["own/coder no room"]);
  broken.access.open(broken.l("L2"));
  assert.equal(broken.failed.length, 2);
});

// Fails if somebody joins the line and the session can still send there, or a seat elsewhere is cut
// off with it.
test("somebody joins the line: closed at once", () => {
  const { access, shared, open, closed, l } = rig();
  access.open(l("L1", { line: "team" }));
  access.open(l("L2"));
  access.open(l("L3", { line: "team", seat: "free", ...option("allow") }));
  access.recheck("team");
  assert.deepEqual(closed, []);
  shared.add("team");
  shared.add("own");
  access.recheck("team");
  access.recheck("team");
  assert.deepEqual(closed, ["team/coder collaborators"]);
  assert.deepEqual([...open.keys()], ["L2", "L3"]);
});

// Fails if the seat stays unable to answer once nobody else is on its line (#989), or can before that
// is known; if it is not told, or is told twice; if an endpoint is there before its next batch asks
// for one; if one that is refused for another reason is let in with it; or if it stays open when
// somebody joins again.
test("the others have left: back from the next batch on, once that is known", () => {
  const { access, shared, unsure, open, closed, reopened, changed, l } = rig();
  const team = { line: "team" };
  access.open(l("L1", team));
  access.open(l("L2", { ...team, seat: "denied", ...option("deny") }));
  shared.add("team");
  access.recheck("team");
  // One started while they were there never had any.
  assert.equal(access.open(l("L3", { ...team, seat: "late" }))?.blocked, "collaborators");
  const before = changed.length;
  // The list there is still names them (one of several has left, or the hub is not reached and the
  // list is the one from before): however often it is looked at.
  access.recheck("team");
  access.recheck("team");
  assert.deepEqual([access.blocked("L1"), reopened, changed.length], ["collaborators", [], before]);
  // Not known who is there: as it was, for the reason it was.
  shared.clear();
  unsure.add("team");
  access.recheck("team");
  assert.deepEqual(
    ["L1", "L2", "L3"].map((x) => access.blocked(x)),
    ["collaborators", "declared", "collaborators"],
  );
  assert.deepEqual([open.size, reopened, changed.length], [0, [], before]);
  unsure.clear();
  access.recheck("team");
  access.recheck("team");
  assert.deepEqual(
    ["L1", "L2", "L3"].map((x) => access.blocked(x)),
    [null, "declared", null],
  );
  assert.deepEqual(reopened, ["team/coder", "team/late"], "each once");
  assert.equal(changed.length, before + 1, "its host's adapter is told anew");
  assert.equal(open.size, 0, "none before the next batch");
  assert.equal(access.open(l("L1", team))?.blocked, null);
  assert.deepEqual([...open.keys()], ["L1"]);
  shared.add("team");
  access.recheck("team");
  assert.equal(open.size, 0);
  // The one that never had an endpoint too: it had been told that it can answer.
  assert.deepEqual(closed, [
    ...["team/coder collaborators", "team/coder collaborators", "team/late collaborators"],
  ]);
  assert.equal(access.blocked("L3"), "collaborators");
});

// Fails if the endpoint of one that is over stays, or a live one's goes.
test("over: closed", () => {
  const { access, open, l } = rig();
  access.open(l("L1"));
  access.open(l("L2"));
  access.keep(["L2"]);
  assert.deepEqual([...open.keys()], ["L2"]);
});

// Fails if a seat with no mode written is taken for one that reaches batolin as it is, by a host
// that has sandboxes; or a host without any, or a mode without one, is given an endpoint.
test("which seats need one: by the modes the host declares", () => {
  const modes = ["read-only", "workspace-write"];
  assert.equal(needsEndpoint(modes, "read-only", "open"), true);
  assert.equal(needsEndpoint(modes, "danger-full-access", "read-only"), false);
  // None written: by the host's own, or, that not known, as if it were one of them.
  assert.equal(needsEndpoint(modes, null, "read-only"), true);
  assert.equal(needsEndpoint(modes, null, "danger-full-access"), false);
  assert.equal(needsEndpoint(modes, null, undefined), true);
  for (const none of [undefined, []]) {
    for (const mode of [null, "read-only"]) {
      assert.equal(needsEndpoint(none, mode, undefined), false);
    }
  }
});

// Fails if a line shared with one's own other computer is taken for one with other people on it: the
// session told so, or cut off for good; or, while it is not known, one is open.
test("a line joined and not pulled yet: none meanwhile, nothing said, and back when one's own", () => {
  const { access, open, unsure, shared, closed, changed, l } = rig();
  access.open(l("L1", { line: "team" }));
  unsure.add("team");
  access.recheck("team");
  assert.deepEqual([open.size, closed], [0, []]);
  assert.equal(access.open(l("L1", { line: "team" }))?.blocked, "line_pending");
  assert.equal(access.blocked("L1"), "line_pending");
  unsure.clear();
  access.recheck("team");
  assert.equal(access.blocked("L1"), null);
  assert.deepEqual(access.open(l("L1", { line: "team" })), { socket: "/s/2.sock", blocked: null });
  // Not one's own after all: said now, once, to the session that had one.
  unsure.add("team");
  access.open(l("L2", { line: "team", seat: "never" }));
  access.recheck("team");
  unsure.clear();
  shared.add("team");
  access.recheck("team");
  access.recheck("team");
  assert.deepEqual(closed, ["team/coder collaborators"]);
  assert.equal(access.blocked("L2"), "collaborators");
  // Its host's adapter is told anew at each change, and only then: gone, back, gone, for good.
  assert.deepEqual(changed, ["codex", "codex", "codex", "codex"]);
});

// Fails if a line on the cloud not pulled yet, or one that does not say whose it is, passes for
// one's own or for another's; or one with collaborators, or another's, for one's own.
test("who is on a line: other people, nobody else, or not known", () => {
  type Line = { view?: string; owner: string | null; collaborators: object[] };
  const others = (joined: boolean, cached: Line | null, unheard = false) =>
    othersOn(
      { isJoined: () => joined, isUnheard: () => unheard, get: () => cached } as never,
      "team",
    );
  assert.equal(others(false, null), false, "only here");
  assert.equal(others(false, null, true), null, "another hub, which has not said");
  assert.equal(others(true, { view: "owner", owner: "corp:alice", collaborators: [] }), false);
  assert.equal(others(true, null), null, "not pulled yet");
  assert.equal(others(true, { owner: null, collaborators: [] }), null, "does not say");
  assert.equal(others(true, { view: "owner", owner: "corp:alice", collaborators: [{}] }), true);
  assert.equal(others(true, { view: "collaborator", owner: "corp:bob", collaborators: [] }), true);
});

// Fails if a seat whose only way is batolin's tool gets none where it is not in a sandbox; or one in
// a sandbox gets one there with it; or other people on the line count for less.
test("for batolin's tool (seat_socket_for): on any system with such sockets, the rest as before", () => {
  const { access, shared, l } = rig({ platform: "linux", tool: "opencode" });
  const kind = "opencode";
  assert.equal(access.open(l("L1", { kind }))?.blocked, null);
  assert.equal(access.open(l("L2"))?.blocked, "platform");
  shared.add("team");
  assert.equal(access.open(l("L3", { kind, line: "team" }))?.blocked, "collaborators");
  assert.equal(access.open(l("L4", { kind, ...option("deny") }))?.blocked, "declared");
  // A local process that does not know the word does as for a sandbox.
  const old = rig({ platform: "linux" });
  assert.equal(old.access.open(old.l("L1"))?.blocked, "platform");
  const none = rig({ platform: "win32", tool: "opencode" });
  assert.equal(none.access.open(none.l("L1", { kind }))?.blocked, "platform");
});

// Fails if a seat of such a host is told of a sandbox it does not have, or it is left out that what
// it can read goes out with an answer.
test("why such a seat cannot answer, in its own words", () => {
  for (const why of ["platform", "collaborators", "declared", "socket_path", "socket_failed"]) {
    for (const said of [
      blockedNote(why, "en", "opencode"),
      blockedFinding(why, null, "en", "opencode"),
    ]) {
      assert.match(said, /batolin's tool does not work for it/);
      assert.doesNotMatch(said, /sandbox|danger-full-access/);
    }
    assert.doesNotMatch(blockedNote(why, "en", "codex"), /batolin's tool/);
  }
  assert.match(
    blockedFinding("collaborators", null, "en", "opencode"),
    /which can read your files/,
  );
  assert.match(
    blockedFinding("platform", null, "en", "codex"),
    /sandbox is let through on macOS only/,
  );
});
