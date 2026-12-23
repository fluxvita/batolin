import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { RULES_TEXT_MAX_BYTES } from "@fluxvita/batolin-protocol/rules.ts";
import { RequestError } from "../src/client.ts";
import { canonicalize } from "../src/hub/proposals/jcs.ts";
import { localParts } from "../src/local/process.ts";
import { RulesGuard, type RulesJudged } from "../src/ui/rules-guard.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// The page's rules.check {line, text, base_hash} and rules.write (4.13 "页面的接口", decision
// 0034): what a text not saved yet would widen, against what is in effect; and a widening that
// takes effect at once written only when the page carries the hash of the lines it was given.
// Against a real local process: what it writes, and whether it wrote.

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const rules = (more: Record<string, unknown>) => JSON.stringify({ version: 1, ...more });
/** Only `orch` may use the line; anyone may (no names key): wider. */
const NARROW = rules({ names: ["orch"] });
const OPEN = rules({});

async function serve(t: TestContext, text: string | null, o: { joined?: boolean } = {}) {
  const sb = new Sandbox(t);
  const dir = join(sb.home, "lines", "team");
  const file = join(dir, "rules.json");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (text !== null) writeFileSync(file, text, { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const op = await sb.raw();
  t.after(() => op.close());
  await op.hello();
  const written: Record<string, unknown>[] = [];
  const ask = async (name: string, params: Record<string, unknown>) => {
    if (name === "rules.write") written.push(params);
    const r = await op.request(name, params);
    if (r["ok"] !== true) throw new RequestError(r["error"] as { code: string; message: string });
    // A line on the cloud, as line.list says it; the rest as it is.
    return name === "line.list" && o.joined === true
      ? (r["result"] as { line: string }[]).map((l) => ({ ...l, joined: l.line === "team" }))
      : r["result"];
  };
  const guard = new RulesGuard({
    ask,
    isDeclared: (line, name) => line === "team" && name === "declared",
  });
  const check = (next: string, base: string | null) =>
    guard.check({ line: "team", text: next, base_hash: base });
  const write = (params: Record<string, unknown>) =>
    guard.write({ line: "team", ...params }).then(
      () => null,
      (e: RequestError) => e,
    );
  const now = () => (existsSync(file) ? readFileSync(file, "utf8") : null);
  return { file, ask, check, write, now, written };
}

const failed = (p: Promise<RulesJudged>) =>
  p.then(
    () => null,
    (e: { code?: string }) => e.code,
  );

describe("rules.check of a text not saved yet (4.13)", () => {
  // Fails if a widening is not said, a narrowing is said to widen, or the hash is not of the
  // base, the text and the lines as 4.13 defines it (null when nothing widens).
  it("what widens, what else changes, and the hash", async (t) => {
    const s = await serve(t, NARROW);
    const wider = await s.check(OPEN, sha256(NARROW));
    assert.equal(wider.ok, true);
    assert.equal(wider.takes_effect, true);
    assert.equal(wider.widens?.length, 1);
    assert.match(wider.widens?.[0] ?? "", /names/);
    assert.equal(
      wider.widens_sha256,
      createHash("sha256")
        .update(
          canonicalize({
            line: "team",
            base_hash: sha256(NARROW),
            text_sha256: sha256(OPEN),
            widens: wider.widens,
          }),
        )
        .digest("base64url"),
    );
    const s2 = await serve(t, OPEN);
    const narrower = await s2.check(NARROW, sha256(OPEN));
    assert.deepEqual([narrower.widens, narrower.widens_sha256], [[], null]);
    assert.equal(narrower.lines?.length, 1);
  });

  // Fails if a text that is not valid is compared, or its problems are not given; a source named
  // as a seat config.json declares included (4.15).
  it("not valid: its problems, nothing compared", async (t) => {
    const s = await serve(t, NARROW);
    for (const text of ["{", rules({ sources: { declared: { publish: ["t.a.b"] } } })]) {
      const r = await s.check(text, sha256(NARROW));
      assert.equal(r.ok, false, text);
      assert.ok(r.problems.some((p) => p.severity === "error"));
      assert.deepEqual(
        [r.widens, r.lines, r.takes_effect, r.widens_sha256],
        [null, null, null, null],
      );
    }
  });

  // Fails if a file changed since the page read it is compared all the same.
  it("the file changed since: file_changed", async (t) => {
    const s = await serve(t, NARROW);
    assert.equal(await failed(s.check(OPEN, sha256("older"))), "file_changed");
    assert.equal(await failed(s.check(OPEN, null)), "file_changed");
  });

  // Fails if, the rules file broken or gone, the text is compared with anything but what is in
  // effect: the last good version stays so (4.15), and going back to the defaults widens it.
  it("the file broken, or gone: against the rules still in effect", async (t) => {
    const broken = await serve(t, NARROW);
    await broken.ask("rules.show", { line: "team" });
    writeFileSync(broken.file, "{ broken", { mode: 0o600 });
    assert.equal((await broken.check(OPEN, sha256("{ broken"))).widens?.length, 1);
    const gone = await serve(t, NARROW);
    await gone.ask("rules.show", { line: "team" });
    rmSync(gone.file);
    const r = await gone.check(OPEN, null);
    assert.equal(r.widens?.length, 1);
    assert.notEqual(r.widens_sha256, null);
  });

  // Fails if a limit in effect that the text leaves out is not said to be lifted, or one nobody
  // wrote (rules.show fills those in) is.
  it("the limits in effect: only those written count", async (t) => {
    const s = await serve(t, rules({ limits: { seat_hour: 5 } }));
    await s.ask("rules.show", { line: "team" });
    writeFileSync(s.file, "{ broken", { mode: 0o600 });
    const r = await s.check(OPEN, sha256("{ broken"));
    assert.equal(r.widens?.length, 1);
    assert.match(r.widens?.[0] ?? "", /5/);
  });

  // Fails if a valid file that is not the one in effect is what the text is compared with (its
  // line's last good version still is), or a draft is compared with anything but itself.
  it("a valid file not in effect: against what is; a draft: against the draft", async (t) => {
    const s = await serve(t, OPEN);
    const answers = (joined: boolean) => async (op: string, params: Record<string, unknown>) =>
      op === "rules.show"
        ? { source: joined ? "cloud" : "stale", rules: JSON.parse(NARROW), defaulted: [] }
        : op === "line.list"
          ? [{ line: "team", joined }]
          : s.ask(op, params);
    const widens = async (joined: boolean) => {
      const guard = new RulesGuard({ ask: answers(joined), isDeclared: () => false });
      const text = rules({ limits: { seat_hour: 1 } });
      return (await guard.check({ line: "team", text, base_hash: sha256(OPEN) })).widens?.length;
    };
    assert.deepEqual([await widens(false), await widens(true)], [1, 0]);
  });

  // Fails if a line whose rules were never valid is not said to start working, or a line not made
  // yet is compared with anything but the defaults.
  it("no rules in effect: one line; a line not made yet: the defaults", async (t) => {
    const s = await serve(t, "{ broken");
    const r = await s.check(NARROW, sha256("{ broken"));
    assert.equal(r.widens?.length, 1);
    assert.match(r.widens?.[0] ?? "", /no valid rules now/);
    const guard = new RulesGuard({ ask: s.ask, isDeclared: () => false });
    const fresh = (text: string) => guard.check({ line: "new", text, base_hash: null });
    assert.deepEqual((await fresh(OPEN)).widens, []);
    const removed = guard.check({ line: "new", text: OPEN, base_hash: sha256(OPEN) });
    assert.equal(await failed(removed), "file_changed", "the line went since it was read");
    const limits = rules({ limits: { seat_hour: 100_000 } });
    assert.equal((await fresh(limits)).widens?.length, 1);
  });

  // Fails if a request giving only some of line, text and base_hash is taken for either kind, or
  // a text over the local process's limit, or a base that is no hash, is looked at.
  it("its parameters", async (t) => {
    assert.equal(RulesGuard.asks({}), false);
    assert.equal(RulesGuard.asks({ line: "team", text: "{}", base_hash: null }), true);
    assert.throws(() => RulesGuard.asks({ line: "team" }), { code: "bad_request" });
    assert.throws(() => RulesGuard.asks({ line: "team", text: "{}" }), { code: "bad_request" });
    const s = await serve(t, NARROW);
    const big = " ".repeat(RULES_TEXT_MAX_BYTES) + OPEN;
    assert.equal(await failed(s.check(big, sha256(NARROW))), "bad_request");
    assert.equal(await failed(s.check(OPEN, "abc")), "bad_request");
  });
});

describe("rules.write from the page (4.13)", () => {
  // Fails if rules that widen at once are written without the hash of what was shown, or with one
  // of another text; not written with it; or the hash is passed on to the local process.
  it("widening at once: only with the hash of what was shown", async (t) => {
    const s = await serve(t, NARROW);
    const base_hash = sha256(NARROW);
    const { widens, widens_sha256 } = await s.check(OPEN, base_hash);
    const other = await s.check(rules({ names: ["orch", "dev"] }), base_hash);
    for (const given of [{}, { widens_sha256: null }, { widens_sha256: other.widens_sha256 }]) {
      const e = await s.write({ text: OPEN, base_hash, ...given });
      assert.equal(e?.code, "widens_unseen", JSON.stringify(given));
      assert.deepEqual(e?.details, { widens, widens_sha256 });
    }
    assert.equal(s.now(), NARROW);
    assert.equal(await s.write({ text: OPEN, base_hash, widens_sha256 }), null);
    assert.equal(s.now(), OPEN);
    assert.deepEqual(s.written, [{ line: "team", text: OPEN, base_hash }]);
  });

  // Fails if rules that widen nothing, or a draft (a line on the cloud), need the hash.
  it("nothing widened, or a draft: no hash needed", async (t) => {
    const s = await serve(t, OPEN);
    assert.equal(await s.write({ text: NARROW, base_hash: sha256(OPEN) }), null);
    assert.equal(s.now(), NARROW);
    const draft = await serve(t, NARROW, { joined: true });
    assert.equal((await draft.check(OPEN, sha256(NARROW))).takes_effect, false);
    assert.equal(await draft.write({ text: OPEN, base_hash: sha256(NARROW) }), null);
    assert.equal(draft.now(), OPEN);
  });

  // Fails if rules not valid, or against a file changed since, reach the local process.
  it("not valid, or changed since: nothing asked of the local process", async (t) => {
    const s = await serve(t, NARROW);
    assert.equal((await s.write({ text: "{", base_hash: sha256(NARROW) }))?.code, "bad_request");
    const stale = await s.write({ text: OPEN, base_hash: sha256("older") });
    assert.equal(stale?.code, "file_changed");
    assert.deepEqual([s.now(), s.written], [NARROW, []]);
  });
});
