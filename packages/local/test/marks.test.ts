// Who sees the marks of a state (cli/waiting.ts) in status and doctor: a person at a terminal, and
// nobody else. What a session or a program reads is the same text, to the byte.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { it } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { marked } from "../src/cli/commands/doctor.ts";
import { main } from "../src/cli/main.ts";
import { ok, world } from "./world.ts";

type Who = "a person" | "a session" | "a session without its variables" | "a pipe" | "--json";

/** `argv` as each of them runs it: what is written, both outputs together. */
async function as(who: Who, argv: string[], env: NodeJS.ProcessEnv): Promise<string> {
  let out = "";
  const make = () => {
    const w = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    }) as Writable & { isTTY?: boolean };
    if (who !== "a pipe") w.isTTY = true;
    return w;
  };
  await main(who === "--json" ? [...argv, "--json"] : argv, {
    env: {
      ...{ LANG: "en_US.UTF-8", TERM: "xterm", PATH: "/usr/bin:/bin", ...env },
      ...(who === "a session"
        ? { CLAUDE_CODE_SESSION_ID: "11111111-2222-4333-8444-555555555555" }
        : {}),
    },
    ...{ stdin: Readable.from([]), stdout: make(), stderr: make() },
    inHostSession: async () => who.startsWith("a session"),
  });
  // What differs from one run to the next.
  return out.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME").replace(/\(\d+s\)/g, "");
}

// Fails if a person is not shown which line is a failure or needs them, the word is not beside the
// mark, or it is told by the colour alone; or if one byte of it reaches a session, also one that
// has cleared its variables, or a program.
it("status and doctor: marks for a person; the same bytes for all others", async (t) => {
  const w = await world(t);
  const dev = await w.seat("dev");
  ok(
    await dev.request("seat.report", {
      seq: Date.now(),
      state: "blocked",
      waiting_for: "a person  ✗ failed",
    }),
  );
  await w.seat("idle");
  mkdirSync(join(w.sb.home, "lines", "bad"), { mode: 0o700 });
  writeFileSync(join(w.sb.home, "lines", "bad", "rules.json"), "{ broken", { mode: 0o600 });
  const env = { BATOLIN_HOME: w.sb.home, HOME: w.sb.home };
  for (const argv of [["status"], ["doctor"]]) {
    const what = argv.join(" ");
    const pipe = await as("a pipe", argv, env);
    assert.doesNotMatch(stripVTControlCharacters(pipe).replace("✗ failed", ""), /[✓✗⠋]/, what);
    assert.equal(stripVTControlCharacters(pipe), pipe, `${what}: no colour`);
    assert.equal(await as("a session without its variables", argv, env), pipe, what);
    const json = (await as("--json", argv, env)).replace("✗ failed", "");
    assert.doesNotMatch(json, /[✓✗⠋]/, what);
    const session = await as("a session", argv, env);
    assert.equal(stripVTControlCharacters(session), session, what);
    assert.doesNotMatch(session.replace("✗ failed", ""), /[✓✗⠋]|^! /m, what);

    const person = await as("a person", argv, env);
    const plain = await as("a person", argv, { ...env, NO_COLOR: "1" });
    assert.notEqual(person, plain, `${what}: in colour`);
    // A sign in what a session wrote is not made to look like one of ours.
    if (what === "status") assert.match(person, /a person {2}✗ failed/);
    assert.equal(stripVTControlCharacters(person), plain, `${what}: the marks stay without`);
    if (what === "status") {
      assert.match(plain, /^dev +seat +! blocked /m);
      assert.match(plain, /^idle +seat +[a-z]+ /m);
    } else {
      assert.match(plain, /^(✗ error|! warning): /m);
      assert.match(plain, /^✗ [1-9]\d* errors?, \d+ warnings?, \d+ info$/m);
      assert.match(plain, /^ {2}✗ lines\/bad\/rules\.json:1:\d+: error: /m);
      for (const l of plain.split("\n")) {
        if (/(^|: )(error|warning): /.test(l)) assert.match(l, /^( {2})?[✗!] /, l);
      }
      assert.equal(plain.replace(/^( {2})?[✗!✓] /gm, "$1"), pipe, "nothing else is changed");
    }
  }
  const ascii = await as("a person", ["doctor"], { ...env, NO_COLOR: "1", LANG: "C" });
  assert.match(ascii, /^(x error|! warning): /m);
});

// Fails if doctor's last line has another mark than that of the worst it counts.
it("the count at the end: marked as the worst in it", () => {
  const last = (line: string) => marked(line, { LANG: "en_US.UTF-8" })[0];
  assert.equal(last("2 errors, 1 warning, 0 info"), "✗");
  assert.equal(last("0 errors, 1 warning, 3 info"), "!");
  assert.equal(last("0 errors, 0 warnings, 3 info"), "✓");
});
