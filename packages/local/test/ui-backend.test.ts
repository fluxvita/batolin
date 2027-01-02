import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import type { Client } from "../src/client.ts";
import { RequestError } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { hostIdWord } from "../src/local/status.ts";
import { CliBackend, LOCAL_POLL_MS, UI_API } from "../src/ui/backend.ts";
import { quoteWord, shellLine } from "../src/ui/shell.ts";
import { Terminals } from "../src/ui/terminal.ts";
import { VERSION } from "../src/version.ts";
import { assertNotRoot, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// batolin ui's own requests (4.13 "页面的接口"): ui.info, primary.list (the star hubs of the rules
// in effect, and config.json's ui.primary) and seat.enter (the attach command from the state object
// read here, a terminal opened for this device's seat only), and the terminal it opens.

type Answer = (op: string, params: Record<string, unknown>) => unknown;

/** A client that answers as `answer` says, recording what it was asked. */
function fakeClient(answer: Answer, asked: { op: string; params: unknown }[]): Client {
  return {
    request: async (op: string, params: Record<string, unknown> = {}) => {
      asked.push({ op, params });
      const a = answer(op, params);
      if (a instanceof Error) throw a;
      return a;
    },
    onClose: () => {},
    close: () => {},
  } as unknown as Client;
}

function backend(t: TestContext, answer: Answer, opened: { argv: string[]; env: object }[] = []) {
  const sb = new Sandbox(t);
  const asked: { op: string; params: unknown }[] = [];
  const ctx = {
    env: { BATOLIN_HOME: sb.home },
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
  } as unknown as CommandContext;
  const b = new CliBackend({
    ctx,
    home: sb.home,
    language: "en",
    connect: async () => fakeClient(answer, asked),
    terminals: {
      open: async (argv, env) => {
        opened.push({ argv: [...argv], env: { ...env } });
        return true;
      },
    },
  });
  b.begin(fakeClient(answer, asked));
  t.after(() => b.stop());
  return { b, sb, asked, opened };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { code?: string }) => e.code,
  );

describe("ui.info and primary.list", () => {
  // Fails if ui.info does not give the api, this version, and the proofs of presence the decision
  // inbox takes (the passphrase).
  it("ui.info: api, version, presence, language", async (t) => {
    const { b, asked } = backend(t, () => ({}));
    assert.deepEqual(await b.request("ui.info", {}, null), {
      api: UI_API,
      version: VERSION,
      presence: ["passphrase"],
      language: "en",
    });
    assert.deepEqual(asked, [], "answered here");
  });

  // Fails if a line's star hub (from the rules in effect) or config.json's ui.primary is left out,
  // a line whose rules cannot be read stops the list, or a reason is not said.
  it("primary.list: the star hubs, then config.json's ui.primary", async (t) => {
    const { b, sb } = backend(t, (op, params) => {
      if (op === "line.list") return [{ line: "default" }, { line: "team" }, { line: "broken" }];
      if (op === "rules.show") {
        if (params["line"] === "broken")
          return new RequestError({ code: "internal", message: "x" });
        return { rules: params["line"] === "team" ? { star: { hub: "orch" } } : { star: null } };
      }
      return null;
    });
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({ version: 1, ui: { primary: ["default:lead", "team:orch"] } }),
      { mode: 0o600 },
    );
    assert.deepEqual(await b.request("primary.list", {}, null), [
      { line: "team", seat: "orch", why: "star" },
      { line: "default", seat: "lead", why: "config" },
      { line: "team", seat: "orch", why: "config" },
    ]);
  });
});

/** local.status as seat.enter reads it: the adapters' declared account variables. */
const STATUS = { adapters: [{ host: "claude-code", account_env: ["CLAUDE_CONFIG_DIR"] }] };

describe("rules.check and rules.write from the page (4.13)", () => {
  // Fails if rules.check without a text is not the local process's own, one with a text goes to
  // it (it would answer about the files), a widening rules.write gets past the check of what was
  // shown (ui-rules-guard.test), or a seat config.json declares is not known to it.
  it("a text judged here; a widening write held", async (t) => {
    const text = JSON.stringify({ version: 1, names: ["orch"] });
    const { b, sb, asked } = backend(t, (op) => {
      if (op === "line.list") return [{ line: "team", joined: false }];
      if (op === "rules.read") return { text, hash: "a".repeat(64), state: "valid" };
      if (op === "rules.show") return { source: "file", rules: {}, defaulted: [] };
      return { from: op };
    });
    assert.deepEqual(await b.request("rules.check", {}, null), { from: "rules.check" });
    const open = { line: "team", text: '{"version":1}', base_hash: "a".repeat(64) };
    asked.length = 0;
    const judged = (await b.request("rules.check", open, null)) as { widens: string[] };
    assert.equal(judged.widens.length, 1);
    assert.equal(await code(b.request("rules.write", open, null)), "widens_unseen");
    assert.ok(!asked.some((a) => a.op === "rules.check" || a.op === "rules.write"));
    const start = { argv: ["claude"], cwd: "/tmp" };
    const seats = [{ line: "team", name: "dev", kind: "claude-code", run: "manual", start }];
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats }));
    const sources = { dev: { publish: ["t.a.b"] } };
    const named = { ...open, text: JSON.stringify({ version: 1, names: ["orch"], sources }) };
    assert.equal(((await b.request("rules.check", named, null)) as { ok: boolean }).ok, false);
  });
});

describe("seat.enter", () => {
  const LOCAL = {
    seat: "dev",
    line: "team",
    instance: "1.1",
    host: "claude-code",
    attach: { argv: ["claude", "attach", "abc 1"], env: { CLAUDE_CONFIG_DIR: "/home/a/.claude" } },
  };

  // Fails if this device's seat's attach command is not run in a terminal (argv and env from the
  // state object read here, never from the page), or the command is not given back quoted with
  // this device's name.
  it("this device's: a terminal opened with its attach, the command given", async (t) => {
    const opened: { argv: string[]; env: object }[] = [];
    const { b, sb, asked } = backend(t, (op) => (op === "local.status" ? STATUS : [LOCAL]), opened);
    writeCloudFile(sb.home, {
      origin: "https://hub.example.test",
      device_id: "A".repeat(43),
      device_name: "box",
    });
    const r = await b.request(
      "seat.enter",
      { line: "team", seat: "dev", argv: ["rm", "-rf", "/"] },
      null,
    );
    assert.deepEqual(
      asked.find((a) => a.op === "status.get"),
      { op: "status.get", params: { seat: "dev" } },
    );
    assert.deepEqual(opened, [{ argv: LOCAL.attach.argv, env: LOCAL.attach.env }]);
    assert.deepEqual(r, {
      where: "local",
      opened: true,
      command: {
        argv: LOCAL.attach.argv,
        env: LOCAL.attach.env,
        shell: "CLAUDE_CONFIG_DIR=/home/a/.claude claude attach 'abc 1'",
        device_name: "box",
      },
    });
  });

  // Fails if another device's seat is run here, or its attach_argv and device are not given.
  it("another device's: its attach_argv given, nothing run", async (t) => {
    const opened: { argv: string[]; env: object }[] = [];
    const remote = {
      seat: "dev",
      line: "team",
      instance: "2.1",
      remote_reason: null,
      device_name: "laptop",
      attach_argv: ["claude", "attach", "xyz"],
    };
    const { b } = backend(t, () => [remote], opened);
    assert.deepEqual(await b.request("seat.enter", { line: "team", seat: "dev" }, null), {
      where: "remote",
      opened: false,
      command: {
        argv: remote.attach_argv,
        env: {},
        shell: "claude attach xyz",
        device_name: "laptop",
      },
    });
    assert.deepEqual(opened, []);
  });

  // Fails if a seat with no way in, a malformed command, a source, an unknown seat or a bad name
  // is anything but its refusal, or a terminal is opened for it.
  it("no_attach, not_found, bad_request", async (t) => {
    const opened: { argv: string[]; env: object }[] = [];
    let answer: unknown[] = [];
    const { b } = backend(t, (op) => (op === "local.status" ? STATUS : answer), opened);
    for (const [objects, want] of [
      [[{ ...LOCAL, attach: null }], "no_attach"],
      [[{ ...LOCAL, attach: { argv: [], env: {} } }], "no_attach"],
      [[{ ...LOCAL, attach: { argv: ["a\u0000b"], env: {} } }], "no_attach"],
      [[{ ...LOCAL, attach: { argv: ["claude"], env: { "BAD NAME": "x" } } }], "no_attach"],
      // Only the host's declared account variables: never one that changes what runs.
      [[{ ...LOCAL, attach: { argv: ["claude"], env: { LD_PRELOAD: "/tmp/x.so" } } }], "no_attach"],
      [[{ ...LOCAL, attach: { argv: ["claude"], env: { PATH: "/tmp" } } }], "no_attach"],
      [[{ ...LOCAL, host: "other", attach: LOCAL.attach }], "no_attach"],
      // A first word that is an option or an assignment, not a program.
      [[{ ...LOCAL, attach: { argv: ["-S", "/bin/echo injected"], env: {} } }], "no_attach"],
      [[{ ...LOCAL, attach: { argv: ["A=B", "claude"], env: {} } }], "no_attach"],
      [[{ seat: "dev", line: "team", state: "idle" }], "not_found"],
      [[], "not_found"],
    ] as const) {
      answer = [...objects];
      assert.equal(
        await code(b.request("seat.enter", { line: "team", seat: "dev" }, null)),
        want,
        JSON.stringify(objects),
      );
    }
    assert.equal(
      await code(b.request("seat.enter", { line: "Team", seat: "dev" }, null)),
      "bad_request",
    );
    assert.deepEqual(opened, []);
  });
});

describe("the terminal seat.enter opens (4.13, 进入)", () => {
  // Fails if the command is not handed over as a script's path only, the script is not its
  // owner's alone, does not remove itself first, or does not hold the command quoted word by word;
  // or the scripts left are not removed at the end.
  it("macOS: open -a Terminal <script>; the script quoted, owner only, removed", async (t) => {
    const sb = new Sandbox(t);
    const started: string[][] = [];
    const term = new Terminals({
      home: sb.home,
      platform: "darwin",
      start: async (cmd, args) => {
        started.push([cmd, ...args]);
        return true;
      },
    });
    const argv = ["claude", "attach", "it's $(bad)"];
    assert.equal(await term.open(argv, { CLAUDE_CONFIG_DIR: "/a b" }), true);
    assert.equal(started.length, 1);
    const [cmd, a, terminal, script] = started[0] as string[];
    assert.deepEqual([cmd, a, terminal], ["/usr/bin/open", "-a", "Terminal"]);
    assert.ok(script?.startsWith(join(sb.home, "ui", "enter-")));
    assert.equal(statSync(script as string).mode & 0o777, 0o700);
    // Each variable exported on its own line, the command run itself (never through env, which
    // would read a first word starting with - as its own option).
    assert.equal(
      readFileSync(script as string, "utf8"),
      `#!/bin/sh\nrm -f -- ${quoteWord(script as string)}\nexport CLAUDE_CONFIG_DIR='/a b'\nexec ${argv.map(quoteWord).join(" ")}\n`,
    );
    await assert.rejects(term.open(["-S", "/bin/echo injected"], {}), /must be a program/);
    term.removeAll();
    assert.equal(existsSync(script as string), false);
  });

  // Fails if, on Linux without x-terminal-emulator on PATH, a desktop is guessed or a script is
  // left behind; or with it, it is not run with -e and the script's path only.
  it("Linux: x-terminal-emulator -e <script> when on PATH; otherwise nothing", async (t) => {
    const sb = new Sandbox(t);
    const started: string[][] = [];
    const start = async (cmd: string, args: readonly string[]) => {
      started.push([cmd, ...args]);
      return true;
    };
    const none = new Terminals({ home: sb.home, platform: "linux", path: "", start });
    assert.equal(await none.open(["claude"], {}), false);
    assert.deepEqual(started, []);
    assert.equal(
      existsSync(join(sb.home, "ui")) && readdirSync(join(sb.home, "ui")).length > 0,
      false,
    );
    const bin = join(sb.home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "x-terminal-emulator"), "#!/bin/sh\n", { mode: 0o700 });
    const there = new Terminals({ home: sb.home, platform: "linux", path: bin, start });
    assert.equal(await there.open(["claude"], {}), true);
    const first = (started as string[][])[0];
    assert.equal(first?.[0], join(bin, "x-terminal-emulator"));
    assert.equal(first?.[1], "-e");
    assert.equal(first?.length, 3);
    there.removeAll();
  });

  // Fails if a terminal that cannot be started leaves its script behind.
  it("not started: its script removed", async (t) => {
    const sb = new Sandbox(t);
    const term = new Terminals({ home: sb.home, platform: "darwin", start: async () => false });
    assert.equal(await term.open(["claude"], {}), false);
    assert.deepEqual(readdirSync(join(sb.home, "ui")), []);
  });

  it("shellLine: the environment first, each word quoted", () => {
    assert.equal(shellLine(["a b", "c"], { K: "v w" }), "K='v w' 'a b' c");
  });
});

// Fails if seat.enter's script is written into a ui/ that is a link (it would land wherever the
// link points) or that group or other may use.
it("Terminals: a ui/ that is a link or open to others is refused", async (t) => {
  const sb = new Sandbox(t);
  const elsewhere = join(sb.home, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, join(sb.home, "ui"));
  const start = async () => true;
  const linked = new Terminals({ home: sb.home, platform: "darwin", start });
  const refused = await linked.open(["claude"], {}).then(
    () => null,
    (e: Error) => e.message,
  );
  assert.match(refused ?? "", /is not a directory/);
  assert.deepEqual(readdirSync(elsewhere), []);
});

// Fails if the script is written through a link left at its name (it would land wherever the link
// points), or over a file already there, rather than refused.
it("Terminals: a link or a file at the script's name: refused, nothing written there", async (t) => {
  const sb = new Sandbox(t);
  const start = async () => true;
  const ui = join(sb.home, "ui");
  mkdirSync(ui, { mode: 0o700 });
  const target = join(sb.home, "target");
  writeFileSync(target, "kept\n", { mode: 0o600 });
  symlinkSync(target, join(ui, "enter-fixed.sh"));
  const term = new Terminals({ home: sb.home, platform: "darwin", start, random: () => "fixed" });
  await assert.rejects(term.open(["claude"], {}));
  assert.equal(readFileSync(target, "utf8"), "kept\n", "the link's target not written");
  writeFileSync(join(ui, "enter-file.sh"), "theirs\n", { mode: 0o700 });
  const other = new Terminals({ home: sb.home, platform: "darwin", start, random: () => "file" });
  await assert.rejects(other.open(["claude"], {}));
  assert.equal(readFileSync(join(ui, "enter-file.sh"), "utf8"), "theirs\n", "not overwritten");
});

// Fails if, on Linux, a script path a terminal could split (here a data directory with a space)
// is handed over instead of no terminal opened (the page then shows the command to copy).
it("Terminals: Linux, a path that is not plain: no terminal", async (t) => {
  const sb = new Sandbox(t);
  const home = join(sb.home, "with space");
  mkdirSync(home, { mode: 0o700 });
  const bin = join(sb.home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "x-terminal-emulator"), "#!/bin/sh\n", { mode: 0o700 });
  const started: string[][] = [];
  const term = new Terminals({
    home,
    platform: "linux",
    path: bin,
    start: async (cmd, args) => {
      started.push([cmd, ...args]);
      return true;
    },
  });
  assert.equal(await term.open(["claude"], {}), false);
  assert.deepEqual(started, []);
  assert.equal(existsSync(join(home, "ui")), false, "no script written");
});

// Fails if a host id starting with - (read as an option where it lands first), with a space or a
// quote, or past 64 characters may go into an attach command.
it("hostIdWord: one word, never an option", () => {
  for (const ok of ["abc", "ab12-cd_34", "_x", "a".repeat(64)])
    assert.equal(hostIdWord(ok), true, ok);
  for (const no of ["-S", "--help", "a b", "a'b", "", "a".repeat(65)]) {
    assert.equal(hostIdWord(no), false, no);
  }
});

describe("local.follow for the page (4.13)", () => {
  /** A backend whose client streams local.follow as `stream` says (or has none: unknown_op). */
  function followBackend(
    t: TestContext,
    o: { events?: Record<string, unknown>[]; status?: () => Record<string, unknown> },
  ) {
    const sb = new Sandbox(t);
    const timers: (() => void)[] = [];
    const client = {
      request: async (op: string) => (op === "local.status" ? (o.status?.() ?? {}) : null),
      stream: async (
        _op: string,
        _params: unknown,
        onEvent: (e: Record<string, unknown>) => void,
      ) => {
        if (o.events === undefined) {
          throw new RequestError({ code: "unknown_op", message: "unknown request" });
        }
        const events = o.events;
        setImmediate(() => {
          for (const e of events) onEvent(e);
        });
        return { id: "s1", result: null, ended: new Promise(() => {}), close: async () => {} };
      },
      onClose: () => {},
      close: () => {},
    } as unknown as Client;
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: true,
    } as unknown as CommandContext;
    const b = new CliBackend({
      ctx,
      home: sb.home,
      language: "en",
      connect: async () => client,
      timers: {
        setTimeout: (fn) => {
          timers.push(fn);
          return timers.length;
        },
        clearTimeout: () => {},
      },
    });
    b.begin(client);
    t.after(() => b.stop());
    return { b, timers };
  }

  // Fails if the stream's result is not the local process's first event (local.status whole), or
  // the later events are not passed as {status: <the fields that changed>}.
  it("the first event as the result; then each change", async (t) => {
    const { b } = followBackend(t, {
      events: [
        { event: "status", status: { current_line: "a", pid: 1 } },
        { event: "status", status: { current_line: "b" } },
      ],
    });
    const events: Record<string, unknown>[] = [];
    const s = await b.follow("local.follow", {}, null, (e) => events.push(e));
    assert.deepEqual(s.result, { current_line: "a", pid: 1 });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(events, [{ status: { current_line: "b" } }]);
  });

  // Fails if, the local process not knowing local.follow (unknown_op), the page's stream does not
  // start from local.status and push what changed of the followed fields at each poll, nothing
  // when nothing changed.
  it("an older local process: local.status every LOCAL_POLL_MS, what changed pushed", async (t) => {
    let line = "a";
    const { b, timers } = followBackend(t, {
      status: () => ({ current_line: line, pid: 1, resident_processes: [] }),
    });
    const events: Record<string, unknown>[] = [];
    const s = await b.follow("local.follow", {}, null, (e) => events.push(e));
    assert.deepEqual(s.result, { current_line: "a", pid: 1, resident_processes: [] });
    timers.shift()?.();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(events, [], "nothing changed");
    line = "b";
    timers.shift()?.();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(events, [{ status: { current_line: "b" } }]);
    assert.equal(LOCAL_POLL_MS, 5000);
    s.close();
    assert.equal(timers.length, 1, "the last one set before close");
  });
});

describe("board.follow's inbox (4.13)", () => {
  function inboxBackend(
    t: TestContext,
    cloud: Record<string, unknown>,
    lists: { proposals?: unknown[]; joins?: unknown[] } = {},
  ) {
    const sb = new Sandbox(t);
    const asked: { op: string; params: unknown }[] = [];
    const client = {
      request: async (op: string, params: Record<string, unknown> = {}) => {
        asked.push({ op, params });
        if (op === "line.list") return [{ line: "a" }];
        if (op === "local.status") return { cloud };
        if (op === "cloud.control") {
          return params["operation"] === "proposal.list"
            ? (lists.proposals ?? [{ proposal_id: "p1", kind: "device.revoke", may_confirm: true }])
            : (lists.joins ?? [{ index: 3, device_name: "laptop" }]);
        }
        return null;
      },
      stream: async (op: string, _p: unknown, onEvent: (e: Record<string, unknown>) => void) => {
        if (op === "local.follow") {
          setImmediate(() => onEvent({ event: "status", status: { cloud } }));
        }
        return { id: "s", result: null, ended: new Promise(() => {}), close: async () => {} };
      },
      onClose: () => {},
      close: () => {},
    } as unknown as Client;
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: true,
    } as unknown as CommandContext;
    const b = new CliBackend({
      ctx,
      home: sb.home,
      language: "en",
      connect: async () => client,
    });
    b.begin(client);
    t.after(() => b.stop());
    return { b, asked };
  }

  // Fails if, on a LAN hub, the result's inbox is not the hub's proposal.list and join.list
  // (through cloud.control) with local.status's inbox_rev; or, off a LAN hub, the hub is asked or
  // the lists are not empty.
  it("on a LAN hub: proposal.list and join.list; off one: empty, nothing asked", async (t) => {
    const lan = inboxBackend(t, { mode: "lan", state: "connected", inbox_rev: 3 });
    const s = await lan.b.follow("board.follow", { lines: ["a"] }, null, () => {});
    assert.deepEqual((s.result as { inbox: unknown }).inbox, {
      rev: 3,
      proposals: [{ proposal_id: "p1", kind: "device.revoke", may_confirm: true }],
      joins: [{ index: 3, device_name: "laptop" }],
    });
    s.close();
    const off = inboxBackend(t, { mode: "cloud", state: "connected", inbox_rev: null });
    const o = await off.b.follow("board.follow", { lines: [] }, null, () => {});
    assert.deepEqual((o.result as { inbox: unknown }).inbox, {
      rev: null,
      proposals: [],
      joins: [],
    });
    assert.ok(!off.asked.some((a) => a.op === "cloud.control"), "the hub not asked");
    o.close();
  });
  // Fails if what the hub lists (a proposal's id and kind, a joining device's name and address,
  // the latter its own say) reaches the page with its control characters.
  it("the lists' strings: control characters replaced", async (t) => {
    const odd = "x\u001b[2J\u202e\n";
    const lan = inboxBackend(
      t,
      { mode: "lan", state: "connected", inbox_rev: 1 },
      {
        proposals: [{ proposal_id: odd, kind: odd, may_confirm: true }],
        joins: [{ index: 3, device_name: odd, address: odd, rejoin: false }],
      },
    );
    const s = await lan.b.follow("board.follow", { lines: ["a"] }, null, () => {});
    const shown = "x?[2J??";
    assert.deepEqual((s.result as { inbox: unknown }).inbox, {
      rev: 1,
      proposals: [{ proposal_id: shown, kind: shown, may_confirm: true }],
      joins: [{ index: 3, device_name: shown, address: shown, rejoin: false }],
    });
    s.close();
  });
});

describe("board.follow's all: the line events (4.13)", () => {
  // Fails if the backend does not follow log.follow for a board following "all", fetches
  // line.list again for an event other than a line appearing or being removed or events lost, or
  // misses one of those.
  it("appeared, removed, lost: line.list again; others not", async (t) => {
    const sb = new Sandbox(t);
    let listed = ["a"];
    let lists = 0;
    let onLog: ((e: Record<string, unknown>) => void) | null = null;
    const client = {
      request: async (op: string) => {
        if (op === "line.list") {
          lists++;
          return listed.map((line) => ({ line }));
        }
        if (op === "local.status") return { cloud: { mode: null, inbox_rev: null } };
        return null;
      },
      stream: async (op: string, _p: unknown, onEvent: (e: Record<string, unknown>) => void) => {
        if (op === "log.follow") onLog = onEvent;
        return { id: "s", result: null, ended: new Promise(() => {}), close: async () => {} };
      },
      onClose: () => {},
      close: () => {},
    } as unknown as Client;
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: true,
    } as unknown as CommandContext;
    const b = new CliBackend({
      ctx,
      home: sb.home,
      language: "en",
      connect: async () => client,
    });
    b.begin(client);
    t.after(() => b.stop());
    const events: Record<string, unknown>[] = [];
    const s = await b.follow("board.follow", { lines: "all" }, null, (e) => events.push(e));
    t.after(() => s.close());
    assert.ok(onLog !== null, "log.follow followed");
    const log = onLog as (e: Record<string, unknown>) => void;
    const settle = async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    };
    const asked = () => lists;
    let before = asked();
    for (const record of [
      { type: "line", line: "z", action: "current" },
      { type: "accepted", line: "a" },
      // Another type with the same action: only `line` events tell of lines.
      { type: "notice", action: "appeared" },
    ]) {
      log({ event: "log", record });
    }
    await settle();
    assert.equal(asked(), before, "not for a current line or another event");
    for (const [i, e] of [
      { event: "log", record: { type: "line", line: "b", action: "appeared" } },
      { event: "log", record: { type: "line", line: "b", action: "removed" } },
      { event: "lost", count: 3 },
    ].entries()) {
      listed = i === 0 ? ["a", "b"] : ["a"];
      before = asked();
      log(e);
      await settle();
      // At least once: opening a new line's follow checks line.list too (clientFor).
      assert.ok(asked() > before, JSON.stringify(e));
    }
    assert.deepEqual(
      events.filter((e) => e["type"] === "lines").map((e) => e["lines"]),
      [["a", "b"], ["a"]],
    );
  });
});
