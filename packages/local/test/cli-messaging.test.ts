// The messaging and query commands (4.13): publish, sub ls / add / rm, cap set, msg recent,
// queue and log (with --follow). Each runs through main in-process against a local process run
// in-process with its rules file, over the real socket: text and --json output, and the exit
// codes of 4.13. What a caller may see is the local process's to decide; its tests cover that.

import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import { main } from "../src/cli/main.ts";
import { seatHere } from "../src/cli/no-seat.ts";
import { queueWords } from "../src/cli/words/queue.ts";
import { type Client, RequestError } from "../src/client.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { GH, world } from "./world.ts";

assertNotRoot();

interface Run {
  code: Promise<number>;
  stdout: () => string;
  stderr: () => string;
}

function start(argv: string[], env: NodeJS.ProcessEnv, stdin = "", signal?: AbortSignal): Run {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = main(argv, {
    env,
    stdin: Readable.from([Buffer.from(stdin)]),
    stdout,
    stderr,
    ...(signal === undefined ? {} : { signal }),
  });
  return { code, stdout: () => out.join(""), stderr: () => err.join("") };
}

async function cli(argv: string[], env: NodeJS.ProcessEnv, stdin = "") {
  const r = start(argv, env, stdin);
  const code = await r.code;
  await new Promise((resolve) => setImmediate(resolve));
  return { code, stdout: r.stdout(), stderr: r.stderr() };
}

/**
 * A line whose rules list the source gh; seat dev; the environments of the operator, of dev and
 * of gh (each only what connecting needs).
 */
async function setup(t: TestContext) {
  const w = await world(t, { version: 1, sources: GH });
  await w.seat("dev");
  const operator = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
  const as = (kind: "seat" | "source", name: string) => ({
    ...operator,
    BATOLIN_CREDENTIAL: w.store.identities.issueCredential(kind, "default", name).credential,
  });
  return { w, operator, dev: as("seat", "dev"), gh: as("source", "gh") };
}

const EN = { say: queueWords("en"), language: "en" } as const;

describe("batolin sub add / sub ls / sub rm", () => {
  // Fails if the subject or --fallback is not passed, the table or --json is wrong, or removing
  // does not remove.
  it("a seat subscribes, lists and unsubscribes", async (t) => {
    const { operator, dev } = await setup(t);
    const added = await cli(["sub", "add", "t.gh.>"], dev);
    assert.deepEqual(
      [added.code, added.stdout],
      [EXIT.ok, "dev subscribed to t.gh.>\n"],
      added.stderr,
    );
    const fallback = await cli(["sub", "add", "t.ci.>", "--fallback", "--json"], dev);
    assert.deepEqual(JSON.parse(fallback.stdout), {
      seat: "dev",
      subject: "t.ci.>",
      fallback: true,
      static: false,
    });
    const ls = await cli(["sub", "ls"], operator);
    assert.equal(ls.code, EXIT.ok);
    assert.match(ls.stdout, /^line default\nSEAT +SUBJECT +KIND\n/);
    assert.match(ls.stdout, /\ndev +t\.gh\.> +-\n/);
    assert.match(ls.stdout, /\ndev +t\.ci\.> +fallback\n/);
    const json = JSON.parse((await cli(["sub", "ls", "--seat", "dev", "--json"], operator)).stdout);
    assert.ok(Array.isArray(json) && json.every((s: { seat: string }) => s.seat === "dev"));
    const rm = await cli(["sub", "rm", "t.gh.>"], dev);
    assert.deepEqual([rm.code, rm.stdout], [EXIT.ok, "unsubscribed from t.gh.>\n"]);
    assert.doesNotMatch((await cli(["sub", "ls"], operator)).stdout, /t\.gh\.>/);
    assert.equal((await cli(["sub", "add"], dev)).code, EXIT.usage);
  });

  // Fails if an operator's sub.add error is not exit 1 with the code (sub.add is a seat's).
  it("the local process's refusal is exit 1 with its code", async (t) => {
    const { operator } = await setup(t);
    const r = await cli(["sub", "add", "t.gh.>"], operator);
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /^batolin: not_allowed: /);
  });
});

describe("batolin publish", () => {
  // Fails if the body is not standard input as it is, the dedup key, author, reply-to, refs or
  // deliver are not passed, the output is not the id and the deliveries, or a duplicate is not
  // said to be one.
  it("a source publishes standard input with its dedup key; a duplicate says so", async (t) => {
    const { w, dev, gh } = await setup(t);
    await cli(["sub", "add", "t.gh.>"], dev);
    const ref = "01JDZ3F0R8P2C6X1Z9Y3K7M5QB";
    const argv = [
      "publish",
      "t.gh.acme.issue.1",
      "--dedup-key",
      "k1",
      "--reply-to",
      ref,
      "--author",
      "alice",
      "--ref",
      ref,
      "--ref",
      ref,
      "-",
    ];
    const r = await cli(argv, gh, "line 1\n$HOME `x`\n");
    assert.equal(r.code, EXIT.ok, r.stderr);
    const [id, delivery] = r.stdout.trimEnd().split("\n");
    assert.match(delivery ?? "", /^dev \S+/);
    const m = w.store.getMessage(id as string);
    assert.equal(m?.body, "line 1\n$HOME `x`\n");
    assert.equal(m?.dedup_key, "k1");
    assert.equal(m?.author, "alice");
    assert.deepEqual(m?.refs, [ref, ref]);
    assert.equal(m?.reply_to, ref);
    const again = await cli(argv, gh, "line 1\n$HOME `x`\n");
    assert.match(again.stdout, new RegExp(`^${id} \\(a duplicate`));
    const json = JSON.parse(
      (await cli([...argv.slice(0, 3), "k2", "--json", "-"], gh, "x")).stdout,
    );
    assert.deepEqual(Object.keys(json).sort(), ["deliveries", "duplicate", "id", "relayed"]);
  });

  // Fails if a usage mistake is not exit 2, or a refused publish (a source without a dedup key)
  // is not exit 1.
  it("usage mistakes are exit 2; a refusal is exit 1", async (t) => {
    const { gh } = await setup(t);
    assert.equal((await cli(["publish", "t.gh.a.b"], gh)).code, EXIT.usage, "no -");
    assert.equal(
      (await cli(["publish", "t.gh.a.b", "--deliver", "loud", "-"], gh)).code,
      EXIT.usage,
    );
    const r = await cli(["publish", "t.gh.a.b", "-"], gh, "x");
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /^batolin: bad_request: /);
  });
});

describe("batolin cap set", () => {
  // Fails if the ceiling is not passed (the delivery mode does not follow it), none does not
  // remove it, or a wrong mode is not a usage error.
  it("sets and removes this seat's ceiling for a subject", async (t) => {
    const { dev, gh } = await setup(t);
    await cli(["sub", "add", "t.gh.>"], dev);
    const set = await cli(["cap", "set", "t.gh.>", "hold"], dev);
    assert.deepEqual(
      [set.code, set.stdout],
      [EXIT.ok, "the ceiling for t.gh.> is hold\n"],
      set.stderr,
    );
    const held = await cli(
      ["publish", "t.gh.a.b", "--dedup-key", "1", "--deliver", "now", "-"],
      gh,
      "x",
    );
    assert.match(held.stdout, /\ndev hold/);
    const none = await cli(["cap", "set", "t.gh.>", "none"], dev);
    assert.deepEqual([none.code, none.stdout], [EXIT.ok, "removed the ceiling for t.gh.>\n"]);
    const freed = await cli(
      ["publish", "t.gh.a.b", "--dedup-key", "2", "--deliver", "now", "-"],
      gh,
      "x",
    );
    assert.doesNotMatch(freed.stdout, /\ndev hold/);
    assert.equal((await cli(["cap", "set", "t.gh.>", "loud"], dev)).code, EXIT.usage);
  });
});

describe("batolin msg recent / queue", () => {
  // Fails if the messages are not listed newest first with sender and body, --limit and the
  // next page are not passed through, or --json differs from msg.recent's result.
  it("msg recent lists the latest messages; the next page is offered", async (t) => {
    const { operator, dev, gh } = await setup(t);
    await cli(["sub", "add", "t.gh.>"], dev);
    await cli(["publish", "t.gh.a.b", "--dedup-key", "1", "-"], gh, "first\n");
    await cli(["publish", "t.gh.a.b", "--dedup-key", "2", "-"], gh, "second\nmore\n");
    const r = await cli(["msg", "recent", "t.gh.>"], operator);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(
      r.stdout,
      /^line default\n\S+ {2}\S+ {2}source gh {2}t\.gh\.a\.b\n {2}second\n {2}more\n\S+ {2}\S+ {2}source gh {2}t\.gh\.a\.b\n {2}first\n$/,
    );
    const one = await cli(["msg", "recent", "t.gh.>", "--limit", "1"], operator);
    // The line named first, then one message's head (its body lines are indented).
    assert.equal(one.stdout.split("\n").filter((l) => !l.startsWith("  ")).length - 2, 1);
    const next = /--before (\S+)/.exec(one.stderr)?.[1];
    assert.ok(next, one.stderr);
    const older = await cli(["msg", "recent", "t.gh.>", "--before", next], operator);
    assert.match(older.stdout, /\n {2}first\n$/);
    assert.doesNotMatch(older.stdout, /second/, "only the page before");
    const json = JSON.parse((await cli(["msg", "recent", "t.gh.>", "--json"], operator)).stdout);
    assert.deepEqual(Object.keys(json).sort(), ["messages", "next"]);
    assert.equal(
      (await cli(["msg", "recent", "t.gh.>", "--limit", "0"], operator)).code,
      EXIT.usage,
    );
  });

  // Fails if the queue is not listed with stage and mode, or --json differs from queue.list's.
  it("queue lists a seat's messages with their stage and mode", async (t) => {
    const { operator, dev, gh } = await setup(t);
    await cli(["sub", "add", "t.gh.>"], dev);
    const pub = await cli(["publish", "t.gh.a.b", "--dedup-key", "1", "-"], gh, "x");
    const id = pub.stdout.split("\n")[0] as string;
    const r = await cli(["queue", "dev"], operator);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /^line default\nID +STAGE +MODE +FROM +SUBJECT +TIME\n/);
    assert.match(r.stdout, new RegExp(`\\n${id} +\\S+ +\\S+ +source gh +t\\.gh\\.a\\.b +\\S+\\n`));
    const json = JSON.parse((await cli(["queue", "dev", "--json"], operator)).stdout);
    assert.equal(json[0].message.id, id);
    assert.ok(typeof json[0].stage === "string");
    assert.equal((await cli(["queue"], operator)).code, EXIT.usage);
  });

  // Fails if a seat that is not there is said to have no messages; if the line it is on is not told
  // to a person, or is to a session; if a source passes for a seat; or if one that is there, with
  // nothing waiting, is said not to be.
  it("queue of a seat that is not there: said so, and where it is", async (t) => {
    const { w, operator, dev } = await setup(t);
    const none = { host: null, sessionId: null, hostPid: null, hostStart: null };
    const caps = { push: [], take: [], confirms: false };
    for (const line of ["team", "ops"])
      w.store.identities.newInstance(line, "fe", "operator", caps, none);
    const empty = await cli(["queue", "dev"], operator);
    assert.deepEqual([empty.code, empty.stdout], [EXIT.ok, "line default\nno messages\n"]);
    const there = await cli(["queue", "team:fe"], operator);
    assert.deepEqual([there.code, there.stdout], [EXIT.ok, "line team\nno messages\n"]);

    const other = await cli(["queue", "fe"], operator);
    assert.deepEqual([other.code, other.stdout], [EXIT.error, ""]);
    assert.match(
      other.stderr,
      /not_found: there is no seat "fe" on line default; there is one on ops, team: batolin queue ops:fe, or batolin queue team:fe$/m,
    );
    const nowhere = await cli(["queue", "team:web", "--json"], operator);
    assert.equal(nowhere.code, EXIT.error);
    assert.deepEqual(JSON.parse(nowhere.stdout), {
      error: {
        code: "not_found",
        message: 'there is no seat "web" on line team: batolin status team shows those there are',
      },
    });
    const session = await cli(["queue", "fe"], dev);
    assert.equal(session.code, EXIT.error);
    assert.match(session.stderr, /there is no seat "fe" on line default$/m);
    assert.match((await cli(["queue", "gh"], operator)).stderr, /there is no seat "gh" on line/);
    const two = await cli(["queue", "team:fe", "--line", "ops"], operator);
    assert.equal(two.code, EXIT.usage);
    assert.match(two.stderr, /team:fe is given, and --line ops/);
  });

  // Fails if another line that cannot be asked takes the place of the answer; or if this one's own
  // failure is passed over.
  it("queue of a seat that is not there: another line does not answer", async () => {
    const client = (line: string, status: () => unknown) =>
      ({
        caller: { kind: "operator", line },
        request: async (op: string) =>
          op === "line.list" ? ["ops", "team"].map((l) => ({ line: l, seats: 1 })) : status(),
      }) as unknown as Client;
    const refuse = (code: string) => () => {
      throw new RequestError({ code, message: code });
    };
    const others: Record<string, Client> = {
      ops: client("ops", refuse("offline")),
      team: client("team", () => [{ seat: "fe", instance: null }]),
    };
    const ctx = {
      signal: new AbortController().signal,
      connect: async ({ line }: { line: string }) => others[line],
    } as unknown as CommandContext;
    const here = client("default", refuse("not_found"));
    await assert.rejects(
      seatHere(ctx, here, "fe", (at) => `batolin queue ${at}`, EN),
      {
        code: "not_found",
        message:
          'there is no seat "fe" on line default; there is one on team: batolin queue team:fe',
      },
    );
    await assert.rejects(seatHere(ctx, client("default", refuse("offline")), "fe", String, EN), {
      code: "offline",
    });
  });

  // Fails if a seat of another computer is said to have no messages: what waits for it is there.
  it("queue of a seat on another computer: said where", async () => {
    const seat = { seat: "fe", instance: null, device_name: "mini", remote_reason: null };
    const client = {
      caller: { kind: "operator", line: "team" },
      request: async () => [seat],
    } as unknown as Client;
    const ctx = { signal: new AbortController().signal } as unknown as CommandContext;
    await assert.rejects(seatHere(ctx, client, "fe", String, EN), {
      code: "not_local",
      message: 'seat fe is on another computer ("mini"): run this there',
    });
  });
});

describe("batolin log", () => {
  // Fails if the events are not printed one per line with their fields, the filters are not
  // passed, or --json differs from log.query's result.
  it("shows the run log, filtered", async (t) => {
    const { operator, dev, gh } = await setup(t);
    await cli(["sub", "add", "t.gh.>"], dev);
    await cli(["publish", "t.gh.a.b", "--dedup-key", "1", "-"], gh, "x");
    const r = await cli(["log", "--subject", "t.gh.>"], operator);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const [head, ...lines] = r.stdout.trimEnd().split("\n");
    assert.equal(head, "line default", "the line named first");
    assert.ok(lines.length > 0);
    for (const l of lines) assert.match(l, /^\S+ {2}\S+ {2}.*subject=t\.gh\.a\.b/);
    assert.ok(
      lines.some((l) => / {2}accepted {2}line=default {2}/.test(l)),
      r.stdout,
    );
    const none = await cli(["log", "--seat", "nobody"], operator);
    assert.equal(none.stdout, "line default\nno events\n");
    const page = await cli(["log", "--limit", "1"], operator);
    assert.equal(page.stdout.trimEnd().split("\n").length, 2, "the line named, then one event");
    assert.match(page.stderr, /^batolin: more events: batolin log --before \d+\n$/);
    const json = JSON.parse((await cli(["log", "--json", "--limit", "1"], operator)).stdout);
    assert.deepEqual(Object.keys(json).sort(), ["events", "next"]);
    assert.equal(json.events.length, 1);
    assert.equal(
      (await cli(["log", "--follow", "--from", "2026-01-01T00:00:00Z"], operator)).code,
      EXIT.usage,
    );
  });

  // Fails if --follow does not print events as they are written (as NDJSON stream events with
  // --json), does not stop on interruption with exit 0, or keeps silent when the local process
  // ends the stream.
  it("--follow prints events as they come; interrupted, it exits 0", async (t) => {
    const { w, operator, dev, gh } = await setup(t);
    await cli(["sub", "add", "t.gh.>"], dev);
    const stop = new AbortController();
    const text = start(["log", "--follow", "--subject", "t.gh.>"], operator, "", stop.signal);
    const json = start(["log", "--follow", "--json"], operator);
    await until(() => w.local.connectionStats().filter((c) => c.streams > 0).length === 2);
    await cli(["publish", "t.gh.a.b", "--dedup-key", "1", "-"], gh, "x");
    await until(() => /accepted/.test(text.stdout()) && /accepted/.test(json.stdout()));
    stop.abort();
    assert.equal(await text.code, EXIT.ok);
    assert.match(text.stdout(), / {2}accepted {2}line=default {2}.*subject=t\.gh\.a\.b/);
    const events = json
      .stdout()
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.ok(events.every((e) => e.event === "log" && typeof e.record.type === "string"));
    // The local process ends the stream: said on standard error, exit 0.
    await w.local.shutdown();
    assert.equal(await json.code, EXIT.ok);
    assert.match(json.stderr(), /the log stream ended: shutdown/);
  });
});
