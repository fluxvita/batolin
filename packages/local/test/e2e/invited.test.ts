import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { bindable, freePort } from "../hub/ports.ts";
import { type Device, type Devices, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { host } from "./host.ts";
import {
  CONFIRMED,
  connected,
  hubUp,
  joined,
  localsUp,
  ownCheckCode,
  PASSPHRASE,
  seat,
} from "./steps.ts";

// Another person invited to a line on a LAN hub (5.11 "邀请", decision 0053), every part a process of
// its own (devices.ts): box is joseph's, the hub's computer; laptop is alice's.

const NEW_PASS = [
  { when: /New batolin passphrase for this computer: $/, type: PASS },
  { when: /New batolin passphrase for this computer, again: $/, type: PASS },
];
const MINE = [{ when: PASSPHRASE, type: PASS }];
interface Invites {
  sent: { line: string; user: string; prefix: string }[];
  received: { line: string; inviter: string; prefix: string }[];
}
const invites = (d: Device) => d.json<Invites>(["invite", "ls"]);
const linesOf = async (d: Device) => (await d.json<{ lines: string[] }>(["device", "lines"])).lines;

/** alice's account made on box; the pairing code. */
async function added(box: Device): Promise<string> {
  const { stdout } = await box.ok(["hub", "user", "add", "alice"], { answers: MINE });
  return /\n {2}([0-9A-Z-]{92})\n/.exec(stdout)?.[1] ?? "";
}

async function paired(all: Devices, d: Device, at: string, code: string): Promise<string> {
  const ran = await d.ok(["device", "join", "--lan", at, "--pair", "-", "--name", d.name], {
    answers: [{ when: /not shown\): $/, type: code }, ...NEW_PASS],
  });
  await connected(all, d);
  return ran.stdout + ran.stderr;
}

const shared = async (box: Device) => {
  await box.ok(["line", "init", "team"]);
  await box.ok(["line", "share", "team"], { answers: CONFIRMED });
};
/** No seat of joseph's there yet: nothing is asked about opening any. */
const invited = (box: Device, ...more: string[]) =>
  box.ok(["invite", "create", "team", "--to", "alice", ...more], { answers: MINE });

/** `d` was told of an invitation, on any command of its person's. */
const seesIt = (all: Devices, d: Device) =>
  all.wait(`${d.name} sees the invitation`, async () => {
    const { stdout } = await d.ok(["status"]);
    return /lan:joseph invites you to the line team, until .*invite accept team/.test(stdout)
      ? true
      : null;
  });

/**
 * Fails if a person's own terminal does to `seat`, another's, what is its owner's to do; if it is
 * told that there is no such seat, and not whose it is (#1135); or if a refusal leaves a seat of that
 * name on this computer. `own`: a new seat of theirs, for a session that is there: what is refused
 * for the other's seat is not refused for want of one.
 */
async function notTheirs(
  t: TestContext,
  all: Devices,
  d: Device,
  seat: string,
  own: string,
): Promise<void> {
  const session = `s-${own}`;
  await (await host(t, d)).open(session, "any other work");
  const theirs = /not_local: .* is a seat of lan:[a-z]+, on their computer: only they can /;
  const rebind = (to: string, ...more: string[]) => [
    ...["seat", "rebind", to, session, "--line", "team"],
    ...more,
  ];
  for (const [args, why] of [
    [["seat", "start", seat, "--line", "team"], theirs],
    [["seat", "stop", seat, "--line", "team"], theirs],
    [["seat", "clear", seat, "--line", "team"], theirs],
    [rebind(seat), theirs],
    [rebind(seat, "--create"), theirs],
    [["seat", "rm", `team:${seat}`, "--yes"], theirs],
    [["seat", "unregister", seat, "--line", "team"], theirs],
    [
      ["seat", "describe", `team:${seat}`, "--name", "mine now"],
      /not_local: .* is on another device/,
    ],
  ] as [string[], RegExp][]) {
    const r = await d.cli(args);
    assert.notEqual(r.code, 0, `${args.join(" ")}: ${r.stdout}`);
    assert.match(r.stderr, why, args.join(" "));
  }
  const db = new DatabaseSync(join(d.home, "local.db"), { readOnly: true, timeout: 5000 });
  try {
    const here = db.prepare("SELECT line FROM seats WHERE name = ?").all(seat);
    assert.deepEqual(here, [], `${seat} was registered on ${d.name}`);
  } finally {
    db.close();
  }
  // Declared here all the same (#1103): not said to have been started, and taken out again.
  const config = join(d.home, "config.json");
  const before = JSON.parse(readFileSync(config, "utf8")) as { seats?: object[] };
  const start = { argv: ["claude"], cwd: d.home };
  const declared = { line: "team", name: seat, kind: "claude-code", run: "on_message", start };
  const doc = { ...before, seats: [...(before.seats ?? []), declared] };
  writeFileSync(config, JSON.stringify(doc), { mode: 0o600 });
  await all.wait(`${seat} declared on ${d.name}, and not started`, async () => {
    const r = await d.cli(["seat", "start", seat, "--line", "team"]);
    assert.notEqual(r.code, 0, r.stdout);
    return (
      /not_registered: .* declared here, but the name belongs to a seat of lan:/.test(r.stderr) ||
      null
    );
  });
  await d.ok(["seat", "rm", `team:${seat}`, "--yes"]);
  await d.ok(rebind(own, "--create"));
}

describe("invited to a line on a LAN hub", { skip: NOT_AMONG_FEW }, () => {
  // Fails if whoever is invited before their first computer is there is not told; if accepting does
  // not bring this computer onto the line; if it opens anything by itself; or the owner is not told.
  it("before the first computer joins; accepted there; nothing opened by it", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await shared(box);
    const nobody = await box.cli(["invite", "create", "team", "--to", "bob"], { answers: [] });
    assert.notEqual(nobody.code, 0);
    assert.match(
      nobody.stderr,
      /there is no account lan:bob on this hub: its administrator adds it/,
    );
    const code = await added(box);
    const made = await invited(box);
    assert.match(made.stderr, /lan:alice has no device yet/);
    assert.match(made.stdout, /invited lan:alice to team\. They see it on their computers/);
    assert.deepEqual(
      (await invites(box)).sent.map((i) => [i.line, i.user, i.prefix]),
      [["team", "lan:alice", "alice-"]],
    );

    await paired(all, laptop, `127.0.0.1:${port}`, code);
    await seesIt(all, laptop);
    const accepted = await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    assert.match(accepted.stderr, /WITHOUT ASKING YOU AGAIN/);
    // What is left, and where: in a conversation, not here (#1114).
    assert.match(accepted.stdout, /One step is left, in a conversation.*line team as alice-desk/);
    const typed = await laptop.cli(["join", "team:alice-desk"]);
    assert.equal(typed.code, 2);
    assert.match(typed.stderr, /not in the terminal: .*line team as alice-desk/);
    const yet = /lan:alice takes part, with no seat yet: .* begins with alice-/;
    assert.match(await box.cli(["status", "team"]).then((r) => r.stdout), yet);
    assert.doesNotMatch((await laptop.cli(["status", "team"])).stdout, /no seat yet/);
    assert.match(
      (await laptop.cli(["status", "other"])).stdout,
      /does not take part in the line other\. If you were invited: batolin invite ls/,
    );
    assert.deepEqual(await linesOf(laptop), ["team"]);
    await all.wait("the owner is told", async () => {
      const { stderr } = await box.ok(["invite", "ls"], { answers: [] });
      return stderr.includes("lan:alice accepted your invitation to team") ? true : null;
    });

    const dev = await seat(box, "dev");
    const hers = await all.wait("a seat of hers registered", async () => {
      const r = await laptop.cli(["seat", "register", "team:alice-qa", "--json"]);
      if (r.code !== 0) return null;
      return { env: { BATOLIN_CREDENTIAL: JSON.parse(r.stdout)["credential"] as string } };
    });
    await all.wait("the owner sees it as a seat, and is told no more", async () =>
      yet.test((await box.cli(["status", "team"])).stdout) ? null : true,
    );
    // Names outside her prefix are not hers; and neither reaches the other yet.
    assert.notEqual((await laptop.cli(["seat", "register", "team:qa"])).code, 0);
    // Taken here, refused by the hub: the sender is told, nothing arrives.
    for (const [from, to, as, there] of [
      [box, "alice-qa", dev, laptop],
      [laptop, "dev", hers, box],
    ] as const) {
      const r = await from.cli(["send", to, "-", "--line", "team"], { ...as, input: "hello" });
      const sender = to === "dev" ? "alice-qa" : "dev";
      if (r.code === 0) {
        await all.wait(`${sender} is told that it was refused`, async () => {
          const got = await from.json<{ message: { body: string } }[]>([
            ...["queue", sender, "--line", "team"],
          ]);
          // The owner's seat is told why; hers, only that it was: whether dev is there, she is not.
          const said =
            sender === "dev"
              ? /to seat alice-qa was refused: on line team nothing is opened from this seat to it, a seat of lan:alice\./
              : /was refused.*not_allowed/;
          return got.some((e) => said.test(e.message.body)) ? true : null;
        });
      } else assert.match(r.stderr, /not_allowed|may reach/);
      const arrived = await there.json<{ message: { body: string } }[]>([
        ...["queue", to, "--line", "team"],
      ]);
      assert.ok(!arrived.some((e) => e.message.body === "hello"), `${to} has it`);
    }
    // Who else is there is not hers to see; what is hers, the owner sees.
    const names = async (d: Device) =>
      (await d.json<{ seat: string }[]>(["status", "team"])).map((s) => s.seat).sort();
    assert.deepEqual(await names(laptop), ["alice-qa"]);
    await all.wait("the owner sees her seat", async () =>
      (await names(box)).includes("alice-qa") ? true : null,
    );
    all.done();
  });

  // Fails if a line of her own of that name is touched by accepting: her seats there would be seen by
  // another unasked; if she is told to have it go, and her seats and messages with it (#985); or if,
  // taken along when she says so, she is not told before of a seat that goes, and its messages.
  it("a line of that name on her computer: left as it is, and taken along when she says so", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await shared(box);
    await paired(all, laptop, `127.0.0.1:${port}`, await added(box));
    await invited(box);
    await seesIt(all, laptop);
    /** All there is on her own team. */
    const own = async () => ({
      seats: (await laptop.json<{ seat: string }[]>(["status", "team"])).map((s) => s.seat),
      queued: (
        await laptop.json<{ message: { body: string } }[]>(["queue", "ops", "--line", "team"])
      ).map((e) => e.message.body),
      rules: readFileSync(join(laptop.home, "lines", "team", "rules.json"), "utf8"),
      lines: await linesOf(laptop),
    });

    // Made while the page is read, before the passphrase is typed.
    let before: Awaited<ReturnType<typeof own>> | null = null;
    const late = await laptop.cli(["invite", "accept", "team"], {
      answers: [
        {
          when: PASSPHRASE,
          type: async () => {
            await laptop.ok(["line", "init", "team"]);
            await seat(laptop, "ops");
            const writer = await seat(laptop, "alice-qa");
            await seat(laptop, "alice-dev");
            await laptop.ok(["send", "ops", "-", "--line", "team"], {
              ...writer,
              input: "keep me",
            });
            await laptop.ok(["send", "ops", "-", "--line", "team", "--as-person"], {
              input: "from alice",
            });
            before = await own();
            return PASS;
          },
        },
      ],
    });
    assert.notEqual(late.code, 0);
    assert.match(late.stderr, /not accepted: this computer has a line team of its own since/);
    assert.ok(before !== null);
    const { seats, queued, lines } = before as Awaited<ReturnType<typeof own>>;
    assert.deepEqual(
      [[...seats].sort(), queued, lines],
      [["alice-dev", "alice-qa", "ops"], ["keep me", "from alice"], []],
    );
    assert.deepEqual(await own(), before);
    assert.equal((await invites(laptop)).received.length, 1, "still there to accept");

    // Again: the person takes part, this computer does not.
    const without = await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    assert.match(without.stderr, /"laptop" has a line "team" of its own already, so it does NOT/);
    assert.match(
      without.stdout,
      /you take part in the line team, but this computer does not yet: .*: batolin device lines add team\. lan:joseph then sees them/,
    );
    assert.match(
      without.stdout,
      /\nwhen this computer takes part, these seats do not go along, .* begin with alice-: ops \(2 messages wait\)\. .* DROPPED/,
    );
    assert.doesNotMatch(without.stdout, /no line of that name/);
    assert.deepEqual(await own(), before);
    const { collaborators } = await box.json<{ collaborators: { user: string }[] }>([
      "collaborator",
      "ls",
      "team",
    ]);
    assert.deepEqual(
      collaborators.map((c) => c.user),
      ["lan:alice"],
    );

    // Told before anything is confirmed; Enter alone, and nothing goes.
    const not = await laptop.cli(["device", "lines", "add", "team"], {
      answers: [{ when: PASSPHRASE, type: "" }],
    });
    assert.match(not.stderr, /begin with alice-: ops \(2 messages wait\)\. .* are DROPPED/);
    assert.deepEqual(await own(), before);
    // The same where start asks which lines to take part in.
    const step = await laptop.cli(["start", "--several"], {
      ms: 120_000,
      env: { NO_COLOR: "1", BATOLIN_LANG: "en" },
      answers: [
        { when: /Which lines does this computer take part in\?\n[^◇]*team\n[^◇]*\n$/, type: " " },
        { when: /to confirm it \(Enter alone: not now\)[^\n]*(\n.*)?$/, type: "" },
      ],
    });
    const told = step.all.replace(/\s*\n[│ ]*/g, " ");
    assert.match(
      told,
      /begin with alice-: ops \(2 messages wait\)\. .* are DROPPED.*to confirm it/,
    );
    assert.deepEqual(await own(), before);
    const along = await laptop.ok(["device", "lines", "add", "team"], { answers: MINE });
    assert.match(
      along.stderr,
      /its seats here go on .* too: alice-dev\nthese seats do not go along, .* begin with alice-: ops \(2 messages wait\)\. .* DROPPED/,
    );
    assert.match(along.stdout, /registered on .*: 1 \(alice-dev\)/);
    assert.match(
      along.stdout,
      /no seats of team any more, .* begin with alice-: ops\. .* are dropped; .*: batolin join team:alice-<name>/,
    );
    // As it was said (5.0): let go here too, once its session is told, and what waited dropped.
    // Hers to it as a person goes with the seat, within 10 s.
    await all.wait("ops let go, as it was said", async () =>
      (await laptop.cli(["queue", "ops", "--line", "team"])).stderr.includes("there is no seat")
        ? true
        : null,
    );
    // Hers as a person: said to her, no notice, and never to a session (#993).
    const said = (await laptop.ok(["status"])).stdout;
    assert.match(
      said,
      /In the last 24 hours, 1 message you wrote did not get there:\n {2}written .* ago to team:ops: "from alice": the seat is no more\n/,
    );
    const inSession = await laptop.ok(["status"], await seat(laptop, "alice-new"));
    assert.doesNotMatch(inSession.stdout, /did not get there|from alice/);
    const { stdout: log } = await laptop.ok(["log", "--line", "team"]);
    assert.equal(
      log.match(/ (expired|rejected) .* seat=ops {2}subject=seat\.ops /g)?.length,
      2,
      log,
    );
    await all.wait("whoever sent it is told", async () => {
      const got = await laptop.json<{ message: { body: string } }[]>([
        ...["queue", "alice-qa", "--line", "team"],
      ]);
      return got.some((e) => /dropped before it was delivered: .* to seat ops/.test(e.message.body))
        ? true
        : null;
    });
    assert.deepEqual(await linesOf(laptop), ["team"]);
    await all.wait("joseph sees hers, and none of the others", async () => {
      const there = await box.json<{ seat: string }[]>(["status", "team"]);
      const names = there.map((s) => s.seat);
      assert.ok(!names.includes("ops"), names.join());
      return names.includes("alice-dev") ? true : null;
    });
    all.done();
  });

  // Fails if an invitation is lost, or cannot be accepted, once the hub is on another computer.
  it("made before the hub was handed over, accepted after", { timeout: 240_000 }, async (t) => {
    const LAN = "192.168.77.1";
    const all = devices(t);
    const [box, desk, laptop] = ["box", "desk", "laptop"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
    const ports = [await freePort("127.0.0.1", on), await freePort("127.0.0.1", on)] as const;
    for (const d of [box, desk, laptop]) {
      d.also("./one-lan.ts", { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(ports[0]) });
    }
    await localsUp(all, [box, desk, laptop]);
    await hubUp(all, box, ports[0], LAN);
    await joined(all, box, desk, ports[0], LAN);
    await shared(box);
    await paired(all, laptop, `${LAN}:${ports[0]}`, await added(box));
    await invited(box);
    await seesIt(all, laptop);
    await box.ok(["hub", "handover", "desk"], { answers: CONFIRMED });
    await desk.ok(["hub", "accept", "--listen", `${LAN}:${ports[1]}`, "--same-user"], {
      answers: CONFIRMED.slice(1),
      ms: 60_000,
    });
    await all.wait("laptop at desk's", async () => {
      const { cloud } = await laptop.json<{ cloud: { origin: string; state: string } }>([
        "local",
        "status",
      ]);
      return cloud.origin.endsWith(`:${ports[1]}`) && cloud.state === "connected" ? true : null;
    });
    await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    assert.deepEqual(await linesOf(laptop), ["team"]);
    all.done();
  });

  // Fails if the owner's second computer still asks for the check that was done on the first (#1120).
  it("opened on one computer of the owner's: the other says that it is done", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, desk, laptop] = [all.device("box"), all.device("desk"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, desk, laptop]);
    await hubUp(all, box, port);
    await joined(all, box, desk, port);
    await shared(box);
    await desk.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
    await seat(box, "dev");
    const code = await added(box);
    await box.ok(["invite", "create", "team", "--to", "alice", "--open", "dev"], { answers: MINE });
    await paired(all, laptop, `127.0.0.1:${port}`, code);
    await seesIt(all, laptop);
    await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    // Read without a terminal: the notice is left for the person.
    const waits = async (d: Device) =>
      (await d.json<{ openings: unknown[] }>(["local", "status"])).openings.length;
    for (const d of [box, desk]) {
      await all.wait(`${d.name} knows that it waits`, async () =>
        (await waits(d)) === 1 ? true : null,
      );
    }
    const told = async (d: Device) => (await d.ok(["status"], { answers: [] })).stderr;
    const first = await told(box);
    assert.match(first, /ask them whether it is theirs, then: batolin invite open team --to alice/);
    assert.doesNotMatch(first, /another computer of yours/);
    // Asleep meanwhile: what it kept of the line is from before.
    await desk.ok(["local", "stop"]);
    await box.ok(["invite", "open", "team", "--to", "alice"], { answers: MINE });
    await localsUp(all, [desk]);
    await all.wait("desk has the rules that open it", async () =>
      (await waits(desk)) === 0 &&
      (await desk.ok(["rules", "show", "--line", "team"])).stdout.includes("lan:alice")
        ? true
        : null,
    );
    const later = await told(desk);
    assert.match(
      later,
      /lan:alice takes part in the line team, on the computer "laptop"\. Your seats/,
    );
    assert.doesNotMatch(later, /invite open/);
    all.done();
  });

  // Fails if a message passes before the owner has confirmed whose computer it is, or none after; or
  // if more than the seats that were chosen is opened.
  it("seats opened, once the owner confirmed whose computer it is", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await shared(box);
    const dev = await seat(box, "dev");
    const other = await seat(box, "other");
    const code = await added(box);
    const made = await box.ok(["invite", "create", "team", "--to", "alice"], {
      answers: [
        // The seats of that line listed, none chosen at first: the first one, dev, taken.
        { when: /◻[\s\S]*dev[\s\S]*other[\s\S]*enter go on[\s\S]*$/, type: " " },
        { when: /Can those messages wake sessions, on both sides\?[\s\S]*$/, type: "n" },
        ...MINE,
      ],
    });
    // Under each of the two questions, and on the page (8.2).
    for (const said of [
      /The session of a seat you open may do/,
      /"No" only means later: the messages/,
      /NOTE: what lan:alice writes there, the/,
    ]) {
      assert.match(made.all, said);
    }
    assert.match(
      made.stderr,
      /this is opened only once you have confirmed which computer is theirs/,
    );
    assert.match(made.stdout, /Then ask them whether that computer is theirs, and confirm it/);
    const joined = await paired(all, laptop, `127.0.0.1:${port}`, code);
    const check = ownCheckCode(joined);
    await seesIt(all, laptop);
    const accepted = await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    assert.match(accepted.stderr, /not at once: lan:joseph first asks you which computer is yours/);
    const hers = await all.wait("a seat of hers registered", async () => {
      const r = await laptop.cli(["seat", "register", "team:alice-qa", "--json"]);
      if (r.code !== 0) return null;
      return { env: { BATOLIN_CREDENTIAL: JSON.parse(r.stdout)["credential"] as string } };
    });
    await all.wait("the owner is asked, with the code her computer shows", async () => {
      const { stdout } = await box.ok(["status"]);
      return stdout.includes(`(check code ${check})`) && /invite open team --to alice/.test(stdout)
        ? true
        : null;
    });
    await all.wait("she is told that it waits", async () =>
      /lan:joseph still has to confirm which computer is yours/.test(
        (await laptop.ok(["status"])).stdout,
      )
        ? true
        : null,
    );
    const bodies = async (d: Device, name: string) =>
      (await d.json<{ message: { body: string } }[]>(["queue", name, "--line", "team"])).map(
        (e) => e.message.body,
      );
    await box.cli(["send", "alice-qa", "-", "--line", "team"], { ...dev, input: "too early" });

    const open = await box.ok(["invite", "open", "team", "--to", "alice"], { answers: MINE });
    assert.ok(open.stderr.includes(`its check code: ${check}, joined at`), open.stderr);
    assert.match(
      open.stdout,
      /done: your seats dev and lan:alice's on team can write to each other/,
    );
    await all.wait("hers to dev, and back", async () => {
      await laptop.cli(["send", "dev", "-", "--line", "team"], { ...hers, input: "from alice" });
      await box.cli(["send", "alice-qa", "-", "--line", "team"], { ...dev, input: "from dev" });
      return (await bodies(box, "dev")).includes("from alice") &&
        (await bodies(laptop, "alice-qa")).includes("from dev")
        ? true
        : null;
    });
    assert.ok(!(await bodies(laptop, "alice-qa")).includes("too early"));
    // Whose each is, the same on both sides, and which of them are one's own (4.14, #1100).
    const whose = async (d: Device) => {
      const seats = await d.json<{ seat: string; user: string | null }[]>(["status", "team"]);
      const { user } = await d.json<{ user: string | null }>(["local", "status"]);
      return [user, Object.fromEntries(seats.map((s) => [s.seat, s.user]))];
    };
    const [alices, his] = [{ "alice-qa": "lan:alice" }, { dev: "lan:joseph" }];
    const everyones = { ...alices, ...his, other: "lan:joseph" };
    assert.deepEqual(await whose(box), ["lan:joseph", everyones]);
    assert.deepEqual(await whose(laptop), ["lan:alice", { ...alices, ...his }]);
    await notTheirs(t, all, box, "alice-qa", "spare");
    await notTheirs(t, all, laptop, "dev", "alice-spare");
    // Theirs as before; each one's new seat, not opened to the other, only the owner sees both of.
    const spare = { spare: "lan:joseph", "alice-spare": "lan:alice" };
    await all.wait("the owner sees her new seat, and whose it is", async () => {
      const [, seats] = await whose(box);
      return isDeepStrictEqual(seats, { ...everyones, ...spare }) ? true : null;
    });
    assert.deepEqual(await whose(laptop), [
      "lan:alice",
      { ...alices, ...his, "alice-spare": "lan:alice" },
    ]);
    // What was not chosen stays shut, both ways.
    await laptop.cli(["send", "other", "-", "--line", "team"], { ...hers, input: "to other" });
    await box.cli(["send", "alice-qa", "-", "--line", "team"], { ...other, input: "from other" });
    await laptop.ok(["send", "dev", "-", "--line", "team"], { ...hers, input: "last" });
    await all.wait("what came after them is there", async () =>
      (await bodies(box, "dev")).includes("last") ? true : null,
    );
    assert.ok(!(await bodies(box, "other")).includes("to other"));
    assert.ok(!(await bodies(laptop, "alice-qa")).includes("from other"));
    const again = await box.cli(["invite", "open", "team", "--to", "alice"], { answers: [] });
    assert.match(again.stderr, /nothing is waiting to be opened for lan:alice on team/);
    all.done();
  });

  // Fails if a person is taken off a line, or leaves it, without the one who does it being asked
  // there and shown what goes; if Enter alone does it; if a seat on the person's computer, its
  // instance or what it had is lost; if a message passes afterwards, or one on its way, their
  // computer being off, is there when it is back (#983).
  it("taken off by the owner, their computer on or off; and leaving", {
    timeout: 300_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await shared(box);
    const dev = await seat(box, "dev");
    await paired(all, laptop, `127.0.0.1:${port}`, await added(box));
    const bodies = async (d: Device, name: string) =>
      (await d.json<{ message: { body: string } }[]>(["queue", name, "--line", "team"])).map(
        (e) => e.message.body,
      );
    const qa = async () =>
      (await laptop.json<{ seat: string; instance: string | null }[]>(["status", "team"])).find(
        (s) => s.seat === "alice-qa",
      )?.instance;
    let hers = { env: { BATOLIN_CREDENTIAL: "" } };
    let n = 0;
    /** alice is on team with alice-qa, open to dev; a message each way. */
    const on = async () => {
      await box.ok(["invite", "create", "team", "--to", "alice", "--open", "dev"], {
        answers: MINE,
      });
      await seesIt(all, laptop);
      await laptop.ok(["invite", "accept", "team"], { answers: MINE });
      if (!(await linesOf(laptop)).includes("team")) {
        await laptop.ok(["device", "lines", "add", "team"], { answers: MINE });
      }
      if (n++ === 0) {
        hers = await all.wait("a seat of hers registered", async () => {
          const r = await laptop.cli(["seat", "register", "team:alice-qa", "--json"]);
          if (r.code !== 0) return null;
          return { env: { BATOLIN_CREDENTIAL: JSON.parse(r.stdout)["credential"] as string } };
        });
      }
      const [there, back] = [`to dev ${n}`, `to alice ${n}`];
      await all.wait("a message each way", async () => {
        await laptop.cli(["send", "dev", "-", "--line", "team"], { ...hers, input: there });
        await box.cli(["send", "alice-qa", "-", "--line", "team"], { ...dev, input: back });
        return (await bodies(box, "dev")).includes(there) &&
          (await bodies(laptop, "alice-qa")).includes(back)
          ? true
          : null;
      });
      return back;
    };
    /** She is off it: hers as it was, on a line of her own, and nothing passes. */
    const off = async (had: string, instance: string | null | undefined, self = false) => {
      await all.wait("off the line, on both", async () => {
        const names = (await box.json<{ seat: string }[]>(["status", "team"])).map((s) => s.seat);
        return !(await linesOf(laptop)).includes("team") && !names.includes("alice-qa")
          ? true
          : null;
      });
      assert.equal(await qa(), instance, "the same instance");
      assert.ok((await bodies(laptop, "alice-qa")).includes(had), "what waited for it");
      const late = await box.cli(["send", "alice-qa", "-", "--line", "team"], {
        ...dev,
        input: "too late",
      });
      assert.notEqual(late.code, 0);
      assert.ok(!(await bodies(laptop, "alice-qa")).includes("too late"));
      // Its session goes on, and may write on: refused there, nothing of it with dev.
      const back = await laptop.cli(["send", "dev", "-", "--line", "team"], {
        ...hers,
        input: "too late, back",
      });
      assert.notEqual(back.code, 0);
      assert.match(
        back.stderr,
        /there is no seat dev on line team: this computer takes part in the line of lan:joseph no more/,
      );
      assert.ok(!(await bodies(box, "dev")).includes("too late, back"));
      const seen = await laptop.json<{ seat: string }[]>(["status", "team"]);
      assert.ok(!seen.some((s) => s.seat === "dev"), "dev, no more to be seen");
      const { collaborators } = await box.json<{ collaborators: unknown[] }>([
        ...["collaborator", "ls", "team"],
      ]);
      assert.deepEqual(collaborators, []);
      // Where she left from it was said already; a session is never told.
      const said = async (o = {}) => (await laptop.ok(["status"], o)).stdout;
      const gone =
        /you take part in the line team of lan:joseph no more, since \d{4}-.*line keep team/;
      if (self) assert.doesNotMatch(await said(), gone);
      else await all.wait("status says it", async () => (gone.test(await said()) ? true : null));
      assert.doesNotMatch(await said(hers), gone);
    };
    /** `d`'s person is told `what`, before any command's own output. */
    const told = (d: Device, what: RegExp) =>
      all.wait(`${d.name} is told`, async () =>
        what.test((await d.ok(["line", "ls"], { answers: [] })).stderr) ? true : null,
      );

    const first = await on();
    const kept = await qa();
    const NOT_NOW = { answers: [{ when: PASSPHRASE, type: "" }] };
    const not = await box.cli(["collaborator", "rm", "team", "alice"], NOT_NOW);
    assert.match(not.stderr, /take lan:alice off the line "team"; lan:alice is told, not asked\n/);
    assert.match(not.stderr, /these seats of theirs go from it: alice-qa\n/);
    assert.match(not.stderr, /not delivered yet are dropped; .* cannot be taken back\n/);
    assert.deepEqual(await linesOf(laptop), ["team"], "Enter alone: nothing");
    const taken = await box.ok(["collaborator", "rm", "team", "alice"], { answers: MINE });
    assert.match(taken.stdout, /lan:alice is off the line team\n$/);
    // Not to a command that nobody watches, however often it runs: kept for one in a terminal.
    for (const c of [["status"], ["line", "ls", "--json"], ["status"]]) {
      assert.doesNotMatch((await laptop.ok(c)).stderr, /took you off/);
    }
    await told(laptop, /lan:joseph took you off the line “team”/);
    await off(first, kept);
    assert.match((await laptop.ok(["line", "keep", "team"])).stdout, /team stays/);
    assert.doesNotMatch((await laptop.ok(["status"])).stdout, /no more, since/);

    // Her computer off, a message on its way to it.
    const second = await on();
    const before = await qa();
    await laptop.ok(["local", "stop"]);
    await box.ok(["send", "alice-qa", "-", "--line", "team"], { ...dev, input: "on its way" });
    await box.ok(["collaborator", "rm", "team", "lan:alice"], { answers: MINE });
    await localsUp(all, [laptop]);
    await off(second, before);
    assert.ok(!(await bodies(laptop, "alice-qa")).includes("on its way"));

    const third = await on();
    const last = await qa();
    // Asked once, with no passphrase (0063).
    const leave = (type: string) =>
      laptop.ok(["line", "leave", "team"], { answers: [{ when: /Leave team\?[^◇]*$/, type }] });
    const mine = await leave("");
    assert.match(mine.all, /All your computers leave it[\s\S]*only if lan:joseph invites/);
    assert.deepEqual(await linesOf(laptop), ["team"], "Enter alone: nothing");
    const left = await leave("y");
    assert.match(left.all, /You have left team\. lan:joseph is told\n$/);
    await told(box, /lan:alice left your line “team”/);
    await off(third, last, true);
    all.done();
  });

  // Fails if a change of the rules made by hand lets another person's seats in without their owner
  // being shown whose computer it is, with the code it shows; or if that is done without the
  // passphrase.
  it("let in later, by the rules: whose computer it is asked first", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await shared(box);
    const joined = await paired(all, laptop, `127.0.0.1:${port}`, await added(box));
    const check = ownCheckCode(joined);
    await invited(box);
    await seesIt(all, laptop);
    await laptop.ok(["invite", "accept", "team"], { answers: MINE });
    const dev = await seat(box, "dev");
    const hers = await all.wait("a seat of hers registered", async () => {
      const r = await laptop.cli(["seat", "register", "team:alice-qa", "--json"]);
      if (r.code !== 0) return null;
      return { env: { BATOLIN_CREDENTIAL: JSON.parse(r.stdout)["credential"] as string } };
    });

    await box.ok(["rules", "pull", "team"]);
    const draft = join(box.home, "lines", "team", "rules.json");
    const HERS = { user: "lan:alice", match: [{ prefix: "alice-" }] };
    const rules = JSON.parse(readFileSync(draft, "utf8")) as Record<string, unknown>;
    const open = [
      { from: HERS, to: { match: ["dev"] }, deliver: "passive" },
      { from: { match: ["dev"] }, to: HERS, deliver: "passive" },
    ];
    writeFileSync(draft, JSON.stringify({ ...rules, version: 3, open }));
    const inForce = async () => (await box.ok(["rules", "show", "team"])).stdout;
    // Enter alone: the page as it is, and nothing changed.
    const left = await box.cli(["rules", "push", "team"], {
      answers: [{ when: PASSPHRASE, type: "" }],
    });
    const page = (text: string) => {
      assert.match(text, /nobody has checked yet that these computers are theirs\. ASK lan:alice/);
      assert.match(text, /\n {2}│ "laptop"\n/);
      assert.ok(text.includes(`its check code: ${check}, joined at`), text);
    };
    page(left.stderr);
    assert.doesNotMatch(await inForce(), /lan:alice/);
    const pushed = await box.ok(["rules", "push", "team"], { answers: MINE });
    page(pushed.stderr);
    await all.wait("hers to dev, and back", async () => {
      await laptop.cli(["send", "dev", "-", "--line", "team"], { ...hers, input: "from alice" });
      await box.cli(["send", "alice-qa", "-", "--line", "team"], { ...dev, input: "from dev" });
      const queue = async (d: Device, name: string) =>
        (await d.ok(["queue", name, "--line", "team", "--json"])).stdout;
      return (await queue(box, "dev")).includes("from alice") &&
        (await queue(laptop, "alice-qa")).includes("from dev")
        ? true
        : null;
    });
    // Compared once: not asked about again.
    await box.ok(["rules", "pull", "team"]);
    const now = JSON.parse(readFileSync(draft, "utf8")) as Record<string, unknown>;
    writeFileSync(draft, JSON.stringify({ ...now, limits: { seat_hour: 50 } }));
    const next = await box.ok(["rules", "push", "team"], { answers: MINE });
    assert.doesNotMatch(next.stderr, /nobody has checked/);
    all.done();
  });

  it("turned down; taken back; and what is not there yet is said", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await shared(box);
    await paired(all, laptop, `127.0.0.1:${port}`, await added(box));
    for (const [option, said] of [
      [["--open", "a b"], /--open is a seat of yours, or the beginning of some and \*/],
      [["--wake"], /--wake goes with --open/],
      [["--bind", "lan:alice"], /on a LAN hub, --to <name> says who it is for/],
    ] as const) {
      const r = await box.cli(["invite", "create", "team", "--to", "alice", ...option]);
      assert.equal(r.code, 2, r.stderr);
      assert.match(r.stderr, said);
    }
    assert.deepEqual((await invites(box)).sent, []);
    await invited(box);
    await seesIt(all, laptop);
    const declined = await laptop.ok(["invite", "decline", "team"]);
    assert.match(declined.stdout, /you do not take part in team\. lan:joseph is told/);
    await all.wait("status says it no more", async () =>
      (await laptop.ok(["status"])).stdout.includes("invites you") ? null : true,
    );
    const none = await laptop.cli(["invite", "accept", "team"], { answers: [] });
    assert.match(none.stderr, /there is no invitation to team for you: batolin invite ls/);
    await all.wait("the owner is told", async () =>
      (await box.ok(["invite", "ls"], { answers: [] })).stderr.includes(
        "lan:alice declined your invitation to team",
      )
        ? true
        : null,
    );
    const again = await invited(box, "--prefix", "al-");
    assert.match(again.stderr, /names that begin with "al-"/);
    const back = await box.ok(["invite", "revoke", "team", "--to", "alice"], { answers: MINE });
    assert.match(back.stdout, /the invitation of lan:alice to team is taken back/);
    assert.deepEqual((await invites(laptop)).received, []);
    all.done();
  });

  // Fails if it takes the owner or the person invited more than a command each; if anything is
  // accepted by Enter alone, or turned down by it; or an account is left without its invitation.
  it("the account and the invitation at once, asked about as they join", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop, tablet] = ["box", "laptop", "tablet"].map((n) => all.device(n)) as [
      Device,
      Device,
      Device,
    ];
    const port = await freePort("127.0.0.1");
    const at = `127.0.0.1:${port}`;
    await localsUp(all, [box, laptop, tablet]);
    await hubUp(all, box, port);
    await shared(box);
    for (const [args, said] of [
      [["--open", "dev"], /are about an invitation: they go with --line/],
      [["--line", "nowhere"], /this computer does not take part in nowhere: nothing was done/],
    ] as const) {
      const r = await box.cli(["hub", "user", "add", "alice", ...args], { answers: [] });
      assert.notEqual(r.code, 0);
      assert.match(r.stderr, said);
    }
    const add = (name: string, ...more: string[]) =>
      box.cli(["hub", "user", "add", name, "--line", "team", ...more], { answers: MINE });
    const codeOf = (out: string) => /\n {2}([0-9A-Z-]{92})\n/.exec(out)?.[1] ?? "";
    const made = await add("alice");
    assert.equal(made.code, 0, made.stderr);
    assert.match(made.stderr, /FIRST, the account:[\s\S]*AND, at the same time, the invitation:/);
    assert.match(
      made.stdout,
      /What to send to alice, by any chat[\s\S]*The invitation lasts until /,
    );
    // Names that are taken: nothing at all is done.
    const taken = await add("bob", "--prefix", "alice-");
    assert.notEqual(taken.code, 0);
    assert.match(taken.stderr, /are taken on team.*Nothing was done, and no account was added/);
    const users = await box.json<{ name: string }[]>(["hub", "user", "ls"]);
    assert.deepEqual(
      users.map((u) => u.name),
      ["alice", "joseph"],
    );

    const join = (d: Device, code: string, accept: string) =>
      d.cli(["device", "join", "--lan", at, "--pair", "-", "--name", d.name], {
        answers: [
          { when: /not shown\): $/, type: code },
          ...NEW_PASS,
          {
            when: /Accept this invitation\? Your passphrase of just now confirms it\.[^◇]*$/,
            type: accept,
          },
        ],
      });
    const joined = await join(laptop, codeOf(made.stdout), "y");
    assert.equal(joined.code, 0, joined.stderr);
    assert.match(
      joined.stderr,
      /You are invited to a line\. It is not accepted unless you say so\./,
    );
    assert.match(joined.stderr, /accept the invitation of lan:joseph to the line "team"/);
    assert.match(joined.stderr, /you take part in the line team, with this computer\.\n/);
    // Last: what is left, for one who came by an agent and for one who did not.
    assert.match(joined.stdout, /If an agent gave you this command.*line team as alice-desk\n$/);
    assert.ok(
      !`${joined.stdout}${joined.stderr}`.includes(PASS),
      "the passphrase is shown nowhere",
    );
    assert.deepEqual(await linesOf(laptop), ["team"]);

    // Enter alone: neither accepted nor turned down.
    const second = await add("bob");
    const left = await join(tablet, codeOf(second.stdout), "");
    assert.equal(left.code, 0, left.stderr);
    assert.match(
      left.stderr,
      /not accepted; the invitation is still there until .*invite accept team, or/,
    );
    assert.deepEqual(await linesOf(tablet), []);
    assert.deepEqual(
      (await invites(tablet)).received.map((i) => i.line),
      ["team"],
    );
    // Nothing of it is left behind to confirm by mistake.
    await all.wait("no proposal waits there", async () =>
      /waits? for this device's confirm/.test((await tablet.ok(["status"])).stdout) ? null : true,
    );
    assert.ok(
      !(await box.ok(["invite", "ls"], { answers: [] })).stderr.includes("lan:bob declined"),
    );
    all.done();
  });

  // Fails if joining is said to have failed, or anything is accepted, for want of somebody to ask.
  it("joined with nobody there to ask, or with a line of that name: joined all the same", {
    timeout: 240_000,
  }, async (t) => {
    const all = devices(t);
    const [box, laptop] = [all.device("box"), all.device("laptop")];
    const port = await freePort("127.0.0.1");
    await localsUp(all, [box, laptop]);
    await hubUp(all, box, port);
    await shared(box);
    // Taken back by its owner while the page is read: accepting fails, joining did not.
    const first = await box.ok(["hub", "user", "add", "dora", "--line", "team"], { answers: MINE });
    const desk = all.device("desk");
    await localsUp(all, [desk]);
    const late = await desk.cli(
      ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-", "--name", "desk"],
      {
        answers: [
          { when: /not shown\): $/, type: /\n {2}([0-9A-Z-]{92})\n/.exec(first.stdout)?.[1] ?? "" },
          ...NEW_PASS,
          {
            when: /Accept this invitation\?[^◇]*$/,
            type: async () => {
              await box.ok(["invite", "revoke", "team", "--to", "dora"], { answers: MINE });
              return "y";
            },
          },
        ],
      },
    );
    assert.equal(late.code, 0, late.stderr);
    assert.match(late.stderr, /not accepted: that invitation to team is not there any more/);
    assert.match(
      late.stderr,
      /this computer has joined all the same; to try again: batolin invite/,
    );
    const made = await box.ok(["hub", "user", "add", "alice", "--line", "team"], { answers: MINE });
    const code = /\n {2}([0-9A-Z-]{92})\n/.exec(made.stdout)?.[1] ?? "";
    const file = join(laptop.home, "..", "pass");
    writeFileSync(file, `${PASS}\n`, { mode: 0o600 });
    const joined = await laptop.cli(
      [
        ...["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-", "--name", "laptop"],
        ...["--passphrase-file", file],
      ],
      { input: `${code}\n` },
    );
    assert.equal(joined.code, 0, joined.stderr);
    assert.match(
      joined.stderr,
      /Not accepted here, as nobody is there to ask: batolin invite accept/,
    );
    assert.equal((await invites(laptop)).received.length, 1);
    assert.deepEqual(await linesOf(laptop), []);
    // A code again, alone: the invitation from before is said to be there still.
    const again = await box.cli(["hub", "user", "add", "carol", "--line", "team"], {
      answers: MINE,
    });
    assert.equal(again.code, 0, again.stderr);
    const alone = await box.ok(["hub", "user", "add", "carol"], { answers: MINE });
    assert.match(alone.stdout, /Their invitation to team is still there, until /);
    all.done();
  });
});
