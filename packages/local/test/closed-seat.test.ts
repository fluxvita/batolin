import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { sayWaits } from "../src/cli/closed-seat.ts";
import { hoursPage, untilOf } from "../src/cli/commands/hours.ts";
import { goesIn } from "../src/cli/commands/send.ts";
import { hoursWords } from "../src/cli/words/hours.ts";
import type { Client } from "../src/client.ts";
import type { HoursView } from "../src/local/hours-requests.ts";
import { DAYS } from "../src/protocol/hours.ts";

// What a sender is told of a seat that takes no work now, and what batolin hours shows (4.13,
// 0061).

/** Two hours on from today's noon, so that the day is not said. */
const noon = new Date();
noon.setHours(12, 0, 0, 0);
const at = noon.toISOString();

describe("what a session that sent is told", () => {
  const told = async (
    seat: Record<string, unknown> | Error,
    o: { kind?: string; relayed?: boolean } = {},
  ) => {
    const stderr = new PassThrough();
    const client = {
      caller: { kind: o.kind ?? "seat" },
      request: async () => {
        if (seat instanceof Error) throw seat;
        return [seat];
      },
    } as unknown as Client;
    const ctx = { stderr, signal: new AbortController().signal };
    await sayWaits(ctx, client, { relayed: o.relayed ?? true }, "dev");
    return String(stderr.read() ?? "");
  };

  // Fails if it is not told that the message waits, so that it sends it again; if it is told of
  // hours that do not hold its message back; or if a failure to find out is its own.
  it("that it waits, and until when where that is known", async () => {
    const closed = { until: null, others_only: true };
    const theirs = "batolin: dev takes no work now: the message waits. No need to send it again\n";
    assert.equal(await told({ closed }), theirs);
    assert.match(
      await told({ closed: { ...closed, until: at } }),
      /^batolin: dev takes no work until 12:00: .* No need to send it again\n$/,
    );
    const own = { device_name: "laptop" };
    assert.equal(await told({ ...own, closed }), "", "one's own are not held back");
    assert.match(
      await told({ ...own, closed: { until: at, others_only: false } }),
      /^batolin: dev's computer takes no work until 12:00: the message waits, and goes after that\n$/,
    );
    assert.equal(await told({ closed: null }), "");
    assert.equal(await told({}), "");
    assert.equal(await told({ closed }, { kind: "operator" }), "", "a person's goes in");
    assert.equal(await told({ closed }, { relayed: false }), "");
    assert.equal(await told(new Error("offline")), "");
  });

  // Fails if one to a seat of this computer's that waits is said to go in once the seat is idle.
  it("a seat here", () => {
    assert.match(goesIn({ seat: "dev", mode: "turn", closed: { until: at } }), /until 12:00: the/);
    assert.match(goesIn({ seat: "dev", mode: "turn" }), /once it is idle/);
  });
});

describe("batolin hours", () => {
  const view = (more: Partial<HoursView> = {}): HoursView => ({
    ...{
      closed: false,
      until: null,
      why: null,
      own_seats: false,
      sources: false,
      tell_others: false,
    },
    ...{ spans: [{ days: DAYS, from: "22:00", to: "08:00" }], seats: [], waiting: 0 },
    waiting_long: [],
    ignored: [],
    ...more,
  });

  // Fails if a part that is not in effect is passed over, or could write to the terminal.
  it("says what is not in effect", () => {
    const page = hoursPage(view({ ignored: ['{"later":"\u001b[2J"}'] }), false, "en");
    assert.match(page, /^Part of the hours as set is not in effect, .*"later".*hours clear\n/);
    assert.equal(page.includes("\u001b"), false);
    assert.match(hoursPage(view({ ignored: ["{}"] }), false, "zh"), /^设的时段里有一处没有生效/);
  });

  // Fails if what is held back is not told as it is, in either language: only others', one's own
  // too, one's own sources or not; or if it is not said how to have them the other way.
  it("says whose messages wait", () => {
    assert.equal(
      hoursPage(view(), false, "zh"),
      "每天 22:00 到 08:00 不接活。只挡别人的席位发来的；你自己写的照送",
    );
    assert.equal(
      hoursPage(view({ own_seats: true, sources: true }), false, "zh"),
      "每天 22:00 到 08:00 不接活，你自己的席位之间也停；你自己写的照送",
    );
    const sourcesSaid = (more: Partial<HoursView>, any: boolean) =>
      hoursPage(view(more), any, "en")
        .split("\n")
        .filter((l) => l.includes("scheduled tasks"));
    assert.match(sourcesSaid({}, true).join("\n"), /^What .* goes through; .* add --sources$/);
    assert.match(
      sourcesSaid({ own_seats: true, sources: true }, true).join("\n"),
      /^What .* waits too; .* add --no-sources$/,
    );
    assert.match(
      sourcesSaid({ own_seats: true }, false).join("\n"),
      /^What .* goes through/,
      "chosen, whether there are any or not",
    );
    for (const any of [true, false]) {
      const alone = sourcesSaid({ sources: true }, any);
      assert.equal(alone.length, 1, "once");
      assert.match(alone[0] ?? "", /holds back .*, and what your sch.*; your own seats .* go thr/);
    }
    assert.doesNotMatch(hoursPage(view({ sources: true }), true, "zh"), /只挡/);
    assert.match(
      hoursPage(view(), false, "en", true),
      /^Your other computers see .* not until when/m,
    );
    assert.doesNotMatch(
      hoursPage(view({ tell_others: true }), false, "en", true),
      /Your other comp/,
    );
    const now = view({ closed: true, until: at, why: "now", waiting: 3, tell_others: true });
    const [first, , third] = hoursPage(now, false, "zh").split("\n");
    assert.equal(first, "现在不接活，到 12:00。有 3 条在等");
    assert.equal(third, "别人看得到几点");
    assert.match(
      hoursPage(view({ spans: [] }), true, "en"),
      /^This computer takes work at any time/,
    );
  });

  // Fails if a time of day already past today is taken for one that is over, or how long is
  // misread.
  it("--until", () => {
    const say = hoursWords("en");
    const now = noon.getTime();
    assert.equal(untilOf("90m", say, now), new Date(now + 90 * 60_000).toISOString());
    assert.equal(untilOf("2h", say, now), new Date(now + 2 * 3_600_000).toISOString());
    const later = new Date(untilOf("8:00", say, now));
    assert.ok(later.getTime() > now);
    assert.deepEqual([later.getHours(), later.getMinutes()], [8, 0]);
    assert.equal(new Date(untilOf("12:30", say, now)).getDate(), noon.getDate());
    for (const wrong of ["8", "24:00", "0h", "1d", ""]) {
      assert.throws(() => untilOf(wrong, say, now), /--until takes/, wrong);
    }
  });
});
