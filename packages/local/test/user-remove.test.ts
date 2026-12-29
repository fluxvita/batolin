// What a person reads of an account removed from their LAN hub (5.11 "删除账号", decision 0053): before
// they confirm it, afterwards, and on the computers of whoever else it touches.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmPage, confirmSummary } from "../src/cli/confirm-page.ts";
import { endingLines, endingLineText } from "../src/cli/ending-lines.ts";
import { noticesText } from "../src/cli/notices.ts";
import { removedText } from "../src/cli/user-remove-page.ts";
import { parseNotice } from "../src/cloud/notices.ts";
import { checkCode } from "../src/hub/device/register.ts";

const D = "A".repeat(43);
const PARAMS = {
  name: "bob",
  // A code the hub would like to have shown is not what is shown.
  devices: [{ device: D, check_code: "AAAAA-AAAAA" }],
  owns: [
    {
      line: "docs",
      collaborators: [
        { user: "lan:alice", name: "alice", devices: 2 },
        { user: "lan:carol", name: null, devices: 1 },
      ],
    },
    { line: "notes", collaborators: [] },
  ],
  takes_part: [{ line: "ops", owner: "lan:alice" }],
  name_kept: true,
};
const content = (params: object) => ({
  ...{ kind: "user.remove", proposal_id: "AbCdEfGhIjKlMnOpQrStUv", created: 1, exp: 901 },
  initiator: { user: "lan:alice", device: "d", device_name: "box" },
  params,
});
const page = (over: object = {}) =>
  confirmPage(content({ ...PARAMS, ...over }), "en")
    .join("\n")
    .split("\n")
    .slice(4);

describe("the page of user.remove", () => {
  // Fails if whoever confirms cannot see that it is for good, whose seats go, or that more of the
  // person's own may go than is on the page.
  it("whole", () => {
    assert.deepEqual(page().join("\n").slice(page().join("\n").indexOf("  FOR GOOD")).split("\n"), [
      "  FOR GOOD: remove the account lan:bob from this LAN hub. This cannot be undone, and lan:bob is not asked",
      "  the devices of lan:bob, which can no longer connect:",
      `    check code ${checkCode(D)}`,
      "  what is on those devices already stays there, messages from others too: nothing here can take it back",
      "  THE LINES OF lan:bob ARE REMOVED, with the seats other people have on them:",
      '    "docs": seats of lan:alice (2 devices), lan:carol (1 device)',
      '    "notes": nobody else\'s',
      "  lan:bob leaves these lines of others, and the seats there go:",
      '    "ops" of lan:alice',
      '  the name "bob" cannot be given to an account again: computers that are off may still take a new one for this one',
      "  whatever lan:bob adds before you confirm goes as well; if that takes more of what is other people's, nothing is done, and you are shown it first",
      `  Id ${String(content(PARAMS)["proposal_id"])} (user.remove)`,
    ]);
    assert.match(confirmSummary(content(PARAMS), "en"), /^Remove the account lan:bob, for good$/);
  });

  // Fails if a part with nothing in it is left out: it could as well have been forgotten.
  it("none where there is none; and a name that can be given again", () => {
    const text = page({ devices: [], owns: [], takes_part: [], name_kept: false }).join("\n");
    assert.equal(text.match(/^ {4}\(none\)$/gm)?.length, 3);
    assert.match(text, /the name "bob" can be given to a new account, which gets nothing of this/);
    // A hub that does not say is not taken for one that allows it.
    assert.match(page({ name_kept: undefined }).join("\n"), /cannot be given to an account again/);
  });
});

describe("after it", () => {
  it("what was removed in fact, none of a thing said too", () => {
    assert.deepEqual(
      removedText(PARAMS, { devices: 1, owned: ["docs", "notes"], left: ["ops"] }, "en"),
      [
        "removed the account lan:bob: 1 device, 2 lines of its own (docs, notes), and its seats on 1 line of others (ops). Told of it: the people whose seats went, and the owner of ops",
      ],
    );
    const none = { ...PARAMS, devices: [], owns: [], takes_part: [] };
    assert.deepEqual(removedText(none, { devices: 0, owned: [], left: [] }, "en"), [
      "removed the account lan:bob: no devices, no lines of its own, and on no line of others.",
    ]);
  });

  // Fails if more was removed than the person was shown, and they are not told.
  it("more than the page showed: which", () => {
    const more = (language: "en" | "zh") =>
      removedText(
        PARAMS,
        { devices: 3, owned: ["docs", "notes", "x"], left: ["ops", "y"] },
        language,
      )[1];
    assert.equal(
      more("en"),
      'since the page was shown lan:bob had added 2 devices and the line "x", with nobody else\'s seats on it and its part in the line "y": removed too',
    );
    assert.equal(
      more("zh"),
      '页面显示之后 lan:bob 又加了 2 台电脑、line "x"（上面没有别人的席位）、line "y" 上的席位，也一起删除了',
    );
  });
});

describe("on others' computers", () => {
  const say = (n: object) => noticesText([{ at: 1_800_000_000, ...n }], "the hub");

  it("user.removed: the administrator warned, an owner told", () => {
    const f = { event: "user.removed", seq: 4, at: 10, account: "lan:bob" };
    const mine = parseNotice({ ...f, lines: null, by: "box" });
    assert.ok(typeof mine !== "string");
    assert.deepEqual([mine.method, mine.account], ["box", { account: "lan:bob", lines: null }]);
    const admin = say({ action: "user.removed", reason: "box", ...mine.account });
    assert.match(admin, /the account lan:bob was removed from this hub \(confirmed on your device/);
    assert.match(admin, /if this was not you/);
    const owner = say({ action: "user.removed", account: "lan:bob", lines: ["ops", "docs"] });
    assert.match(
      owner,
      /the hub's administrator removed the account lan:bob: it no longer takes part in ops, docs/,
    );
    assert.doesNotMatch(owner, /if this was not you/);
    for (const bad of [{ lines: "ops" }, { lines: ["A B"] }, { account: "bob", lines: null }]) {
      assert.equal(typeof parseNotice({ ...f, by: null, ...bad }), "string", JSON.stringify(bad));
    }
  });

  // Fails if whoever took part is told that the owner removed the line, and takes it up with them.
  it("line.removed with its owner's account: not the owner's doing", () => {
    const f = {
      ...{ event: "line.removed", seq: 5, at: 10, line: "docs", version: 3, by: null },
      ...{ proposal_id: "AbCdEfGhIjKlMnOpQrStUv", owner: false, devices: [D] },
    };
    const own = parseNotice(f);
    const gone = parseNotice({ ...f, because: "user_removed", account: "lan:bob" });
    assert.ok(typeof own !== "string" && typeof gone !== "string");
    assert.equal(own.removed?.account, undefined);
    assert.equal(gone.removed?.account, "lan:bob");
    // Of another reason, one to come: as any line removed.
    const other = parseNotice({ ...f, because: "moon", account: "lan:bob" });
    assert.ok(typeof other !== "string" && other.removed?.account === undefined);
    const text = say({ action: "line.removed", line: "docs", account: "lan:bob" });
    assert.match(text, /is gone from the hub: its owner lan:bob was removed by the hub's admin/);
    assert.match(say({ action: "line.removed", line: "docs" }), /was removed by its owner/);
    const [e] = endingLines({
      ending_lines: [{ line: "docs", by: null, owner_removed: "lan:bob", clears_at: null }],
    });
    assert.ok(e !== undefined);
    assert.equal(
      endingLineText(e, "en"),
      "the line docs is gone from the hub: its owner lan:bob was removed by the hub's administrator. What is on this computer stays, as a line of its own: batolin line remove docs clears it, batolin line keep docs keeps it and says no more",
    );
    const { owner_removed: _, ...asked } = e;
    assert.match(endingLineText(asked, "en"), /was removed by its owner; what is on this/);
  });
});
