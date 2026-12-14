import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { wildcardChecks, wildcardLine } from "../src/cli/doctor-wildcard.ts";
import type { WildcardName } from "../src/local/store/wildcard-names.ts";
import {
  derivedSeats,
  LocalWildcards,
  WILDCARD_IDLE_MS,
  type WildcardStatus,
} from "../src/local/wildcard.ts";
import { type Config, defaultConfig, type WildcardSeat } from "../src/protocol/config.ts";

// Wildcard seats (4.8, decision 0031), the parts on their own: the names that go (their wildcard
// seat gone, or idle seven days), the seats the names are, and what doctor and status say.

const DEV: WildcardSeat = {
  line: "default",
  prefix: "dev",
  kind: "claude-code",
  start: {
    argv: ["claude"],
    cwd: "/srv",
    permission_mode: null,
    prompt: "You are {seat}, {seat}.",
    env: {},
    env_pass: [],
    requires: [],
  },
  max_running: 2,
  max_names: 8,
  index: 0,
};

const configWith = (...wildcards: WildcardSeat[]): Config => ({ ...defaultConfig(), wildcards });

/** LocalWildcards over names kept in memory, `running` and `queued` as given. */
function make(o: { config: Config; names: WildcardName[]; running?: string[]; queued?: string[] }) {
  let clock = 10 * WILDCARD_IDLE_MS;
  const names = [...o.names];
  let changed = 0;
  const w = new LocalWildcards({
    config: () => o.config,
    names: {
      all: () => [...names],
      under: (line, prefix) =>
        names.filter((n) => n.line === line && n.prefix === prefix).map((n) => n.name),
      has: (line, name) => names.some((n) => n.line === line && n.name === name),
      add: () => true,
      touch: () => {},
      remove: (line, name) => {
        const i = names.findIndex((n) => n.line === line && n.name === name);
        if (i < 0) return false;
        names.splice(i, 1);
        return true;
      },
    },
    isRegistered: () => false,
    nameAllowed: () => true,
    changed: () => changed++,
    running: (_l, n) => (o.running ?? []).includes(n),
    queued: (_l, n) => (o.queued ?? []).includes(n),
    log: () => {},
    now: () => clock,
  });
  return { w, names, changed: () => changed, at: (ms: number) => (clock = ms) };
}

const named = (name: string, last: number, prefix = "dev"): WildcardName => ({
  line: "default",
  name,
  prefix,
  registered_at: 0,
  last_message: last,
});

describe("the names that go (4.8)", () => {
  // Fails if a name idle seven days stays, one with an instance, something queued or a message
  // within the seven days goes, one whose wildcard seat is gone (or now another prefix's) stays,
  // or the configuration's view is not asked again after.
  it("idle seven days, or its wildcard seat gone", () => {
    const now = 10 * WILDCARD_IDLE_MS;
    const m = make({
      config: configWith(DEV),
      names: [
        named("dev001", now - WILDCARD_IDLE_MS),
        named("dev002", now - WILDCARD_IDLE_MS + 1),
        named("dev003", 0),
        named("dev004", 0),
        named("dev005", 0, "de"),
      ],
      running: ["dev003"],
      queued: ["dev004"],
    });
    assert.deepEqual(m.w.sweep().sort(), ["dev001", "dev005"]);
    assert.deepEqual(
      m.names.map((n) => n.name),
      ["dev002", "dev003", "dev004"],
    );
    assert.equal(m.changed(), 1);
    assert.deepEqual(m.w.sweep(), [], "nothing more");
    assert.equal(m.changed(), 1, "not asked again for nothing");
    assert.equal(WILDCARD_IDLE_MS, 7 * 24 * 3600_000);
    // The wildcard seat removed from the configuration: every name of it goes.
    const gone = make({ config: configWith(), names: [named("dev002", now)] });
    assert.deepEqual(gone.w.sweep(), ["dev002"]);
  });

  // Fails if the seats the names are do not carry the declaration's start with {seat} made the
  // name (everywhere in the prompt, nowhere else), on_message and transient, or a name whose
  // wildcard seat is gone is a seat still.
  it("the seats they are", () => {
    const seats = derivedSeats(configWith(DEV), [named("dev001", 0), named("qa001", 0, "qa")]);
    assert.deepEqual(
      seats.map((s) => [s.name, s.run, s.restart, s.start?.prompt, s.start?.argv]),
      [["dev001", "on_message", "transient", "You are dev001, dev001.", ["claude"]]],
    );
    assert.deepEqual(seats[0]?.wildcard, { prefix: "dev", max_running: 2 });
  });
});

describe("what doctor and status say of them (4.8)", () => {
  const status = (over: Partial<WildcardStatus> = {}): WildcardStatus => ({
    line: "team",
    prefix: "dev",
    kind: "claude-code",
    argv: ["claude", "--x"],
    cwd: "/srv/app",
    permission_mode: null,
    max_running: 2,
    max_names: 8,
    running: 1,
    names: ["dev001"],
    hold: "local",
    hold_problem: null,
    ...over,
  });

  // Fails if a wildcard seat is not reported as an info, a refused hold or a permission mode
  // that skips confirmation (its adapter's, or the built-in one's when none is online) not as a
  // warning, or one that does not skip it is.
  it("an info each; a refused hold and a skipping mode, warnings", () => {
    const codes = (
      s: WildcardStatus,
      adapters: { host: string; skip_permission_modes?: string[] }[] = [],
    ) => wildcardChecks([s], adapters).map((f) => [f.level, f.code]);
    assert.deepEqual(codes(status()), [["info", "wildcard_seat"]]);
    assert.deepEqual(codes(status({ hold: "refused", hold_problem: "name_taken" })), [
      ["info", "wildcard_seat"],
      ["warning", "wildcard_hold_refused"],
    ]);
    assert.deepEqual(codes(status({ permission_mode: "bypassPermissions" })), [
      ["info", "wildcard_seat"],
      ["warning", "wildcard_skips_confirmation"],
    ]);
    assert.deepEqual(
      codes(status({ permission_mode: "yolo" }), [
        { host: "claude-code", skip_permission_modes: ["yolo"] },
      ]),
      [
        ["info", "wildcard_seat"],
        ["warning", "wildcard_skips_confirmation"],
      ],
      "the online adapter's declaration",
    );
    assert.deepEqual(codes(status({ permission_mode: "auto" })), [["info", "wildcard_seat"]]);
    assert.match(
      wildcardChecks([status({ hold: "refused", hold_problem: "name_taken" })], [])[1]?.message ??
        "",
      /refused its prefix \(name_taken\)/,
    );
    assert.deepEqual(wildcardChecks(undefined, []), []);
  });

  // Fails if status's line leaves out its line, prefix, command, directory, permission mode,
  // limits, names or hold, or shows another device's text with its control characters.
  it("status's line", () => {
    assert.equal(
      wildcardLine(status({ permission_mode: "auto" })),
      "wildcard seat dev… on line team: claude --x in /srv/app, permission mode auto; running 1/2, names 1/8 (dev001); hold local",
    );
    assert.match(
      wildcardLine(status({ hold: "refused", hold_problem: "name_taken" })),
      /hold refused: name_taken$/,
    );
    assert.ok(!wildcardLine(status({ cwd: "/srv/\u001b[2J" })).includes("\u001b"));
  });
});
