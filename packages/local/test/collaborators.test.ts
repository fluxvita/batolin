import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import type { CommandContext, OptionValues } from "../src/cli/command.ts";
import { EXIT, UsageError } from "../src/cli/command.ts";
import {
  collaboratorLs,
  collaboratorRmCommand,
  expiresIn,
  inviteCreateCommand,
  lineLeaveCommand,
} from "../src/cli/commands/collaborators.ts";
import { RequestError } from "../src/client.ts";
import { assertNotRoot } from "./helpers.ts";

assertNotRoot();

// The collaborators' commands (4.13; 6.1) against a stand-in local process: what they check
// before asking anything, what they submit through cloud.propose, and how they wait.

const ID = "AbCdEfGhIjKlMnOpQrStUv";
const URL = `https://cloud.example.test/confirm/${ID}`;
const alice = "corp:alice";
const bob = "corp:bob";

/** A ctx answering each op from `answers` in turn (the last one repeats). */
function rig(answers: Record<string, unknown[]>, env: NodeJS.ProcessEnv = {}) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const out: unknown[] = [];
  const texts: string[] = [];
  const errors: string[] = [];
  const stderr = new PassThrough();
  stderr.on("data", (d: Buffer) => errors.push(d.toString()));
  const ctx = {
    env,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr,
    signal: new AbortController().signal,
    json: false,
    connect: async () => ({
      caller: { kind: "operator", line: "default" },
      request: async (op: string, params: Record<string, unknown> = {}) => {
        asked.push({ op, params });
        const list = answers[op] ?? [];
        const a = list.length > 1 ? list.shift() : list[0];
        if (a instanceof Error) throw a;
        return a ?? {};
      },
      close: () => {},
    }),
    language: async () => "en" as const,
    emit: (r: unknown, text: () => string) => {
      out.push(r);
      texts.push(text());
    },
  } as unknown as CommandContext;
  return { ctx, asked, out, texts, errors };
}

const run = (
  c: { run: (ctx: CommandContext, a: { values: OptionValues; positionals: string[] }) => unknown },
  ctx: CommandContext,
  positionals: string[],
  values: OptionValues = {},
) => c.run(ctx, { values, positionals }) as Promise<number>;

const instant = { sleep: async () => {} };
const propose = { proposal_id: ID, confirm_url: URL };

describe("invite create", () => {
  // Fails if --prefix, --bind or --expires that do not pass reach the local process (they are
  // usage errors, 4.13), or the hours and days are not turned into seconds within 1h..30d.
  it("checked before anything is asked", async () => {
    const r = rig({});
    const cmd = inviteCreateCommand(instant);
    for (const values of [
      {},
      { prefix: "Bad Prefix" },
      { prefix: "b-", bind: "bob" },
      { prefix: "b-", bind: ":bob" },
      { prefix: "b-", expires: "30m" },
      { prefix: "b-", expires: "31d" },
      { prefix: "b-", expires: "7" },
    ] as OptionValues[]) {
      await assert.rejects(run(cmd, r.ctx, ["ops"], values), UsageError, JSON.stringify(values));
    }
    assert.equal(r.asked.length, 0);
    assert.deepEqual(
      ["1h", "12h", "7d", "30d", undefined].map((text) => expiresIn(text, "en")),
      [3600, 43200, 604800, 2592000, 604800],
    );
  });

  // Fails if invite.create is not submitted with {line, prefix, bind, expires_in}, the wait
  // is not the proposal's, or the link is said to be anywhere but the page confirmed on.
  it("submitted through cloud.propose and waited for", async () => {
    const r = rig({
      "cloud.propose": [propose],
      "cloud.proposal": [{ state: "pending" }, { state: "confirmed" }],
    });
    const code = await run(inviteCreateCommand(instant), r.ctx, ["ops"], {
      prefix: "b-",
      bind: bob,
      expires: "12h",
    });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(r.asked[0], {
      op: "cloud.propose",
      params: {
        kind: "invite.create",
        params: { line: "ops", prefix: "b-", bind: bob, expires_in: 43200 },
      },
    });
    assert.equal(r.asked.filter((a) => a.op === "cloud.proposal").length, 2);
    assert.match(r.texts[0] ?? "", /bound to corp:bob\), confirm at:\n {2}https:/);
    assert.match(r.texts[1] ?? "", /copy its link from the page you confirmed on/);
    const unbound = rig({ "cloud.propose": [propose], "cloud.proposal": [{ state: "confirmed" }] });
    await run(inviteCreateCommand(instant), unbound.ctx, ["ops"], { prefix: "b-" });
    assert.deepEqual(unbound.asked[0]?.params["params"], {
      line: "ops",
      prefix: "b-",
      bind: null,
      expires_in: 604800,
    });
    assert.match(unbound.texts[0] ?? "", /anyone with the link can accept/);
  });

  // Fails if a session may run it (told from its environment, before connecting).
  it("operators only", async () => {
    const r = rig({}, { CLAUDE_CODE_SESSION_ID: "x" });
    await assert.rejects(
      run(inviteCreateCommand(instant), r.ctx, ["ops"], { prefix: "b-" }),
      (e: unknown) => e instanceof RequestError && e.code === "not_allowed",
    );
    assert.equal(r.asked.length, 0);
  });
});

describe("collaborator ls, rm; line leave", () => {
  const owned = {
    line: "ops",
    view: "owner",
    owner: alice,
    self: alice,
    collaborators: [{ user: bob, name: "Bob\u001b[31m", prefix: "b-\u0007" }],
    stale: true,
  };

  // Fails if the list is not one line per collaborator (name, user, prefix) with a control
  // character made visible, or a list that may be out of date is not said.
  it("ls: one line each; stale said", async () => {
    const r = rig({ "collaborator.list": [owned] });
    assert.equal(await run(collaboratorLs, r.ctx, ["ops"]), EXIT.ok);
    assert.deepEqual(r.asked[0], { op: "collaborator.list", params: { line: "ops" } });
    assert.match(r.texts[0] ?? "", /NAME +USER +PREFIX\nBob\?\[31m +corp:bob +b-\?/);
    assert.match(r.errors.join(""), /may be out of date/);
  });

  // Fails if rm does not submit collaborator.remove {line, user}, or takes a user that is not a
  // stable identifier.
  it("rm: collaborator.remove with the user", async () => {
    const r = rig({ "cloud.propose": [propose], "cloud.proposal": [{ state: "confirmed" }] });
    assert.equal(await run(collaboratorRmCommand(instant), r.ctx, ["ops", bob]), EXIT.ok);
    assert.deepEqual(r.asked[0]?.params, {
      kind: "collaborator.remove",
      params: { line: "ops", user: bob },
    });
    await assert.rejects(run(collaboratorRmCommand(instant), r.ctx, ["ops", "bob"]), UsageError);
  });

  // Fails if leave does not remove this device's own user, lets the owner leave, or goes on
  // without knowing who this device's user is, on a list that may be out of date, or on a list
  // that does not have this device's user yet (pulled before the hello that told it).
  it("leave: oneself removed; not the owner; not on a list out of date", async () => {
    const mine = {
      ...owned,
      view: "collaborator",
      self: bob,
      stale: false,
      collaborators: [{ user: bob, name: "Bob", prefix: "b-" }],
    };
    const r = rig({
      "collaborator.list": [mine],
      "cloud.propose": [propose],
      "cloud.proposal": [{ state: "confirmed" }],
    });
    assert.equal(await run(lineLeaveCommand(instant), r.ctx, ["ops"]), EXIT.ok);
    assert.deepEqual(r.asked[1]?.params, {
      kind: "collaborator.remove",
      params: { line: "ops", user: bob },
    });
    assert.match(r.texts.at(-1) ?? "", /you left the line ops/);
    const owner = rig({ "collaborator.list": [{ ...owned, stale: false }] });
    await assert.rejects(
      run(lineLeaveCommand(instant), owner.ctx, ["ops"]),
      (e: unknown) => e instanceof RequestError && e.code === "bad_request",
    );
    const unknown = rig({ "collaborator.list": [{ ...mine, self: null }] });
    await assert.rejects(
      run(lineLeaveCommand(instant), unknown.ctx, ["ops"]),
      (e: unknown) => e instanceof RequestError && e.code === "offline",
    );
    const stale = rig({ "collaborator.list": [{ ...mine, stale: true }] });
    const behind = rig({ "collaborator.list": [{ ...mine, collaborators: [] }] });
    for (const r of [stale, behind]) {
      await assert.rejects(
        run(lineLeaveCommand(instant), r.ctx, ["ops"]),
        (e: unknown) => e instanceof RequestError && e.code === "offline",
      );
    }
    const asked = [owner, unknown, stale, behind].flatMap((r) => r.asked.map((a) => a.op));
    assert.ok(!asked.includes("cloud.propose"), "nothing submitted");
  });
});

describe("the collaborators' commands: operators, --json", () => {
  // Fails if collaborator ls, rm or line leave may be run by a session (told from its own
  // environment, before connecting).
  it("sessions refused before connecting", async () => {
    for (const [c, args] of [
      [collaboratorLs, ["ops"]],
      [collaboratorRmCommand(instant), ["ops", bob]],
      [lineLeaveCommand(instant), ["ops"]],
    ] as const) {
      const r = rig({}, { CLAUDE_CODE_SESSION_ID: "x" });
      await assert.rejects(
        run(c, r.ctx, [...args]),
        (e: unknown) => e instanceof RequestError && e.code === "not_allowed",
      );
      assert.equal(r.asked.length, 0);
    }
  });

  // Fails if --json does not give device reset-key's shapes: pending with the proposal and its
  // address, then confirmed with the proposal.
  it("--json: pending, then confirmed", async () => {
    const r = rig({ "cloud.propose": [propose], "cloud.proposal": [{ state: "confirmed" }] });
    await run(collaboratorRmCommand(instant), r.ctx, ["ops", bob]);
    assert.deepEqual(r.out, [
      { state: "pending", proposal_id: ID, confirm_url: URL },
      { state: "confirmed", proposal_id: ID },
    ]);
  });
});
