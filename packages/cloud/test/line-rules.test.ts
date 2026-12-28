// Changing a line's rules through the control plane (5.1, 5.10 line.rules, decision 0018): what a
// device submits and what is refused, what the cloud adds to the proposal, the page that lists
// the changes that may give more first, and what confirming does (in one transaction, against
// the rules it was based on).

import assert from "node:assert/strict";
import { test } from "node:test";
import { leftOutFor } from "@fluxvita/batolin/src/hub/control/plane.ts";
import { checkCode } from "@fluxvita/batolin/src/hub/device/register.ts";
import type { LineRulesParams } from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import { rulesChanges } from "@fluxvita/batolin/src/hub/proposals/rules-diff.ts";
import { confirm, get, refusal, rig } from "./proposal-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;
type Ids = { laptop: string; phone: string };

/**
 * alice with laptop and phone on line team, its rules made from the devices' ids; bob with his
 * own device, not on the line.
 */
async function team(t: Parameters<typeof rig>[0], rules: (ids: Ids) => object) {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const bobs = await r.device(bob.id, "bobs");
  const ids = { laptop: laptop.id, phone: phone.id };
  r.cloud.control.createLine(alice.id, { name: "team", rules: JSON.stringify(rules(ids)) });
  r.cloud.control.setDeviceLines(laptop.id, ["team"]);
  r.cloud.control.setDeviceLines(phone.id, ["team"]);
  const as = (d: { id: string }) => ({ device: d.id, user: alice.id, rulesVersions: [1, 2] });
  return { r, alice, laptop, phone, bobs, ids, as };
}

const rulesVersion = (r: Rig) =>
  (
    r.cloud.stores.control.prepare("SELECT rules_version FROM lines WHERE name = 'team'").get() as {
      rules_version: string;
    }
  ).rules_version;

const stateOf = (r: Rig, id: string) => {
  const p = r.cloud.proposals.get(id);
  return { state: p?.state, reason: p?.reason ?? null };
};

// Fails if a submission is taken from a device not on the line (not_joined), by a user who is
// not the owner (not_allowed), on rules that changed since its base (rules_changed), with rules
// the control plane would refuse, with rules that differ only in layout (bad_request), or with
// any of the parameters the cloud adds (bad_request).
test("line.rules: what a submission must be", async (t) => {
  const { r, laptop, bobs } = await team(t, () => ({ version: 1 }));
  const base = rulesVersion(r);
  const rules = JSON.stringify({ version: 1, names: ["dev"] });
  const submit = (d: typeof laptop, params: Record<string, unknown>) =>
    refusal(r.submit(d, "line.rules", params));
  assert.equal(await submit(bobs, { line: "team", base, rules }), "not_joined");
  assert.equal(await submit(laptop, { line: "nowhere", base, rules }), "not_joined");
  // bob's device on the line, as a collaborator will be (6.1): not the owner.
  r.cloud.stores.control
    .prepare("INSERT INTO device_lines (device, line) VALUES (?, 'team')")
    .run(bobs.id);
  assert.equal(await submit(bobs, { line: "team", base, rules }), "not_allowed");
  assert.equal(await submit(laptop, { line: "team", base: "old", rules }), "rules_changed");
  assert.equal(
    await submit(laptop, { line: "team", base, rules: '{"version": 1, "star": {"hub": "a"}}' }),
    "bad_request",
  );
  assert.equal(
    await submit(laptop, { line: "team", base, rules: '{\n  "version" : 1\n}' }),
    "bad_request",
    "the rules now, laid out otherwise",
  );
  for (const extra of ["previous", "devices_shown", "names_released"]) {
    assert.equal(
      await submit(laptop, { line: "team", base, rules, [extra]: [] }),
      "bad_request",
      extra,
    );
  }
  const made = await r.submit(laptop, "line.rules", { line: "team", base, rules });
  assert.ok(made.proposal_id);
});

// Fails if the cloud does not add the rules at base as previous, every device either version
// binds (named, revoked marked) as devices_shown, and the names the new rules would release as
// names_released; or the page does not list the changes that may give more before the others,
// with the bound device's name and check code, the names released, then both rules in full.
test("line.rules: what the cloud adds, and the page", async (t) => {
  const before = (ids: Ids) => ({
    version: 2,
    star: { hub: "orch" },
    devices: [{ device: ids.laptop, match: ["orch"] }],
    limits: { seat_hour: 30 },
  });
  const { r, alice, laptop, ids, as } = await team(t, before);
  r.cloud.control.nameRegister(as(laptop), { line: "team", kind: "seat", name: "orch" });
  const rules = JSON.stringify({
    version: 2,
    star: { hub: "orch" },
    devices: [{ device: ids.phone, match: ["orch"] }],
    limits: { seat_hour: 10 },
  });
  const base = rulesVersion(r);
  const made = await r.submit(laptop, "line.rules", { line: "team", base, rules });
  const params = r.cloud.proposals.get(made.proposal_id)?.content.params as LineRulesParams;
  assert.deepEqual(params, {
    line: "team",
    base,
    rules,
    previous: JSON.stringify(before(ids)),
    devices_shown: [
      { device: ids.laptop, name: "laptop", revoked: false },
      { device: ids.phone, name: "phone", revoked: false },
    ],
    users_shown: [],
    names_released: [{ name: "orch", kind: "seat", device_name: "laptop" }],
  });
  const page = (await get(r.cloud, `/confirm/${made.proposal_id}`, alice.session)).body;
  const at = (s: string) => {
    const i = page.indexOf(s);
    assert.ok(i >= 0, `the page has ${s}`);
    return i;
  };
  // In order: what may give more (the rebinding, with names and check codes), the names
  // released, the other changes (a lower limit), the new rules, the rules now.
  const raising = at("May give more than before");
  assert.ok(at("a binding removed") > raising);
  assert.ok(at("names bound to a device") > raising);
  assert.ok(page.includes(checkCode(ids.phone)) && page.includes(checkCode(ids.laptop)));
  const released = at("Names released");
  assert.ok(released > at("names bound to a device"));
  assert.ok(at("The seat <code>orch</code> of “laptop”") > released);
  const others = at("Other changes");
  assert.ok(others > released);
  assert.ok(at("limits.seat_hour lowered") > others);
  assert.ok(at("New rules") > others);
  assert.ok(at("Rules now") > at("New rules"));
});

// Fails if confirming does not, in one go: put the new rules in place with a new rules version
// and line version; unregister the names they no longer let their holders keep (a name bound to
// another device, an unbound source someone holds, a seat under a source's name) and keep the
// others (narrower names release nothing); remove the dynamic subscriptions they no longer
// allow; and tell the line's devices.
test("line.rules: confirmed, the new rules in place; names released, subscriptions removed", async (t) => {
  const { r, alice, laptop, phone, ids, as } = await team(t, (i) => ({
    version: 2,
    sources: { gh: { publish: ["t.gh.>"] } },
    devices: [{ device: i.laptop, match: ["gh", "keep"] }],
  }));
  const reg = (d: typeof laptop, kind: "seat" | "source", name: string) =>
    r.cloud.control.nameRegister(as(d), { line: "team", kind, name });
  reg(laptop, "source", "gh");
  reg(laptop, "seat", "keep");
  reg(phone, "seat", "dev");
  reg(phone, "seat", "hook");
  reg(phone, "seat", "free");
  r.cloud.control.subAdd(as(phone), { line: "team", seat: "free", subject: "t.secret.x" });
  r.cloud.control.subAdd(as(phone), { line: "team", seat: "free", subject: "t.open.x" });
  const versionBefore = r.cloud.control.snapshot("team")?.version as number;
  const base = rulesVersion(r);
  const rules = JSON.stringify({
    version: 2,
    // free may no longer listen to t.secret.>; names narrowed to exclude "keep": kept anyway.
    names: ["dev", "free"],
    sources: { gh: { publish: ["t.gh.>"] }, hook: { publish: ["t.hook.>"] } },
    seats: [{ match: ["free"], subscribe: { allow: ["t.open.>"] } }],
    // dev now bound to the laptop: the phone's dev goes; gh unbound: the laptop's source goes;
    // hook is a source now: the phone's seat hook goes.
    devices: [{ device: ids.laptop, match: ["dev", "keep"] }],
  });
  const made = await r.submit(laptop, "line.rules", { line: "team", base, rules });
  const released: string[] = [];
  r.cloud.control.onReleased((_l, names) => released.push(...names.map((n) => n.name)));
  const done = await confirm(r.cloud, made.proposal_id, alice.session, alice.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(stateOf(r, made.proposal_id), { state: "confirmed", reason: null });
  assert.deepEqual(released.sort(), ["dev", "gh", "hook"]);
  const snap = r.cloud.control.snapshot("team");
  assert.equal(snap?.rules_text, rules);
  assert.ok((snap?.version as number) > versionBefore);
  assert.notEqual(rulesVersion(r), base);
  assert.deepEqual(snap?.names.map((n) => n.name).sort(), ["free", "keep"]);
  assert.deepEqual(
    snap?.subscriptions.map((s) => [s.seat, s.subject]),
    [["free", "t.open.x"]],
  );
});

// Fails if a confirmation goes through when the rules changed after the proposal was made
// (failed, rules_changed), or when a device the new rules bind was revoked meanwhile (failed,
// not_allowed); either way nothing changes.
test("line.rules: confirmed too late: rules_changed; a bound device revoked: not_allowed", async (t) => {
  const { r, alice, laptop, ids } = await team(t, () => ({ version: 2 }));
  const base = rulesVersion(r);
  const one = await r.submit(laptop, "line.rules", {
    line: "team",
    base,
    rules: '{"version": 2, "names": ["a"]}',
  });
  const two = await r.submit(laptop, "line.rules", {
    line: "team",
    base,
    rules: JSON.stringify({ version: 2, devices: [{ device: ids.phone, match: ["b"] }] }),
  });
  await confirm(r.cloud, one.proposal_id, alice.session, alice.authenticator);
  assert.deepEqual(stateOf(r, one.proposal_id), { state: "confirmed", reason: null });
  const late = await confirm(r.cloud, two.proposal_id, alice.session, alice.authenticator);
  assert.equal(late.status, 409);
  assert.deepEqual(stateOf(r, two.proposal_id), { state: "failed", reason: "rules_changed" });
  const now = rulesVersion(r);
  const three = await r.submit(laptop, "line.rules", {
    line: "team",
    base: now,
    rules: JSON.stringify({ version: 2, devices: [{ device: ids.phone, match: ["b"] }] }),
  });
  r.cloud.control.revokeDevice(ids.phone);
  await confirm(r.cloud, three.proposal_id, alice.session, alice.authenticator);
  assert.deepEqual(stateOf(r, three.proposal_id), { state: "failed", reason: "not_allowed" });
  assert.equal(rulesVersion(r), now, "nothing changed");
  assert.equal(r.cloud.control.snapshot("team")?.rules_text, '{"version": 2, "names": ["a"]}');
});

// Fails if a confirmation goes through when the confirming user no longer owns the line (5.10:
// checked again at confirmation; nothing transfers a line today, so the owner is changed in the
// database here): failed, not_allowed, nothing changed.
test("line.rules: the owner changed before the confirmation: not_allowed", async (t) => {
  const { r, alice, laptop, bobs } = await team(t, () => ({ version: 2 }));
  const base = rulesVersion(r);
  const made = await r.submit(laptop, "line.rules", {
    line: "team",
    base,
    rules: '{"version": 2, "names": ["a"]}',
  });
  const db = r.cloud.stores.control;
  const bob = (db.prepare("SELECT user FROM devices WHERE id = ?").get(bobs.id) as { user: string })
    .user;
  db.prepare("UPDATE lines SET owner = ? WHERE name = 'team'").run(bob);
  const done = await confirm(r.cloud, made.proposal_id, alice.session, alice.authenticator);
  assert.equal(done.status, 409);
  assert.deepEqual(stateOf(r, made.proposal_id), { state: "failed", reason: "not_allowed" });
  assert.equal(rulesVersion(r), base, "nothing changed");
  assert.equal(r.cloud.control.snapshot("team")?.rules_text, '{"version":2}');
});

// Fails if a change that may give more is listed among the others, or one that only narrows is
// listed among those that may give more (5.10: changed means listed, broadly), or layout, the
// order of keys or $comment counts as a change.
test("rulesChanges: what may give more, by 5.10's list", () => {
  const D = `${"D".repeat(42)}d`;
  const keys = (a: object, b: object) => {
    const c = rulesChanges(JSON.stringify(a), JSON.stringify(b));
    return { raising: c.raising.map((x) => x.what), other: c.other.map((x) => x.what) };
  };
  const v = { version: 2 };
  assert.deepEqual(
    keys({ ...v, names: ["a"], $comment: "x" }, { $comment: "y", names: ["a"], ...v }),
    {
      raising: [],
      other: [],
    },
  );
  assert.deepEqual(keys(v, { ...v, devices: [{ device: D, match: ["a"] }] }).raising, [
    "names bound to a device",
  ]);
  assert.deepEqual(keys(v, { ...v, star: { hub: "a" } }).raising, ["star changed"]);
  assert.deepEqual(
    keys({ ...v, seats: [{ match: ["a"], publish: { allow: ["t.>"] } }] }, v).raising,
    ["seats changed"],
    "a seat entry removed may widen too: listed",
  );
  assert.deepEqual(keys({ ...v, names: ["a"] }, { ...v, names: ["a", "b"] }).raising, [
    "names widened",
  ]);
  assert.deepEqual(keys({ ...v, names: ["a"] }, v).raising, [
    "names removed: any name may be used",
  ]);
  assert.deepEqual(keys({ ...v, names: ["a", "b"] }, { ...v, names: ["a"] }).other, [
    "names narrowed",
  ]);
  assert.deepEqual(keys(v, { ...v, names: ["a"] }).other, ["names narrowed"]);
  assert.deepEqual(
    keys({ ...v, names: ["a", "b"] }, { ...v, names: ["b", "a"] }),
    { raising: [], other: [] },
    "the same names in another order: no change",
  );
  // An absent limit counts at its initial value (seat_hour: 30).
  assert.deepEqual(keys(v, { ...v, limits: { seat_hour: 31 } }).raising, [
    "limits.seat_hour raised",
  ]);
  assert.deepEqual(keys(v, { ...v, limits: { seat_hour: 29 } }).other, [
    "limits.seat_hour lowered",
  ]);
  assert.deepEqual(keys(v, { ...v, limits: { seat_hour: 30 } }), {
    raising: [],
    other: ["limits.seat_hour written at its effective value"],
  });
  assert.deepEqual(keys({ ...v, limits: { seat_hour: 5 } }, v).raising, [
    "limits.seat_hour removed: back to 30",
  ]);
  assert.deepEqual(keys(v, { ...v, subscriptions: [{ seat: "a", subject: "t.a.b" }] }).other, [
    "static subscriptions changed",
  ]);
});

// Fails if rules as long as the control plane takes (5.10: 256 KiB of text), with every character
// one JSON escapes, cannot be submitted (the submission's own size limit refusing them first).
test("line.rules: rules of the longest text taken can be submitted", async (t) => {
  const { r, laptop } = await team(t, () => ({ version: 1 }));
  const head = '{"version": 1, "$comment": "';
  const tail = '"}';
  const room = 256 * 1024 - head.length - tail.length;
  // Each `\\"` is two characters of rules text, escaped to four in the submission's JSON.
  const rules = `${head}${'\\"'.repeat(Math.floor(room / 2))}${tail}`;
  assert.ok(Buffer.byteLength(rules) <= 256 * 1024);
  assert.ok(Buffer.byteLength(rules) > 256 * 1024 - 2);
  const made = await r.submit(laptop, "line.rules", { line: "team", base: rulesVersion(r), rules });
  assert.ok(made.proposal_id);
});

// Fails if a device that was given the rules without some part may send them back, which would take
// that part out unseen (4.15: a seat kept from answering its person would answer again); if one
// that was given all of them, or reads them all, may not; or if a refusal leaves a proposal.
test("line.rules: not from a device the rules in force are cut for", async (t) => {
  const { r, laptop, ids } = await team(t, () => ({
    version: 4,
    seats: [{ match: ["dev"], publish: { deny: ["person.*"] } }],
  }));
  const count = () =>
    (r.cloud.stores.control.prepare("SELECT count(*) AS n FROM proposals").get() as { n: number })
      .n;
  const push = (rules: object, versions: number[]) =>
    r.submit(
      laptop,
      "line.rules",
      { line: "team", base: rulesVersion(r), rules: JSON.stringify(rules) },
      versions,
    );
  const without = {
    version: 3,
    seats: [{ match: ["dev"], publish: { deny: [] } }],
    names: ["dev"],
  };
  const before = count();
  await assert.rejects(push(without, [1, 2, 3]), (e: { code?: string; message: string }) => {
    assert.equal(e.code, "not_allowed");
    assert.match(e.message, /upgrade batolin on this device/);
    return true;
  });
  assert.equal(count(), before);
  assert.ok((await push({ ...without, version: 4 }, [1, 2, 3, 4])).proposal_id);
  // Nothing in them for people: nothing is left out, whatever their version.
  const left = (rules: object, versions: number[]) => leftOutFor(JSON.stringify(rules), versions);
  for (const versions of [
    [1, 2, 3],
    [1, 2],
  ]) {
    assert.equal(left({ version: 4, names: ["dev"], grants: [], open: [] }, versions), false);
  }
  assert.equal(left({ version: 4, limits: { person_seat_hour: 5 } }, [1, 2, 3]), true);
  const bound = { version: 2, devices: [{ device: ids.laptop, match: ["dev"] }] };
  assert.equal(left(bound, [1]), true, "of any version");
  assert.equal(left(bound, [1, 2]), false);
});
