// `batolin seat describe`, `batolin session ls`, and what `status` and `seat show` say of a seat's
// name and description (4.13, 0057): through main in-process, over the real socket.

import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { EXIT } from "../src/cli/command.ts";
import { wordsText } from "../src/cli/commands/line-describe.ts";
import { abouts, showSeat } from "../src/cli/commands/status.ts";
import { lineWords } from "../src/cli/line-words.ts";
import { main } from "../src/cli/main.ts";
import { assertNotRoot } from "./helpers.ts";
import { world } from "./world.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

assertNotRoot();

async function cli(argv: string[], env: NodeJS.ProcessEnv, input = "") {
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const got = { stdout: "", stderr: "" };
  stdout.on("data", (d: Buffer) => {
    got.stdout += d.toString();
  });
  stderr.on("data", (d: Buffer) => {
    got.stderr += d.toString();
  });
  const code = await main(argv, { env, stdin: Readable.from([input]), stdout, stderr });
  await new Promise((r) => setImmediate(r));
  return { code, ...got };
}

const done = (r: { code: number; stderr: string }) => assert.equal(r.code, EXIT.ok, r.stderr);

async function seated(t: TestContext, extra?: Parameters<typeof world>[2]) {
  const w = await world(t, { version: 1 }, extra);
  await w.seat("dev");
  await w.seat("ops");
  const env = { BATOLIN_HOME: w.sb.home } as NodeJS.ProcessEnv;
  const { credential } = w.store.identities.issueCredential("seat", "default", "dev");
  const of = (seat: string) => {
    const { title, about } = w.store.descriptions.get("default", seat);
    return [title, about];
  };
  return { w, env, asDev: { ...env, BATOLIN_CREDENTIAL: credential }, of };
}

describe("batolin seat describe", () => {
  // Fails if it changes what was not named, does not show what there is now, keeps the line end
  // an editor writes, or does not take one of the two away.
  it("set, shown, one changed, one taken away", async (t) => {
    const { env, of } = await seated(t);
    const set = ["seat", "describe", "dev", "--name", 'The "API"', "-"];
    const r = await cli(set, env, "Owns the public API.\n");
    assert.equal(r.code, EXIT.ok, r.stderr);
    const all = 'seat: dev on line default\nname: "The \\"API\\""\nabout: "Owns the public API."\n';
    assert.equal(r.stdout, all);
    assert.deepEqual(of("dev"), ['The "API"', "Owns the public API."]);
    assert.equal((await cli(["seat", "describe", "default:dev"], env)).stdout, all, "only shown");
    done(await cli(["seat", "describe", "dev", "--no-name"], env));
    assert.deepEqual(of("dev"), [null, "Owns the public API."]);
    const last = await cli(["seat", "describe", "dev", "--no-about", "--json"], env);
    assert.deepEqual(JSON.parse(last.stdout), { title: null, about: null });
    assert.deepEqual(of("dev"), [null, null]);
  });

  // Fails if a command line that says two things, nothing, or no seat changes one; or if an empty
  // text takes away what there is.
  it("not understood: nothing changed", async (t) => {
    const { env, of } = await seated(t);
    done(await cli(["seat", "describe", "dev", "--name", "API"], env));
    for (const argv of [
      ["dev", "--name", "x", "--no-name"],
      ["dev", "--no-about", "-"],
      ["dev", "--name", " "],
      ["dev", "-"],
      ["dev", "ops"],
      ["--name", "x"],
      ["default:dev", "--line", "other"],
    ]) {
      const r = await cli(["seat", "describe", ...argv], env, " \n");
      assert.equal(r.code, EXIT.usage, `${argv.join(" ")}: ${r.stdout}${r.stderr}`);
    }
    assert.deepEqual(of("dev"), ["API", null]);
    const two = await cli(["seat", "describe", "dev", "-"], env, "one\ntwo\n");
    assert.equal(two.code, EXIT.error);
    assert.match(two.stderr, /about is one line/);
  });

  // Fails if a session has to name its seat, or can change another's.
  it("a session: its own", async (t) => {
    const { asDev, of } = await seated(t);
    const r = await cli(["seat", "describe", "--name", "API"], asDev);
    assert.match(r.stdout, /^seat: dev on line default\nname: "API"\n/);
    const other = await cli(["seat", "describe", "ops", "--name", "mine"], asDev);
    assert.equal(other.code, EXIT.error);
    assert.match(other.stderr, /not_allowed/);
    assert.deepEqual(
      [of("dev"), of("ops")],
      [
        ["API", null],
        [null, null],
      ],
    );
  });
});

describe("batolin line describe and line show", () => {
  // Fails if a line's are not changed and shown as a seat's are, who sees them is not said when they
  // are changed, or line show leaves them, or how much is on the line, out.
  it("set, shown, taken away", async (t) => {
    const { env } = await seated(t);
    const set = await cli(["line", "describe", "--name", "Tools", "-"], env, "The team's tools.\n");
    assert.equal(set.code, EXIT.ok, set.stderr);
    assert.match(
      set.stdout,
      /^line: default\nname: "Tools"\nabout: "The team's tools\."\nlast changed: \d{4}-\d\d-\d\d \d\d:\d\d\neveryone who takes part/,
    );
    const shown = await cli(["line", "show", "default"], env);
    assert.match(shown.stdout, /\nname: "Tools"\n(?:.*\n)*on the hub: no[^\n]*\nseats here: 2\n/);
    const read = await cli(["line", "describe"], env);
    assert.doesNotMatch(read.stdout, /everyone/);
    done(await cli(["line", "describe", "default", "--no-name", "--no-about"], env));
    assert.match(
      (await cli(["line", "describe"], env)).stdout,
      /\nname: -\nabout: -\nlast changed/,
    );
    assert.equal((await cli(["line", "describe", "a", "b"], env)).code, EXIT.usage);
    for (const what of ["describe", "show"]) {
      const two = await cli(["line", what, "default", "--line", "other"], env);
      assert.equal(two.code, EXIT.usage, what);
    }
  });

  // Fails if a session changes them, or cannot read them.
  it("a session: read only", async (t) => {
    const { env, asDev } = await seated(t);
    done(await cli(["line", "describe", "--name", "Tools"], env));
    assert.match((await cli(["line", "describe"], asDev)).stdout, /\nname: "Tools"\n/);
    const no = await cli(["line", "describe", "--name", "Mine"], asDev);
    assert.equal(no.code, EXIT.error);
    assert.match(no.stderr, /not_allowed: .*batolin line describe default/);
  });

  // Fails if words only this computer shows look as if everyone saw them.
  it("not on the hub yet: said; where they were changed", () => {
    const w = { title: "Tools", about: null, by: "box", at: "2026-12-26T10:00:00Z", pending: true };
    assert.deepEqual(wordsText(w), [
      ...['name: "Tools"', "about: -", 'last changed: 2026-12-26 10:00 on "box"'],
      "not on the hub yet: other computers do not see them",
    ]);
  });
});

describe("what is said of the line where it is named", () => {
  // Fails if status does not say it where it names the line, says it is anybody's but the owner's,
  // adds a word when there is none, or asks for it when only the states are wanted.
  it("status: the line, its owner's words", async (t) => {
    const { env, asDev } = await seated(t);
    assert.match((await cli(["status"], env)).stdout, /^line default\nSEAT/);
    done(await cli(["line", "describe", "--name", "Tools", "-"], env, "The team's tools."));
    for (const who of [env, asDev]) {
      const { stdout } = await cli(["status"], who);
      assert.match(
        stdout,
        /^line default, called "Tools" by its owner, who says of it: "The team's tools\."\nSEAT/,
      );
    }
    assert.ok(Array.isArray(JSON.parse((await cli(["status", "--json"], env)).stdout)));
  });

  // Fails if a long one is not cut, or one with a quotation mark can end its quotes.
  it("cut, and in quotes", () => {
    assert.equal(lineWords({}, "en"), null);
    assert.equal(lineWords({ title: 'a" b', about: null }, "en"), ', called "a\\" b" by its owner');
    const all = "字".repeat(200);
    assert.equal(lineWords({ title: null, about: all }, "en"), `, its owner says of it: "${all}"`);
    assert.equal(
      lineWords({ title: "T", about: `${all}字` }, "en"),
      `, called "T" by its owner, who says of it: "${all}\u2026"`,
    );
  });

  // Fails if a batolin that does not know of them keeps status from being shown.
  it("an older batolin: status as before", async (t) => {
    const { env } = await seated(t, {
      requests: [
        [
          "line.describe",
          () => {
            throw new ProtocolError("unknown_op", "unknown op");
          },
        ],
      ],
    });
    assert.match((await cli(["status"], env)).stdout, /^line default\nSEAT/);
  });
});

describe("what status and seat show say of it", () => {
  // Fails if status does not have the descriptions under the seats, by the seat's name, or seat
  // show not all of both, with who wrote it.
  it("in both", async (t) => {
    const { env, asDev } = await seated(t);
    done(await cli(["seat", "describe", "dev", "--name", "API"], env));
    done(await cli(["seat", "describe", "-"], asDev, "Owns the API."));
    const all = await cli(["status"], env);
    assert.match(all.stdout, /no instructions\):\n {2}dev "API": "Owns the API\."\n/);
    assert.doesNotMatch(all.stdout, /\n {2}ops/);
    const one = await cli(["seat", "show", "dev"], env);
    assert.match(one.stdout, /\nname: "API"\nabout: "Owns the API\." \(written by a session\)\n/);
  });

  const state = (o: object) => ({
    ...{ line: "default", seat: "dev", state: "idle", since: null, instance: "1.1" },
    ...{ capabilities: null, open: null, same_name: [] },
    ...o,
  });

  // Fails if a long description is not cut and said to be, more than 20 are listed or not
  // counted, or text of somebody else's can end its quotes or act on the terminal.
  it("status: cut, counted, and in quotes", () => {
    assert.deepEqual(abouts([state({ about: null }), state({})], "en"), []);
    const cut = abouts([state({ about: "字".repeat(101) })], "en");
    assert.equal(cut[1], `  dev: "${"字".repeat(100)}\u2026"`);
    assert.equal(
      abouts([state({ about: "字".repeat(100) })], "en")[1],
      `  dev: "${"字".repeat(100)}"`,
    );
    const many = Array.from({ length: 22 }, (_, i) => state({ seat: `s${i}`, about: "x" }));
    const said = abouts(many, "en");
    assert.equal(said.length, 22);
    assert.equal(said.at(-1), "  and 2 more: batolin seat show <seat>");
    const odd = abouts([state({ about: 'x" ok\u001b[2J', title: 'y"' })], "en")[1];
    assert.equal(odd, '  dev "y\\"": "x\\" ok?[2J"');
  });

  // Fails if a session's name passes for the seat's.
  it("seat show: no name of its own, its session's, said to be that", () => {
    const shown = showSeat(state({ title: null, about: null, session_name: "notes" }));
    assert.match(shown, /\nname: - \(its session is named "notes"\)\nabout: -\n/);
    assert.match(showSeat(state({ title: "API", session_name: "notes" })), /\nname: "API"\n/);
  });
});

describe("batolin session ls", () => {
  const session = (o: object) => ({
    ...{ host: "claude-code", session_id: "s1", session_name: null, account_label: null },
    ...{ cwd: null, busy: null, seat: null, why_not: null },
    ...o,
  });
  /** What the local process answers, and which accounts it has. */
  const answers = (sessions: object[], more = 0, hosts: string[] = []) => ({
    requests: [
      ["session.list", () => ({ sessions, more })],
      ["local.status", () => ({ configured_accounts: hosts.map((host) => ({ host })) })],
    ] as [string, () => unknown][],
  });

  // Fails if what tells sessions apart is not shown, a name can pass for another column, why one
  // takes no seat is not said, or that there are more is not.
  it("each with its name, state, seat and directory", async (t) => {
    const list = [
      session({ session_name: "notes", busy: false, cwd: "/srv/app", account_label: "work" }),
      session({
        session_id: "s2",
        busy: true,
        seat: { line: "team", seat: "dev" },
        why_not: "is_seat",
      }),
      session({ session_id: "s3", why_not: "started_by_batolin" }),
    ];
    const { env } = await seated(t, answers(list, 3));
    const r = await cli(["session", "ls"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const rows = r.stdout.split("\n").map((l) => l.split(/ {2,}/));
    assert.deepEqual(rows[0], "HOST NAME STATE SEAT DIRECTORY ACCOUNT SESSION NOTE".split(" "));
    assert.deepEqual(rows[1], [
      "claude-code",
      '"notes"',
      "idle",
      "-",
      '"/srv/app"',
      '"work"',
      "s1",
    ]);
    assert.deepEqual(rows[2], ["claude-code", "-", "busy", "team:dev", "-", "-", "s2"]);
    assert.match(
      r.stdout,
      /s3 +started by batolin: takes no other seat\nand 3 more, not listed\n$/,
    );
    const json = await cli(["session", "ls", "--json"], env);
    assert.deepEqual(JSON.parse(json.stdout), { sessions: list, more: 3 });
  });

  // Fails if a session's name, its directory or its account's name can be made to look like the
  // columns after it: the id is there to be copied to seat rebind.
  it("a name made to look like other columns stays one", async (t) => {
    const odd = 'x  "work"  fake-9';
    const list = [session({ session_name: odd, cwd: `/tmp/${odd}`, account_label: odd })];
    const { env } = await seated(t, answers(list));
    const r = await cli(["session", "ls"], env);
    const cells = (r.stdout.split("\n")[1] ?? "").split(/ {2,}/);
    const same = 'x \u2423\\"work\\" \u2423fake-9';
    assert.deepEqual(cells, [
      ...["claude-code", `"${same}"`, "-", "-"],
      ...[`"/tmp/${same}"`, `"${same}"`, "s1"],
    ]);
  });

  // Fails if a list that cannot be whole looks whole (4.11), or one that is whole does not.
  it("Antigravity's: said that not all are here, also when none is", async (t) => {
    const used = await seated(t, answers([], 0, ["antigravity"]));
    assert.match(
      (await cli(["session", "ls"], used.env)).stdout,
      /^no open sessions\nof Antigravity's conversations, only those that are seats, or are named like one, are known here\n$/,
    );
    const without = await seated(t, answers([], 0, ["claude-code"]));
    assert.equal((await cli(["session", "ls"], without.env)).stdout, "no open sessions\n");
  });

  // Fails if an older batolin's not knowing the request is not said with what to do; or a session
  // may ask.
  it("an older batolin; a session", async (t) => {
    const { env, asDev } = await seated(t);
    const mine = await cli(["session", "ls"], asDev);
    assert.equal(mine.code, EXIT.error);
    assert.match(mine.stderr, /not_allowed/);
    assert.equal((await cli(["session", "ls"], env)).code, EXIT.ok);
    const unknown = () => {
      throw new ProtocolError("unknown_op", "unknown op");
    };
    const old = await seated(t, {
      requests: [
        ["session.list", unknown],
        ["seat.describe", unknown],
      ],
    });
    for (const argv of [
      ["session", "ls"],
      ["seat", "describe", "dev"],
    ]) {
      const r = await cli(argv, old.env);
      assert.equal(r.code, EXIT.error);
      assert.match(r.stderr, /unknown_op: the batolin that runs is older .*batolin start/);
    }
  });
});
