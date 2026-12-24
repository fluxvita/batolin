// Whether a sandboxed seat's session reaches batolin, and why not (4.11, 4.14, decision 0044;
// local/seat-access.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  needsEndpoint,
  ownOnly,
  type SandboxedLaunch,
  SeatAccess,
} from "../src/local/seat-access.ts";
import type { NoEndpoint } from "../src/local/seat-endpoints.ts";

function rig(over: { platform?: NodeJS.Platform; start?: NoEndpoint } = {}) {
  const open = new Map<string, string>();
  const shared = new Set<string>();
  const closed: string[] = [];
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
    needs: (host, mode) => host === "codex" && mode !== "danger-full-access",
    ownOnly: (line) => !shared.has(line),
    platform: over.platform ?? "darwin",
    onClosed: (l, why) => closed.push(`${l.line}/${l.seat} ${why}`),
    onFailed: (l, cause) => failed.push(`${l.line}/${l.seat} ${cause}`),
  });
  const l = (launch: string, more: Partial<SandboxedLaunch> = {}): SandboxedLaunch => ({
    ...{ launch, line: "own", seat: "coder", kind: "codex", permission_mode: null, options: {} },
    ...more,
  });
  return { access, open, shared, closed, failed, l };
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

// Fails if somebody joins the line and the session can still send there, a seat elsewhere is cut
// off with it, or it is let back in before its next launch.
test("somebody joins the line: closed at once, until the next launch", () => {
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
  shared.clear();
  access.recheck("team");
  assert.equal(access.open(l("L1", { line: "team" }))?.blocked, "collaborators");
  access.keep(["L2", "L3", "L4"]);
  assert.equal(access.open(l("L4", { line: "team" }))?.blocked, null);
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
  assert.equal(needsEndpoint(modes, "read-only"), true);
  assert.equal(needsEndpoint(modes, null), true);
  assert.equal(needsEndpoint(modes, "danger-full-access"), false);
  for (const none of [undefined, []]) {
    for (const mode of [null, "read-only"]) assert.equal(needsEndpoint(none, mode), false);
  }
});

// Fails if a line on the cloud not pulled yet, or one that does not say whose it is, passes for
// one's own; or one with collaborators, or another's, does.
test("whose a line is: one's own only when that is known", () => {
  type Line = { view?: string; owner: string | null; collaborators: object[] };
  const own = (joined: boolean, cached: Line | null) =>
    ownOnly({ isJoined: () => joined, get: () => cached } as never, "team");
  assert.equal(own(false, null), true, "only here");
  assert.equal(own(true, { view: "owner", owner: "corp:alice", collaborators: [] }), true);
  assert.equal(own(true, null), false, "not pulled yet");
  assert.equal(own(true, { owner: null, collaborators: [] }), false, "does not say");
  assert.equal(own(true, { view: "owner", owner: "corp:alice", collaborators: [{}] }), false);
  assert.equal(own(true, { view: "collaborator", owner: "corp:bob", collaborators: [] }), false);
});
