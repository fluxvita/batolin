import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mayPublishByRules, type Rules, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { collaboratorView, rulesFor } from "../../src/hub/control/plane.ts";

// The rules as the hub gives them to a device that does not read version 4 (4.15, 5.10, decision
// 0042): what names people taken out, and nothing allowed that was not before.

const BOB = "corp:bob";
const ALL = [1, 2, 3, 4];

const V4 = {
  version: 4,
  limits: { seat_hour: 20, person_seat_hour: 7 },
  seats: [
    {
      match: ["dev"],
      publish: { allow: ["person.*"] },
      limits: { person_seat_hour: 3, seat_hour: 5 },
    },
    {
      match: ["qa"],
      publish: { allow: ["seat.qa2", "person.local"], deny: ["person.*", "t.x.>"] },
    },
  ],
};

/** Read as an earlier batolin reads it: valid, and of a version it knows. */
function read(doc: Record<string, unknown>, versions: readonly number[]): Rules {
  const { rules, problems } = validateRules(JSON.stringify(doc), "ops", "cloud:ops");
  assert.ok(rules !== null, JSON.stringify(problems));
  assert.ok(versions.includes(rules.version), String(rules.version));
  assert.doesNotMatch(JSON.stringify(doc), /person/);
  return rules;
}

const may = (rules: Rules, name: string, subject: string) =>
  mayPublishByRules(rules, { kind: "seat", name }, subject).ok;

describe("rulesFor", () => {
  // Fails if a device that reads version 4 does not get the rules as they are.
  it("to one that reads version 4: as they are", () => {
    assert.deepEqual(rulesFor(JSON.stringify(V4), { owner: true, versions: ALL }), V4);
    const shared = rulesFor(JSON.stringify(V4), { owner: true, versions: ALL, shared: true });
    assert.deepEqual(shared, V4);
  });

  // Fails if an earlier device is given what it cannot read; or an allow list that held nothing but
  // people goes with them, which would leave the seat the default: every seat, every Thread.
  it("to an earlier one: people taken out, an empty allow kept", () => {
    for (const versions of [[1], [1, 2], [1, 2, 3]]) {
      const doc = rulesFor(JSON.stringify(V4), { owner: true, versions });
      const rules = read(doc, versions);
      assert.equal(rules.version, versions.at(-1));
      assert.deepEqual((doc["seats"] as unknown[])[0], {
        ...{ match: ["dev"], publish: { allow: [] }, limits: { seat_hour: 5 } },
      });
      assert.deepEqual((doc["seats"] as unknown[])[1], {
        ...{ match: ["qa"], publish: { allow: ["seat.qa2"], deny: ["t.x.>"] } },
      });
      assert.deepEqual(doc["limits"], { seat_hour: 20 });
      assert.equal(may(rules, "dev", "seat.orch"), false, "nothing allowed that was not");
      assert.equal(may(rules, "dev", "t.gh.x"), false);
      assert.equal(may(rules, "qa", "seat.qa2"), true);
    }
  });

  // Fails if, on a line with collaborators, an earlier device is given version 4 as 3 with what 3
  // does not have, or the rules lose their grants on the way.
  it("on a shared line: version 3, the grants kept", () => {
    const grant = { user: BOB, publish: { allow: ["person.*"] }, limits: { person_seat_hour: 1 } };
    const text = JSON.stringify({ ...V4, grants: [grant] });
    for (const shared of [true, false]) {
      const doc = rulesFor(text, { owner: true, versions: [1, 2, 3], shared });
      assert.equal(read(doc, [3]).version, 3);
      assert.deepEqual(doc["grants"], [{ user: BOB, publish: { allow: [] }, limits: {} }]);
    }
  });

  // Fails if rules of an earlier version are changed on their way.
  it("rules of an earlier version: untouched", () => {
    const v1 = { version: 1, seats: [{ match: ["dev"], publish: { allow: ["seat.*"] } }] };
    for (const versions of [[1], ALL]) {
      assert.deepEqual(rulesFor(JSON.stringify(v1), { owner: true, versions }), v1);
    }
  });
});

describe("collaboratorView", () => {
  const grant = {
    user: BOB,
    publish: { allow: ["seat.*", "person.*"] },
    limits: { person_seat_hour: 1 },
  };
  const text = JSON.stringify({ ...V4, grants: [grant, { user: "corp:eve" }] });

  // Fails if a collaborator's device that reads version 4 is not given it, or an earlier one is; or
  // either sees another's grant.
  it("version 4 to who reads it; 3, without people, to who does not", () => {
    assert.deepEqual(collaboratorView(text, BOB, ALL), {
      ...{ version: 4, limits: { seat_hour: 20, person_seat_hour: 7 }, grants: [grant], open: [] },
    });
    const old = collaboratorView(text, BOB, [1, 2, 3]);
    assert.equal(read(old, [3]).version, 3);
    assert.deepEqual(old["grants"], [{ user: BOB, publish: { allow: ["seat.*"] }, limits: {} }]);
    assert.deepEqual(old["limits"], { seat_hour: 20 });
    assert.equal(collaboratorView(JSON.stringify({ version: 3 }), BOB, ALL)["version"], 3);
  });
});
