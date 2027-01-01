import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { otherVersion } from "../src/cli/doctor-lan.ts";
import { remoteWildcardLine, wildcardChecks, wildcardLine } from "../src/cli/doctor-wildcard.ts";
import {
  endingLineText,
  leftLineText,
  stoppedRemovalText,
  undeclaredSeatText,
} from "../src/cli/ending-lines.ts";
import { forYouLine } from "../src/cli/for-you.ts";
import { hostNote, readOnlyFinding } from "../src/cli/host-note.ts";
import { joinRefusedLine } from "../src/cli/joins-refused.ts";
import { blockedFinding, blockedNote } from "../src/cli/reply-blocked.ts";
import { startFailure, waitingForSession } from "../src/cli/text.ts";
import { unclaimedNameLine } from "../src/cli/unclaimed-names.ts";
import type { Language } from "../src/cli/words/catalogue.ts";
import { leftHub } from "../src/local/hub-standing.ts";
import { dayText } from "../src/near-limit.ts";

const NAME = "a （b） c";
const AT = "2026-12-26T01:00:00.000Z";
const failed = { at: AT, reason: "not_found", message: "no such （x） file" };
const session = { host: "claude-code", session_id: "s-1", name: NAME, line: "team", seat: "dev" };
const wild = { prefix: "so", line: "team", kind: "claude-code", argv: ["claude", "-p"], cwd: "/w" };
const grown = { ...wild, max_running: 3, max_names: 9, running: 1, names: ["so-a", "so-b"] };
const hub = {
  ...{ running: true, pid: 1, admin: "lan:alice", storage_unread: false },
  ...{ moved_away: null, handover: null, others: [], allow_idle_sleep: false },
};

/** A hub's directory whose data this batolin knows the form of. */
const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-sharedwords-")));
after(() => rmSync(dir, { recursive: true, force: true }));
for (const file of ["control.db", "relay.db"]) {
  const db = new DatabaseSync(join(dir, file));
  db.exec("CREATE TABLE meta (key TEXT, value TEXT)");
  db.close();
}

/** What each of them says in `language`, of the same made-up things. */
const said = (language: Language): (string | null)[] => {
  const l = language;
  const day = { left: 3, max: 200, resets_at: AT };
  const reasons = [
    ...["superseded", "rebound", "unregistered", "left", "admin", "line_missing"],
    ...["not_allowed", "name_taken", "offline", "newer"],
  ];
  const wrong = ["not_allowed", "line_removed", "no_tool", "name_taken", "offline", "newer"];
  const why = ["declared", "collaborators", "line_pending", "platform", "socket_path"];
  return [
    dayText({ ...day, left: 20, max: 200 } as never, "team", l),
    dayText({ ...day, left: 0 } as never, "team", l),
    dayText({ ...day, left: 0, resets_at: null } as never, "team", l),
    startFailure({ ...failed, reason: "sandbox_covers_configuration" }, "dev", "team", l),
    startFailure({ ...failed, code: "backoff", until: AT }, "dev", "team", l),
    startFailure({ at: AT, code: "start_failed", retry: "on_message" }, "dev", "team", l),
    startFailure({ ...failed, code: "start_failed" }, "dev", "team", l),
    startFailure(
      { ...failed, code: "too_many_restarts", restarts: 5, window_ms: 600_000 },
      ...(["dev", "team", l] as const),
    ),
    waitingForSession(
      { code: "waiting_for_session", session_id: "s-9", since: AT, next_at: AT },
      ...(["dev", "team", l] as const),
    ),
    ...[...why, "socket_failed", "no_tool", "odd"].flatMap((r) => [
      ...["codex", "opencode"].flatMap((host) => [
        blockedFinding(r, null, l, host),
        blockedFinding(r, "EMFILE", l, host),
        blockedNote(r, l, host),
      ]),
    ]),
    ...["retrying", "read_only_for_now", "odd"].map((note) => hostNote({ note, batches: 0 }, l)),
    readOnlyFinding(NAME, { note: "read_only_for_now", batches: 3 }, l),
    endingLineText({ line: "team", by: NAME, clears_at: 1_800_000_000_000 } as never, l),
    endingLineText({ line: "team", by: null, clears_at: 1_800_000_000_000 } as never, l),
    endingLineText({ line: "team", by: null, clears_at: null } as never, l),
    leftLineText({ line: "team", owner: "lan:alice", at: 1_768_464_000 }, l),
    stoppedRemovalText({ line: "team", why: "EACCES", after: "cleared" } as never, l),
    stoppedRemovalText({ line: "team", why: "EACCES", after: "started" } as never, l),
    ...[0, 1, 4].flatMap((queued) =>
      [5, 2_000_000].map((drops_at) =>
        undeclaredSeatText({ line: "team", seat: "dev", queued, drops_at } as never, l, 10),
      ),
    ),
    ...reasons.map((reason) => joinRefusedLine({ ...session, reason } as never, NAME, l)),
    ...reasons.map((reason) =>
      joinRefusedLine({ ...session, name: null, seat: "a b", reason } as never, null, l),
    ),
    ...wrong.map((reason) =>
      unclaimedNameLine({ host: "dsh", name: "team:x", reason } as never, l),
    ),
    unclaimedNameLine({ host: "dsh", name: "Team:X", reason: "bad_name" } as never, l),
    unclaimedNameLine({ host: "dsh", name: "team:a b", reason: "bad_name" } as never, l),
    ...[0, 1, 3].flatMap((unread) =>
      [0, 1, 2].map((questions) => forYouLine({ unread, questions }, l)),
    ),
    wildcardLine({ ...grown, permission_mode: null, hold: "held" } as never, l),
    wildcardLine(
      { ...grown, names: [], permission_mode: "plan", hold: "refused", hold_problem: "x" } as never,
      l,
    ),
    remoteWildcardLine(wild, l),
    ...wildcardChecks(
      [{ ...grown, permission_mode: "bypassPermissions", hold: "refused" } as never],
      [],
      l,
    ).map((c) => c.message),
    otherVersion({ ...hub, version: "99.0.0" } as never, "/nowhere", l),
    otherVersion({ ...hub, version: "99.0.0" } as never, dir, l),
    otherVersion({ ...hub, version: "99.0.0", handover: {} } as never, dir, l),
    otherVersion({ ...hub, version: "0.0.1" } as never, dir, l),
    otherVersion({ ...hub, version: null, listen: [] } as never, dir, l),
    ...["network", "epoch"].flatMap((reason) =>
      [null, 1_800_000_000_000].map((last_run) =>
        leftHub(
          {
            ...{ state: "left", why: reason, network_id: "n-1", last_run },
            ...{
              contents: { devices: last_run === null ? 1 : 3 },
              joined: { origin: "https://h:1" },
            },
          } as never,
          l,
        ),
      ),
    ),
  ];
};

describe("what status and doctor both say, in both languages (0054)", () => {
  // Fails if one of them says nothing in one language, or its Chinese leaves out what it is of: a
  // time, a name, a command, a reason.
  it("the same things of the same seats, lines and sessions", () => {
    const [en, zh] = [said("en"), said("zh")];
    assert.equal(zh.length, en.length);
    const VALUES =
      /\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?:\S*Z)?|a （b） c|batolin seat \w+ \S+ (?:\S+ )?--line \w+|[a-z]+:[a-z]\b|EACCES|EMFILE|s-\d|\b\d+\b/g;
    en.forEach((text, i) => {
      const other = zh[i] ?? null;
      assert.equal(other === null, text === null, String(text));
      if (text === null || other === null) return;
      assert.match(other, /\p{Script=Han}/u, text);
      const values = (s: string) => [...new Set(s.match(VALUES) ?? [])].sort();
      assert.deepEqual(values(other), values(text), `${text}\n${other}`);
    });
  });
});
