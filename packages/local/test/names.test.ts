import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmPage, confirmSummary } from "../src/cli/confirm-page.ts";
import { joinRefusedLine } from "../src/cli/joins-refused.ts";
import { inCurly, quoted } from "../src/cli/names.ts";
import { noticesText } from "../src/cli/notices.ts";
import type { JoinRefused } from "../src/local/joined-sessions.ts";

// Names somebody else chose, in what batolin says to a person (names.ts): where one ends must be
// seen, whatever is in it.

/** A name that has everything in it that could be taken for its end, or hide it. */
const NAME = 'a" b\u201d c\\\n d\u202ee';
const SHOWN = 'a\\" b\\\u201d c\\\\? d?e';

describe("a name in quotes", () => {
  // Fails if a mark that passes for the closing one, or the backslash before it, stands in a name as
  // it is; if what is not seen as it is stays; or if an ordinary name is made hard to read.
  it("no mark in it passes for the one that closes it", () => {
    assert.equal(quoted(NAME), `"${SHOWN}"`);
    assert.equal(inCurly(NAME), `\u201c${SHOWN}\u201d`);
    for (const mark of [
      '"',
      "\u201c",
      "\u201d",
      "\u201e",
      "\u201f",
      "\u00ab",
      "\u00bb",
      "\u300d",
      "\uff02",
      "\u2033",
      "\\",
    ]) {
      assert.equal(quoted(`x${mark}y`), `"x\\${mark}y"`, mark);
    }
    assert.equal(quoted("x\u2019\u2019y"), '"x\u2019\\\u2019y"', "two single ones pass for one");
    for (const plain of [
      "laptop",
      "Ana\u2019s MacBook Air",
      "Ana's box",
      "\u529e\u516c\u5ba4\u7684\u7535\u8111",
    ]) {
      assert.equal(quoted(plain), `"${plain}"`);
    }
    assert.equal(quoted(""), '""');
  });
});

describe("the confirmation page's names", () => {
  const D = "d".repeat(43);
  const page = (kind: string, params: Record<string, unknown>) =>
    confirmPage({
      ...{ proposal_id: "p", kind, created: 1_800_000_000, exp: 1_800_000_900 },
      initiator: { user: "lan:julian", device: D, device_name: NAME },
      params: { device: D, ...params },
    });

  // Fails if a device's name is in a sentence of the page's, or not as a name in quotes, for any kind
  // that names one; or the device that asks is not said by its name.
  it("a device's on a line of its own, after a label", () => {
    const of = { device_name: NAME, user: "lan:maria", account: "lan:maria" };
    for (const [kind, params, times] of [
      ["device.approve", { ...of, check_code: "x", confirm_key: "k" }, 1],
      ["device.approve", { ...of, rejoin: true, on_behalf: true, check_code: "x" }, 1],
      ["device.revoke", of, 2],
      ["device.rejoin", of, 2],
      ["hub.handover", of, 2],
      ["device.lines", { ...of, lines: ["a"], base: [] }, 2],
    ] as const) {
      const lines = page(kind, params);
      const named = lines.filter((l) => l.includes(SHOWN));
      assert.equal(named.length, times, `${kind}: ${lines.join("\n")}`);
      for (const l of named) {
        const [label, name] = l.split(": ");
        assert.match(label as string, /^ {2}[a-z ]+$/, l);
        assert.equal(name, `"${SHOWN}"`, l);
      }
    }
  });

  // Fails if an account's name, or an identifier that is not one, or a device's among others, stands
  // on the page as it is.
  it("an account's and others in quotes; what is no identifier too", () => {
    const quotedOnly = (lines: string[]) => {
      const text = lines.join("\n");
      assert.ok(!text.includes(NAME), text);
      return text.split(`"${SHOWN}"`).length - 1;
    };
    const removed = page("line.remove", {
      line: NAME,
      devices_shown: [{ device: D, name: NAME }],
      collaborators_shown: [{ user: NAME, name: NAME, prefix: NAME, devices: 1 }],
      names_released: [{ name: NAME, kind: "seat" }],
    });
    // Who asks by their device, the line, the device, the collaborator's three, the seat's.
    assert.equal(quotedOnly(removed), 7, removed.join("\n"));
    const rules = (o: object) => JSON.stringify({ version: 3, ...o });
    const changed = page("line.rules", {
      line: "team",
      previous: rules({}),
      rules: rules({ grants: [{ user: "lan:maria" }] }),
      users_shown: [{ user: "lan:maria", name: NAME }],
      names_released: [{ name: NAME, kind: "seat" }],
    });
    assert.equal(quotedOnly(changed), 3, changed.join("\n"));
    const made = page("line.create", {
      name: NAME,
      rules: "{}",
      joining: { device: D, name: NAME },
    });
    assert.equal(quotedOnly(made), 3, made.join("\n"));
    const summary = confirmSummary({
      proposal_id: "p",
      kind: "line.remove",
      params: { line: NAME },
    });
    assert.equal(quotedOnly([summary]), 1);
  });
});

describe("other places names are said", () => {
  // Fails if a notice has a device's name, or the one it was confirmed on, as it is.
  it("notices: devices", () => {
    for (const action of [
      "device.added",
      "confirm_key.added",
      "confirm_key.revoked",
      "line.removed",
    ]) {
      const said = noticesText(
        [{ action, at: 1, device: NAME, reason: NAME, line: "team" }],
        "the hub",
      );
      assert.ok(said.includes(`\u201c${SHOWN}\u201d`), said);
      assert.ok(!said.includes(NAME), said);
    }
  });

  // Fails if a session's name is said as it is.
  it("a session's", () => {
    const refused = { host: "claude-code", session_id: "s", line: "team", seat: "dev" };
    const said = joinRefusedLine(
      { ...refused, name: NAME, reason: "superseded" } as JoinRefused,
      NAME,
    );
    assert.equal(said.split(`\u201c${SHOWN}\u201d`).length - 1, 2, "both sessions'");
    assert.ok(said.includes(`\u201c${SHOWN}\u201d`), said);
    assert.ok(!said.includes(NAME), said);
  });
});
