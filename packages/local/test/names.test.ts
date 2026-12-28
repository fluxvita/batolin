import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pairedLines } from "../src/cli/commands/device-join.ts";
import { hubLines } from "../src/cli/commands/line-remove.ts";
import { showSeat } from "../src/cli/commands/status.ts";
import { confirmPage, confirmSummary } from "../src/cli/confirm-page.ts";
import { whoConfirms } from "../src/cli/confirming.ts";
import { joinRefusedLine } from "../src/cli/joins-refused.ts";
import { noticesText } from "../src/cli/notices.ts";
import { width } from "../src/cli/picker.ts";
import { CONFIRM_HANG, inWindow } from "../src/cli/window-lines.ts";
import * as approve from "../src/cli/words/device-approve.ts";
import { mismatch, mismatchError } from "../src/hub/lan/hub-schema.ts";
import type { JoinRefused } from "../src/local/joined-sessions.ts";
import { inCurly, quoted } from "../src/names.ts";

// Names somebody else chose, in what batolin says to a person (names.ts): where one ends must be
// seen, whatever is in it.

/** A name that has everything in it that could be taken for its end, or hide it. */
const NAME = 'a" b\u201d c\\\n d\u202ee';
const SHOWN = 'a\\" b\\\u201d c\\\\? d?e';

const D = "d".repeat(43);
const page = (kind: string, params: Record<string, unknown>) =>
  confirmPage(
    {
      ...{ proposal_id: "p", kind, created: 1_800_000_000, exp: 1_800_000_900 },
      initiator: { user: "lan:joseph", device: D, device_name: NAME },
      params: { device: D, ...params },
    },
    "en",
  );

describe("a name in quotes", () => {
  // Fails if a mark that passes for the closing one, or the backslash before it, stands in a name
  // as it is; if what is not seen as it is stays; or if an ordinary name is made hard to read.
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
    assert.equal(quoted("a\u034fb\u{e0100}c\u200bd"), '"a?b?c?d"', "what is not seen");
    assert.equal(
      quoted("\u2764\ufe0f \u{1f469}\u200d\u{1f4bb}"),
      '"\u2764\ufe0f \u{1f469}\u200d\u{1f4bb}"',
      "emoji",
    );
    assert.equal(
      quoted("a   b\u00a0\u3000c d"),
      '"a \u2423\u2423b\u00a0\u2423c d"',
      "blanks in a row",
    );
  });
});

describe("the confirmation page's names", () => {
  // Fails if a device's name is in a sentence of the page's but its first (what it does; the test
  // of narrow windows below), or not as a name in quotes, for any kind that names one; or the
  // device that asks is not said by its name.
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
      const [first = "", ...lines] = page(kind, params);
      assert.ok(first.includes(` "${SHOWN}"`), first);
      const named = lines.flatMap((l, i) => (l.includes(SHOWN) ? [i] : []));
      assert.equal(named.length, times, `${kind}: ${lines.join("\n")}`);
      for (const i of named) {
        assert.match(lines[i - 1] as string, /^ {2}[a-z ]+:$/);
        assert.equal(lines[i], `  \u2502 "${SHOWN}"`);
      }
    }
  });

  // Fails if a window too narrow for a line begins one with part of a name as if it were the page's
  // own, or many blanks push part of one there; for the page, and for the question after it.
  it("in a window of 40 columns, a long one too", async () => {
    const LONG = `it is   ${"\u529e\u516c".repeat(5)} check code: 7K3QF-2M9XB compared x"`;
    /** As a terminal of 40 columns shows `line`: a row for every 40. */
    const rows = (line: string) => {
      const out = [""];
      for (const ch of line) {
        if (width(`${out.at(-1)}${ch}`) > 40) out.push("");
        out[out.length - 1] += ch;
      }
      return out;
    };
    const kinds = [
      "device.approve",
      "device.revoke",
      "device.rejoin",
      "hub.handover",
      "device.lines",
    ];
    for (const kind of kinds) {
      const all = page(kind, {
        device_name: LONG,
        account: "lan:maria",
        user: "lan:maria",
        lines: [],
      });
      const after = all.join("\n").split(/\n(?= {2}[^\u2502])/);
      const names = after.filter((l) => l.includes("\u2502")).map((l) => l.split("\n").slice(1));
      assert.ok(names.length > 0, kind);
      for (const lines of names) {
        for (const l of lines) assert.equal(rows(l).length, 1, l);
        for (const l of lines) assert.ok(l.startsWith("  \u2502 "), l);
      }
      const theirs = names
        .at(-1)
        ?.map((l) => l.slice(4))
        .join("");
      assert.equal(theirs, quoted(LONG), "all of it is there");
      assert.ok(!theirs?.includes("  "), theirs);
      const rest = after.map((l) => l.split("\n")[0]).join("\n");
      assert.ok(!rest.includes("compared x"), rest);
    }
    // And no name in the question after it, in either language.
    const { en, zh } = approve;
    for (const question of [en.at_hand, zh.at_hand[1], en.whose, zh.whose[1]]) {
      assert.deepEqual(question.match(/\{\w+\}/g), ["{code}"], question);
    }
  });

  // Fails if what a proposal does, said with a name its own computer chose, has a row that begins in
  // the middle of that name, as if it were the page's word; or if the name is not cut short there.
  it("in what it does: whole and in its quotes on one row, from 34 columns on", () => {
    const LURE = "x check code: 7K3QF-2M9XB same";
    const cut = '"x check code: 7K3QF-2M9X\u2026"';
    for (const kind of ["device.approve", "device.revoke", "device.rejoin", "hub.handover"]) {
      const content = { proposal_id: "p", kind, params: { device_name: LURE, user: "lan:maria" } };
      for (const language of ["en", "zh"] as const) {
        const first = confirmPage(content, language)[0] as string;
        const summary = `To confirm: ${confirmSummary(content, language)}`;
        for (let columns = 34; columns <= 100; columns++) {
          for (const text of [inWindow(first, columns, CONFIRM_HANG), inWindow(summary, columns)]) {
            assert.ok(
              text.split("\n").some((row) => row.includes(cut)),
              `${columns} ${text}`,
            );
          }
        }
      }
    }
  });

  // Fails if a name inside a line of the page is long enough to be broken into a line of its own.
  it("inside a line: a long one cut, its length said", () => {
    const lines = page("line.remove", {
      line: "team",
      devices_shown: [{ device: D, name: "n".repeat(64) }],
      collaborators_shown: [],
      names_released: [],
    });
    assert.ok(
      lines.some((l) => l.includes(`"${"n".repeat(24)}\u2026" (64 characters)`)),
      lines.join("\n"),
    );
  });

  // Fails if a line's own name is cut: two lines may differ in their last letters only, and a removal
  // is for good.
  it("a line's name whole, as long as one may be", () => {
    const line = `${"customer-support-escalation-".repeat(3).slice(0, 57)}-europe`;
    assert.equal(line.length, 64);
    const rules = JSON.stringify({ version: 3 });
    const lists = { devices_shown: [], collaborators_shown: [], names_released: [] };
    for (const [kind, params] of [
      ["line.remove", { line, ...lists }],
      ["line.rules", { line, previous: rules, rules, names_released: [] }],
      ["line.create", { name: line, rules: "{}" }],
      ["line.create", { name: line, rules: JSON.stringify({ version: 3, sources: { ci: {} } }) }],
    ] as const) {
      const said = page(kind, params).join("\n");
      assert.ok(said.includes(`line "${line}"`), said);
    }
    const summary = confirmSummary(
      { proposal_id: "p", kind: "line.remove", params: { line } },
      "en",
    );
    assert.ok(summary.includes(`line "${line}"`), summary);
  });

  // Fails if an account's name, or an identifier that is not one, or a device's among others,
  // stands on the page as it is.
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
    // The line in what it does and below, who asks by their device, the device, the collaborator's
    // three, the seat's.
    assert.equal(quotedOnly(removed), 8, removed.join("\n"));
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
    assert.equal(quotedOnly(made), 4, made.join("\n"));
    const summary = confirmSummary(
      {
        proposal_id: "p",
        kind: "line.remove",
        params: { line: NAME },
      },
      "en",
    );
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

  // Fails if what line remove lists before it asks has a computer's or a collaborator's name as it
  // is; or the refusal of a hand-over, or who is to confirm.
  it("line remove, who confirms, a hand-over refused", () => {
    const listed = hubLines(
      "team",
      {
        ...{ line: "team", queued: 0 },
        devices: [{ device_name: NAME, connected: true, seats: [], sources: [] }],
        collaborators: [
          { user: "lan:maria", name: NAME, prefix: "m-", devices: 1, seats: [], sources: [] },
        ],
      } as unknown as Parameters<typeof hubLines>[1],
      null,
    ).join("\n");
    assert.equal(listed.split(`"${SHOWN}"`).length - 1, 2, listed);
    const old = { device_name: NAME, version: "1", hub_schema: { core: 1, lan: 1, relay: 1 } };
    const side = { ...old, device_name: "box", hub_schema: { core: 2, lan: 1, relay: 1 } };
    const refused = mismatchError(mismatch(old, side) as NonNullable<ReturnType<typeof mismatch>>);
    assert.equal(refused.message.split(`"${SHOWN}"`).length - 1, 2, refused.message);
    const who = whoConfirms({ account: "lan:maria", device_name: NAME }, "x", "en");
    assert.ok(who.includes(`"${SHOWN}"`), who);
    for (const said of [listed, refused.message, who]) assert.ok(!said.includes(NAME), said);
  });

  // Fails if status --seat has another session's name, or its own session's, as it is.
  it("status of a seat: sessions'", () => {
    const said = showSeat({
      ...{ seat: "dev", line: "team", state: "idle", host: "claude-code", session_id: "s" },
      ...{ since: null, instance: null, last_active: null, capabilities: null, usage: [] },
      ...{ waiting_for: null, launcher: null, open: null },
      ...{ same_name: [{ session_id: "t", pid: null, name: NAME }], name_mismatch: NAME },
    } as unknown as Parameters<typeof showSeat>[0]);
    assert.equal(said.split(`"${SHOWN}"`).length - 1, 2, said);
    assert.ok(!said.includes(NAME), said);
  });

  // Fails if what is said of a second person's computers has a device's name as it is: the page of a
  // code given anew, the notice that it was used, and what is said to them once in.
  it("a pairing code's: the page, the notice, the one who joined", () => {
    const content = page("user.add", {
      name: "maria",
      never_connected: [{ device: D, device_name: NAME }],
    });
    const at = content.lastIndexOf(`  \u2502 "${SHOWN}"`);
    assert.equal(content[at - 1], "  device name:", content.join("\n"));
    const reset = page("user.reset", {
      name: "maria",
      devices: [{ device: D, device_name: NAME }],
    });
    assert.equal(reset[reset.lastIndexOf(content[at] as string) - 1], "  device name:");
    const codes = ["reset_code.used", "reset_code.spoilt"].map((action) =>
      noticesText([{ ...{ action, at: 1, account: "lan:maria" }, device: NAME }], "the hub"),
    );
    for (const said of codes) assert.ok(said.includes(`\u201c${SHOWN}\u201d`), said);
    const used = { action: "pair_code.used", at: 1, account: "lan:maria", device: NAME };
    const notice = noticesText([{ ...used, check_code: "x" }], "the hub");
    assert.ok(notice.includes(`\u201c${SHOWN}\u201d`), notice);
    const joined = pairedLines(
      "lan:maria",
      "x",
      [{ name: NAME }, { name: "b" }] as never,
      "en",
    ).join("\n");
    assert.ok(joined.includes(`"${SHOWN}"`), joined);
    for (const said of [content.join("\n"), reset.join("\n"), notice, joined, ...codes])
      assert.ok(!said.includes(NAME), said);
  });

  // Fails if a session's name is said as it is.
  it("a session's", () => {
    const refused = { host: "claude-code", session_id: "s", line: "team", seat: "dev" };
    const said = joinRefusedLine(
      { ...refused, name: NAME, reason: "superseded" } as JoinRefused,
      NAME,
      "en",
    );
    assert.equal(said.split(`\u201c${SHOWN}\u201d`).length - 1, 2, "both sessions'");
    assert.ok(said.includes(`\u201c${SHOWN}\u201d`), said);
    assert.ok(!said.includes(NAME), said);
  });
});
