import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { defaultRulesText } from "@fluxvita/batolin-protocol/default-rules.ts";
import { EXIT } from "../../src/cli/command.ts";
import { WITHOUT_KEY_HOUR } from "../../src/hub/proposals/proposals.ts";
import { computer, joinTo, until } from "./lan-network.ts";
import { result } from "./lan-rig.ts";
import { type Hub, hub } from "./people.ts";
import { freePort } from "./ports.ts";

// A line put on one's own hub with the rules it started with takes no confirm key (5.10
// `line.create`, decision 0064). Whether it is so is the hub's to say, whatever the device does.

type Side = Hub["admin"];
const RULES = JSON.parse(defaultRulesText()) as Record<string, unknown>;

async function setup(t: TestContext) {
  const h = await hub(t);
  const share = async (
    name: string,
    o: { by?: Side; rules?: string; more?: Record<string, unknown> } = {},
  ) => {
    const { ch, m } = o.by ?? h.admin;
    const params = { name, rules: o.rules ?? defaultRulesText() };
    return h.r.submit(ch, m as never, "line.create", params, o.more ?? { without_key: true });
  };
  const there = (name: string) =>
    h.db.prepare("SELECT 1 FROM lines WHERE name = ?").get(name) !== undefined;
  const kept = (submitted: Record<string, unknown>) => {
    const r = h.db
      .prepare("SELECT state, reason FROM proposals WHERE id = ?")
      .get(result(submitted)["proposal_id"] as string) as { state: string; reason: string | null };
    return [r.state, r.reason];
  };
  /** It waits for its confirmation as any other: the line is not there, and nobody is told. */
  const waits = (submitted: Record<string, unknown>, name: string, why: string) => {
    assert.equal(result(submitted)["state"], undefined, why);
    assert.deepEqual(kept(submitted), ["pending", null], why);
    assert.equal(there(name), false, why);
    assert.deepEqual(
      h.told("joseph", "line.created").filter((n) => n["line"] === name),
      [],
      why,
    );
  };
  return { ...h, share, there, kept, waits };
}

describe("line.create without a confirm key", () => {
  // Fails if it waits for a confirmation, if the device is not on the line with it, if it is not
  // kept that no key was used, or if the account's devices are not told of it.
  it("the administrator's device, the rules as they start: done at once, and told", async (t) => {
    const h = await setup(t);
    const done = await h.share("notes");
    const { proposal_id: id, ...reply } = result(done);
    assert.equal(typeof id, "string");
    assert.deepEqual(reply, { confirm_url: null, state: "confirmed" });
    assert.equal(h.there("notes"), true);
    assert.deepEqual(h.kept(done), ["confirmed", "without_key"]);
    assert.deepEqual(result(await h.admin.ch.ask("proposal.get", { proposal_id: id })), {
      state: "confirmed",
    });
    const on = h.db.prepare("SELECT device FROM device_lines WHERE line = 'notes'").all();
    assert.deepEqual(
      on.map((r) => (r as { device: string }).device),
      [h.admin.m.device.id],
    );
    const [told, ...more] = h.told("joseph", "line.created");
    assert.equal(more.length, 0);
    assert.equal(told?.["line"], "notes");
    assert.equal(typeof told?.["device_name"], "string");
    // Written otherwise and saying the same: still what it started with.
    const compact = await h.share("compact", { rules: JSON.stringify(RULES) });
    assert.equal(result(compact)["state"], "confirmed");
  });

  // Fails if rules a person changed go in unseen, however little: whoever takes part goes by them.
  it("rules changed in any way: confirmed as ever", async (t) => {
    const h = await setup(t);
    const { "$comment-names": _names, ...oneLess } = RULES;
    const changed: Record<string, object> = {
      source: { ...RULES, sources: { gh: { publish: ["t.gh.>"] } } },
      open: { ...RULES, version: 3, grants: [], open: [] },
      version: { ...RULES, version: 2 },
      comment: { ...RULES, "$comment-names": "Only mine." },
      added: { ...RULES, "$comment-mine": "x" },
      removed: oneLess,
      same: { version: 1 },
      limit: { ...RULES, limits: { ...(RULES["limits"] as object), seat_hour: 31 } },
    };
    for (const [name, rules] of Object.entries(changed)) {
      h.waits(await h.share(name, { rules: JSON.stringify(rules) }), name, name);
    }
  });

  // Fails if a device's word is enough: one of another account's, or one that did not ask; or if
  // another kind is carried out so.
  it("another account's device, one that does not say so, another kind: as ever", async (t) => {
    const h = await setup(t);
    const other = await h.pair(await h.added("alice"), "alices");
    const alice = await other.side();
    h.waits(await h.share("theirs", { by: alice }), "theirs", "another account");
    assert.deepEqual(h.told("alice", "line.created"), []);
    for (const more of [{}, { without_key: false }]) {
      const name = `asked${Object.keys(more).length}`;
      h.waits(await h.share(name, { more }), name, JSON.stringify(more));
    }
    const odd = await h.share("odd", { more: { without_key: "yes" } });
    assert.equal((odd["error"] as { code: string }).code, "bad_request");
    const { ch, m } = h.admin;
    const removed = await h.r.submit(
      ch,
      m as never,
      "line.remove",
      { line: "team" },
      {
        without_key: true,
      },
    );
    assert.notEqual(result(removed)["state"], "confirmed");
    assert.equal(h.there("team"), true);
  });

  // Fails if there is no end to them, for one who has a device's key; or if those a person
  // confirmed count.
  it("so many an hour, then with the key", async (t) => {
    const h = await setup(t);
    for (let n = 0; n < WITHOUT_KEY_HOUR; n++) {
      assert.equal(result(await h.share(`n${n}`))["state"], "confirmed", String(n));
    }
    const over = await h.share("over");
    h.waits(over, "over", "past the hour's");
    assert.equal(result(await h.decide(h.admin, over))["state"], "confirmed");
    assert.deepEqual(h.kept(over), ["confirmed", null]);
    h.db
      .prepare("UPDATE proposals SET decided = decided - 3600000 WHERE reason = 'without_key'")
      .run();
    assert.equal(result(await h.share("later"))["state"], "confirmed");
  });

  // Fails if a name in use is taken over, or its owner's line is touched.
  it("a name in use: refused, nothing recorded", async (t) => {
    const h = await setup(t);
    const count = () =>
      (h.db.prepare("SELECT count(*) AS n FROM proposals").get() as { n: number }).n;
    const before = count();
    const taken = await h.share("team");
    assert.equal((taken["error"] as { code: string }).code, "line_taken");
    assert.equal(count(), before);
    assert.deepEqual(h.told("joseph", "line.created"), []);
  });
});

// Fails if whoever has a key of one computer brings a line of another's onto the hub by making one
// of its name there: the other computer takes part in it only as its person confirms it, there.
it("another computer's own line of that name stays its own", { timeout: 180_000 }, async (t) => {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const port = await freePort();
  const started = await box.cli([
    ...["hub", "start", "--listen", `127.0.0.1:${port}`, "--admin", "joseph"],
    ...["--passphrase-file", box.passFile, "--same-user"],
  ]);
  assert.equal(started.code, EXIT.ok, started.stderr);
  assert.ok(await box.connected(30_000));
  await joinTo(box, laptop, port, "laptop");
  for (const c of [laptop, box]) {
    assert.equal((await c.cli(["line", "init", "notes"])).code, EXIT.ok);
  }
  const own = await laptop.seat("notes", "dev");
  const file = join(laptop.home, "lines", "notes", "rules.json");
  assert.ok(existsSync(file));
  const rules = readFileSync(join(box.home, "lines", "notes", "rules.json"), "utf8");
  const made = (await box.request("cloud.propose", {
    kind: "line.create",
    params: { name: "notes", rules },
    without_key: true,
  })) as Record<string, unknown>;
  assert.equal(made["state"], "confirmed");
  const lines = async (c: typeof box) =>
    (JSON.parse((await c.cli(["device", "lines", "--json"])).stdout) as { lines: string[] }).lines;
  assert.ok(await until(async () => (await lines(box)).includes("notes"), 20_000));
  // Told on the other one, whoever did it.
  let said = "";
  assert.ok(
    await until(async () => {
      said += (await laptop.cli(["line", "ls"], { terminal: true })).stderr;
      return said.includes("without a passphrase");
    }, 20_000),
    said,
  );
  assert.match(
    said,
    /"notes" was put on the hub, on .+, without a passphrase\. If that was not you, revoke that/,
  );
  assert.deepEqual(await lines(laptop), []);
  const listed = (await laptop.request("line.list")) as { line: string; joined: boolean }[];
  assert.equal(listed.find((l) => l.line === "notes")?.joined, false);
  assert.deepEqual(await own.queued(), []);
});
