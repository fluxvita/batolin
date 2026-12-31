import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { noticesText } from "../src/cli/notices.ts";
import { localTime, personTime } from "../src/cli/person-time.ts";
import { startFailure, turnStopped, waitingForSession } from "../src/cli/text.ts";

// Times in the sentences a command prints (4.13, #1020): by the clock of the computer it runs on.

const TZ = process.env["TZ"];
const inZone = (zone: string) => {
  process.env["TZ"] = zone;
};
afterEach(() => {
  if (TZ === undefined) delete process.env["TZ"];
  else process.env["TZ"] = TZ;
});

// Fixed historical year-end timestamp so personTime never treats AT as "today" in any timezone
// while preserving the Dec 31 -> Jan 1 year-boundary check.
const AT = "2020-12-31T17:05:59.900Z";
const THERE: [string, string][] = [
  ["Asia/Shanghai", "2021-01-01 01:05"],
  ["America/New_York", "2020-12-31 12:05"],
  ["UTC", "2020-12-31 17:05"],
];

describe("a time in a sentence", () => {
  // Fails if it is another computer's, if the day or the year is not that of the same clock, if it
  // says seconds, or if what is no time is shown as one.
  it("this computer's, with its day, to the minute", () => {
    for (const [zone, said] of THERE) {
      inZone(zone);
      assert.equal(localTime(AT), said, zone);
      assert.equal(localTime(Date.parse(AT)), said, zone);
      assert.equal(personTime(Date.parse(AT) / 1000), said, zone);
    }
    for (const none of [null, undefined, "", "soon", Number.NaN, 9e15, {}]) {
      assert.equal(localTime(none), "?");
    }
  });

  // Fails if the date is given for a time of today, or is not for the same hour of another day.
  it("on a page: the date only on another day", () => {
    inZone("Asia/Shanghai");
    const now = Math.floor(Date.now() / 1000);
    assert.match(personTime(now), /^\d\d:\d\d$/);
    assert.match(personTime(now - 24 * 3600), /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  });

  // Fails if one of the sentences status and doctor have in common gives a time in UTC.
  it("why a seat is not started, waits, or stopped", () => {
    for (const [zone, said] of THERE) {
      inZone(zone);
      const its = { at: AT, reason: "not_started", message: "x" };
      const backoff = startFailure({ ...its, code: "backoff", until: AT }, "dev", "team", "en");
      assert.equal(backoff?.split(said).length, 3, `${backoff}`);
      const failed = startFailure({ ...its, code: "start_failed" }, "dev", "team", "zh");
      assert.ok(failed?.includes(said), `${failed}`);
      const waits = { code: "waiting_for_session", session_id: "s", since: AT, next_at: AT };
      const waiting = waitingForSession(waits, "dev", "team", "en");
      assert.equal(waiting?.split(said).length, 3, `${waiting}`);
      assert.equal(turnStopped({ error: "quota", since: AT }, "en")?.since, said);
      for (const s of [backoff, failed, waiting]) assert.doesNotMatch(s ?? "", /\dT\d|\dZ/);
    }
  });

  // Fails if a notice of the hub is told with a time that is not this computer's, in either
  // language, or if one whose time cannot be read ends the command.
  it("a notice", () => {
    const n = { action: "passkey.added", at: Date.parse(AT) / 1000 };
    for (const [zone, said] of THERE) {
      inZone(zone);
      for (const language of ["en", "zh"] as const) {
        const text = noticesText([n], "the hub", language);
        assert.ok(text.includes(said), text);
        assert.doesNotMatch(text, /\dT\d|\dZ/);
      }
    }
    assert.ok(noticesText([{ ...n, at: "?" }], "the hub").includes("?"));
  });
});
