// A line's name and description (4.14 line.describe, decision 0058): who may change them, where they
// are kept for a line here and one on the hub, and what is shown when the hub has none.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { CloudSync } from "../src/cloud/sync.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { LineDescribe } from "../src/local/line-describe.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot, type RawConn, Sandbox } from "./helpers.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

type Reply = Record<string, unknown>;
const code = (r: Reply) => (r["error"] as { code?: string } | undefined)?.code ?? "ok";
const SAID = { title: "Release team", about: "Ships the CLI." };
const NONE = { title: null, about: null, by: null, at: null, pending: false };
const AT = "2026-12-26T10:00:00.000Z";

describe("a line that is only here", () => {
  const listed = async (conn: RawConn) => {
    const [l] = ok(await conn.request("line.list", {})) as unknown as Reply[];
    return [l?.["title"], l?.["about"], l?.["pending"]];
  };

  // Fails if the person cannot set, change one of, or take away the two; if line.list does not have
  // them; if a change is not in the run log, its text is, or the same again is one.
  it("set, one changed, one taken away; in line.list and the run log", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const op = await w.open();
    assert.deepEqual(ok(await op.request("line.describe", {})), NONE);
    assert.deepEqual(await listed(op), [null, null, false]);
    const set = ok(await op.request("line.describe", { line: "default", ...SAID }));
    assert.deepEqual({ ...set, at: typeof set["at"] }, { ...NONE, ...SAID, at: "string" });
    assert.deepEqual(ok(await op.request("line.describe", SAID)), set, "the same again");
    assert.deepEqual(await listed(dev), [SAID.title, SAID.about, false], "a session's too");
    ok(await op.request("line.describe", { title: null }));
    assert.deepEqual(await listed(op), [null, SAID.about, false]);
    const log = w.store.events().filter((e) => e.type === "described");
    assert.deepEqual(
      log.map((e) => [e.line, e.seat ?? null, e.from?.kind, e.action]),
      [
        ["default", null, "person", "title about"],
        ["default", null, "person", "title"],
      ],
    );
    assert.ok(!JSON.stringify(log).includes("Release"));
  });

  // Fails if a session changes them, is not told who can and how, reads another line's, or cannot
  // read its own; or if a line that is not there gets some.
  it("a session reads its own line's, and changes none", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev");
    const op = await w.open();
    ok(await op.request("line.describe", SAID));
    const no = await dev.request("line.describe", { title: "Mine" });
    assert.equal(code(no), "not_allowed");
    assert.match(JSON.stringify(no), /in their own terminal: batolin line describe default/);
    assert.equal(ok(await dev.request("line.describe", {}))["title"], SAID.title);
    assert.equal(code(await dev.request("line.describe", { line: "other" })), "not_allowed");
    assert.equal(code(await op.request("line.describe", { line: "ghost" })), "not_found");
    const half = { title: "New", about: "a\nb" };
    assert.equal(code(await op.request("line.describe", half)), "bad_request");
    assert.equal(ok(await op.request("line.describe", {}))["title"], SAID.title);
  });
});

/** A store with `team` on a hub that answers line.describe with `answer`. */
function onHub(t: TestContext, answer: (p: Reply) => Reply | Promise<Reply> = () => ({})) {
  const sb = new Sandbox(t);
  const store = Store.open(sb.paths.store, { fullfsync: false });
  t.after(() => store.close());
  const asked: Reply[] = [];
  const lines = new LineDescribe({
    store,
    listed: () => true,
    request: async (_line, op, p) => {
      asked.push({ op, ...p });
      return answer(p);
    },
  });
  store.cloudLines.setJoined(["team"]);
  const [handler] = lines.handlers();
  const describeLine = (p: Reply = {}) =>
    handler?.[1]({
      caller: { kind: "operator", line: "team" },
      request: { frame: p },
    } as unknown as RequestContext) as Promise<unknown>;
  /** A pull of team, as a hub gives it. */
  const pulled = async (more: Reply) => {
    const sync = new CloudSync({ lines: store.cloudLines, log: () => {} });
    const part = { line: "team", version: 1, retention_days: 14, rules: { version: 1 }, ...more };
    const snapshots = [{ ...part, names: [], subscriptions: [] }];
    await sync.connected(
      { request: async () => ({ id: "x", ok: true, result: { snapshots } }) },
      { lines: ["team"] },
    );
  };
  const log = () => store.events().filter((e) => e.type === "described");
  return { store, lines, asked, describeLine, pulled, log };
}
const hubs = (more: object = {}) => ({ ...SAID, described: { by: "box", at: AT }, ...more });

describe("a line on the hub", () => {
  // Fails if a change is kept here without the hub's having it, is asked for as another, or is news
  // when the hub's snapshot brings it back.
  it("changed on the hub, then here; its snapshot no second change", async (t) => {
    const s = onHub(t, (p) => ({ ok: true, result: { ...SAID, ...p, by: "laptop", at: AT } }));
    await s.pulled({ title: null, about: null, described: null });
    assert.deepEqual(await s.describeLine(SAID), { ...SAID, by: "laptop", at: AT, pending: false });
    assert.deepEqual(s.asked, [{ op: "line.describe", line: "team", ...SAID }]);
    await s.pulled(hubs({ described: { by: "laptop", at: AT } }));
    assert.equal(s.log().length, 1);
  });

  // Fails if what the hub refuses, or its not being there, changes anything here, or is said as
  // something else; or if a hub too old for it is not said to be.
  it("refused, offline, an older hub: nothing changed, and said", async (t) => {
    const refused = (c: string) => ({ ok: false, error: { code: c, message: c } });
    const answers: [() => Reply, string][] = [
      [() => refused("not_allowed"), "not_allowed"],
      [() => refused("hub_moving"), "hub_moving"],
      [() => refused("strange"), "internal"],
      [() => refused("unknown_op"), "unknown_op"],
      [
        () => {
          throw new ProtocolError("offline", "the hub cannot be reached now");
        },
        "offline",
      ],
    ];
    for (const [answer, expected] of answers) {
      const s = onHub(t, answer);
      await s.pulled(hubs());
      await assert.rejects(s.describeLine({ title: "New" }), (err: ProtocolError) => {
        if (expected === "unknown_op") assert.match(err.message, /too old .*upgrade it there/);
        return err.code === expected;
      });
      assert.equal(s.lines.of("team").title, SAID.title, expected);
      assert.deepEqual(s.log(), []);
    }
  });

  // Fails if what a hub answers to a change is taken unchecked, as its snapshots are not: words that
  // could not be a line's, a device's name that acts on a terminal, no time; or if taking away what
  // was never there is an error.
  it("the hub's answer to a change: checked as its snapshots are", async (t) => {
    const answer = (more: object) => () => ({
      ok: true,
      result: { ...SAID, by: "box", at: AT, ...more },
    });
    const odd = onHub(t, answer({ title: "a\u202eb", by: "bo\u001b[2Jx" }));
    await odd.pulled({});
    assert.deepEqual(await odd.describeLine(SAID), {
      ...{ title: null, about: SAID.about, by: "bo?[2Jx", at: AT, pending: false },
    });
    const when = onHub(t, answer({ at: "soon" }));
    await when.pulled({});
    await assert.rejects(when.describeLine(SAID), { code: "internal" });
    assert.deepEqual(when.lines.of("team"), NONE);
    const never = onHub(t, answer({ title: null, about: null, by: null, at: null }));
    await never.pulled({});
    assert.deepEqual(await never.describeLine({ title: null }), NONE);
  });

  // Fails if a change made on another device is not in this one's run log, with the device; if the
  // first pull of a line is taken for a change; or if what is not right in a snapshot is shown.
  it("changed on another device: shown, and in the run log here", async (t) => {
    const s = onHub(t);
    await s.pulled(hubs());
    assert.deepEqual(s.log(), [], "taking part in it now is no change of it");
    await s.pulled(hubs({ title: "Tools" }));
    assert.deepEqual(
      s.log().map((e) => [e.line, e.action, e.message, e.from ?? null]),
      [["team", "title", "box", null]],
    );
    assert.equal(s.lines.of("team").title, "Tools");
    await s.pulled(hubs({ title: "a\u202eb", described: { by: null, at: AT } }));
    assert.deepEqual(s.lines.of("team"), { ...NONE, about: SAID.about, at: AT });
    await s.pulled(hubs({ described: { by: "box", at: "soon" } }));
    assert.deepEqual(s.lines.of("team"), NONE, "not said when: none");
  });

  // Fails if words this computer has for a line of its own are shown, or sent, as those of a line
  // of the same name that others made.
  it("a line of the same name taken part in: this computer's words are not its", async (t) => {
    const s = onHub(t);
    s.store.cloudLines.setJoined([]);
    s.store.lineDescriptions.set("team", { ...SAID, by: null, at: AT });
    assert.equal(s.lines.of("team").title, SAID.title);
    s.store.cloudLines.setJoined(["team"]);
    await s.pulled({});
    assert.deepEqual(s.lines.of("team"), NONE);
    assert.deepEqual(s.asked, []);
  });

  // Fails if, the line left, what the hub had is gone, or this computer's words from before are back
  // over it; or if, of a line the hub had none for, this computer's are not shown again.
  it("left: the last the hub had; it had none: this computer's again", async (t) => {
    const mine = { title: "Mine", about: "From before." };
    for (const [there, after] of [
      [hubs(), { ...SAID, by: "box" }],
      [{}, { ...mine, by: null }],
    ] as const) {
      const s = onHub(t);
      s.store.cloudLines.setJoined([]);
      s.store.lineDescriptions.set("team", { ...mine, by: null, at: AT });
      s.store.cloudLines.setJoined(["team"]);
      await s.pulled(there);
      s.store.cloudLines.setJoined([]);
      assert.deepEqual(s.lines.of("team"), { ...after, at: AT, pending: false });
    }
  });
});
