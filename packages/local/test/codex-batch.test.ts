// One batch of a Codex session (adapters/codex/batch.ts) as a real process, against the fake codex
// (fake-codex.ts); and the classes of its failures (failures.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { type BatchOptions, execArgs, runBatch } from "../src/adapters/codex/batch.ts";
import { startFailure, turnFailure } from "../src/adapters/codex/failures.ts";
import { sandboxArgs } from "../src/adapters/codex/sandbox.ts";
import { fakeCodex } from "./fake-codex.ts";

const GONE = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";

const base = (f: ReturnType<typeof fakeCodex>): BatchOptions => ({
  exe: f.exe,
  cwd: f.repo,
  env: { PATH: "/usr/bin:/bin", CODEX_HOME: f.home, BATOLIN_SEAT: "review" },
  resume: null,
  sandbox: "workspace-write",
  model: "some-model",
  prompt: "--the batch's text\nsecond line",
  timeoutMs: 10_000,
  killGraceMs: 200,
  // The stand-in's home is in one.
});

// Fails if the text gets into argv, or an option stands where exec does not take it.
test("a new session, then a resume: the text on stdin only, the options before resume", async (t) => {
  const f = fakeCodex(t);
  const seen: string[] = [];
  const first = await runBatch({ ...base(f), onRead: (id) => seen.push(id) });
  assert.deepEqual(
    [first.read, first.failure, first.turn, first.exit],
    [true, null, "completed", 0],
    first.error ?? "",
  );
  const id = first.sessionId as string;
  assert.deepEqual(seen, [id]);
  const second = await runBatch({ ...base(f), resume: id, prompt: "again" });
  assert.deepEqual([second.read, second.sessionId], [true, id], second.error ?? "");
  const sandbox = sandboxArgs("workspace-write", f.repo);
  const options = ["exec", "--json", "-C", f.repo, ...sandbox, "--model=some-model"];
  assert.deepEqual(
    f.calls().map((c) => [c.argv, c.stdin, c.cwd, c.seat]),
    [
      [[...options, "-"], "--the batch's text\nsecond line", f.repo, "review"],
      [[...options, "resume", id, "-"], "again", f.repo, "review"],
    ],
  );
});

test("the seat's own options come first; the mode always, no model says nothing", () => {
  assert.deepEqual(
    execArgs({ extraArgs: ["--oss"], cwd: "/w", sandbox: "read-only", model: null, resume: null }),
    ["exec", "--oss", "--json", "-C", "/w", ...sandboxArgs("read-only", "/w"), "-"],
  );
});

// Fails if a batch is over at its first turn.completed while Codex goes on in the same process.
test("the batch ends with its process, not with a turn", async (t) => {
  const f = fakeCodex(t, { goalTurns: 2 });
  const begun = Date.now();
  let reads = 0;
  const r = await runBatch({ ...base(f), onRead: () => reads++ });
  assert.deepEqual([r.turn, r.exit, reads], ["completed", 0, 1]);
  assert.ok(Date.now() - begun >= 120, "waited for the turns that followed");
});

test("a turn that fails was read; an error event alone is no failure", async (t) => {
  const f = fakeCodex(t, { turnError: "You’ve hit your usage limit. Try again at 5:00 PM." });
  const failed = await runBatch(base(f));
  assert.deepEqual(
    [failed.read, failed.failure, failed.turn, failed.turnFailure],
    [true, null, "failed", "quota"],
  );
  assert.match(failed.error ?? "", /usage limit/);
  f.set({ retried: true });
  const retried = await runBatch(base(f));
  assert.deepEqual([retried.turn, retried.turnFailure, retried.error], ["completed", null, null]);
});

test("why a batch began no turn", async (t) => {
  const f = fakeCodex(t);
  const why = async (over: Partial<BatchOptions>) => {
    const r = await runBatch({ ...base(f), ...over });
    assert.equal(r.read, false);
    return [r.failure, r.error] as const;
  };
  const [noRepo, said] = await why({ cwd: f.plain });
  assert.equal(noRepo, "bad_start", "not host_untrusted: accepting a prompt would not help");
  assert.match(said ?? "", /git repository.*--skip-git-repo-check/);
  assert.equal((await why({ extraArgs: ["--no-such"] }))[0], "bad_start");
  const [gone, reason] = await why({ resume: GONE });
  assert.equal(gone, "bad_resume");
  assert.match(reason ?? "", /no rollout found/);
  assert.equal((await why({ exe: `${f.exe}-none` }))[0], "not_started");
  assert.equal((await why({ cwd: `${f.repo}/none` }))[0], "not_started");
  f.set({ loggedOut: true });
  const [out, login] = await why({});
  assert.equal(out, "not_logged_in");
  assert.match(login ?? "", /not logged in/);
});

// Fails if text that is not an id reaches `exec resume`, which would look it up as a name.
test("a session id that is not one runs nothing", async (t) => {
  const f = fakeCodex(t);
  for (const resume of ["--last", "my session", `${GONE}x`]) {
    const r = await runBatch({ ...base(f), resume });
    assert.deepEqual([r.read, r.failure], [false, "bad_resume"]);
  }
  assert.deepEqual(f.calls(), []);
});

test("a resume that comes back as another session is resume_copy, not read", async (t) => {
  const f = fakeCodex(t);
  const id = (await runBatch(base(f))).sessionId;
  f.set({ copies: true, hang: true });
  const r = await runBatch({ ...base(f), resume: id });
  assert.deepEqual([r.read, r.failure], [false, "resume_copy"]);
});

test("a turn that hangs is ended at the time limit, by SIGKILL when it must be", async (t) => {
  // Long enough for the process to be up on a busy machine; the two run at once.
  const limited = (f: ReturnType<typeof fakeCodex>) => runBatch({ ...base(f), timeoutMs: 4_000 });
  const [r, killed] = await Promise.all([
    limited(fakeCodex(t, { hang: true })),
    limited(fakeCodex(t, { hang: true, stubborn: true })),
  ]);
  assert.deepEqual([r.read, r.timedOut, r.turn, r.exit], [true, true, null, 1]);
  assert.deepEqual([killed.timedOut, killed.signal], [true, "SIGKILL"]);
});

test("an aborted batch is ended; one aborted before it began runs nothing", async (t) => {
  const f = fakeCodex(t, { hang: true });
  const c = new AbortController();
  const r = await runBatch({ ...base(f), signal: c.signal, onRead: () => c.abort() });
  assert.deepEqual([r.read, r.turn, r.exit], [true, null, 1]);
  const none = await runBatch({ ...base(f), signal: c.signal });
  assert.deepEqual([none.read, none.failure], [false, "not_started"]);
  assert.equal(f.calls().length, 1);
});

// Fails if a server the session left running keeps its seat working until that server ends.
test("a process left behind with stdout open does not hold the batch", async (t) => {
  const f = fakeCodex(t, { leavesChild: true });
  const begun = Date.now();
  const r = await runBatch(base(f));
  assert.deepEqual([r.turn, r.exit], ["completed", 0]);
  assert.ok(Date.now() - begun < 15_000);
});

test("a failed turn's class goes by the message's beginning; any other text is unknown", () => {
  const cases: [string, string][] = [
    ["You've hit your usage limit.", "quota"],
    ["Quota exceeded. Check your plan and billing details.", "quota"],
    ["unexpected status 401 Unauthorized: x, url: https://example.com", "account"],
    ["stream disconnected before completion: reset by peer", "transient"],
    [
      "stream disconnected before completion: Incomplete response returned, reason: content_filter",
      "request",
    ],
    ["exceeded retry limit, last status: 503 Service Unavailable", "transient"],
    ["exceeded retry limit, last status: 429 Too Many Requests, request id: x", "transient"],
    ["exceeded retry limit, last status: 408 Request Timeout", "unknown"],
    ["You’ve hit your usage limit. Try again later.", "quota"],
    ["The tool said: You've hit your usage limit.", "unknown"],
    ["turn failed", "unknown"],
  ];
  for (const [message, expected] of cases) assert.equal(turnFailure(message), expected, message);
});

// What Codex 0.179.0 wrote (research/codex-probes §12). Fails if the reason is looked for on the
// first line only, which says nothing of it.
test("a start refused, as a real Codex words it", () => {
  const first = "Reading additional input from stdin. Close stdin to start the turn.\n";
  const login = "Error: Not logged in. Run `codex login` or set CODEX_API_KEY.\n";
  assert.equal(startFailure(first + login, 1).code, "not_logged_in");
  const plain = "Not inside a trusted directory and --skip-git-repo-check was not specified.\n";
  const refused = startFailure(first + plain, 1);
  assert.equal(refused.code, "bad_start");
  assert.match(refused.reason, /only in a git repository/);
});

test("stderr with nothing known in it: not_started, with its last line", () => {
  assert.deepEqual(startFailure("Reading prompt\nError: something new\n", 1), {
    code: "not_started",
    reason: "Error: something new",
  });
  assert.equal(startFailure("", null).code, "not_started");
});
