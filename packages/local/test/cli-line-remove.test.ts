// `batolin line remove` and `batolin line keep` (4.13 "删除一条 line", decision 0047) against a
// stand-in for the local process: what is listed before the question, whom it asks, and in which
// order it goes to the hub and clears here. Against a real one and a hub: hub/line-remove-shared.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type CommandContext, UsageError } from "../src/cli/command.ts";
import {
  hereLines,
  hubLines,
  lineKeep,
  lineRemoveCommand,
  lineRemoveHooks,
} from "../src/cli/commands/line-remove.ts";
import { confirmPage, confirmSummary } from "../src/cli/confirm-page.ts";
import {
  endingLines,
  endingLineText,
  stoppedRemovals,
  stoppedRemovalText,
  undeclaredSeats,
  undeclaredSeatText,
} from "../src/cli/ending-lines.ts";
import { hubWaitHooks } from "../src/cli/hub-connection.ts";
import { main } from "../src/cli/main.ts";
import { LeftPending } from "../src/cli/proposal-wait.ts";
import { type Client, RequestError } from "../src/client.ts";
import { fileParts, openFileStores } from "../src/local/process.ts";
import { storeFaults } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, Sandbox, until, writeFileSync } from "./helpers.ts";
import { ok } from "./world.ts";

const HERE = {
  ...{ line: "team", joined: false, view: null, current: false, queued: 0, declared: 0 },
  ...{ seats: [], sources: [], rules_file: null },
};
const SEATS = [
  { seat: "dev", state: "working", started: true, declared: true },
  { seat: "qa", state: "idle", started: false, declared: false },
];
const ON_HUB = {
  devices: [
    { device_name: "box", connected: true, seats: ["dev", "qa"], sources: [] },
    { device_name: "laptop", connected: false, seats: ["ops"], sources: ["ci"] },
  ],
  collaborators: [
    { user: "lan:bo", name: "Bo", devices: 2, seats: ["bo-dev"], sources: [] },
    { user: "lan:cy", name: null, devices: 1, seats: [], sources: [] },
  ],
  queued: 3,
};
const DONE = {
  ...{ line: "team", seats: ["dev", "qa"], sources: [], dropped: 2 },
  ...{ moved_to: "/d/removed/team-1", current: null },
};
const ID = "P".repeat(22);
const refused = (code: string, message = code) => new RequestError({ code, message });

type Answers = Record<string, (params: Record<string, unknown>) => unknown>;

/** One run: the requests made, what was printed, and how it ended. `person`: null, off a terminal. */
async function run(
  t: TestContext,
  args: { values?: Record<string, unknown>; json?: boolean; keep?: boolean },
  answers: Answers = {},
  person: { says?: string | null; chooses?: number | null } | null = null,
) {
  const kept = { ...lineRemoveHooks };
  const wait = hubWaitHooks.waitMs;
  hubWaitHooks.waitMs = 0;
  t.after(() => {
    Object.assign(lineRemoveHooks, kept);
    hubWaitHooks.waitMs = wait;
  });
  const asked: string[] = [];
  lineRemoveHooks.interactive = () => person !== null;
  lineRemoveHooks.yes = async (_ctx, question) => {
    asked.push(question);
    return person?.says === "y";
  };
  let offered: readonly string[] = [];
  lineRemoveHooks.choose = async (_ctx, title, options) => {
    asked.push(title);
    offered = options;
    return person?.chooses ?? null;
  };
  const all: Answers = {
    "line.remove": (p) => (p["check"] === true ? HERE : DONE),
    "line.keep": () => ({}),
    "local.status": () => ({ cloud: { device_id: "K".repeat(43), device_name: "box", lines: [] } }),
    "cloud.control": () => {
      throw refused("not_found");
    },
    // Confirmed on a page elsewhere: only waited for here.
    "cloud.propose": () => ({ proposal_id: ID, confirm_url: "https://hub.example/p" }),
    "cloud.proposal": () => ({ state: "confirmed" }),
    "line.list": () => [{ line: "team" }, { line: "default" }, { line: "ops" }],
    ...answers,
  };
  const ops: string[] = [];
  const sent: Record<string, unknown>[] = [];
  const client = {
    caller: { kind: "operator" },
    request: async (op: string, params: Record<string, unknown> = {}) => {
      const what = params["check"] === true ? `${op} check` : op;
      ops.push(op === "cloud.control" ? String(params["operation"]) : what);
      sent.push(params);
      const answer = all[op];
      if (answer === undefined) throw new Error(`not expected: ${op}`);
      return answer(params);
    },
  } as unknown as Client;
  const [out, err]: [string[], string[]] = [[], []];
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const emitted: unknown[] = [];
  const ctx = {
    language: async () => "en",
    ...{ env: {}, stdin: Readable.from([]), stdout, stderr, json: args.json === true },
    signal: new AbortController().signal,
    inHostSession: async () => false,
    connect: async () => client,
    emit: (r: unknown, text: () => string) => {
      emitted.push(r);
      out.push(text());
    },
  } as unknown as CommandContext;
  const command = args.keep ? lineKeep : lineRemoveCommand({ pollMs: 1, sleep: async () => {} });
  let ended: unknown = null;
  try {
    ended = await command.run(ctx, { values: (args.values ?? {}) as never, positionals: ["team"] });
  } catch (e) {
    ended = e;
  }
  await new Promise((r) => setImmediate(r));
  /** What was asked for at last of the one request that changes something here. */
  const last = () => {
    const at = Math.max(ops.lastIndexOf("line.remove"), ops.lastIndexOf("line.keep"));
    return sent[at] as Record<string, unknown>;
  };
  return {
    ...{ ended, ops, sent, last, asked, offered, emitted },
    ...{ out: out.join("\n"), err: err.join("") },
  };
}

/** The line's owner, taking part in it here, the hub reached. */
const OWNER: Answers = {
  "line.remove": (p) =>
    p["check"] === true ? { ...HERE, joined: true, view: "owner", seats: SEATS } : DONE,
  "cloud.control": () => ON_HUB,
  "cloud.devices": () => [
    { device: "L", name: "laptop", self: false },
    { device: "K", name: "box", self: true },
  ],
};
const codeOf = (e: unknown) => (e instanceof RequestError ? e.code : e);
const adviceOf = (e: unknown) =>
  ((e as RequestError).details["advice"] as string[] | undefined)?.join("\n") ?? "";

describe("line remove: what is said before it is asked (4.13)", () => {
  // Fails if what waits, who works, what batolin stops, what is declared, or where the rules file
  // is, is left out; or a line of a kind there is nothing of is there.
  it("on this computer", () => {
    const all = { ...HERE, seats: SEATS, sources: ["ci"], queued: 4, declared: 1 };
    assert.deepEqual(hereLines({ ...all, rules_file: "/d/lines/team/rules.json" }), [
      "line team is removed from this computer, for good:",
      "  4 messages not delivered yet: they are lost, and whoever sent them is not told",
      "  2 seats: dev (working, batolin started it, and stops it now); qa (idle)",
      "  1 source: ci",
      "  1 declaration in config.json (a backup is made)",
      "  its rules file, moved aside, not deleted: /d/lines/team/rules.json",
      "  sessions you opened go on, without a seat",
    ]);
    assert.deepEqual(hereLines(HERE), [
      "line team is removed from this computer, for good:",
      "  no message waits",
      "  no seats",
    ]);
  });

  // Fails if another computer of this user, a collaborator with how many computers and which
  // seats, or what waits on the hub is not there; if this computer is listed as another; or if a
  // name could move the cursor.
  it("on the hub", () => {
    assert.deepEqual(hubLines("team", ON_HUB, "box"), [
      "line team is removed from the hub, for good: its rules and its names go, and the name can be used again",
      "  3 messages on the hub, not delivered yet: they are lost",
      "  your other computer, clearing its own in 7 days unless you keep the line there (batolin line keep team):",
      '    "laptop" (off now): seat ops; source ci',
      "  collaborators, who only leave it; nothing is cleared on their computers:",
      '    "Bo": 2 computers, seat bo-dev',
      "    lan:cy: 1 computer, no seats",
    ]);
    // Two computers of one name: the other one is there, whichever comes first.
    const [box, laptop] = ON_HUB.devices.map((d) => ({
      ...d,
      device_name: "mac",
      connected: true,
    }));
    const here = { ...HERE, seats: SEATS };
    for (const devices of [
      [box, laptop],
      [laptop, box],
    ]) {
      const alike = { ...ON_HUB, devices } as typeof ON_HUB;
      const said = hubLines("team", alike, "mac", here).join("\n");
      assert.match(said, /your other computer, [^\n]*\n {4}"mac": seat ops; source ci\n/);
      assert.doesNotMatch(said, /mac: seats dev, qa/);
    }
    const evil = { ...ON_HUB, collaborators: [{ ...ON_HUB.collaborators[0], name: "a\u001b[2J" }] };
    assert.ok(
      !hubLines("team", evil as never, null)
        .join("\n")
        .includes("\u001b"),
    );
    assert.equal(hubLines("team", { devices: [], collaborators: [], queued: 0 }, null).length, 1);
  });
});

describe("line remove: a line of this computer's own", () => {
  // Fails if anything is removed before the person says yes, with the list before it on standard
  // error; or if yes does not remove it, its text saying what went and where the rules file is.
  it("asked once; no is no", async (t) => {
    for (const says of ["", "n", "team", null]) {
      const r = await run(t, {}, {}, { says });
      assert.deepEqual([r.ended, r.asked.length], [0, 1], String(says));
      assert.ok(!r.ops.includes("line.remove"), String(says));
      assert.match(r.err, /^line team is removed from this computer[\s\S]*nothing changed\n$/);
    }
    const r = await run(t, {}, {}, { says: "y" });
    // Then whether one of that name is on the hub as well.
    assert.deepEqual(r.ops, [
      ...["line.remove check", "line.remove check", "line.remove", "line.contents"],
    ]);
    assert.deepEqual(r.last(), { line: "team" });
    assert.equal(
      r.out,
      "line team is removed from this computer: 2 seats, 2 messages not delivered\nits rules file is kept in /d/removed/team-1",
    );
  });

  // Fails if it goes on off a terminal without --yes, or --yes does not do; or if --json gives
  // anything but line.remove's own reply, the list kept off it.
  it("off a terminal: --yes; --json: the reply as it is", async (t) => {
    const no = await run(t, {});
    assert.ok(no.ended instanceof UsageError);
    assert.match((no.ended as Error).message, /--yes/);
    assert.ok(!no.ops.includes("line.remove"));
    const r = await run(t, { values: { yes: true }, json: true });
    assert.deepEqual([r.ended, r.asked, r.emitted], [0, [], [DONE]]);
    assert.match(r.err, /no message waits/);
  });

  // Fails if the current line goes without another chosen: --use, the person's choice (default
  // first, never the line itself), or a usage error off a terminal; or a choice not made removes.
  it("the current line: another one first", async (t) => {
    const current: Answers = {
      "line.remove": (p) => (p["check"] === true ? { ...HERE, current: true } : DONE),
    };
    const off = await run(t, { values: { yes: true } }, current);
    assert.match((off.ended as Error).message, /--use <line>/);
    assert.ok(!off.ops.includes("line.remove"));
    const given = await run(t, { values: { yes: true, use: "ops" } }, current);
    assert.deepEqual(given.last(), { line: "team", use: "ops" });
    const chosen = await run(t, {}, current, { says: "y", chooses: 1 });
    assert.deepEqual([...chosen.offered], ["default", "ops"]);
    assert.deepEqual(chosen.last(), { line: "team", use: "ops" });
    const none = await run(t, {}, current, { says: "y", chooses: null });
    assert.deepEqual([none.ended, none.ops.includes("line.remove")], [0, false]);
    // Not the current one: --use is no use, and said so.
    const idle = await run(t, { values: { yes: true, use: "ops" } });
    assert.deepEqual(idle.last(), { line: "team" });
    assert.match(idle.err, /--use changes nothing/);
  });

  // Fails if one of this user's on the hub, of that name, is not told of: when there is none
  // here, and after the one here has gone.
  it("one of that name on the hub: how to remove that", async (t) => {
    const hub: Answers = { "cloud.control": () => ON_HUB };
    const r = await run(t, { values: { yes: true } }, hub);
    assert.match(r.out, /batolin line remove team --on-hub removes it there$/);
    const none = await run(
      t,
      { values: { yes: true } },
      {
        ...hub,
        "line.remove": () => {
          throw refused("not_found", "there is no line team on this computer");
        },
      },
    );
    assert.equal(codeOf(none.ended), "not_found");
    assert.match(adviceOf(none.ended), /--on-hub/);
  });
});

describe("line remove: a line on the hub", () => {
  // Fails if this computer is cleared before the hub's removal is confirmed, or without its
  // proposal; or if what is on the hub is not listed before the question.
  it("its owner: the hub first, then here, with the proposal", async (t) => {
    const r = await run(t, { values: { yes: true } }, OWNER);
    assert.deepEqual(r.ops, [
      ...["line.remove check", "line.contents", "cloud.devices", "hub.kept", "line.remove check"],
      ...["cloud.propose", "cloud.proposal", "line.remove"],
    ]);
    assert.deepEqual(r.sent[r.ops.indexOf("cloud.propose")], {
      kind: "line.remove",
      params: { line: "team" },
    });
    assert.deepEqual(r.last(), { line: "team", proposal_id: ID });
    assert.match(
      r.err,
      /"Bo": 2 computers, seat bo-dev[\s\S]*line team is removed from this computer/,
    );
    assert.match(r.err, /your other computer, [^\n]*\n {4}"laptop"/, "this one is not another");
    assert.match(r.out, /removed from the hub and this computer/);
  });

  // Fails if what would stop it here (a line after it that is not there, config.json broken) is
  // found only once the hub's is gone, or once the person has said yes; or the line named is not
  // what is looked at.
  it("what would stop it here: found before the hub is asked", async (t) => {
    const looked: unknown[] = [];
    const r = await run(
      t,
      { values: { use: "ops" } },
      {
        ...OWNER,
        "line.remove": (p) => {
          if (p["check"] !== true) return DONE;
          if (p["use"] === undefined) {
            return { ...HERE, joined: true, view: "owner", current: true };
          }
          looked.push(p["use"]);
          throw refused("bad_request", "there is no line ops on this computer");
        },
      },
      { says: "y" },
    );
    assert.equal(codeOf(r.ended), "bad_request");
    assert.deepEqual([looked, r.asked], [["ops"], []]);
    assert.ok(!r.ops.includes("cloud.propose") && !r.ops.includes("line.remove"));
    const typo = await run(t, { values: { use: "defalut" } }, OWNER, { says: "y" });
    assert.equal(codeOf(typo.ended), "bad_request");
    assert.match((typo.ended as Error).message, /no line defalut on this computer/);
    assert.deepEqual([typo.ops, typo.asked], [["line.list"], []]);
  });

  // Fails if one on the hub is cleared here without the hub, because whose it is is not known yet;
  // or if the hub's word that it is another's changes anything.
  it("whose it is not known here: the hub is asked", async (t) => {
    const here = (p: Record<string, unknown>) =>
      p["check"] === true ? { ...HERE, joined: true, view: null } : DONE;
    const mine = await run(t, { values: { yes: true } }, { ...OWNER, "line.remove": here });
    assert.deepEqual(mine.last(), { line: "team", proposal_id: ID });
    const anothers = await run(
      t,
      { values: { yes: true } },
      {
        "line.remove": here,
        "cloud.control": () => {
          throw refused("not_allowed");
        },
      },
    );
    assert.equal(codeOf(anothers.ended), "not_allowed");
    assert.ok(!anothers.ops.includes("line.remove"));
  });

  // Fails if one rejected, failed or run out of time clears anything here.
  it("not confirmed: nothing here", async (t) => {
    for (const state of ["rejected", "failed", "expired"]) {
      const r = await run(
        t,
        { values: { yes: true } },
        { ...OWNER, "cloud.proposal": () => ({ state }) },
      );
      assert.equal(codeOf(r.ended), state);
      assert.ok(!r.ops.includes("line.remove"), state);
    }
  });

  // Fails if, submitted and not confirmed here (no terminal, no passphrase file), it is not left
  // so, with what will become of this computer's part.
  it("left pending: said what follows", async (t) => {
    const r = await run(
      t,
      { values: { yes: true } },
      {
        ...OWNER,
        "cloud.propose": () => ({ proposal_id: ID, confirm_url: null }),
      },
    );
    assert.ok(r.ended instanceof LeftPending);
    assert.match(r.ended.next ?? "", /team goes from this computer too, by itself/);
    assert.ok(!r.ops.includes("line.remove"));
  });

  // Fails if a hub not reached, or too old, has anything changed; or does not say what to do.
  it("no hub, or an old one: nothing, and what to do", async (t) => {
    const at = (code: string): Answers => ({
      ...OWNER,
      "cloud.control": () => {
        throw refused(code);
      },
    });
    const off = await run(t, { values: { yes: true } }, at("offline"));
    assert.equal(codeOf(off.ended), "offline");
    assert.match(adviceOf(off.ended), /device lines remove team[\s\S]*--on-hub/);
    const old = await run(t, { values: { yes: true } }, at("unknown_op"));
    assert.equal(codeOf(old.ended), "unknown_op");
    assert.match(adviceOf(old.ended), /hub's computer first/);
    for (const r of [off, old]) {
      assert.ok(!r.ops.includes("cloud.propose") && !r.ops.includes("line.remove"));
    }
  });

  // Fails if the hub's half done, this computer's failed, is not said.
  it("gone from the hub, not cleared here: said", async (t) => {
    const r = await run(
      t,
      { values: { yes: true } },
      {
        ...OWNER,
        "line.remove": (p) => {
          if (p["check"] === true) return { ...HERE, joined: true, view: "owner" };
          throw refused("internal");
        },
      },
    );
    assert.equal(codeOf(r.ended), "internal");
    assert.match(r.err, /team is removed from the hub; what is left of it here is not cleared yet/);
  });

  // Fails if a collaborator is asked for a proposal, or is not told that the line goes on.
  it("a collaborator: only this computer, no proposal", async (t) => {
    const r = await run(
      t,
      { values: { yes: true } },
      {
        "line.remove": (p) =>
          p["check"] === true ? { ...HERE, joined: true, view: "collaborator" } : DONE,
      },
    );
    assert.deepEqual(r.ops, ["line.remove check", "line.remove check", "line.remove"]);
    assert.deepEqual(r.last(), { line: "team" });
    assert.match(r.err, /goes on on the hub for the others.*batolin line leave team/);
  });

  // Fails if --on-hub touches this computer, is taken where this computer takes part in the line,
  // or for one that is not this user's.
  it("--on-hub: the hub's alone", async (t) => {
    const values = { yes: true, "on-hub": true };
    const r = await run(t, { values }, { "cloud.control": () => ON_HUB });
    assert.deepEqual([r.ended, r.emitted.at(-1)], [0, { line: "team", on_hub: true }]);
    assert.ok(!r.ops.some((o) => o.startsWith("line.remove")));
    const part = await run(
      t,
      { values },
      {
        "local.status": () => ({ cloud: { device_id: "K".repeat(43), lines: ["team"] } }),
      },
    );
    const anothers = await run(
      t,
      { values },
      {
        "cloud.control": () => {
          throw refused("not_allowed");
        },
      },
    );
    const use = await run(t, { values: { ...values, use: "ops" } });
    for (const x of [part, anothers, use]) {
      assert.ok(x.ended instanceof UsageError, String(x.ended));
      assert.ok(!x.ops.includes("cloud.propose"));
    }
  });
});

describe("a line removed elsewhere, and what is said of one removed", () => {
  // Fails if line keep does not keep it, or gives anything but the line with --json.
  it("line keep", async (t) => {
    const r = await run(t, { keep: true });
    assert.deepEqual(
      [r.ops, r.last(), r.emitted],
      [["line.keep"], { line: "team" }, [{ line: "team" }]],
    );
  });

  // Fails if status and doctor do not say where it was removed, when it goes and what to do; say
  // that a collaborator's goes by itself; or take what is not of the shape.
  it("ending_lines, in words", () => {
    const at = new Date(2026, 11, 31, 15, 4).getTime();
    const mine = endingLineText({ line: "team", by: "lap\u001btop", clears_at: at }, "en");
    assert.match(
      mine,
      /^line team was removed on your computer “lap[^”]*top”: .* on 2026-12-31 15:04\. /,
    );
    assert.ok(!mine.includes("\u001b"));
    assert.match(mine, /batolin line keep team; .*batolin line remove team$/);
    const theirs = endingLineText({ line: "team", by: null, clears_at: null }, "en");
    assert.match(theirs, /removed by its owner; what is on this computer stays/);
    const good = { line: "team", by: null, clears_at: null };
    const bad = [null, {}, { ...good, line: "a b" }, { ...good, clears_at: "soon" }];
    assert.deepEqual(endingLines({ ending_lines: [good, ...bad] }), [good]);
    assert.deepEqual(endingLines({}), []);
  });

  // Fails if a person is not told that a seat is out of config.json, when its messages go and how to
  // keep them; or is told to put back one with nothing to lose.
  it("undeclared_seats, in words", () => {
    const at = new Date(2026, 11, 31, 14, 32).getTime();
    const dev = { line: "team", seat: "dev", queued: 2, drops_at: at };
    assert.equal(
      undeclaredSeatText(dev, "en", at - 1),
      "seat team:dev is no longer in config.json: its 2 messages are dropped at 14:32; put it back to keep them, or batolin seat rm team:dev to have it done now",
    );
    assert.match(
      undeclaredSeatText({ ...dev, queued: 1 }, "en", at - 1),
      /its 1 message is dropped at/,
    );
    assert.match(undeclaredSeatText(dev, "en", at), /are dropped once it has stopped;/);
    assert.equal(
      undeclaredSeatText({ ...dev, queued: 0 }, "en", at - 1),
      "seat team:dev is no longer in config.json",
    );
    const bad = [null, { ...dev, seat: "a b" }, { ...dev, queued: "2" }, { ...dev, drops_at: "x" }];
    assert.deepEqual(undeclaredSeats({ undeclared_seats: [dev, ...bad] }), [dev]);
    assert.deepEqual(undeclaredSeats({}), []);
  });

  // Fails if a removal that stopped half-way is not said, with why and what goes on by itself; or
  // if its words, another program's error, could move the cursor.
  it("stopped_removals, in words", () => {
    const stopped = { line: "team", after: "cleared", why: "config.json is not valid\u001b[2J" };
    const [s, ...more] = stoppedRemovals({ stopped_removals: [stopped, null, { line: "team" }] });
    assert.deepEqual([s, more], [stopped, []]);
    const said = stoppedRemovalText(stopped, "en");
    assert.match(said, /^removing line team stopped half-way: config\.json is not valid/);
    assert.match(said, /its seats and messages are gone already.*goes on by itself/);
    assert.ok(!said.includes("\u001b"));
    assert.doesNotMatch(
      stoppedRemovalText({ ...stopped, after: "begun" }, "en"),
      /are gone already/,
    );
    assert.deepEqual(stoppedRemovals({}), []);
  });

  // Fails if the page a person confirms does not say that it cannot be undone, whose devices
  // clear theirs, and that collaborators only leave; or its last line does not name the line.
  it("the confirmation page", () => {
    const content = {
      ...{ proposal_id: ID, kind: "line.remove", created: 1, exp: 2 },
      initiator: { user: "lan:joseph", device_name: "box" },
      params: {
        line: "team",
        devices_shown: [{ device: "K".repeat(43), name: "laptop" }],
        collaborators_shown: [{ user: "lan:bo", name: "Bo", prefix: "bo-", devices: 2 }],
        names_released: [{ name: "dev", kind: "seat" }],
      },
    };
    const page = confirmPage(content, "en").join("\n");
    assert.match(page, /REMOVE line "team", for good: .*cannot be undone/);
    assert.match(page, /7 days after it hears of this[^\n]*\n {4}"laptop" \(check code /);
    assert.match(page, /only leave it[^\n]*\n {4}"Bo" lan:bo: 2 devices, names starting bo-/);
    assert.match(page, /names released:\n {4}dev \(seat\)/);
    assert.match(confirmSummary(content, "en"), /^Remove the line "team", for good$/);
  });
});

// Fails if a removal that stopped half-way, config.json broken under it, is not said by status and
// by doctor (an error), as a real local process has it; or is still said once it has gone on.
it("stopped half-way, for real: status and doctor say so until it is done", async (t) => {
  const sb = new Sandbox(t);
  const path = join(sb.home, "config.json");
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const start = { argv: ["claude"], cwd: "/tmp" };
  const seat = { name: "bot", line: "old", kind: "claude-code", run: "manual", start };
  const good = JSON.stringify({ version: 1, seats: [seat] });
  writeFileSync(path, good, { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) =>
    fileParts(openFileStores(sb.home, store, () => {})),
  );
  await local.start(identity(sb.home));
  const op = await sb.raw();
  t.after(() => op.close());
  ok({ ...(await op.helloReply({ line: "old" })), result: {} });
  ok(await op.request("seat.register", { name: "dev" }));
  const cli = async (argv: string[]) => {
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    const text: string[] = [];
    stdout.on("data", (d: Buffer) => text.push(d.toString()));
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    await main(argv, { env, stdin: Readable.from([]), stdout, stderr });
    return text.join("");
  };
  storeFaults.midClear = () => writeFileSync(path, "{ broken", { mode: 0o600 });
  t.after(() => {
    storeFaults.midClear = null;
  });
  assert.equal((await op.request("line.remove", { line: "old" }))["ok"], false);
  storeFaults.midClear = null;
  const said = /removing line old stopped half-way: .*its seats and messages are gone already/;
  assert.match(await cli(["status", "default"]), said);
  const checks = async () =>
    (JSON.parse(await cli(["doctor", "--json"])) as { checks: Record<string, string>[] }).checks;
  const its = (await checks()).filter((c) => c["code"] === "line_removal_stopped");
  assert.deepEqual([its.length, its[0]?.["level"]], [1, "error"]);
  assert.match(its[0]?.["message"] ?? "", said);

  writeFileSync(path, good, { mode: 0o600 });
  await until(async () => !said.test(await cli(["status", "default"])), 10_000);
  assert.ok(!(await checks()).some((c) => c["code"] === "line_removal_stopped"));
});
