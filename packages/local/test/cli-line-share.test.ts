import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { defaultRulesText } from "@fluxvita/batolin-protocol/default-rules.ts";
import { validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { pulledHere } from "../src/cli/cloud-lines.ts";
import { cameAlongText, willComeAlong } from "../src/cli/coming-along.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT, UsageError } from "../src/cli/command.ts";
import {
  deviceLines,
  deviceLinesAdd,
  deviceLinesChangeCommand,
  deviceLinesRemove,
} from "../src/cli/commands/device-lines.ts";
import { checkShared, lineShare, lineShareCommand } from "../src/cli/commands/line-share.ts";
import { confirmPage } from "../src/cli/confirm-page.ts";
import { shownUpstream } from "../src/cli/proposal-wait.ts";
import type { Language } from "../src/cli/words/catalogue.ts";
import { type Client, RequestError } from "../src/client.ts";
import { certificateFingerprint, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { RULES_TEXT_MAX_BYTES } from "../src/rules-text.ts";
import { Sandbox } from "./helpers.ts";

// `batolin line share`'s checks before anything is submitted (4.13; 5.10 "交给控制面的规则", as
// far as this device can tell): the rules file valid by 4.15 alone, at most 256 KiB, the line a
// name and not default, the hub bound by devices.

const K1 = "K".repeat(43);
const code = (c: string) => (e: unknown) => (e as RequestError).code === c;

describe("line share's checks (5.10)", () => {
  // Fails if rules the control plane takes are refused here.
  it("taken: valid rules, the hub bound", () => {
    checkShared("team", '{"version": 1}', "en");
    checkShared(
      "team",
      JSON.stringify({
        version: 2,
        star: { hub: "orch" },
        devices: [{ device: K1, match: ["orch"] }],
      }),
      "en",
    );
  });

  // Fails if one the control plane refuses gets past: not valid by 4.15 (problems given), the hub
  // not bound (or bound to another name), too long, default, not a name.
  it("refused before anything is submitted", () => {
    assert.throws(
      () => checkShared("team", '{"version": 1, "nope": 1}', "en"),
      (e: RequestError) => e.code === "bad_request" && Array.isArray(e.details["problems"]),
    );
    assert.throws(
      () => checkShared("team", '{"version": 1, "version": 1}', "en"),
      code("bad_request"),
    );
    assert.throws(
      () => checkShared("team", JSON.stringify({ version: 2, star: { hub: "orch" } }), "en"),
      (e: RequestError) => e.code === "bad_request" && /\/star\/hub/.test(e.message),
    );
    assert.throws(
      () =>
        checkShared(
          "team",
          JSON.stringify({
            version: 2,
            star: { hub: "orch" },
            devices: [{ device: K1, match: ["dev"] }],
          }),
          "en",
        ),
      code("bad_request"),
    );
    const long = `{"version": 1, "names": ["${"a".repeat(RULES_TEXT_MAX_BYTES)}"]}`;
    assert.throws(() => checkShared("team", long, "en"), /longer than 256 KiB/);
    assert.throws(() => checkShared("default", '{"version": 1}', "en"), code("bad_request"));
    assert.throws(() => checkShared("no such", '{"version": 1}', "en"), UsageError);
  });
});

/** A command run against a stand-in local process: an operator's, joined, taking part in none. */
function runner(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const sb = new Sandbox(t);
  let connected = 0;
  const client = {
    caller: { kind: "operator" },
    request: async (op: string) => {
      if (op === "local.status") return { cloud: { device_id: K1, lines: [] } };
      throw new Error(`not expected: ${op}`);
    },
  } as unknown as Client;
  const ctx = {
    language: async () => "en",
    env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin", ...env },
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
    inHostSession: async () => false,
    connect: async () => {
      connected++;
      return client;
    },
    emit: () => {},
    readStdin: async () => "",
  } as unknown as CommandContext;
  const rulesFile = (line: string) => {
    mkdirSync(join(sb.home, "lines", line), { recursive: true, mode: 0o700 });
    return join(sb.home, "lines", line, "rules.json");
  };
  return { sb, ctx, rulesFile, connected: () => connected };
}

describe("line share and device lines: who, and the file (4.13, 4.2)", () => {
  // Fails if any of them goes further than the session's own environment in a session (it would
  // start or reach the local process for it).
  it("in a session: not_allowed, the local process not reached", async (t) => {
    const r = runner(t, { CLAUDE_CODE_SESSION_ID: "s" });
    for (const [command, positionals] of [
      [lineShare, ["team"]],
      [deviceLines, []],
      [deviceLinesAdd, ["team"]],
      [deviceLinesRemove, ["team"]],
    ] as const) {
      await assert.rejects(
        command.run(r.ctx, { values: {} as never, positionals: [...positionals] }),
        (e: Error) => {
          assert.ok(code("not_allowed")(e), command.name);
          // Said to the person; nothing an agent could follow around the guardrail.
          assert.match(e.message, /run it in your own terminal/, command.name);
          assert.doesNotMatch(e.message, /\b(clear|unset|env -u)\b/i, command.name);
          return true;
        },
        command.name,
      );
    }
    assert.equal(r.connected(), 0);
  });

  // Fails if a name that is no line name gets past the arguments, or a rules file that is a
  // symbolic link, or over 256 KiB, is anything but bad_request (nothing submitted).
  it("not a name: usage; a symbolic link, too long: bad_request", async (t) => {
    const r = runner(t);
    const share = (line: string) =>
      lineShare.run(r.ctx, { values: {} as never, positionals: [line] });
    await assert.rejects(share("../team"), UsageError);
    assert.equal(r.connected(), 0);
    const target = join(r.sb.home, "elsewhere.json");
    writeFileSync(target, '{"version": 1}', { mode: 0o600 });
    symlinkSync(target, r.rulesFile("linked"));
    await assert.rejects(
      share("linked"),
      (e: RequestError) => e.code === "bad_request" && /symbolic link/.test(e.message),
    );
    writeFileSync(r.rulesFile("big"), " ".repeat(RULES_TEXT_MAX_BYTES + 1), { mode: 0o600 });
    await assert.rejects(
      share("big"),
      (e: RequestError) => e.code === "bad_request" && /longer than 256 KiB/.test(e.message),
    );
  });
});

/**
 * A stand-in local process where team shows in cloud.lines at once, its rules pending in
 * line.list for `pendingFor` more asks; cloud.propose on a public deployment, confirmed.
 */
function pulling(
  t: TestContext,
  pendingFor: number,
  o: { lines?: string[]; decided?: Record<string, unknown>; words?: object | null } = {},
) {
  const r = runner(t);
  const asked: string[] = [];
  const proposed: Record<string, unknown>[] = [];
  let joined = false;
  let left = pendingFor;
  const client = {
    caller: { kind: "operator" },
    request: async (op: string, params?: unknown) => {
      asked.push(op);
      if (op === "local.status") {
        return {
          cloud: { device_id: K1, lines: [...(o.lines ?? []), ...(joined ? ["team"] : [])] },
        };
      }
      if (op === "line.describe") {
        if (o.words === null) throw new RequestError({ code: "unknown_op", message: "unknown" });
        return o.words ?? { title: null, about: null, by: null, at: null, pending: false };
      }
      if (op === "cloud.propose") {
        proposed.push(params as Record<string, unknown>);
        return { proposal_id: "P".repeat(22), confirm_url: "https://c.example/confirm/p" };
      }
      if (op === "cloud.proposal") {
        if (o.decided !== undefined) return o.decided;
        joined = true;
        return { state: "confirmed" };
      }
      if (op === "line.list") {
        const pending = left-- > 0;
        return [{ line: "team", rules: { state: pending ? "pending" : "ok", since: null } }];
      }
      throw new Error(`not expected: ${op}`);
    },
  } as unknown as Client;
  (r.ctx as { connect: () => Promise<Client> }).connect = async () => client;
  return { ...r, client, asked, proposed, join: () => (joined = true) };
}

describe("waiting for a line's rules to be pulled here (5.0)", () => {
  // Fails if it returns once the line shows in cloud.lines, its rules still pending (the draft's
  // base not recorded yet), or says it came to pass when it never did.
  it("until its rules are no longer pending", async (t) => {
    const p = pulling(t, 3);
    p.join();
    const deps = { sleep: async () => {} };
    assert.equal(await pulledHere(p.ctx, p.client, "team", "en", deps), true);
    assert.equal(p.asked.filter((o) => o === "line.list").length, 4);
    const never = pulling(t, 0);
    assert.equal(await pulledHere(never.ctx, never.client, "team", "en", deps), false);
  });

  // Fails if line share returns before the line's rules are pulled here (the draft's base not
  // recorded yet, so a push right after would ask for a pull).
  it("line share waits for it", async (t) => {
    const p = pulling(t, 2);
    writeFileSync(p.rulesFile("team"), '{"version": 1}', { mode: 0o600 });
    const share = lineShareCommand({ sleep: async () => {} });
    await share.run(p.ctx, { values: {} as never, positionals: ["team"] });
    assert.equal(p.asked.filter((o) => o === "line.list").length, 3);
  });

  // Fails if the line's name and description are not shown in full, with who will see them, before
  // the share is submitted; if the share does not say which it showed; or if it says so of none.
  it("line share shows the name and description that go with it", async (t) => {
    const about = `Ships "it" ${"x".repeat(300)}`;
    const at = "2026-12-26T10:00:00.000Z";
    const run = async (words: object | null) => {
      const p = pulling(t, 0, { words });
      writeFileSync(p.rulesFile("team"), '{"version": 1}', { mode: 0o600 });
      const err: string[] = [];
      let before = "";
      const { client } = p;
      const request = client.request.bind(client);
      client.request = (async (op: string, params?: Record<string, unknown>) => {
        if (op === "cloud.propose") before = err.join("");
        return request(op, params);
      }) as Client["request"];
      const ctx = { ...p.ctx, stderr: { write: (t: string) => err.push(t) } } as never;
      await lineShareCommand({ sleep: async () => {} }).run(ctx, {
        values: {} as never,
        positionals: ["team"],
      });
      return { before, described: p.proposed[0]?.["described"] };
    };
    const some = await run({ title: "Release team", about, by: null, at, pending: false });
    assert.equal(some.described, at);
    assert.ok(some.before.includes('  name: "Release team"\n'), some.before);
    assert.ok(some.before.includes(`  about: "Ships \\"it\\" ${"x".repeat(300)}"\n`), some.before);
    assert.match(some.before, /Everyone who takes part in the line sees them/);
    for (const none of [null, { title: null, about: null, by: null, at, pending: false }]) {
      assert.deepEqual(await run(none), { before: "", described: undefined });
    }
  });

  // Fails if device lines add returns before the line's rules are pulled here.
  it("device lines add waits for it", async (t) => {
    const p = pulling(t, 2);
    const add = deviceLinesChangeCommand("add", { sleep: async () => {} });
    await add.run(p.ctx, { values: {} as never, positionals: ["team"] });
    assert.equal(p.asked.filter((o) => o === "line.list").length, 3);
  });
});

describe("line share on a LAN hub, with the rules a line starts with (0064)", () => {
  const run = async (
    t: TestContext,
    o: {
      answer?: boolean;
      rules?: string;
      reply?: Record<string, unknown>;
      refused?: string;
      values?: object;
      language?: Language;
    } = {},
  ) => {
    const p = pulling(t, 0);
    writeCloudFile(p.sb.home, {
      ...{ origin: "https://192.0.2.7:47392", device_id: K1, device_name: "box", mode: "lan" },
      ...{
        fingerprint: certificateFingerprint(Buffer.from("ABC")),
        certificate: "QUJD",
        network_id: "A".repeat(22),
        epoch: 1,
      },
    } as never);
    writeFileSync(p.rulesFile("team"), o.rules ?? defaultRulesText(), { mode: 0o600 });
    const request = p.client.request.bind(p.client);
    const proposed: Record<string, unknown>[] = [];
    p.client.request = (async (op: string, params?: Record<string, unknown>) => {
      if (op !== "cloud.propose") return request(op, params);
      proposed.push(params ?? {});
      if (o.refused !== undefined) throw new RequestError({ code: o.refused, message: "raw" });
      p.join();
      return { proposal_id: "P".repeat(22), confirm_url: null, ...o.reply };
    }) as Client["request"];
    const err: string[] = [];
    const asked: string[] = [];
    const ctx = {
      ...p.ctx,
      json: false,
      language: async () => o.language ?? "en",
      stderr: { write: (text: string) => err.push(text) },
    } as never;
    const share = lineShareCommand({
      sleep: async () => {},
      putIt: async (q) => {
        asked.push(q);
        return o.answer ?? true;
      },
    });
    const values = (o.values ?? {}) as never;
    let failed: RequestError | null = null;
    try {
      assert.equal(await share.run(ctx, { values, positionals: ["team"] }), EXIT.ok);
    } catch (e) {
      failed = e as RequestError;
    }
    return { proposed, asked, err: err.join(""), failed };
  };
  const done = { state: "confirmed" };

  // Fails if it is not asked, or not where the hub is; if the hub is not told that it may be
  // carried out; or if a no has anything submitted.
  it("asked once, and nothing else; a no: nothing submitted", async (t) => {
    const yes = await run(t, { reply: done });
    assert.equal(yes.failed, null);
    assert.equal(yes.proposed[0]?.["without_key"], true);
    assert.equal(yes.asked.length, 1);
    assert.match(
      yes.asked[0] ?? "",
      /^Put "team" on the hub at 192\.0\.2\.7\S*\? The owner of that/,
    );
    assert.doesNotMatch(yes.err, /passphrase|batolin confirm/);
    assert.match(yes.err, /^To let a colleague in: batolin hub user add <name> --line team$/m);
    const no = await run(t, { answer: false, language: "zh" });
    assert.deepEqual(no.proposed, []);
    assert.equal(no.err, "没有放上去，什么都没变\n");
  });

  // Fails if one with changed rules, or a script's with its passphrase, is asked about it or says
  // that it may go without a key.
  it("rules changed, or a passphrase file: as ever", async (t) => {
    for (const o of [
      { rules: '{"version": 1}' },
      { rules: defaultRulesText().replace("Not in this list", "Not there") },
      { values: { "passphrase-file": "/nowhere" } },
    ]) {
      const r = await run(t, { ...o, refused: "offline" });
      assert.deepEqual(r.asked, []);
      assert.equal(Object.hasOwn(r.proposed[0] ?? {}, "without_key"), false);
    }
  });

  // Fails if why it was not done goes to the person as a code, or in the hub's own words.
  it("not done: why, in words", async (t) => {
    const said = async (o: Parameters<typeof run>[1]) => (await run(t, o)).failed;
    const taken = /^Not put on the hub: it has a line called "team" already\./;
    assert.match((await said({ refused: "line_taken" }))?.message ?? "", taken);
    const failed = (reason: string) => said({ reply: { state: "failed", reason } });
    assert.match((await failed("line_taken"))?.message ?? "", taken);
    assert.match((await failed("bad_request"))?.message ?? "", /: batolin rules check$/);
    const other = await failed("not_allowed");
    assert.match(other?.message ?? "", /^Not put on the hub, and nothing has changed\. Try again/);
    assert.equal(other?.details["reason"], "not_allowed");
    // Its answer lost: it may be there all the same, so nothing is said of what has changed.
    assert.equal((await said({ refused: "offline" }))?.message, "raw");
  });
});

describe("device lines add: base (0029)", () => {
  // Fails if the whole list is sent without the lines it was made against (cloud.lines as they
  // are), or a proposal failed for lines_changed is not said as one to run again.
  it("base is cloud.lines; lines_changed: run it again", async (t) => {
    const p = pulling(t, 0, { lines: ["alpha"] });
    const add = deviceLinesChangeCommand("add", { sleep: async () => {} });
    await add.run(p.ctx, { values: {} as never, positionals: ["team"] });
    assert.deepEqual(p.proposed[0], {
      kind: "device.lines",
      params: { device: K1, lines: ["alpha", "team"], base: ["alpha"] },
    });
    const changed = pulling(t, 0, {
      lines: ["alpha"],
      decided: { state: "failed", reason: "lines_changed" },
    });
    const again = deviceLinesChangeCommand("add", { sleep: async () => {} });
    await assert.rejects(
      again.run(changed.ctx, { values: {} as never, positionals: ["team"] }),
      (e: RequestError) =>
        e.details["reason"] === "lines_changed" &&
        /run batolin device lines add team again/.test(e.message),
    );
    assert.deepEqual(changed.proposed[0]?.["params"], {
      device: K1,
      lines: ["alpha", "team"],
      base: ["alpha"],
    });
  });
});

describe("device lines add: several at once", () => {
  // Fails if what comes along with each line is not said with the line it is on, before it is
  // submitted and after; or if a name on both lines cannot be told apart in --json. One line
  // alone: said without it. Or if seats are said to go along where the hub did not answer whose the
  // line is, or answered without it: what may be lost is said then.
  it("what comes along, line by line", async (t) => {
    const owned = ["team", "lab"].map((line) => ({ line, view: "owner" }));
    for (const [given, available] of [
      [["team", "lab"], owned],
      [["team"], owned],
      [["team"], null],
      [["team"], owned.slice(1)],
    ] as const) {
      const p = pulling(t, 0);
      const plain = p.client.request.bind(p.client);
      const on = (line: string) =>
        ({
          request: async (op: string, params?: unknown) => {
            if (op === "status.get") return [{ seat: "dev", state: "idle", instance: "1.1" }];
            if (op === "log.query") {
              const taken = { type: "registration", action: "register", reason: "name_taken" };
              return { events: line === "lab" ? [taken] : [] };
            }
            if (op === "local.status") return { cloud: { registering: [] } };
            return plain(op, params as never);
          },
        }) as unknown as Client;
      let out: unknown = null;
      let text = "";
      let before = "";
      (p.ctx.stderr as PassThrough).on("data", (d: Buffer) => {
        before += d.toString();
      });
      const ctx = {
        ...p.ctx,
        connect: async (o?: { line?: string }) => (o?.line === undefined ? p.client : on(o.line)),
        emit: (result: unknown, say: () => string) => {
          out = result;
          text = say();
        },
      } as CommandContext;
      // line.list there knows team only: lab's rules are taken as pulled too.
      const listed = p.client.request.bind(p.client);
      p.client.request = (async (op: string, params?: unknown) => {
        if (op === "cloud.control") {
          assert.deepEqual(params, { operation: "line.available", params: {} });
          if (available === null)
            throw new RequestError({ code: "unknown_op", message: "unknown request" });
          return available;
        }
        if (op === "line.list") return given.map((line) => ({ line, rules: { state: "ok" } }));
        const r = (await listed(op, params as never)) as { cloud?: { lines: string[] } };
        if (op === "local.status" && (r.cloud?.lines.length ?? 0) > 0)
          r.cloud = { ...r.cloud, lines: [...given] };
        return r;
      }) as never;
      const add = deviceLinesChangeCommand("add", { sleep: async () => {} });
      await add.run(ctx, { values: {} as never, positionals: [...given] });
      const { registered, not_registered: not } = out as {
        registered: string[];
        not_registered: { name: string; reason: string }[];
      };
      if (available !== owned) {
        assert.doesNotMatch(before, /go on .* too/);
        assert.match(before, /^its seats here: dev$/m);
        assert.match(before, /^whose line team is could not be read\. .* are DROPPED\./m);
        continue;
      }
      if (given.length === 1) {
        assert.match(before, /^its seats here go on .* too: dev$/m);
        assert.deepEqual([registered, not], [["dev"], []]);
        continue;
      }
      assert.match(before, /^team: its seats here go on .* too: dev$/m);
      assert.match(before, /^lab: its seats here go on .* too: dev$/m);
      assert.match(text, /^team: registered on .*: 1 \(dev\)$/m);
      assert.match(text, /^lab: not registered on .*: seat dev: name_taken$/m);
      assert.deepEqual(registered, ["team:dev"]);
      assert.deepEqual(
        not.map((x) => [x.name, x.reason]),
        [["lab:dev", "name_taken"]],
      );
    }
  });

  // Fails if several lines are several proposals (each confirmed with the passphrase), one given
  // twice is sent twice, or not each one's rules are waited for; or if with one taken part in
  // already, one that is no name, or none given, anything is submitted; or if the command to run
  // again does not name them all.
  it("one proposal; refused whole", async (t) => {
    const add = deviceLinesChangeCommand("add", { sleep: async () => {} });
    const p = pulling(t, 0, { lines: ["alpha"] });
    await add.run(p.ctx, { values: {} as never, positionals: ["team", "lab", "team"] });
    assert.deepEqual(
      p.proposed.map((x) => x?.["params"]),
      [{ device: K1, lines: ["alpha", "lab", "team"], base: ["alpha"] }],
    );
    for (const [given, why] of [
      [["team", "alpha"], /takes part in alpha already/],
      [["team", "No Name"], /"No Name" is not a line name/],
      [[], /one line or more/],
    ] as const) {
      const r = pulling(t, 0, { lines: ["alpha"] });
      await assert.rejects(
        Promise.resolve(add.run(r.ctx, { values: {} as never, positionals: [...given] })),
        why,
      );
      assert.deepEqual(r.proposed, []);
    }
    const changed = pulling(t, 0, {
      lines: ["alpha"],
      decided: { state: "failed", reason: "lines_changed" },
    });
    await assert.rejects(
      Promise.resolve(add.run(changed.ctx, { values: {} as never, positionals: ["team", "lab"] })),
      /run batolin device lines add team lab again/,
    );
  });
});

describe("device lines remove: here at once (0035)", () => {
  // Fails if it submits a proposal (it asks for no passphrase and waits for no hub), does not
  // ask the local process to leave the line, or does not say whether the hub has it yet.
  it("cloud.leave, no proposal; says whether the hub has it", async (t) => {
    const sb = new Sandbox(t);
    const asked: string[] = [];
    let told = false;
    const out: unknown[] = [];
    const ctx = {
      language: async () => "en",
      env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: false,
      inHostSession: async () => false,
      connect: async () =>
        ({
          caller: { kind: "operator" },
          request: async (op: string, params: Record<string, unknown>) => {
            asked.push(`${op}:${String(params["line"] ?? "")}`);
            if (op === "cloud.leave") return { line: params["line"], told };
            throw new Error(`not expected: ${op}`);
          },
        }) as unknown as Client,
      emit: (_json: unknown, text: () => string) => out.push(text()),
      readStdin: async () => "",
    } as unknown as CommandContext;
    await deviceLinesRemove.run(ctx, { values: {} as never, positionals: ["team"] });
    told = true;
    await deviceLinesRemove.run(ctx, { values: {} as never, positionals: ["team"] });
    assert.deepEqual(asked, ["cloud.leave:team", "cloud.leave:team"]);
    assert.match(
      String(out[0]),
      /no longer takes part in team here; .* is told when it is reached/,
    );
    assert.match(String(out[1]), /no longer takes part in team; its names there are released/);
  });
});

describe("line share and device lines add at a Chinese terminal (0054)", () => {
  const HAN = /\p{Script=Han}/u;
  /** As pulling, at such a terminal: what is written to standard error, and the results' text. */
  function there(t: TestContext, o: Parameters<typeof pulling>[2] = {}, language: Language = "zh") {
    const r = pulling(t, 0, o);
    const [err, out]: [string[], string[]] = [[], []];
    /** What had been written when the proposal was submitted. */
    let before = "";
    const request = r.client.request.bind(r.client);
    r.client.request = (async (op: string, ...rest: [Record<string, unknown>]) => {
      if (op === "cloud.propose") before = err.join("");
      return request(op, ...rest);
    }) as typeof r.client.request;
    const ctx = r.ctx as unknown as Record<string, unknown>;
    ctx["language"] = async () => language;
    ctx["json"] = false;
    ctx["emit"] = (_: unknown, text: () => string) => out.push(text());
    r.ctx.stderr.on?.("data", (d: Buffer) => err.push(d.toString()));
    return { ...r, err, out, before: () => before };
  }

  // Fails if who will see the line's name and description is not told before it is shared, or not
  // how to change them first; or part of what is said there is English.
  it("what everyone will see is told first, then the result", async (t) => {
    const words = { title: "官网改版", about: "only ours", by: "person", at: "a", pending: false };
    const r = there(t, { words });
    writeFileSync(r.rulesFile("team"), '{"version": 1}', { mode: 0o600 });
    const run = lineShareCommand({ sleep: async () => {} });
    assert.equal(await run.run(r.ctx, { values: {} as never, positionals: ["team"] }), EXIT.ok);
    assert.equal(
      r.before(),
      [
        "共享 team 时，它的名称和说明会一起放上去，参加这条 line 的人都看得到：",
        '  名称："官网改版"',
        '  说明："only ours"',
        "想先改，这次就不要确认：执行 batolin line describe team 改好，再共享一次。",
        "",
      ].join("\n"),
    );
    assert.match(
      r.out[0] ?? "",
      /^要把 team 放到云端上，到这里确认：\n {2}https:\/\/c\.example\S+\n在等确认……/,
    );
    assert.match(
      r.out[1] ?? "",
      /^team 已经放到云端上，这台电脑参加了它（已确认）。lines\/team\/rules\.json /,
    );
    for (const l of [...r.err, ...r.out].join("\n").split("\n"))
      if (l.trim() !== "" && !/^ {2}http/.test(l)) assert.match(l, HAN, l);
  });

  // Fails if what is on the screen changes in either language: read both, side by side
  // (test/fixtures/line-share.*.txt; BATOLIN_TEST_WRITE=1 writes them anew).
  it("the whole screen, as kept: before it is confirmed, and after", async (t) => {
    const drawn: string[][] = [];
    for (const language of ["en", "zh"] as const) {
      const words = { title: "Website", about: "the new home page", by: "person", at: "a" };
      const r = there(t, { words: { ...words, pending: false } }, language);
      const rules = JSON.stringify({ version: 2, sources: { ci: { publish: ["t.ci.>"] } } });
      writeFileSync(r.rulesFile("team"), rules, { mode: 0o600 });
      const run = lineShareCommand({ sleep: async () => {} });
      await run.run(r.ctx, { values: {} as never, positionals: ["team"] });
      const at = shownUpstream("the hub", language);
      const parsed = validateRules(rules, "team", "rules.json").rules;
      const names = [
        { kind: "seat", name: "dev" },
        { kind: "seat", name: "test" },
        { kind: "source", name: "ci" },
      ];
      const came = {
        registered: ["dev", "test"],
        not_registered: [
          { kind: "source", name: "ci", reason: "not_allowed" },
          { kind: "seat", name: "old", reason: "no_answer" },
        ],
      };
      const page = {
        kind: "line.create",
        proposal_id: "P".repeat(22),
        initiator: { user: "lan:alice", device: K1, device_name: "laptop" },
        params: { name: "team", rules, joining: { device: K1, name: "laptop" } },
      };
      const screen = [
        "# before it is confirmed",
        ...willComeAlong({ names } as never, "team", at, language, parsed, "<this device>"),
        r.before().trimEnd(),
        ...confirmPage(page, language),
        "",
        "# on a public deployment, where it is confirmed on its page",
        r.out[0] ?? "",
        "",
        "# after it",
        r.out[1] ?? "",
        ...cameAlongText(came as never, at, language),
        "",
      ].join("\n");
      const file = new URL(`./fixtures/line-share.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, screen);
      assert.equal(screen, readFileSync(file, "utf8"), language);
      drawn.push(screen.split("\n"));
    }
    assert.equal(drawn[0]?.length, drawn[1]?.length, "line for line");
  });

  // Fails if a proposal refused, or a mistake in the command, is English there.
  it("refused, and wrong", async (t) => {
    const no = there(t, { decided: { state: "rejected" } });
    writeFileSync(no.rulesFile("team"), '{"version": 1}', { mode: 0o600 });
    const share = lineShareCommand({ sleep: async () => {} });
    const said = (r: ReturnType<typeof there>, command: typeof share, ...positionals: string[]) =>
      command.run(r.ctx, { values: {} as never, positionals }).then(
        () => assert.fail("not refused"),
        (e: Error) => e.message,
      );
    assert.equal(
      await said(no, share, "team"),
      "把 team 放到云端上：rejected。什么都没有变。team 还只在这台电脑上。",
    );
    assert.equal(
      await said(there(t), share, "default"),
      "line default 没有规则文件，没法共享（lines/default/rules.json）",
    );
    assert.equal(await said(there(t), share, "a b"), '"a b" 不能当 line 的名字');
    assert.equal(
      await said(there(t, { lines: ["team"] }), share, "team"),
      "line team 已经在云端上。要改它的规则，用 rules push",
    );
    // Fails if the problems of the file, which are English still, come with nothing said of that.
    const bad = there(t);
    writeFileSync(bad.rulesFile("team"), '{"version": 1, "names": "x"}', { mode: 0o600 });
    assert.equal(
      await said(bad, share, "team"),
      "team 的规则文件有错，什么都没有提交（上面几条是英文）",
    );
    assert.match(bad.err.join(""), /^lines\/team\/rules\.json\S* error: /);
    assert.deepEqual(bad.proposed, [], "nothing submitted");
    const add = deviceLinesChangeCommand("add", { sleep: async () => {} });
    assert.equal(await said(there(t), add), "至少写一条 line");
    assert.equal(await said(there(t, { lines: ["team"] }), add, "team"), "这台电脑已经参加了 team");
    const part = there(t);
    await add.run(part.ctx, { values: {} as never, positionals: ["team"] });
    assert.match(part.out.at(-1) ?? "", /^这台电脑参加了 team（已确认）$/);
  });
});
