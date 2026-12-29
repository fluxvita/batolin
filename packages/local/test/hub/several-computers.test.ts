import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext, OptionValues } from "../../src/cli/command.ts";
import { deviceApproveCommand } from "../../src/cli/commands/device-approve.ts";
import {
  answeredLater,
  partOf,
  type SeveralDeps,
  severalComputers,
} from "../../src/cli/commands/several.ts";
import { type Choice, Steps } from "../../src/cli/look.ts";
import type { Language } from "../../src/cli/words/catalogue.ts";
import { AdvisedError, type Client, RequestError } from "../../src/client.ts";
import { certificateFingerprint } from "../../src/cloud/cloud-file.ts";
import { prepareHome } from "../../src/home.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import { makeCertificate } from "../../src/hub/lan/certificate.ts";
import { enableHub, hubDir, spawnHub } from "../../src/hub/lan/control.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { newSecretCode } from "../../src/hub/lan/secret-code.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { processAlive } from "../../src/local/lock.ts";
import { Sandbox } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { type Computer, computer, freePort, PASS, until } from "./lan-network.ts";

// batolin start's several-computers step (4.13, decision 0041). With scripted answers: what is
// asked, run and said on each way through. And once whole: two computers of a LAN network on this
// machine (loopback only: `::1` stands in for the LAN address), the commands as they are.

/** A person's answers in order, by what is asked; anything not foreseen fails the test. */
function answers(script: [RegExp, unknown][]) {
  const left = [...script];
  const asked: string[] = [];
  const next = (what: string): unknown => {
    asked.push(what);
    const [match, answer] = left.shift() ?? [/^$/, null];
    assert.match(what, match);
    return answer;
  };
  /** An option chosen by its text, a number, or null (given up). */
  const at = (choices: Choice[], a: unknown) =>
    typeof a === "string" ? choices.findIndex((c) => c.label.startsWith(a)) : (a as number | null);
  const deps = {
    choose: async (q, choices) => at(choices, next(q.title)),
    chooseSome: async (q, choices) => {
      const a = next(q.title) as string[] | null;
      return a === null ? null : a.map((x) => choices.findIndex((c) => c.label === x));
    },
    // As a person is held to: one that is not taken is typed anew.
    type: async (q, initial, wrong) => {
      for (;;) {
        const typed = next(q.title) as string | null;
        if (typed === null) return null;
        if (wrong(typed || initial) === null) return typed || initial;
      }
    },
  } satisfies SeveralDeps;
  return { deps, asked, left };
}

/** What the step draws on, and what it said there. */
function drawn(language: Language = "en") {
  let text = "";
  const output = new PassThrough();
  output.on("data", (d: Buffer) => {
    text += d.toString();
  });
  const term = { input: Readable.from([]), output, signal: new AbortController().signal };
  return { steps: new Steps(term, { NO_COLOR: "1" }, language), text: () => text };
}

type Ask = (op: string, params: Record<string, unknown>) => unknown;

/** What local.status says this computer is registered to. */
type Cloud = {
  state: string;
  mode?: string;
  origin?: string;
  device_id?: string;
  lines?: string[];
};
const NONE: Cloud = { state: "none" };
const MEMBER: Cloud = {
  state: "connected",
  mode: "lan",
  origin: "https://192.0.2.7:7443",
  device_id: "me",
  lines: [],
};

/** The step on a data directory of its own, its commands recorded, not run. */
function rig(
  t: TestContext,
  script: [RegExp, unknown][],
  o: { cloud?: Cloud; ask?: Ask; language?: Language; invites?: object[] } = {},
) {
  const sb = new Sandbox(t);
  const language = o.language ?? "en";
  const paper = drawn(language);
  const emitted: string[] = [];
  const ran: string[] = [];
  const a = answers(script);
  const now = { cloud: o.cloud ?? NONE };
  const client = {
    request: async (op: string, params: Record<string, unknown> = {}) => {
      if (op === "local.status") return { cloud: now.cloud, invites: o.invites };
      const r = o.ask?.(op === "cloud.control" ? String(params["operation"]) : op, params) ?? {};
      if (r instanceof Error) throw r;
      return r;
    },
  } as unknown as Client;
  const stop = new AbortController();
  const ctx = {
    signal: stop.signal,
    connect: async () => client,
    language: async () => language,
    emit: (_r: unknown, text: () => string) => void emitted.push(text()),
  } as unknown as CommandContext;
  const go = (run: SeveralDeps["run"] = async () => 0, more: SeveralDeps = {}) =>
    severalComputers(
      ctx,
      { home: sb.home, line: "default", steps: paper.steps, language },
      {
        ...a.deps,
        nearby: async () => [],
        ...more,
        run: async (c, command, values, positionals) => {
          ran.push([command.name, ...positionals].join(" "));
          return run?.(c, command, values, positionals);
        },
      },
    );
  const part = () => partOf(client, sb.home, ctx.signal);
  return { sb, stop, said: paper.text, emitted, ran, go, now, part, ...a };
}

/** What was said, its lines and what is drawn beside them made one. */
const flat = (text: string) => text.replace(/[│\s]+/g, " ");

/** A hub that only listens: a certificate of its own, and what is asked of it. */
async function listening(t: TestContext) {
  const own = makeCertificate("another hub");
  const cert = new X509Certificate(own.der).toString();
  const requests: string[] = [];
  let connections = 0;
  const server = createServer({ key: own.keyPem, cert, minVersion: "TLSv1.3" }, (q, a) => {
    requests.push(`${q.method} ${q.url}`);
    a.writeHead(500).end();
  });
  server.on("connection", () => {
    connections += 1;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return { port, requests, connections: () => connections };
}

describe("start's several-computers step", () => {
  // Fails if "not now" is not kept (it would be asked at every start), runs anything, or if
  // giving the question up (Ctrl-C) is taken for it.
  it("not now: kept, nothing run; given up: asked again", async (t) => {
    const r = rig(t, [[/Several computers/, "Not now"]]);
    writeFileSync(join(r.sb.home, "start.json"), '{"version":1,"dsh_seat_profile":["/d"]}');
    assert.equal(await r.part(), null);
    assert.equal(answeredLater(r.sb.home), false);
    assert.equal((await r.go()).failed, false);
    assert.equal(answeredLater(r.sb.home), true);
    const kept = JSON.parse(readFileSync(join(r.sb.home, "start.json"), "utf8"));
    assert.deepEqual(kept, { version: 1, several: "later", dsh_seat_profile: ["/d"] });
    assert.deepEqual(r.ran, []);
    const up = rig(t, [[/Several computers/, null]]);
    assert.equal((await up.go()).failed, false);
    assert.equal(answeredLater(up.sb.home), false);
  });

  // Fails if a device on a public cloud is taken through a LAN hub's steps.
  it("a public cloud's device: said, nothing done", async (t) => {
    const cloud = { state: "connected", mode: "cloud", origin: "https://cloud.example.test" };
    const r = rig(t, [], { cloud });
    assert.equal(await r.part(), "cloud");
    assert.equal((await r.go()).failed, false);
    assert.deepEqual([r.asked, r.ran], [[], []]);
    assert.match(r.said(), /public cloud/);
  });

  // Fails if a computer with hub files that is registered to another hub (it gave its own up and
  // joined that) is taken for its old hub's computer, which would start that hub again; or if one
  // registered to its own is not taken for it.
  it("hub files here: its hub's computer only while registered to it", async (t) => {
    const r = rig(t, [], { cloud: MEMBER });
    const dir = prepareHome(hubDir(r.sb.home), undefined, { socket: false }).path;
    const { file } = initHub(dir, {
      networkId: Buffer.alloc(16, 9).toString("base64url"),
      port: 7443,
      listen: { address: null, explicit: true, interface: null, network: null, gateway: null },
    });
    assert.equal(await r.part(), "member");
    r.now.cloud = { ...MEMBER, origin: `https://127.0.0.1:${file.port}` };
    assert.equal(await r.part(), "hub");
    r.now.cloud = { ...MEMBER, origin: "https://127.0.0.1:7999" };
    assert.equal(await r.part(), "member", "another port: not this hub");
    r.now.cloud = NONE;
    assert.equal(await r.part(), null, "given up, registered nowhere");
  });

  // Fails if the hubs nearby are not offered with typing an address, an address typed is not the
  // one joined, or, the join given up or failed, anything later is run, what is left to do is not
  // said, or a failure and giving up are not told apart.
  it("joining: a hub nearby or an address typed; stopped there when it does not join", async (t) => {
    const nearby = async () => [{ address: "192.0.2.7:7443", label: "192.0.2.7:7443  cert" }];
    const near = rig(t, [
      [/Several/, "Join"],
      [/Which hub/, "192.0.2.7"],
    ]);
    const stopped = await near.go(undefined, { nearby });
    assert.equal(stopped.failed, false);
    assert.deepEqual(near.ran, ["device join 192.0.2.7:7443"], "nothing after it");
    assert.deepEqual(stopped.stopped, [
      "Stopped here: not joined",
      "Not done: this computer joined to the hub; a line to take part in",
      "Go on: batolin start --several (only this: batolin device join --lan)",
    ]);
    const typed = rig(t, [
      [/Several/, "Join"],
      [/Which hub/, "Type an address"],
      [/address/, "192.0.2.9"],
    ]);
    const fails = async () => {
      throw new RequestError({ code: "offline", message: "no answer" });
    };
    const failed = await typed.go(fails, { nearby });
    assert.equal(failed.failed, true);
    assert.deepEqual(typed.ran, ["device join 192.0.2.9"]);
    assert.equal(failed.stopped?.[0], "Stopped here: no answer");
    const none = rig(t, [
      [/Several/, "Join"],
      [/address/, ""],
    ]);
    assert.equal((await none.go()).failed, false);
    assert.deepEqual(none.ran, []);
  });

  // Fails if with somebody's pairing code the hub is not joined by it, or the code is not left to
  // device join to ask; if what the owner can read, which that says, is said here too; if lines are
  // asked about, or made the default one, after it; or if with no line yet it is not said what is
  // waited for.
  it("a pairing code: joined by it, nothing asked after", async (t) => {
    const script: [RegExp, unknown][] = [
      [/Several/, "Somebody gave me"],
      [/Which hub/, "192.0.2.7"],
    ];
    const nearby = async () => [{ address: "192.0.2.7:7443", label: "192.0.2.7:7443  cert" }];
    for (const [lines, says] of [
      [[], /Nothing to take part in yet\. When you are invited: batolin invite accept <line>/],
      [["theirs"], null],
    ] as [string[], RegExp | null][]) {
      const r = rig(t, script, { ask: () => [] });
      const given: OptionValues[] = [];
      const joins: SeveralDeps["run"] = async (_c, _command, values) => {
        given.push(values);
        r.now.cloud = { ...MEMBER, lines };
        return 0;
      };
      const done = await r.go(joins, { nearby });
      assert.deepEqual([done.failed, done.stopped, done.line], [false, null, null]);
      assert.deepEqual(r.ran, ["device join 192.0.2.7:7443"]);
      assert.deepEqual(given, [{ lan: true, pair: "-" }], "the code is asked by the command");
      assert.doesNotMatch(r.said(), /Whoever runs this hub/);
      if (says === null) assert.doesNotMatch(r.said(), /Nothing to take part in/);
      else assert.match(flat(r.said()), says);
      assert.deepEqual(r.left, []);
    }
  });

  // Fails if the code goes to a hub it is not for, chosen by mistake: what comes to that one is
  // looked at. Or if the code is written down, or shown, by the step.
  it("a pairing code, and another hub: refused before the code is sent; kept nowhere", async (t) => {
    const hub = await listening(t);
    const { code, secret } = newSecretCode(certificateFingerprint(makeCertificate("theirs").der));
    const r = rig(t, [
      [/Several/, "Somebody gave me"],
      [/address/, `127.0.0.1:${hub.port}`],
    ]);
    const written = new PassThrough();
    let shown = "";
    written.on("data", (d: Buffer) => {
      shown += d.toString();
    });
    const real: SeveralDeps["run"] = (c, command, values, positionals) =>
      command.run(
        Object.assign(c, {
          env: { BATOLIN_HOME: r.sb.home, PATH: "/usr/bin:/bin" },
          ...{ stdin: Readable.from([]), stdout: written, stderr: written, json: false },
          inHostSession: async () => false,
          readStdin: async () => `${code}\n`,
        }),
        { values, positionals },
      ) as Promise<number>;
    const { failed, stopped } = await r.go(real);
    assert.equal(failed, true);
    assert.match(stopped?.[0] ?? "", /not the one this pairing code was made on: nothing was sent/);
    assert.ok(hub.connections() > 0, "it was reached");
    assert.deepEqual(hub.requests, [], "and asked nothing");
    const files = readdirSync(r.sb.home, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), "latin1"));
    for (const text of [shown, r.said(), ...r.emitted, ...(stopped ?? []), ...files]) {
      assert.ok(!text.includes(secret) && !text.includes(code), "the code is nowhere");
    }
  });

  // Fails if one who gives up at the address, or whose code is refused, is said to have joined, or
  // is not told how to go on: with the address chosen, but for one that is not the code's hub.
  it("a pairing code: given up, or refused", async (t) => {
    const up = rig(t, [
      [/Several/, "Somebody gave me"],
      [/address/, null],
    ]);
    const stopped = await up.go();
    assert.deepEqual([stopped.failed, up.ran], [false, []]);
    assert.deepEqual(stopped.stopped, [
      "Stopped here",
      "Not done: this computer joined with the pairing code",
      "Go on: batolin start --several (only this: batolin device join --lan --pair -)",
    ]);
    const no = rig(t, [
      [/Several/, "Somebody gave me"],
      [/address/, "192.0.2.9"],
    ]);
    const refused = await no.go(async () => {
      throw new RequestError({ code: "bad_credential", message: "not the hub it is for" });
    });
    assert.equal(refused.failed, true);
    assert.equal(refused.stopped?.[0], "Stopped here: not the hub it is for");
    // That address again would be refused again.
    const goOn = (to: string) =>
      `Go on: batolin start --several (only this: batolin device join --lan ${to}--pair -)`;
    assert.equal(refused.stopped?.at(-1), goOn(""));
    const away = rig(t, [
      [/Several/, "Somebody gave me"],
      [/address/, "192.0.2.9"],
    ]);
    const off = await away.go(async () => {
      throw new RequestError({ code: "unavailable", message: "no answer" });
    });
    assert.equal(off.stopped?.at(-1), goOn("192.0.2.9 "), "one chosen is kept");
  });
});

describe("what the step asks and says, in both languages (0054)", () => {
  /** The questions of a run, as they are put, among what it says. */
  function pages(r: ReturnType<typeof rig>) {
    const out: string[] = [];
    let from = 0;
    const said = () => {
      const text = r.said().slice(from);
      from = r.said().length;
      if (text.trim() !== "") out.push(text.trim());
    };
    const put = (q: { title: string; before?: readonly string[]; after?: readonly string[] }) => {
      said();
      out.push(["?", q.title, ...(q.before ?? [])].join("\n"));
    };
    const rest = (q: { after?: readonly string[] }) => out.push(...(q.after ?? []));
    const deps: SeveralDeps = {
      choose: async (q, choices) => {
        put(q);
        out.push(...choices.map((c) => `  - ${c.label}${c.hint ? ` | ${c.hint}` : ""}`));
        rest(q);
        return r.deps.choose(q, choices);
      },
      chooseSome: async (q, choices, none) => {
        put(q);
        out.push(...choices.map((c) => `  [ ] ${c.label}`), `  (${none})`);
        rest(q);
        return r.deps.chooseSome(q, choices);
      },
      type: async (q, initial, wrong) => {
        put(q);
        out.push(`  > ${initial}`);
        rest(q);
        const why = wrong("Not A Name");
        if (why !== null) out.push(`  ! ${why}`);
        return r.deps.type(q, initial, wrong);
      },
    };
    return { out, said, deps };
  }

  /** A hub's own process in `home`, listening on loopback; `lan`: what is its LAN address here. */
  async function realHub(t: TestContext, home: string, port: number, lan: string | null) {
    const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
    initHub(dir, {
      networkId: Buffer.alloc(16, 9).toString("base64url"),
      port,
      listen: { address: lan, explicit: true, interface: null, network: null, gateway: null },
    });
    const stores = openLanStores(dir);
    initNetwork(stores.control, {
      admin: "alice",
      device: { id: "d".repeat(43), name: "box", confirmKey: confirmJwk() },
    });
    stores.relay.close();
    stores.control.close();
    enableHub(dir);
    const r = await spawnHub(home);
    assert.ok(r.ok, JSON.stringify(r));
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      process.kill(r.pid, "SIGTERM");
      assert.ok(await until(() => !processAlive(r.pid), 5_000), "the hub stopped");
    };
    stops.push(stop);
    t.after(stop);
  }
  const stops: (() => Promise<void>)[] = [];

  // Fails if any of it changes in either language: read both, side by side
  // (test/fixtures/start-several.*.txt; BATOLIN_TEST_WRITE=1 writes them anew). Or if a command it
  // runs is in another language than it is.
  it("each way through, as kept", async (t) => {
    const both = ["team", "lab"].map((line) => ({ line, view: "owner" }));
    const team: Ask = (op) => (op === "line.available" ? both : {});
    const older: Ask = (op) =>
      op === "line.available" ? new RequestError({ code: "unknown_op", message: "" }) : {};
    const nearby = async () => [{ address: "192.0.2.7:7443", label: "192.0.2.7:7443" }];
    const kept: string[][] = [];
    for (const language of ["en", "zh"] as const) {
      const all: string[] = [];
      const go = async (
        title: string,
        script: unknown[],
        o: { cloud?: Cloud; ask?: Ask },
        does: (r: ReturnType<typeof rig>, c: CommandContext, command: string) => unknown = () => {},
        more: SeveralDeps = {},
      ) => {
        const r = rig(
          t,
          script.map((a) => [/./, a]),
          { ...o, language },
        );
        const p = pages(r);
        const run: SeveralDeps["run"] = async (c, command) => {
          assert.equal(await c.language("stdout"), language);
          const code = await does(r, c, command.name);
          return typeof code === "number" ? code : 0;
        };
        const { stopped } = await r.go(run, { ...p.deps, ...more });
        p.said();
        assert.deepEqual(r.left, [], title);
        const end = stopped === null ? [] : ["=", ...stopped];
        all.push(`# ${title}`, ...p.out, ...end, "");
        for (const stop of stops.splice(0)) await stop();
      };
      const joins = (r: ReturnType<typeof rig>, c: CommandContext) => {
        cloudFile(r.sb.home);
        r.now.cloud = { ...MEMBER, lines: [] };
        c.emit({ state: "confirmed" }, () => "");
      };
      await go("joined, a line chosen", [2, "192.0.2.7", ["team"], 0], { ask: team }, joins);
      await go("two lines", [["team", "lab"]], { ask: team, cloud: MEMBER }, joins);
      await go("a hub nearby, not joined", [2, 0], { ask: team }, undefined, { nearby });
      await go("no address", [2, ""], { ask: team });
      await go("a pairing code: joined, no line yet", [3, "192.0.2.7"], { ask: () => [] }, joins);
      await go("a pairing code: a hub nearby, not joined", [3, 0], {}, undefined, { nearby });
      await go("a pairing code: given up at the address", [3, null], {});
      const left = (_: unknown, c: CommandContext) => c.emit({ state: "left" }, () => "");
      const member = { ask: team, cloud: { ...MEMBER, lines: [] } };
      await go("the lines not confirmed", [["team"]], member, left);
      await go("a command that fails", [["team"]], member, () => 1);
      await go("not now", [0], {});
      await go("no hub here after all", [1], {});
      await go("given up at the lines", [2, "192.0.2.7", null], { ask: team }, joins);
      await go("an older hub: no line typed", [""], { ask: older, cloud: MEMBER });
      await go("no line there yet", [], { ask: () => [], cloud: MEMBER });
      await go("in all of them", [], { ask: team, cloud: { ...MEMBER, lines: ["team", "lab"] } });
      const inOne = { ask: team, cloud: { ...MEMBER, lines: ["team"] } };
      await go("in one already, no other wanted", [[]], inOne);
      await go("in one already, another added", [["lab"], 1], inOne, (r, c) => {
        r.now.cloud = { ...MEMBER, lines: ["team", "lab"] };
        c.emit({ state: "confirmed" }, () => "");
      });
      const oneThere = { ask: older, cloud: { ...MEMBER, lines: ["team"] } };
      await go("in one already, an older hub", [""], oneThere);
      const cloud = { state: "connected", mode: "cloud", origin: "https://cloud.example.test" };
      await go("a public cloud's", [], { cloud });
      // The hub's side: a real one, on loopback; the join and the computer it lets in are made up.
      const port = await freePort("127.0.0.1", "::1");
      await go(
        "a line not shared",
        [1, 0],
        { ask: (op) => (op === "line.list" ? [{ line: "team" }] : {}) },
        async (r, c, command) => {
          if (command !== "hub start") return c.emit({ state: "left" }, () => "");
          await realHub(t, r.sb.home, port, "::1");
          r.now.cloud = { ...MEMBER, origin: `https://127.0.0.1:${port}` };
        },
      );
      for (const [title, lan, enter] of [
        ["a hub, a line shared, a computer let in", "::1", [false, true]],
        // Before the next look: who takes part by then is said all the same.
        ["the same, Enter pressed at once", "::1", [true]],
        ["a hub for this computer only", null, []],
      ] as [string, string | null, boolean[]][]) {
        let waits = [{ user_code: "QH3F2-MDTMK" }];
        const ask: Ask = (op) =>
          op === "line.list"
            ? [{ line: "default" }, { line: "team" }]
            : op === "join.list"
              ? waits
              : {};
        await go(
          title,
          lan === null ? [1, 1, "lab", 1] : [1, 0, 0],
          { ask },
          async (r, c, command) => {
            c.emit({ state: "confirmed" }, () => "");
            const dir = hubDir(r.sb.home);
            if (command === "hub start") {
              await realHub(t, r.sb.home, port, lan);
              r.now.cloud = { ...MEMBER, origin: `https://127.0.0.1:${port}` };
            }
            if (command !== "device approve") return;
            waits = [];
            const db = new DatabaseSync(join(dir, "control.db"), {
              enableForeignKeyConstraints: false,
            });
            const at = "2026-01-01T00:00:00.000Z";
            db.prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)").run(
              ...["d", "lan:alice", "laptop", at],
            );
            db.prepare("INSERT INTO device_lines (device, line) VALUES ('d', 'team')").run();
            db.close();
          },
          { pause: async () => enter.shift() ?? true },
        );
      }
      const text = `${all.join("\n").replaceAll(`:${port}`, ":<port>")}\n`;
      const file = new URL(`../fixtures/start-several.${language}.txt`, import.meta.url);
      if (process.env["BATOLIN_TEST_WRITE"] === "1") writeFileSync(file, text);
      assert.equal(text, readFileSync(file, "utf8"), language);
      kept.push(text.split("\n"));
    }
    assert.equal(kept[0]?.length, kept[1]?.length, "line for line");
  });
});

describe("what the step draws", () => {
  // Fails if anything is drawn beside what a command says or asks (a check code there is to be
  // compared and copied whole), if what a command said is not set apart by an empty line, or if the
  // default line's change is said twice (0049).
  it("a command's own lines apart, nothing beside them", async (t) => {
    // `line` and `view` are all that is read: what a later hub says beside them is no matter.
    const available = [{ line: "team", view: "owner", prefix: null, later: {} }];
    const r = rig(
      t,
      [
        [/take part in/, ["team"]],
        [/team your default line/, "Yes"],
      ],
      { ask: (op) => (op === "line.available" ? available : {}), cloud: MEMBER },
    );
    const code = "check code: QH3F2-MDTMK";
    r.now.cloud = { ...MEMBER, lines: [] };
    await r.go(async (c) => {
      c.emit({ state: "confirmed" }, () => code);
      return 0;
    });
    assert.deepEqual(r.emitted, [code], "the default line's change is the step's to say");
    const text = r.said();
    assert.match(
      text,
      /\n\n\n◇ {2}This computer takes part in team\n/,
      "an empty line on each side",
    );
    assert.match(text, /◇ {2}team is the default line {2}sessions on another line stay there/);
  });

  // Fails if what is left to do is not said right once a part is done, or what was done already is
  // said to have been done now.
  it("stopped after a part: what is done, what is not", async (t) => {
    const ask: Ask = (op) => (op === "line.available" ? [{ line: "team", view: "owner" }] : {});
    const r = rig(t, [[/take part in/, null]], { ask, cloud: { ...MEMBER, lines: [] } });
    const { stopped, failed } = await r.go();
    assert.equal(failed, false);
    assert.deepEqual(stopped, [
      "Stopped here",
      "Not done: a line to take part in",
      "Go on: batolin start --several (only this: batolin device lines add <line>)",
    ]);
  });
});

/** This computer registered, as its cloud.json says. */
const cloudFile = (home: string) =>
  writeFileSync(
    join(home, "cloud.json"),
    JSON.stringify({
      version: 1,
      origin: "https://cloud.example.test",
      device_id: Buffer.alloc(32, 7).toString("base64url"),
      device_name: "desk",
    }),
    { mode: 0o600 },
  );

describe("stopped in what a command waits for, its part done", () => {
  // Fails if a computer that has joined, the command stopped while it waited to be connected (by a
  // person, or by its time running out), is said not to have, and to have to join again.
  for (const how of ["interrupted", "timeout"] as const) {
    it(`joined, not connected yet: ${how}`, async (t) => {
      const r = rig(t, [
        [/Several/, "Join"],
        [/address/, "192.0.2.7"],
      ]);
      const { stopped, failed } = await r.go(async () => {
        cloudFile(r.sb.home);
        if (how === "timeout")
          throw new RequestError({ code: "timeout", message: "not connected" });
        r.stop.abort(new Error("SIGINT"));
        return 0;
      });
      assert.equal(failed, how === "timeout");
      assert.deepEqual(stopped, [
        how === "timeout" ? "Stopped here: not connected" : "Stopped here",
        "Done, and kept: this computer has joined the hub",
        "Not done: a line to take part in",
        "Go on: batolin start --several (only this: batolin device lines add <line>)",
      ]);
    });
  }
});

describe("stopped after a part was gone through", () => {
  // Fails if what is done is told twice, or taken off what is left twice, when the person stops at
  // the next question.
  it("joined, then no line chosen: said once", async (t) => {
    const ask: Ask = (op) => (op === "line.available" ? [{ line: "team" }] : {});
    const r = rig(
      t,
      [
        [/Several/, "Join"],
        [/address/, "192.0.2.7"],
        [/take part in/, null],
      ],
      { ask },
    );
    const { stopped } = await r.go(async () => {
      cloudFile(r.sb.home);
      r.now.cloud = { ...MEMBER, lines: [] };
      return 0;
    });
    assert.deepEqual(stopped, [
      "Stopped here",
      "Done, and kept: this computer has joined the hub",
      "Not done: a line to take part in",
      "Go on: batolin start --several (only this: batolin device lines add <line>)",
    ]);
  });
});

describe("a command of the step refused with what to do first", () => {
  // Fails if the steps out of one's own hub (or any refusal's) are left out, or run together on one
  // line, when the refused command was run by batolin start --several.
  it("each step a line", async (t) => {
    const r = rig(t, [
      [/Several/, "Join"],
      [/Which hub|address/, "192.0.2.7:7443"],
    ]);
    const steps = ["batolin device reset-key", "batolin device join --lan 192.0.2.7:7443"];
    const went = await r.go(async () => {
      throw new AdvisedError("not_allowed", "this device is its own hub's", steps);
    });
    assert.deepEqual([went.failed, went.line], [true, null]);
    const first = ["Stopped here: this device is its own hub's", ...steps];
    assert.deepEqual(went.stopped?.slice(0, 3), first);
  });
});

describe("the lines a member takes part in", () => {
  /** A member of a LAN hub, taking part in the lines `here`. */
  const member = (t: TestContext, script: [RegExp, unknown][], ask: Ask, here: string[] = []) =>
    rig(t, script, { ask, cloud: { ...MEMBER, lines: here } });
  const confirms: SeveralDeps["run"] = async (c) => {
    c.emit({ state: "confirmed" }, () => "");
    return 0;
  };

  // Fails if the lines taken part in already are offered, several chosen are not one command (one
  // proposal, one confirmation), the current line is asked about for several, or with one chosen
  // it is not, or is changed against a no.
  it("chosen among the account's, none at first; one: made the current line", async (t) => {
    const available = ["team", "lab", "old"].map((line) => ({ line, view: "owner" }));
    const ask: Ask = (op) => (op === "line.available" ? available : {});
    const two = member(t, [[/take part in/, ["team", "lab"]]], ask, ["old"]);
    assert.equal((await two.go(confirms)).failed, false);
    assert.deepEqual(two.ran, ["device lines add team lab"]);
    for (const [answer, more] of [
      ["Yes", ["line use lab"]],
      ["No, keep default", []],
    ] as const) {
      const one = member(
        t,
        [
          [/take part in/, ["lab"]],
          [/lab your default line/, answer],
        ],
        ask,
      );
      await one.go(confirms);
      assert.deepEqual(one.ran, ["device lines add lab", ...more]);
    }
    const all = member(t, [], ask, ["team", "lab", "old"]);
    assert.equal((await all.go(confirms)).failed, false);
    assert.deepEqual([all.asked, all.ran], [[], []]);
  });

  // Fails if a hub that does not know line.available (an older one) is a failure or a dead end,
  // instead of the name being typed (or none); if a line that hub cannot say whose it is may be made
  // the default one; or if another error is taken for an older hub.
  it("an older hub: the name typed", async (t) => {
    const old = new RequestError({ code: "unknown_op", message: "unknown request" });
    const ask: Ask = (op) => (op === "line.available" ? old : {});
    const r = member(
      t,
      [
        [/Which line does this computer/, "Bad Name"],
        [/Which line does this computer/, "team"],
      ],
      ask,
    );
    assert.equal((await r.go(confirms)).failed, false);
    assert.deepEqual(r.ran, ["device lines add team"]);
    const none = member(t, [[/Which line does this/, ""]], ask);
    assert.equal((await none.go(confirms)).failed, false);
    assert.deepEqual(none.ran, []);
    const off = new RequestError({ code: "offline", message: "the hub cannot be reached now" });
    const gone = await member(t, [], (op) => (op === "line.available" ? off : {})).go(confirms);
    assert.equal(gone.failed, true);
  });

  // Fails if one who joined by a pairing code, or anybody whose hub lists no line, is asked to type
  // one there is not, is asked for the code again, or is not told what to do once invited.
  it("none listed: nothing to type; how one is accepted, and added", async (t) => {
    const r = member(t, [], (op) => (op === "line.available" ? [] : {}));
    const { failed, stopped } = await r.go(confirms);
    assert.deepEqual([failed, stopped, r.asked, r.ran], [false, null, [], []]);
    assert.match(flat(r.said()), /When you are invited: batolin invite accept <line>/);
    assert.match(flat(r.said()), /batolin device lines add <line> any time/);
  });

  // Fails if an invitation not answered (stopped at it, joining) is not what is told of when gone on
  // with, or if a line is asked about all the same.
  it("an invitation not answered: whose, and how to accept it; no line asked", async (t) => {
    const invites = [{ line: "theirs", inviter: "lan:alice", prefix: "b-", expires: Date.now() }];
    const ask: Ask = (op) => (op === "line.available" ? [{ line: "team", view: "owner" }] : {});
    const r = rig(t, [], { ask, cloud: { ...MEMBER, lines: [] }, invites });
    const { failed, stopped } = await r.go(confirms);
    assert.deepEqual([failed, stopped, r.asked, r.ran], [false, null, [], []]);
    assert.match(
      flat(r.said()),
      /lan:alice invites you to the line theirs, .*batolin invite accept/,
    );
  });

  // Fails if another person's line, or one the hub does not say whose it is, may be made the default
  // one: a command that names no line would go to them. Or if one of one's own that came to be only
  // by taking part in it is taken for another's.
  it("the default line: asked only for one's own, as it is after", async (t) => {
    for (const [view, asks] of [
      ["collaborator", false],
      [undefined, false],
      ["owner", true],
    ] as const) {
      const before = [{ line: "team" }];
      let added = false;
      const r = member(
        t,
        [
          [/take part in/, ["team"]],
          ...(asks ? [[/team your default line/, "Yes"] as [RegExp, unknown]] : []),
        ],
        (op) => {
          if (op !== "line.available") return {};
          return added && view !== undefined ? [{ line: "team", view }] : before;
        },
      );
      const adds: SeveralDeps["run"] = async (c) => {
        added = true;
        c.emit({ state: "confirmed" }, () => "");
        return 0;
      };
      assert.equal((await r.go(adds)).failed, false);
      const more = asks ? ["line use team"] : [];
      assert.deepEqual([r.ran, r.left], [["device lines add team", ...more], []], `${view}`);
    }
  });
});

describe("two computers, start to end", () => {
  /** The step on `c` as a person in a terminal: answers scripted, the passphrase from its file. */
  function step(
    c: Computer,
    script: [RegExp, unknown][],
    o: SeveralDeps,
    listen?: string,
    drops: Record<string, unknown>[] = [],
    /** The command that fails once it has done its part, as one whose time runs out does. */
    fails: string | null = null,
  ) {
    const paper = drawn();
    const a = answers(script);
    const ctx = {
      env: { BATOLIN_HOME: c.home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough().resume(),
      stderr: new PassThrough().resume(),
      signal: new AbortController().signal,
      json: false,
      inHostSession: async () => false,
      // Its first looks for joins meet a connection that has gone, once for each of `drops`.
      connect: async () => {
        const client = await c.operator();
        const request = client.request.bind(client);
        client.request = async (op: string, p?: Record<string, unknown>, more?: object) => {
          const gone = p?.["operation"] === "join.list" ? drops.shift() : undefined;
          if (gone !== undefined) {
            throw new RequestError({ code: "offline", message: "the connection went", ...gone });
          }
          return request(op, p, more);
        };
        return client;
      },
      emit: () => {},
      readStdin: async () => "",
      language: async () => "en",
    } as unknown as CommandContext;
    const approve = deviceApproveCommand({
      ask: async () => true,
      whose: async () => "mine",
      passphrase: async () => PASS,
    });
    const extra: Record<string, OptionValues> = {
      "hub start": { listen, admin: "joseph", "same-user": true },
      "device join": { account: "lan:joseph", name: "desk", timeout: "30" },
    };
    const run: SeveralDeps["run"] = async (x, command, values, positionals) => {
      const cmd = command.name === "device approve" ? approve : command;
      const pass = ["hub start", "device join", "line share", "device lines add"].includes(cmd.name)
        ? { "passphrase-file": c.passFile }
        : {};
      const all = { ...values, ...extra[cmd.name], ...pass };
      const code = await cmd.run(x, { values: all, positionals });
      await c.noteHub();
      if (cmd.name === fails) throw new RequestError({ code: "timeout", message: "not in time" });
      return code ?? undefined;
    };
    const done = severalComputers(
      ctx,
      { home: c.home, line: "default", steps: paper.steps, language: "en" },
      { ...a.deps, ...o, run },
    );
    return { done, said: paper.text, left: a.left };
  }

  // Fails if a hub that runs, or a line shared, is said not to be done because the command that did
  // it failed afterwards.
  it("the hub started, the line shared, and stopped after: said to be done", async (t) => {
    const port = await freePort("127.0.0.1", "::1").catch(() => null);
    if (port === null) return t.skip("no ::1 here");
    const box = await computer(t, "box");
    const hub = await step(
      box,
      [[/Several computers/, "Start a hub"]],
      {},
      `[::1]:${port}`,
      [],
      "hub start",
    ).done;
    assert.deepEqual(hub.stopped, [
      "Stopped here: not in time",
      "Done, and kept: the hub runs on this computer",
      "Not done: a line to share; the other computer approved",
      "Go on: batolin start --several (only this: batolin line share <line>)",
    ]);
    const shares: [RegExp, unknown][] = [
      [/computers share/, "A new line"],
      [/new line's name/, ""],
    ];
    const line = await step(box, shares, {}, undefined, [], "line share").done;
    assert.deepEqual(line.stopped, [
      "Stopped here: not in time",
      "Done, and kept: team is shared",
      "Not done: the other computer approved",
      "Go on: batolin start --several (only this: batolin device approve)",
    ]);
  });

  // Fails if the two halves do not meet: the hub started, a new line shared and current; the
  // other computer joining it, approved by the one waiting, shown the line and taking part in it;
  // or if run again on either, what is done is done again or asked again.
  it("a hub started here, joined from there, the line on both; again: nothing twice", {
    timeout: 120_000,
  }, async (t) => {
    const port = await freePort("127.0.0.1", "::1").catch(() => null);
    if (port === null) return t.skip("no ::1 here");
    const box = await computer(t, "box");
    const desk = await computer(t, "desk");
    // Not sent, and lost on its way: neither ends the wait for the other computer.
    const drops = [{ sent: false }, { sent: true }, { sent: false }];
    let met = false;
    // Failed before they met: the one waiting ends too, or this process never would.
    t.after(() => {
      met = true;
    });
    const pause = async () => {
      await new Promise((r) => setTimeout(r, 100));
      return met;
    };
    const first = step(
      box,
      [
        [/Several computers/, "Start a hub"],
        [/computers share/, "A new line"],
        [/new line's name/, ""],
        [/team your default line/, "Yes"],
      ],
      { pause },
      `[::1]:${port}`,
      drops,
    );
    const waiting = async () => first.said().includes("Waiting for the other computer to join");
    for (let i = 0; i < 600 && !(await waiting()); i++) await pause();
    assert.ok(await waiting(), first.said());
    assert.match(first.said(), /device join --lan \[::1\].*device lines add team/);
    const second = step(
      desk,
      [
        [/Several computers/, "Join a hub"],
        [/hub's address/, `127.0.0.1:${port}`],
        [/take part in/, ["team"]],
        [/team your default line/, "Yes"],
      ],
      { nearby: async () => [] },
    );
    // The first must still be waiting: were it over, nobody would approve the second.
    const over = first.done.then(() => "over");
    const joined = second.done.then(async (r) => {
      // A look more, for what the other has done.
      for (let i = 0; i < 100 && !first.said().includes("takes part in team"); i++) {
        await new Promise((x) => setTimeout(x, 100));
      }
      met = true;
      return r;
    });
    assert.notEqual(await Promise.race([joined, over]), "over", first.said());
    assert.equal((await joined).failed, false, second.said());
    assert.equal((await first.done).failed, false, first.said());
    assert.deepEqual([first.left, second.left], [[], []]);
    // The one waiting is told that the other is done, and what to press.
    assert.match(
      first.said(),
      /“desk” takes part in team now\n│ {2}Press Enter if no other computer is to join/,
    );
    // What start says next: nothing was stopped, and the line is the shared one.
    for (const r of [await first.done, await second.done]) {
      assert.deepEqual([r.stopped, r.line], [null, "team"]);
    }
    assert.equal(drops.length, 0, "the connection went while it waited");
    for (const c of [box, desk]) {
      const s = (await c.request("local.status")) as {
        current_line: string;
        cloud: { lines: string[] };
      };
      assert.deepEqual([s.current_line, s.cloud.lines], ["team", ["team"]], c.name);
    }
    // Again: the hub left running, the line shared chosen as it is; the member has them all.
    const hubs = box.hubPids();
    const again = step(
      box,
      [
        [/computers share/, "team"],
        [/default line/, "No"],
      ],
      {
        pause: async () => true,
      },
    );
    assert.equal((await again.done).failed, false, again.said());
    assert.deepEqual(box.hubPids(), hubs);
    const more = step(desk, [], {});
    assert.equal((await more.done).failed, false, more.said());
    assert.match(more.said(), /takes part in all your lines/);
  });
});
