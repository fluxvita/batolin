import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { zoneNow } from "../src/local/zone.ts";
import { closedAt, DAYS, momentOf, type Span } from "../src/protocol/hours.ts";

// The spans of the hours without work as moments (4.13, decision 0061).

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().slice(0, 16));
const daily = (from: string, to: string): Span => ({ days: DAYS, from, to });
const is = (spans: Span[], when: string, zone: string) => {
  const { closed, until } = closedAt(spans, at(when), zone);
  return [closed, iso(until)];
};

describe("the spans", () => {
  // Fails if a span over midnight is over at midnight, is taken for the next day's where only some
  // days have it, or if its two ends are not its first moment and the first after it.
  it("over midnight, and it is the day's it began on", () => {
    const night = [daily("22:00", "08:00")];
    const zone = "Asia/Shanghai";
    assert.deepEqual(is(night, "2026-12-29T13:59:59Z", zone), [false, "2026-12-29T14:00"]);
    assert.deepEqual(is(night, "2026-12-29T14:00:00Z", zone), [true, "2026-12-30T00:00"]);
    assert.deepEqual(is(night, "2026-12-29T16:30:00Z", zone), [true, "2026-12-30T00:00"]);
    assert.deepEqual(is(night, "2026-12-29T23:59:59Z", zone), [true, "2026-12-30T00:00"]);
    assert.deepEqual(is(night, "2026-12-30T00:00:00Z", zone), [false, "2026-12-30T14:00"]);
    // 2027-01-01 is a Friday: its night ends on Saturday, and Saturday has none.
    const friday: Span[] = [{ days: ["fri"], from: "22:00", to: "08:00" }];
    assert.deepEqual(is(friday, "2027-01-01T22:00:00Z", "UTC"), [true, "2027-01-02T08:00"]);
    assert.deepEqual(is(friday, "2027-01-02T07:59:00Z", "UTC"), [true, "2027-01-02T08:00"]);
    assert.deepEqual(is(friday, "2027-01-02T22:30:00Z", "UTC"), [false, "2027-01-08T22:00"]);
    assert.deepEqual(is(friday, "2027-01-01T07:00:00Z", "UTC"), [false, "2027-01-01T22:00"]);
  });

  // Fails if two spans that touch or overlap are said to end between them; if one that is always is
  // said to end; or if none at all is taken for one.
  it("several: as one where they touch; always, and none", () => {
    const two = [daily("22:00", "00:00"), daily("00:00", "06:00"), daily("05:00", "07:00")];
    assert.deepEqual(is(two, "2026-12-29T22:30:00Z", "UTC"), [true, "2026-12-30T07:00"]);
    const always = [daily("00:00", "12:00"), daily("12:00", "00:00")];
    assert.deepEqual(is(always, "2026-12-29T11:00:00Z", "UTC"), [true, null]);
    assert.deepEqual(is([], "2026-12-29T11:00:00Z", "UTC"), [false, null]);
  });

  // Fails if an hour that is not there in spring puts an end off by an hour or loses it, or one
  // that comes twice in autumn begins or ends the span twice.
  it("the clock put forward and back: each end once, at its first moment", () => {
    const zone = "America/New_York";
    // 2026-03-08, 02:00 is 03:00: 02:30 is not there.
    assert.equal(iso(momentOf(at("2026-03-08T02:30:00Z"), zone)), "2026-03-08T07:00");
    assert.deepEqual(is([daily("22:00", "02:30")], "2026-03-08T06:59:00Z", zone), [
      true,
      "2026-03-08T07:00",
    ]);
    assert.deepEqual(is([daily("02:30", "06:00")], "2026-03-08T07:00:00Z", zone), [
      true,
      "2026-03-08T10:00",
    ]);
    // One that is within the hour that is not there: not at all that day.
    assert.deepEqual(is([daily("02:10", "02:50")], "2026-03-08T07:00:00Z", zone), [
      false,
      "2026-03-09T06:10",
    ]);
    // 2026-11-01, 01:30 comes at 05:30 and at 06:30.
    const ends = [daily("22:00", "01:30")];
    assert.deepEqual(is(ends, "2026-11-01T05:29:00Z", zone), [true, "2026-11-01T05:30"]);
    assert.deepEqual(is(ends, "2026-11-01T06:15:00Z", zone), [false, "2026-11-02T03:00"]);
    const begins = [daily("01:30", "06:00")];
    assert.deepEqual(is(begins, "2026-11-01T06:15:00Z", zone), [true, "2026-11-01T11:00"]);
  });

  // Fails if on any plain day it is not what the clock on the wall says, or the change it names is
  // not the next one: each half hour of ten days, in zones east and west, one of them by 45
  // minutes.
  it("as the clock on the wall has it, where that is never put on or back", () => {
    const spans: Span[] = [
      { days: ["mon", "wed", "sun"], from: "21:45", to: "06:15" },
      { days: ["tue", "sat"], from: "12:00", to: "13:30" },
    ];
    for (const zone of ["UTC", "Asia/Kathmandu", "Pacific/Kiritimati", "America/Phoenix"]) {
      const shown = (ms: number) => {
        const p = new Intl.DateTimeFormat("en-GB", {
          ...{ timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit" },
        }).formatToParts(ms);
        const of = (type: string) => p.find((x) => x.type === type)?.value ?? "";
        return { day: of("weekday").toLowerCase(), time: `${of("hour")}:${of("minute")}` };
      };
      const plain = (ms: number) => {
        const { day, time } = shown(ms);
        const before = shown(ms - 24 * 3600_000).day;
        return (
          (["mon", "wed", "sun"].includes(day) && time >= "21:45") ||
          (["mon", "wed", "sun"].includes(before) && time < "06:15") ||
          (["tue", "sat"].includes(day) && time >= "12:00" && time < "13:30")
        );
      };
      for (let n = 0; n < 480; n += 1) {
        const ms = at("2026-12-24T00:10:00Z") + n * 1800_000;
        const { closed, until } = closedAt(spans, ms, zone);
        assert.equal(closed, plain(ms), `${zone} ${iso(ms)}`);
        assert.ok(until !== null && until > ms);
        assert.equal(plain(until), !closed, `${zone} ${iso(ms)}: changes then`);
        assert.equal(plain(until - 60_000), closed, "and not before");
      }
    }
  });
});

describe("the computer's zone", () => {
  // Fails if a zone changed since is not seen, if TZ does not go before, or if a link that says
  // nothing, or a file in its place, is an error.
  it("asked of the system each time", () => {
    let target = "/var/db/timezone/zoneinfo/Asia/Shanghai";
    const link = () => target;
    assert.equal(zoneNow({}, link), "Asia/Shanghai");
    target = "/usr/share/zoneinfo/America/New_York";
    assert.equal(zoneNow({}, link), "America/New_York");
    assert.equal(zoneNow({ TZ: "Europe/Paris" }, link), "Europe/Paris");
    assert.equal(zoneNow({ TZ: ":Europe/Paris" }, link), "Europe/Paris");
    assert.equal(zoneNow({ TZ: "no such zone" }, link), "America/New_York");
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    target = "/somewhere/else";
    assert.equal(zoneNow({}, link), own);
    const noLink = () => {
      throw Object.assign(new Error("not a link"), { code: "EINVAL" });
    };
    assert.equal(zoneNow({}, noLink), own);
  });

  // Fails if a process is not in the zone its environment names.
  it("by TZ, in a process of its own", () => {
    const module = new URL("../src/local/zone.ts", import.meta.url).href;
    const code = `import { zoneNow } from ${JSON.stringify(module)}; console.log(zoneNow());`;
    const env = { ...process.env, TZ: "Asia/Kathmandu" };
    const args = ["--input-type=module", "-e", code];
    const out = execFileSync(process.execPath, args, { env, encoding: "utf8" });
    assert.equal(out.trim(), "Asia/Kathmandu");
  });
});
