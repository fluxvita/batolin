import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { rulesPushCommand } from "../src/cli/commands/rules.ts";
import type { Language } from "../src/cli/words/catalogue.ts";
import { type Client, RequestError } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { ConnectionLost } from "../src/cloud/connection.ts";
import { LineNames } from "../src/cloud/line-names.ts";
import { deviceKey } from "../src/device-key.ts";
import { prepareHome } from "../src/home.ts";
import { canonicalize } from "../src/hub/proposals/jcs.ts";
import type { ProposalChannel } from "../src/local/cloud-proposals.ts";
import type { RequestContext, RequestHandler } from "../src/local/connections.ts";
import { rulesDraftHandlers } from "../src/local/rules-draft.ts";
import { memoryAdoption, RulesStore } from "../src/local/rules-store.ts";
import { Store } from "../src/local/store/store.ts";
import { RULES_TEXT_MAX_BYTES } from "../src/rules-text.ts";
import { assertNotRoot, Sandbox, writeFileSync } from "./helpers.ts";
import { world } from "./world.ts";

assertNotRoot();

// rules.pull and rules.push (4.14, 4.13; 5.10 line.rules): the draft of a line on the cloud,
// written from the cloud's rules with their rules version as its base; submitted as a
// line.rules proposal with that base, signed with the device key on the control channel.

const ORIGIN = "https://cloud.example.test";
const ID = "AbCdEfGhIjKlMnOpQrStUv";
const OPERATOR: Caller = { kind: "operator", line: "default" };
const RULES = { version: 1, seats: [{ match: [{ prefix: "w-" }], publish: { deny: ["t.x.>"] } }] };

function rig(t: TestContext, { joinCloud = true } = {}) {
  const sb = new Sandbox(t);
  const home = prepareHome(join(sb.home, "home"), undefined, { socket: false }).path;
  const key = deviceKey(home);
  if (joinCloud) {
    writeCloudFile(home, { origin: ORIGIN, device_id: key.thumbprint, device_name: "box" });
  }
  const store = Store.open(join(sb.home, "local.db"));
  t.after(() => store.close());
  store.cloudLines.setJoined(["ops"]);
  /** What the next pull lands (the cloud's rules and their version), or the error it throws. */
  const cloud: {
    rules: unknown;
    rulesVersion: string;
    error: Error | null;
    /** A collaborator's view of the line (5.10 sync.pull view), when set. */
    collaborator?: boolean;
  } = {
    rules: RULES,
    rulesVersion: "rv-1",
    error: null,
  };
  const pulls: string[] = [];
  const pull = async (line: string) => {
    pulls.push(line);
    if (cloud.error !== null) throw cloud.error;
    store.cloudLines.put({
      line,
      version: Math.random(),
      retention_days: 30,
      rulesText: JSON.stringify(cloud.rules),
      rulesProblem: null,
      rulesVersion: cloud.rulesVersion,
      names: [],
      subscriptions: [],
      ...(cloud.collaborator === true
        ? {
            view: "collaborator" as const,
            owner: "corp:alice",
            collaborators: [{ user: "corp:bob", name: "Bob", prefix: "b-" }],
          }
        : {}),
    });
  };
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  const replies: unknown[] = [];
  const channel: ProposalChannel = {
    names: new LineNames(() => []),
    request: async (op, params) => {
      sent.push({ op, params });
      const r = replies.shift();
      if (r instanceof Error) throw r;
      if (r !== null && typeof r === "object" && "frame" in r) {
        return (r as { frame: Record<string, unknown> }).frame;
      }
      return { id: "c1", ok: true, result: r };
    },
  };
  const handlers = new Map<string, RequestHandler>(
    rulesDraftHandlers({
      home,
      channel,
      lines: store.cloudLines,
      pull,
      now: () => 1_800_000_000_000,
    }),
  );
  const call = async (op: string, frame: Record<string, unknown>, caller = OPERATOR) =>
    (handlers.get(op) as RequestHandler)({
      caller,
      request: { id: "1", op, frame: { id: "1", op, ...frame } },
    } as unknown as RequestContext);
  const draft = join(home, "lines", "ops", "rules.json");
  return { home, key, store, cloud, pulls, sent, replies, call, draft };
}

function refusedWith(code: string, message?: RegExp) {
  return (err: unknown) =>
    err instanceof ProtocolError && err.code === code && (message?.test(err.message) ?? true);
}

describe("rules.pull", () => {
  // Fails if the cloud's rules are not pulled first and written as the draft (2-space JSON), the
  // rules version not recorded as its base and returned, a different draft there not backed up
  // first (its path returned), or one that is the same backed up.
  it("writes the cloud's rules as the draft; backs up a different one; records the base", async (t) => {
    const r = rig(t);
    const first = (await r.call("rules.pull", { line: "ops" })) as Record<string, unknown>;
    assert.deepEqual(r.pulls, ["ops"]);
    assert.deepEqual(first, { rules_version: "rv-1", backup: null });
    assert.equal(readFileSync(r.draft, "utf8"), `${JSON.stringify(RULES, null, 2)}\n`);
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-1");
    const same = (await r.call("rules.pull", { line: "ops" })) as Record<string, unknown>;
    assert.equal(same["backup"], null, "the same text: no backup");
    writeFileSync(r.draft, '{"version":1}\n');
    r.cloud.rulesVersion = "rv-2";
    const again = (await r.call("rules.pull", { line: "ops" })) as Record<string, unknown>;
    assert.deepEqual(again, { rules_version: "rv-2", backup: `${r.draft}.bak` });
    assert.equal(readFileSync(`${r.draft}.bak`, "utf8"), '{"version":1}\n');
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-2");
  });

  // Fails if more than one draft is said to be kept, or the one kept is not the last there was.
  it("one draft kept: an earlier .bak is replaced", async (t) => {
    const r = rig(t);
    await r.call("rules.pull", { line: "ops" });
    for (const limits of [{ seat_hour: 1 }, { seat_hour: 2 }]) {
      writeFileSync(r.draft, JSON.stringify({ version: 1, limits }));
      await r.call("rules.pull", { line: "ops" });
    }
    assert.match(readFileSync(`${r.draft}.bak`, "utf8"), /"seat_hour":2/);
    assert.deepEqual(
      readdirSync(dirname(r.draft)).filter((f) => f.startsWith("rules.json")),
      ["rules.json", "rules.json.bak"],
    );
  });

  // Fails if a draft is said to be fit to push that is refused, or the other way round: changed
  // since it was pulled; the hub's rules changed since; never pulled at all.
  it("what doctor says of a draft is what a push comes to", async (t) => {
    const r = rig(t);
    const drift = (of = r) =>
      new RulesStore({ home: of.home, adoption: memoryAdoption(), cloud: of.store.cloudLines })
        .check()
        .problems.find((p) => p.drift !== undefined)?.drift;
    const mine = JSON.stringify({ ...RULES, limits: { seat_hour: 3 } });
    const base = async () => {
      r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/p/${ID}` });
      await r.call("rules.push", { line: "ops" });
      const jws = r.sent.at(-1)?.params["proposal"] as string;
      const body = JSON.parse(Buffer.from(jws.split(".")[1] as string, "base64url").toString());
      return body.params.base as string;
    };
    await r.call("rules.pull", { line: "ops" });
    assert.equal(drift(), undefined);
    writeFileSync(r.draft, mine);
    assert.deepEqual(drift(), { line: "ops", keys: ["limits"], behind: false, at: "the cloud" });
    assert.equal(await base(), "rv-1", "what the hub goes by: accepted");
    // Somebody else's change comes in by itself; the draft's base stays, and the hub refuses it.
    const comesIn = (of: typeof r, rulesVersion: string | null) =>
      of.store.cloudLines.put({
        ...{ line: "ops", version: 9, retention_days: 30, names: [], subscriptions: [] },
        ...{ rulesText: JSON.stringify(RULES), rulesProblem: null, rulesVersion },
      });
    comesIn(r, "rv-2");
    assert.equal(drift()?.behind, true);
    assert.equal(await base(), "rv-1", "not rv-2, which the hub has now: refused there");
    // Never pulled: refused here.
    const never = rig(t);
    comesIn(never, "rv-1");
    mkdirSync(dirname(never.draft), { recursive: true, mode: 0o700 });
    writeFileSync(never.draft, mine);
    assert.equal(drift(never)?.behind, true);
    await assert.rejects(
      never.call("rules.push", { line: "ops" }),
      refusedWith("bad_request", /pull/),
    );
    // Nor is it fit to push where the hub gave no version either: none is not the same as none.
    comesIn(never, null);
    assert.equal(drift(never)?.behind, true);
  });

  // Fails if a device that has not joined a cloud, a line not taken part in (default included),
  // a session caller, or a cloud that cannot be reached is not refused as 4.14 says, or the draft
  // is written then.
  it("not_found, not_allowed, offline: nothing written", async (t) => {
    const r = rig(t);
    await assert.rejects(r.call("rules.pull", { line: "dev" }), refusedWith("not_found"));
    await assert.rejects(r.call("rules.pull", { line: "default" }), refusedWith("not_found"));
    await assert.rejects(
      r.call("rules.pull", { line: "ops" }, { kind: "seat", line: "ops", name: "w-1" } as Caller),
      refusedWith("not_allowed"),
    );
    r.cloud.error = new ConnectionLost("not connected", "not_connected");
    await assert.rejects(r.call("rules.pull", { line: "ops" }), refusedWith("offline"));
    assert.equal(existsSync(r.draft), false);
    const lone = rig(t, { joinCloud: false });
    await assert.rejects(lone.call("rules.pull", { line: "ops" }), refusedWith("not_found"));
  });
});

describe("rules.push", () => {
  // Fails if the draft's text is not submitted as a line.rules proposal {line, base, rules}
  // signed with the device key, base the version rules.pull recorded; the reply not passed back;
  // or the rules submitted not recorded (canonical) for the base to move on with.
  it("submits the draft's text with its base, signed", async (t) => {
    const r = rig(t);
    await r.call("rules.pull", { line: "ops" });
    const text = '{\n  "seats": [{"match": [{"prefix": "w-"}]}],\n  "version": 1\n}\n';
    writeFileSync(r.draft, text);
    r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
    const res = await r.call("rules.push", { line: "ops" });
    assert.deepEqual(res, { proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
    const [s] = r.sent;
    assert.equal(s?.op, "proposal.submit");
    const jws = String(s?.params["proposal"]);
    const [h, p, sig] = jws.split(".") as [string, string, string];
    const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    const ok = verify(
      "sha256",
      Buffer.from(`${h}.${p}`),
      { key: createPublicKey({ key: header.jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      Buffer.from(sig, "base64url"),
    );
    assert.ok(ok, "signed with the device key");
    const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    assert.equal(payload.kind, "line.rules");
    assert.deepEqual(payload.params, { line: "ops", base: "rv-1", rules: text });
    assert.equal(
      r.store.cloudLines.get("ops")?.draftPushed,
      canonicalize(JSON.parse(text)),
      "recorded for the base to move on",
    );
  });

  // Fails if a draft without a base, with error-level problems (given back as problems), over
  // 256 KiB, or missing is submitted; or the cloud's not_joined is not not_found and its
  // rules_changed not passed back.
  it("refused before submitting; the cloud's refusals as 4.14 says", async (t) => {
    const r = rig(t);
    mkdirSync(dirname(r.draft), { recursive: true, mode: 0o700 });
    writeFileSync(r.draft, JSON.stringify(RULES));
    await assert.rejects(
      r.call("rules.push", { line: "ops" }),
      refusedWith("bad_request", /rules pull ops/),
    );
    await r.call("rules.pull", { line: "ops" });
    writeFileSync(r.draft, '{"version": 1, "nope": true}');
    await assert.rejects(r.call("rules.push", { line: "ops" }), (err: unknown) => {
      assert.ok(err instanceof ProtocolError && err.code === "bad_request");
      const problems = err.extra["problems"] as { severity: string; path: string }[];
      assert.ok(problems.some((p) => p.severity === "error" && p.path === "/nope"));
      return true;
    });
    writeFileSync(r.draft, `{"version": 1, "$comment": "${"x".repeat(RULES_TEXT_MAX_BYTES)}"}`);
    await assert.rejects(r.call("rules.push", { line: "ops" }), refusedWith("bad_request", /over/));
    assert.equal(r.sent.length, 0, "nothing submitted");
    writeFileSync(r.draft, JSON.stringify(RULES));
    r.replies.push({
      frame: { id: "c1", ok: false, error: { code: "not_joined", message: "no" } },
    });
    await assert.rejects(r.call("rules.push", { line: "ops" }), refusedWith("not_found"));
    r.replies.push({
      frame: { id: "c1", ok: false, error: { code: "rules_changed", message: "pull again" } },
    });
    await assert.rejects(r.call("rules.push", { line: "ops" }), refusedWith("rules_changed"));
  });

  // Fails if, once a pull brings the rules last submitted (confirmed), the draft's base does not
  // move on to their rules version; or a pull of other rules moves it.
  it("the base moves on when the rules submitted are the cloud's", async (t) => {
    const r = rig(t);
    await r.call("rules.pull", { line: "ops" });
    const mine = { seats: [{ match: [{ prefix: "w-" }] }], version: 1 };
    writeFileSync(r.draft, JSON.stringify(mine));
    r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
    await r.call("rules.push", { line: "ops" });
    // Someone else's change lands first (a pull of sync, not rules.pull): the base stays.
    r.store.cloudLines.put({
      line: "ops",
      version: 9,
      retention_days: 30,
      rulesText: JSON.stringify({ version: 1 }),
      rulesProblem: null,
      rulesVersion: "rv-x",
      names: [],
      subscriptions: [],
    });
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-1");
    // Ours, confirmed (other key order): the base moves on.
    r.store.cloudLines.put({
      line: "ops",
      version: 10,
      retention_days: 30,
      rulesText: JSON.stringify({ version: 1, seats: [{ match: [{ prefix: "w-" }] }] }),
      rulesProblem: null,
      rulesVersion: "rv-2",
      names: [],
      subscriptions: [],
    });
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-2");
  });
});

describe("the draft's base, after review", () => {
  /** Lands the cloud's `rules` at `rulesVersion` as a pull would (the proposal confirmed). */
  const land = (r: ReturnType<typeof rig>, rules: unknown, rulesVersion: string) =>
    r.store.cloudLines.put({
      line: "ops",
      version: Math.random(),
      retention_days: 30,
      rulesText: JSON.stringify(rules),
      rulesProblem: null,
      rulesVersion,
      names: [],
      subscriptions: [],
    });
  const P = { version: 1, seats: [{ match: [{ prefix: "w-" }] }] };

  // Fails if a pull after a push leaves the rules submitted recorded: their landing later would
  // move the base of a draft written from the rules before them, and a push of it would pass
  // over that change unseen (no rules_changed).
  it("push, then pull: the submitted rules landing do not move the new draft's base", async (t) => {
    const r = rig(t);
    await r.call("rules.pull", { line: "ops" });
    writeFileSync(r.draft, JSON.stringify(P));
    r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
    await r.call("rules.push", { line: "ops" });
    await r.call("rules.pull", { line: "ops" });
    assert.equal(r.store.cloudLines.get("ops")?.draftPushed, null, "forgotten by the pull");
    land(r, P, "rv-2");
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-1");
  });

  // Fails if rules the cloud has with an array in another order count as the ones submitted (the
  // order of seats, match and the like means something): the base must stay.
  it("an array in another order: not the rules submitted, the base stays", async (t) => {
    const r = rig(t);
    await r.call("rules.pull", { line: "ops" });
    const mine = { version: 1, seats: [{ match: ["a", "b"] }, { match: [{ prefix: "w-" }] }] };
    writeFileSync(r.draft, JSON.stringify(mine));
    r.replies.push({ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` });
    await r.call("rules.push", { line: "ops" });
    land(r, { version: 1, seats: [{ match: [{ prefix: "w-" }] }, { match: ["a", "b"] }] }, "rv-2");
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-1");
    land(r, { version: 1, seats: [{ match: ["b", "a"] }, { match: [{ prefix: "w-" }] }] }, "rv-3");
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-1");
    land(r, mine, "rv-4");
    assert.equal(r.store.cloudLines.get("ops")?.draftBase, "rv-4", "the same: moved on");
  });
});

describe("canonicalize, as the draft comparison uses it", () => {
  // Fails if two documents that differ only in key order differ, or two whose arrays are in
  // another order are the same (the order of names, seats and the like means something).
  it("object keys sorted, arrays in their order", () => {
    assert.equal(
      canonicalize({ b: 1, a: { d: [1, 2], c: "x" } }),
      canonicalize({ a: { c: "x", d: [1, 2] }, b: 1 }),
    );
    assert.notEqual(canonicalize({ a: [1, 2] }), canonicalize({ a: [2, 1] }));
    assert.equal(canonicalize({ a: [{ y: 1, x: 2 }] }), '{"a":[{"x":2,"y":1}]}');
  });
});

describe("batolin rules push", () => {
  function cli(answers: Record<string, unknown[]>, language: Language = "en") {
    const texts: string[] = [];
    const out: Record<string, unknown>[] = [];
    const errors: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => errors.push(d.toString("utf8")));
    const ctx = {
      env: {},
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr,
      signal: new AbortController().signal,
      json: false,
      connect: async () =>
        ({
          request: async (op: string) => {
            const list = answers[op] ?? [];
            const a = list.length > 1 ? list.shift() : list[0];
            if (a instanceof Error) throw a;
            return a;
          },
        }) as unknown as Client,
      language: async () => language,
      emit: (result: unknown, text: () => string) => {
        out.push(result as Record<string, unknown>);
        texts.push(text());
      },
      readStdin: async () => "",
    } as unknown as CommandContext;
    return { ctx, out, errors, texts };
  }
  const deps = { pollMs: 1, sleep: async () => {} };

  // Fails if the confirmation address is not given (pending), the wait does not end at
  // confirmed, or a refused proposal does not end with its state.
  it("pending, then the outcome", async () => {
    const ok = cli({
      "rules.push": [{ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` }],
      "cloud.proposal": [{ state: "pending" }, { state: "confirmed" }],
    });
    const code = await rulesPushCommand(deps).run(ok.ctx, { values: {}, positionals: ["ops"] });
    assert.equal(code, 0);
    assert.deepEqual(
      ok.out.map((o) => o["state"]),
      ["pending", "confirmed"],
    );
    const no = cli({
      "rules.push": [{ proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` }],
      "cloud.proposal": [{ state: "failed", reason: "rules_changed" }],
    });
    await assert.rejects(
      rulesPushCommand(deps).run(no.ctx, { values: {}, positionals: ["ops"] }),
      (err: unknown) =>
        err instanceof RequestError &&
        err.code === "failed" &&
        err.details["reason"] === "rules_changed",
    );
  });

  // Fails if part of it is English at a Chinese terminal (0054): where to confirm, how it ended, or
  // that nothing changed.
  it("in Chinese, whole", async () => {
    const pushed = { proposal_id: ID, confirm_url: `${ORIGIN}/confirm/${ID}` };
    const states = [[{ state: "confirmed" }], [{ state: "failed", reason: "rules_changed" }]];
    const [ok, no] = states.map((s) => cli({ "rules.push": [pushed], "cloud.proposal": s }, "zh"));
    const run = (c = ok) =>
      rulesPushCommand(deps).run(c?.ctx as never, { values: {}, positionals: ["ops"] });
    await run();
    assert.deepEqual(ok?.texts, [
      `要修改 line ops 的规则，到这里确认：\n  ${ORIGIN}/confirm/${ID}\n在等确认……（在那之前，现在的规则照旧有效）`,
      "line ops 的规则改好了（已确认）；这台电脑取到新规则后生效",
    ]);
    await assert.rejects(run(no), /^Error: 这次规则改动：.*什么都没有变。现在的规则照旧有效。$/);
    await assert.rejects(
      rulesPushCommand(deps).run(cli({}, "zh").ctx, { values: {}, positionals: [] }),
      /只写一条 line/,
    );
  });

  // Fails if a draft refused for its problems does not show them as rules check does.
  it("a draft refused for its problems: shown", async () => {
    const r = cli({
      "rules.push": [
        new RequestError({
          code: "bad_request",
          message: "lines/ops/rules.json has errors",
          problems: [
            {
              file: "lines/ops/rules.json",
              severity: "error",
              path: "/nope",
              message: "unknown key",
            },
          ],
        }),
      ],
    });
    await assert.rejects(rulesPushCommand(deps).run(r.ctx, { values: {}, positionals: ["ops"] }));
    assert.match(r.errors.join(""), /lines\/ops\/rules\.json: error: \/nope: unknown key/);
  });
});

describe("rules.pull and rules.push in the local process", () => {
  // Fails if the local process does not answer them (unknown_op), or answers a device that has
  // not joined a cloud otherwise than not_found.
  it("answered: not_found without a cloud", async (t) => {
    const w = await world(t);
    const op = await w.open();
    for (const name of ["rules.pull", "rules.push"]) {
      const r = await op.request(name, { line: "ops" });
      assert.equal((r["error"] as Record<string, unknown>)["code"], "not_found", name);
    }
  });
});

describe("rules.pull and rules.push on a collaborator's device", () => {
  // Fails if a collaborator's device may pull a line's rules into a draft or push one (what it
  // gets is a view, 4.14, 6.2), or anything is written or submitted then.
  it("not_allowed: nothing written, nothing submitted", async (t) => {
    const r = rig(t);
    r.cloud.collaborator = true;
    await assert.rejects(
      r.call("rules.pull", { line: "ops" }),
      refusedWith("not_allowed", /collaborator/),
    );
    assert.equal(existsSync(r.draft), false);
    r.store.cloudLines.setDraft("ops", { base: "rv-1" });
    mkdirSync(join(r.home, "lines", "ops"), { recursive: true });
    writeFileSync(r.draft, JSON.stringify(RULES));
    await assert.rejects(r.call("rules.push", { line: "ops" }), refusedWith("not_allowed"));
    assert.equal(r.sent.length, 0);
  });
});
