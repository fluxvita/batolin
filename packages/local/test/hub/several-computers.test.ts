import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
import { AdvisedError, type Client, RequestError } from "../../src/client.ts";
import { prepareHome } from "../../src/home.ts";
import { hubDir } from "../../src/hub/lan/control.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { Sandbox } from "../helpers.ts";
import { type Computer, computer, freePort, PASS } from "./lan-network.ts";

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
  const at = (options: string[], a: unknown) =>
    typeof a === "string" ? options.findIndex((o) => o.startsWith(a)) : (a as number | null);
  const deps = {
    choose: async (_c, title, options) => at(options, next(title)),
    chooseSome: async (_c, title, options) => {
      const a = next(title) as string[] | null;
      return a === null ? null : a.map((x) => options.indexOf(x));
    },
    type: async (_c, prompt) => next(prompt) as string | null,
  } satisfies SeveralDeps;
  return { deps, asked, left };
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
function rig(t: TestContext, script: [RegExp, unknown][], o: { cloud?: Cloud; ask?: Ask } = {}) {
  const sb = new Sandbox(t);
  const said: string[] = [];
  const ran: string[] = [];
  const a = answers(script);
  const now = { cloud: o.cloud ?? NONE };
  const client = {
    request: async (op: string, params: Record<string, unknown> = {}) => {
      if (op === "local.status") return { cloud: now.cloud };
      const r = o.ask?.(op === "cloud.control" ? String(params["operation"]) : op, params) ?? {};
      if (r instanceof Error) throw r;
      return r;
    },
  } as unknown as Client;
  const ctx = {
    signal: new AbortController().signal,
    connect: async () => client,
    emit: () => {},
  } as unknown as CommandContext;
  const go = (run: SeveralDeps["run"] = async () => 0, more: SeveralDeps = {}) =>
    severalComputers(
      ctx,
      { home: sb.home, line: "default", say: (x) => said.push(x) },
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
  return { sb, said, ran, go, now, part, ...a };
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
    assert.match(r.said.join("\n"), /public cloud/);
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
      [/hub to join/, "192.0.2.7"],
    ]);
    assert.equal((await near.go(undefined, { nearby })).failed, false);
    assert.deepEqual(near.ran, ["device join 192.0.2.7:7443"], "nothing after it");
    assert.match(near.said.join("\n"), /stopped here: not joined/);
    assert.match(near.said.join("\n"), /start --several \(only this: batolin device join --lan\)/);
    const typed = rig(t, [
      [/Several/, "Join"],
      [/hub to join/, "Type an address"],
      [/address/, "192.0.2.9"],
    ]);
    const fails = async () => {
      throw new RequestError({ code: "offline", message: "no answer" });
    };
    assert.equal((await typed.go(fails, { nearby })).failed, true);
    assert.deepEqual(typed.ran, ["device join 192.0.2.9"]);
    assert.match(typed.said.join("\n"), /stopped here: no answer/);
    const none = rig(t, [
      [/Several/, "Join"],
      [/address/, ""],
    ]);
    assert.equal((await none.go()).failed, false);
    assert.deepEqual(none.ran, []);
  });
});

describe("a command of the step refused with what to do first", () => {
  // Fails if the steps out of one's own hub (or any refusal's) are left out, or run together on one
  // line, when the refused command was run by batolin start --several.
  it("each step a line", async (t) => {
    const r = rig(t, [
      [/Several/, "Join"],
      [/hub to join|address/, "192.0.2.7:7443"],
    ]);
    const steps = ["batolin device reset-key", "batolin device join --lan 192.0.2.7:7443"];
    const went = await r.go(async () => {
      throw new AdvisedError("not_allowed", "this device is its own hub's", steps);
    });
    assert.deepEqual(went, { failed: true, stopped: true, line: null });
    const at = r.said.indexOf("stopped here: this device is its own hub's");
    assert.ok(at >= 0, r.said.join("\n"));
    assert.deepEqual(r.said.slice(at + 1, at + 3), steps);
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
    const available = [{ line: "team" }, { line: "lab" }, { line: "old" }];
    const ask: Ask = (op) => (op === "line.available" ? available : {});
    const two = member(t, [[/takes part in/, ["team", "lab"]]], ask, ["old"]);
    assert.equal((await two.go(confirms)).failed, false);
    assert.deepEqual(two.ran, ["device lines add team lab"]);
    for (const [answer, more] of [
      ["", ["line use lab"]],
      ["n", []],
    ] as const) {
      const one = member(
        t,
        [
          [/takes part in/, ["lab"]],
          [/current line/, answer],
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

  // Fails if a hub that does not know line.available (an older one), or lists nothing, is a
  // failure or a dead end, instead of the name being typed (or none); or if another error is
  // taken for an older hub.
  it("an older hub, or none listed: the name typed", async (t) => {
    const old = new RequestError({ code: "unknown_op", message: "unknown request" });
    for (const answer of [old, []]) {
      const r = member(
        t,
        [
          [/as the other computer names it/, "Bad Name"],
          [/as the other computer names it/, "team"],
          [/current line/, "n"],
        ],
        (op) => (op === "line.available" ? answer : {}),
      );
      assert.equal((await r.go(confirms)).failed, false);
      assert.deepEqual(r.ran, ["device lines add team"]);
      const none = member(t, [[/as the other/, ""]], (op) =>
        op === "line.available" ? answer : {},
      );
      assert.equal((await none.go(confirms)).failed, false);
      assert.deepEqual(none.ran, []);
    }
    const off = new RequestError({ code: "offline", message: "the hub cannot be reached now" });
    const r = member(t, [], (op) => (op === "line.available" ? off : {}));
    assert.equal((await r.go(confirms)).failed, true);
    assert.deepEqual(r.asked, []);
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
  ) {
    const said: string[] = [];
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
    } as unknown as CommandContext;
    const approve = deviceApproveCommand({ ask: async () => true, passphrase: async () => PASS });
    const extra: Record<string, OptionValues> = {
      "hub start": { listen, admin: "julian", "same-user": true },
      "device join": { account: "lan:julian", name: "desk", timeout: "30" },
    };
    const run: SeveralDeps["run"] = async (x, command, values, positionals) => {
      const cmd = command.name === "device approve" ? approve : command;
      const pass = ["hub start", "device join", "line share", "device lines add"].includes(cmd.name)
        ? { "passphrase-file": c.passFile }
        : {};
      const all = { ...values, ...extra[cmd.name], ...pass };
      const code = await cmd.run(x, { values: all, positionals });
      await c.noteHub();
      return code ?? undefined;
    };
    const done = severalComputers(
      ctx,
      { home: c.home, line: "default", say: (x) => said.push(x) },
      { ...a.deps, ...o, run },
    );
    return { done, said, left: a.left };
  }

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
        [/your computers share/, "A new line"],
        [/new line's name/, ""],
        [/current line/, ""],
      ],
      { pause },
      `[::1]:${port}`,
      drops,
    );
    const waiting = async () => first.said.some((s) => s.startsWith("waiting for the other"));
    for (let i = 0; i < 600 && !(await waiting()); i++) await pause();
    assert.ok(await waiting(), first.said.join("\n"));
    assert.match(first.said.join("\n"), /device join --lan \[::1\].*device lines add team/);
    const second = step(
      desk,
      [
        [/Several computers/, "Join a hub"],
        [/hub's address/, `127.0.0.1:${port}`],
        [/takes part in/, ["team"]],
        [/current line/, "y"],
      ],
      { nearby: async () => [] },
    );
    // The first must still be waiting: were it over, nobody would approve the second.
    const over = first.done.then(() => "over");
    const joined = second.done.then(async (r) => {
      // A look more, for what the other has done.
      for (let i = 0; i < 100 && !first.said.some((s) => s.includes("takes part in team")); i++) {
        await new Promise((x) => setTimeout(x, 100));
      }
      met = true;
      return r;
    });
    assert.notEqual(await Promise.race([joined, over]), "over", first.said.join("\n"));
    assert.equal((await joined).failed, false, second.said.join("\n"));
    assert.equal((await first.done).failed, false, first.said.join("\n"));
    assert.deepEqual([first.left, second.left], [[], []]);
    // The one waiting is told that the other is done, and what to press.
    assert.match(
      first.said.join("\n"),
      /“desk” takes part in team now\npress Enter if no other computer is to join/,
    );
    // What start says next: nothing was stopped, and the line is the shared one.
    for (const r of [await first.done, await second.done]) {
      assert.deepEqual([r.stopped, r.line], [false, "team"]);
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
        [/your computers share/, "team"],
        [/current line/, "n"],
      ],
      {
        pause: async () => true,
      },
    );
    assert.equal((await again.done).failed, false, again.said.join("\n"));
    assert.deepEqual(box.hubPids(), hubs);
    const more = step(desk, [], {});
    assert.equal((await more.done).failed, false, more.said.join("\n"));
    assert.match(more.said.join("\n"), /takes part in all your lines/);
  });
});
