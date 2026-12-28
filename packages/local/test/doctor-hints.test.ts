import assert from "node:assert/strict";
import { test } from "node:test";
import { signInReason } from "../src/adapters/dsh/failures.ts";
import { accountProblem } from "../src/adapters/opencode/rules.ts";
import { seatChecks, turnChecks } from "../src/cli/commands/doctor.ts";
import { seatKey } from "../src/cli/doctor-trust.ts";
import { hostNote } from "../src/cli/host-note.ts";
import { startFailure } from "../src/cli/text.ts";
import { BUILTIN_HOSTS } from "../src/local/builtin-adapters.ts";
import { SANDBOX_COVERS } from "../src/local/sandbox-cover.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

// doctor's onboarding hints (4.11, 4.13): a session a person opened without the hook and a seat
// failed because the host was not trusted in its directory (warnings), and turn not available on
// the host's version (info).

const seat = (over: Record<string, unknown>) => ({ line: "default", seat: "orch", ...over });

// Fails if a taken session with no hook is not pointed at hook install, or one batolin started
// (it has `open`), one with the hook (take reported), or one with no instance is.
test("seatChecks: a session you opened without the hook", () => {
  const opened = { instance: "1.1", host: "claude-code", open: null };
  const found = seatChecks("en", [seat({ ...opened, capabilities: { take: [] } })]);
  assert.deepEqual(
    found.map((w) => w.code),
    ["no_hook"],
  );
  assert.match(found[0]?.message ?? "", /seat orch on line default .*batolin hook install/);
  for (const fine of [
    seat({ ...opened, capabilities: { take: ["passive"] } }),
    seat({
      ...opened,
      open: { argv: ["claude", "--resume", "x"], env: {} },
      capabilities: { take: [] },
    }),
    seat({ instance: null, host: null, open: null, capabilities: { take: [] } }),
  ]) {
    assert.deepEqual(seatChecks("en", [fine]), [], JSON.stringify(fine));
  }
});

// Fails if a session just taken, its account having batolin's hook, is told to install the hook
// (sending a person or an agent to install it again) instead of an info that it reports at its
// next turn; or one whose account has no hook, or whose account is not known, is not warned.
test("seatChecks: taken, no turn yet: the account's hook decides", () => {
  const opened = {
    instance: "1.1",
    host: "claude-code",
    open: null,
    capabilities: { take: [] },
    account: "/home/alice/.claude",
  };
  const installed = (host: string, dir: string | null) =>
    host === "claude-code" && dir === "/home/alice/.claude";
  const [info] = seatChecks("en", [seat(opened)], "the cloud", installed);
  assert.deepEqual([info?.level, info?.code], ["info", "not_reported_yet"]);
  assert.match(
    info?.message ?? "",
    /orch on line default has not reported yet: it reports at its next turn/,
  );
  assert.doesNotMatch(info?.message ?? "", /hook install/);
  const other = seatChecks(
    "en",
    [seat({ ...opened, account: "/home/alice/.claude-work" })],
    "the cloud",
    installed,
  );
  assert.deepEqual(
    other.map((f) => [f.level, f.code]),
    [["warning", "no_hook"]],
  );
  const unknown = seatChecks("en", [seat({ ...opened, account: null })], "the cloud", installed);
  assert.deepEqual(
    unknown.map((f) => [f.level, f.code]),
    [["warning", "no_hook"]],
  );
});

// Fails if a seat of a host batolin has no hook for is said to lack one: batolin started it, and it
// never takes at a turn's start (#923). Every host batolin comes with is asked of, so that a new one
// is put on one side or the other.
test("seatChecks: a hook is missed only where there is one", () => {
  const told = (host: string) =>
    seatChecks("en", [
      seat({ instance: "1.1", host, open: null, capabilities: { push: ["turn"], take: [] } }),
    ]).map((f) => f.code);
  assert.deepEqual(Object.fromEntries(BUILTIN_HOSTS.map((host) => [host, told(host)])), {
    ...{ "claude-code": ["no_hook"], antigravity: ["no_hook"] },
    ...{ dsh: [], codex: [], opencode: [] },
  });
  assert.deepEqual(told("another-host"), [], "an adapter of its own: not batolin's to know");
});

// Fails if a just-taken Antigravity seat with batolin's plugin there (of this version) is warned
// rather than told it has not reported yet; or, without it, the warning points to hook install
// (Antigravity has none) instead of the plugin and account add --host antigravity.
test("seatChecks: an Antigravity seat: its plugin decides, the plugin named", () => {
  const taken = {
    instance: "1.1",
    host: "antigravity",
    open: null,
    capabilities: { take: [] },
    account: null,
  };
  const [info] = seatChecks("en", [seat(taken)], "the cloud", (host) => host === "antigravity");
  assert.deepEqual([info?.level, info?.code], ["info", "not_reported_yet"]);
  const [warning] = seatChecks("en", [seat(taken)], "the cloud", () => false);
  assert.deepEqual([warning?.level, warning?.code], ["warning", "no_hook"]);
  assert.match(warning?.message ?? "", /without batolin's plugin/);
  assert.match(warning?.message ?? "", /batolin account add --host antigravity/);
  assert.doesNotMatch(warning?.message ?? "", /hook install/);
});

// Fails if a dsh seat, which never takes, is told of a hook (dsh has none), or warned of while
// batolin's plugin reaches its session or batolin runs it itself; or if one that is not reached
// is not told what its messages wait for.
test("seatChecks: a dsh seat: only one its plugin does not reach, and no hook", () => {
  const dsh = { instance: "1.1", host: "dsh", open: null };
  for (const push of [["now", "turn"], ["turn"]]) {
    assert.deepEqual(seatChecks("en", [seat({ ...dsh, capabilities: { push, take: [] } })]), []);
  }
  const [found, ...more] = seatChecks("en", [
    seat({ ...dsh, capabilities: { push: [], take: [] } }),
  ]);
  assert.deepEqual([found?.level, found?.code, more.length], ["info", "not_reached", 0]);
  assert.match(found?.message ?? "", /orch on line default: its dsh session is closed/);
  assert.match(found?.message ?? "", /restart that dsh/);
  assert.doesNotMatch(found?.message ?? "", /hook/);
});

// Fails if a seat whose session cannot answer is not warned of, with what to do for that reason, or
// one for a reason not known here is told what to do for another.
test("seatChecks: a seat whose session cannot answer, by the reason", () => {
  const of = (reply_blocked: string | null) =>
    seatChecks("en", [seat({ instance: "1.1", host: "dsh", open: {}, reply_blocked })]);
  assert.deepEqual(of(null), []);
  const [tool, ...more] = of("no_tool");
  const unreached = {
    instance: "1.1",
    host: "dsh",
    open: null,
    capabilities: { push: [], take: [] },
  };
  const both = seatChecks("en", [seat({ ...unreached, reply_blocked: "no_tool" })]);
  assert.deepEqual(
    both.map((f) => f.code),
    ["reply_blocked"],
    "not said to be closed as well",
  );
  assert.deepEqual([tool?.level, tool?.code, more.length], ["warning", "reply_blocked", 0]);
  assert.match(tool?.message ?? "", /has no batolin tool.*Standard mode/);
  assert.doesNotMatch(of("other")[0]?.message ?? "", /Standard/);
  assert.match(of("other")[0]?.message ?? "", /\(other\): update batolin/);
});

// Fails if a seat failed with host_untrusted is not told to trust the directory (named) and
// clear the seat, or a name with control characters is shown as it is.
test("seatChecks: a seat failed because the host was not trusted", () => {
  const found = seatChecks("en", [
    seat({ seat: "tester", launcher: { code: "host_untrusted", cwd: "/home/alice/projects/app" } }),
  ]);
  assert.deepEqual(
    found.map((w) => w.code),
    ["host_untrusted"],
  );
  assert.match(
    found[0]?.message ?? "",
    /not been trusted in \/home\/alice\/projects\/app; .*batolin seat clear tester --line default/,
  );
  const odd = seatChecks("en", [
    seat({ launcher: { code: "host_untrusted", cwd: "/x\u001b[2J" } }),
  ]);
  assert.equal((odd[0]?.message ?? "").includes("\u001b"), false);
  assert.deepEqual(seatChecks("en", [seat({ launcher: { code: "requires_missing" } })]), []);
});

// Fails if a seat whose launch failed is not warned of with the time, the adapter's code and
// account (shown as data) and what to do: seat clear once the cause is dealt with (retry none), or
// that a message tries it again (retry on_message).
test("seatChecks: a seat whose launch failed (start_failed)", () => {
  const failed = (retry: string, message: string) =>
    seat({
      seat: "tester",
      launcher: {
        code: "start_failed",
        at: "2026-12-18T10:00:00.000Z",
        reason: "spawn_failed",
        retry,
        message,
      },
    });
  const [none] = seatChecks("en", [failed("none", "claude: not found")]);
  assert.equal(none?.code, "start_failed");
  assert.equal(none?.level, "warning");
  assert.match(
    none?.message ?? "",
    /tester on line default could not be started at 2026-12-18 10:00 \(spawn_failed: claude: not found\) .*not tried again.*batolin seat clear tester --line default/,
  );
  const [onMessage] = seatChecks("en", [failed("on_message", "x\u001b[2J")]);
  assert.match(onMessage?.message ?? "", /tried again when a message can wake it/);
  assert.equal((onMessage?.message ?? "").includes("\u001b"), false);
  // While it backs off, and once it has given up: the same, not a word less.
  const at = {
    at: "2026-12-18T10:00:00.000Z",
    reason: "not_logged_in",
    message: "run codex login",
  };
  const one = (launcher: object) =>
    seatChecks("en", [{ line: "default", seat: "tester", launcher } as never]).map(
      (f) => f.message,
    );
  const until = "2026-12-18T10:00:04.000Z";
  assert.deepEqual(one({ code: "backoff", until, restarts: 2, ...at }), [
    "seat tester on line default could not be started at 2026-12-18 10:00 (not_logged_in: run codex login); it is tried again at 2026-12-18 10:00, or now with batolin seat clear tester --line default",
  ]);
  // Its last turn ended in an error (4.16): the class, since when, and what to do for each.
  const turned = (host: string, error: string, language: "en" | "zh" = "en") => {
    const attention = { reason: "account", since: "2026-12-26T10:00:00.000Z", error };
    const o = { line: "default", seat: "tester", instance: null, host, attention };
    const [f, ...more] = seatChecks(language, [o as never]);
    assert.deepEqual([f?.level, f?.code, more], ["warning", "turn_stopped", []]);
    return f?.message ?? "";
  };
  assert.equal(
    turned("dsh", "account"),
    "seat tester on line default: its last turn stopped: its account or key was not accepted, since 2026-12-26 10:00. Sign in with dsh again, or store a key that works in it (dsh web, Models). What it had been given is in its session already, and is not sent again: once that is dealt with, write to it to go on",
  );
  assert.match(turned("codex", "account"), /Sign in to codex with that account again\. What/);
  assert.match(turned("dsh", "quota"), /quota is used up.*use another account\. What/);
  assert.match(turned("dsh", "transient"), /had an error, since \d{4}-\d\d-\d\d \d\d:\d\d\. What/);
  // The command as it is taken: --transcript goes with --follow.
  const look = /batolin seat show tester --line default --follow --transcript\./;
  for (const e of ["request", "unknown", "of-a-later-version"])
    assert.match(turned("dsh", e), look);
  assert.match(
    turned("dsh", "account", "zh"),
    /上一轮没做完：账号或密钥没有被接受.*用 dsh 重新登录/,
  );
  // What dsh's adapter says of a sign-in is read in Chinese too, word for word its sentence.
  for (const code of ["MISSING_CREDENTIAL", "ACCOUNT_SIGN_IN_REQUIRED", "AUTH"]) {
    const message = signInReason({ code }) ?? "";
    const its = { code: "start_failed", retry: "on_message", ...at, message };
    assert.ok(startFailure(its, "tester", "default", "en")?.includes(message));
    const zh = startFailure(its, "tester", "default", "zh") ?? "";
    assert.match(zh, /not_logged_in: dsh (里没有|没有登录|的 API 密钥)/, code);
    assert.equal(zh.includes(message), false, code);
  }
  for (const [login, starts] of [
    ["opencode", "OpenCode 登录着一个 OpenCode 账号"],
    ["https://ai.example", "OpenCode 登录着 https://ai.example，"],
  ] as const) {
    const message = accountProblem([login]) ?? "";
    const its = { code: "start_failed", retry: "on_message", ...at, message };
    assert.ok(startFailure(its, "tester", "default", "en")?.includes(message));
    assert.ok(startFailure(its, "tester", "default", "zh")?.includes(`: ${starts}`), login);
  }
  const many = { code: "too_many_restarts", restarts: 5, window_ms: 600_000 };
  assert.match(
    one({ ...many, ...at }).join("|"),
    /^[^|]*\(not_logged_in: run codex login\) after 5 restarts within 10 minutes, and is failed: [^|]*seat clear tester --line default$/,
  );
  // One that mending its declaration starts, with nothing else to run: no command is given for it.
  const message = "it could write batolin's data; give it another working directory";
  const covers = { code: "start_failed", retry: "none", ...at, reason: SANDBOX_COVERS, message };
  assert.equal(startFailure(covers, "tester", "default", "en"), `is not started: ${message}`);
  assert.deepEqual(one(covers), [`seat tester on line default is not started: ${message}`]);
  const { message: _m, ...toOthers } = covers;
  assert.equal(
    startFailure(toOthers, "tester", "default", "en"),
    `is not started: ${SANDBOX_COVERS}`,
  );
  // It did start, each time: no failure to tell of, and still not nothing.
  assert.match(one(many).join("|"), /^[^|]*ended soon after each start \(5 restarts[^|]*$/);
  assert.deepEqual(one({ code: "backoff", until, restarts: 1 }), []);
});

// Fails if an adapter without turn in its default capabilities is not told to probe, as info
// that says first what it means for the person (it works as usual) and what the probe costs; or
// one with turn, or an older local process giving no capabilities, is.
test("turnChecks: turn not available on the host's version", () => {
  const adapter = (push: string[] | null) => ({
    host: "claude-code",
    version: "0.0.0",
    builtin: true,
    online_since: "2026-12-08T00:00:00.000Z",
    unlisted: [],
    account_env: [],
    default_capabilities: push === null ? null : { push },
  });
  const found = turnChecks("en", [adapter(["now"])]);
  assert.deepEqual(
    found.map((w) => [w.level, w.code]),
    [["info", "turn_unavailable"]],
  );
  const message = found[0]?.message ?? "";
  assert.match(message, /^this claude-code version has not been probed/);
  assert.match(message, /everything works as usual/);
  assert.match(message, /batolin doctor --probe \(it starts a test session and uses a little/);
  assert.deepEqual(turnChecks("en", [adapter(["now", "turn"])]), []);
  assert.deepEqual(turnChecks("en", [adapter(null)]), []);
});

// Fails if a session's name that is no seat's (4.2: a session rebound or registered may have any)
// is a warning: nothing is wrong with it.
test("a session named otherwise, no seat's name: nothing", () => {
  for (const name of ["my notes", "Fix: the build", "default:", ":dev", "a:b:c"]) {
    const o = seat({ instance: "1.1", host: "claude-code", open: {}, name_mismatch: name });
    assert.deepEqual(seatChecks("en", [o]), [], name);
  }
});

// Fails if a seat whose session is named otherwise (4.2 name_mismatch) is not a warning naming
// the session's name and what moves it (seat rebind, seat unregister), or one that matches is.
test("seatChecks: a session named otherwise than its seat", () => {
  const found = seatChecks("en", [
    seat({ instance: "1.1", host: "claude-code", open: {}, name_mismatch: "default:qa" }),
  ]);
  assert.deepEqual(
    found.map((w) => w.code),
    ["name_mismatch"],
  );
  assert.match(
    found[0]?.message ?? "",
    /seat orch on line default is a session now named default:qa.*seat rebind.*seat unregister/,
  );
  assert.deepEqual(
    seatChecks("en", [
      seat({ instance: "1.1", host: "claude-code", open: {}, name_mismatch: null }),
    ]),
    [],
  );
  // Only one that follows its name should have gone there (0057); an older process does not say.
  const by = (follows_name: boolean | null) =>
    seatChecks("en", [
      seat({ instance: "1.1", host: "claude-code", name_mismatch: "default:qa", follows_name }),
    ]).filter((w) => w.code === "name_mismatch").length;
  assert.deepEqual([by(true), by(false), by(null)], [1, 0, 0]);
});

// Fails if a seat named source (from before 0037 reserved it) is not a warning telling to rename
// it, or a source named source (allowed) is warned about.
test("seatChecks: a seat named source is warned about; a source so named is not", () => {
  const found = seatChecks("en", [seat({ seat: "source", instance: null, state: "offline" })]);
  assert.deepEqual(
    found.map((f) => [f.level, f.code]),
    [["warning", "reserved_seat_name"]],
  );
  assert.match(String(found[0]?.message), /give it another name/);
  assert.deepEqual(seatChecks("en", [seat({ seat: "source", state: "unknown", since: null })]), []);
});

// Fails if doctor does not say that a seat cannot answer, or says so of one that can;
// or gives a way out that is another reason's; or warns of what passes by itself.
test("a seat whose sandbox keeps it from answering: why, and what to do", () => {
  const said = (reply_blocked: string, causes?: Map<string, string>) => {
    const o = [seat({ reply_blocked, host: "codex" })];
    const [found, ...more] = seatChecks("en", o, "the cloud", undefined, undefined, causes);
    assert.deepEqual([found?.code, more], ["reply_blocked", []]);
    return `${found?.level}: ${found?.message}`;
  };
  assert.match(said("declared"), /: it receives messages and cannot answer them: its start/);
  assert.match(said("declared"), /^warning: .*batolin_socket is deny; take that out/);
  assert.match(said("collaborators"), /^warning: .*other people.*batolin_socket to "allow"/);
  assert.match(said("line_pending"), /^info: .*not known yet; it can answer again once/);
  assert.match(said("platform"), /^warning: .*macOS only.*danger-full-access/);
  assert.match(said("socket_path"), /^warning: .*BATOLIN_HOME\) at a shorter path/);
  const one = seat({}) as { line: string; seat: string };
  const key = seatKey(one.line, one.seat);
  const why = said("socket_failed", new Map([[key, "/d/s has mode 755, not 700"]]));
  assert.match(why, /^warning: .*could not be made \(\/d\/s has mode 755, not 700\); it is tried/);
  // One of a later version: its code, and no way out made up.
  assert.match(said("later_one"), /^warning: .*does not know \(later_one\): update batolin$/);
  assert.deepEqual(seatChecks("en", [seat({ reply_blocked: null })]), []);
});

// Fails if a seat that gets nothing new is not named with since when, or the way out does not fit
// who started it: a session a person opened is not batolin's to stop.
test("seatChecks: a seat at the limit of unfinished batches", () => {
  const full = {
    instance: "1.1",
    host: "claude-code",
    capabilities: { take: ["passive"] },
  };
  const at = { batches: 8, since: "2026-12-23T10:00:00.000Z" };
  const said = (over: object) =>
    seatChecks("en", [seat({ ...full, ...over })]).map(
      (f) => `${f.level} ${f.code} ${f.message}`,
    )[0] ?? "";
  // A dsh seat batolin started has no `open`.
  const ours = said({ host: "dsh", open: null, batches_full: { ...at, launched: true } });
  assert.match(ours, /^warning batches_full seat orch on line default was handed 8 batches/);
  assert.match(ours, /since 2026-12-23 10:00 new messages wait/);
  assert.match(ours, /seat stop orch --line default, then batolin seat start orch --line default/);
  const theirs = said({ open: null, batches_full: { ...at, launched: false } });
  assert.match(theirs, /close the session and open it again/);
  assert.doesNotMatch(theirs, /seat stop/);
  assert.equal(said({ open: {}, batches_full: null }), "");
  // Messages stopped at failed (4.14): counted, with the command that lists them.
  assert.match(
    said({ open: {}, batches_full: null, failed_deliveries: 2 }),
    /^warning failed_deliveries seat orch .* 2 messages: .*batolin queue orch --line default$/,
  );
  assert.equal(said({ open: {}, batches_full: null, failed_deliveries: 0 }), "");
});

// Fails if a seat that cannot change files, batch after batch, is not said with what to do; or one
// that could not once or twice is a warning, which passes by itself.
test("seatChecks: a seat that only reads for now, three batches in a row", () => {
  const said = (host_note: object | null) =>
    seatChecks("en", [seat({ open: {}, host_note })]).map(
      (f) => `${f.level} ${f.code} ${f.message}`,
    );
  const note = "read_only_for_now";
  assert.match(
    said({ note, batches: 3 })[0] ?? "",
    /^warning read_only_for_now seat orch on line default could not change files in its last 3 batches, and runs read-only for now: .*too large to be checked in time.*start\.cwd/,
  );
  for (const other of [null, { note, batches: 2 }, { note: "retrying", batches: 9 }])
    assert.deepEqual(said(other), []);
  // To a person whose terminal is Chinese, in Chinese.
  const noted = seat({ open: {}, host: "opencode", host_note: { note, batches: 4 } });
  const muted = seat({ open: {}, host: "opencode", reply_blocked: "declared" });
  const zh = seatChecks("zh", [noted, muted]).map((f) => f.message);
  assert.match(zh[0] ?? "", /最近 4 批都改不了文件，现在按只读在跑/);
  assert.match(zh[1] ?? "", /batolin 的工具在这个席位上用不了/);
  assert.match(hostNote({ note: "retrying", batches: 0 }, "en"), /does not answer; it tries again/);
  assert.equal(hostNote({ note: "later\u001b[2J", batches: 0 }, "en").includes("\u001b"), false);
});
