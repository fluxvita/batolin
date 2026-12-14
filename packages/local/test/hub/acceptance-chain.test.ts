import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubDir } from "../../src/hub/lan/control.ts";
import type { MdnsTransport } from "../../src/hub/lan/mdns/service.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import { connect, testDeclaration } from "../helpers.ts";
import { bindable, type Computer, computer, newHubPlace, until } from "./lan-network.ts";
import { LOOPBACK_TOO } from "./lan-rig.ts";

// #188's acceptance: one account, three computers of a LAN network on one machine, used as a
// person uses them, through the command line and the local protocol. Everything listens on
// loopback addresses only, so nothing is advertised or multicast on the network (5.11: a hub on
// loopback alone advertises nothing).
//
// Two chains:
// - (A) real processes all the way: hub start's own hub process; laptop and desk joined and
//   approved on box; a line shared and the others added to it; seats sending to each other
//   across devices; desk switched off while a message is sent to it, which it gets once back;
//   a session named <line>:<seat> claimed on laptop, its name registered with the hub first
//   (#82), sending and receiving.
// - (B) a hand-over: the old hub run in this process (started from what hub start made), so that
//   hub.transfer takes the new hub's loopback address (an address check given in-process, as
//   handover-e2e does); hub handover and hub accept run as a person runs them, the new hub as
//   hub accept starts it (its real process, on ::1 or 127.0.0.2); messages after the move; desk,
//   off through it, following the hand-over and getting its message once.
// Its helpers are there to reuse: joinTo (device join --lan approved on another computer),
// rulesHere (a line's rules pulled), arrives (a body queued for a seat), freePort, and network
// (the start both chains share). The computers are lan-network.ts's; its header says how to use
// them.
//
// The devices' cloud links never look for their hub on the network either (a stand-in for mDNS,
// lan-network.ts). A hand-over to a real LAN address, a hub process checking it as it runs, is
// left to acceptance on real machines.

/** `b` joins the hub at `port` as `name` of lan:julian, approved on `a` (device approve). */
async function joinTo(a: Computer, b: Computer, port: number, name: string): Promise<void> {
  const approvals: Promise<Record<string, unknown>>[] = [];
  const joined = await b.cli(
    [
      "device",
      "join",
      "--lan",
      `127.0.0.1:${port}`,
      "--account",
      "lan:julian",
      "--name",
      name,
      "--passphrase-file",
      b.passFile,
      "--timeout",
      "30",
      "--json",
    ],
    {
      onLine: (line) => {
        const f = JSON.parse(line) as Record<string, unknown>;
        if (f["state"] === "pending") approvals.push(a.approve(f["user_code"] as string));
      },
    },
  );
  assert.equal(joined.code, EXIT.ok, joined.stderr + joined.stdout);
  assert.deepEqual(
    (await Promise.all(approvals)).map((r) => r["state"]),
    ["confirmed"],
  );
  assert.ok(await b.connected(), `${name}: ${b.cloudState()}`);
}

/**
 * Waits until `c` has team's rules (line.list's rules state no longer pending): until then,
 * everything on the line is refused there (5.0), reading a seat's queue too.
 */
async function rulesHere(c: Computer): Promise<void> {
  const ok = await until(async () => {
    const listed = (await c.request("line.list")) as { line: string; rules: { state: string } }[];
    return listed.some((l) => l.line === "team" && l.rules.state !== "pending");
  }, 60_000);
  assert.ok(ok, `${c.name} has team's rules`);
}

/** Waits until `seat`'s queue on `c` holds `body`; its queue then. */
async function arrives(c: Computer, seat: string, body: string): Promise<string[]> {
  let queued: string[] = [];
  const ok = await until(async () => {
    queued = await c.queuedFor("team", seat);
    return queued.includes(body);
  }, 30_000);
  assert.ok(ok, `${c.name}'s ${seat} has "${body}" (it has ${JSON.stringify(queued)})`);
  return queued;
}

/** A port free on 127.0.0.1 now, kept by hub.json (a hub started again listens there again). */
async function freePort(): Promise<number> {
  for (let port = 20000 + Math.floor(Math.random() * 20000); ; port++) {
    if (await bindable("127.0.0.1", port)) return port;
  }
}

/**
 * The network both chains start from: box's hub (hub start; with `inProcess`, stopped and run
 * again in this process, its mDNS on a transport that records what it would send); laptop and
 * desk joined and approved on box; team shared from box and added on the others, each confirmed
 * on the spot; a seat on each (dev, ops, qa); messages both ways between box and laptop.
 */
async function network(t: TestContext, o: { inProcess: boolean }) {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const desk = await computer(t, "desk");
  mkdirSync(join(box.home, "lines", "team"), { recursive: true, mode: 0o700 });
  writeFileSync(join(box.home, "lines", "team", "rules.json"), '{"version": 1}\n', {
    mode: 0o600,
  });
  const port = await freePort();
  const started = await box.cli([
    "hub",
    "start",
    "--listen",
    `127.0.0.1:${port}`,
    "--admin",
    "julian",
    "--passphrase-file",
    box.passFile,
    "--same-user",
  ]);
  assert.equal(started.code, EXIT.ok, started.stderr);
  const multicast: Buffer[] = [];
  if (o.inProcess) {
    assert.equal((await box.cli(["hub", "stop"])).code, EXIT.ok);
    const mdns: MdnsTransport = async () => ({
      multicast: (packet) => multicast.push(packet),
      unicast: () => {},
      close: async () => {},
    });
    const hub = await startLanHub(hubDir(box.home), {
      log: () => {},
      addressCheck: LOOPBACK_TOO,
      mdns,
    });
    t.after(() => hub.close());
  }
  assert.ok(await box.connected(30_000), `box: ${box.cloudState()}`);
  await joinTo(box, laptop, port, "laptop");
  await joinTo(box, desk, port, "desk");

  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];
  const shared = await box.cli(["line", "share", "team", ...pass(box)]);
  assert.equal(shared.code, EXIT.ok, shared.stderr);
  for (const c of [laptop, desk]) {
    const added = await c.cli(["device", "lines", "add", "team", ...pass(c)]);
    assert.equal(added.code, EXIT.ok, `${c.name}: ${added.stderr}`);
  }

  const dev = await box.seat("team", "dev");
  const ops = await laptop.seat("team", "ops");
  await desk.seat("team", "qa");
  assert.equal((await dev.send("ops", "before, to ops"))["relayed"], true);
  await arrives(laptop, "ops", "before, to ops");
  await ops.send("dev", "before, to dev");
  await arrives(box, "dev", "before, to dev");
  return { box, laptop, desk, dev, ops, multicast };
}

describe("#188's acceptance: one account, three computers (5.11)", () => {
  // Fails if any step a person takes breaks, on hub start's own hub process: device join --lan
  // approved with device approve; line share and device lines add, each confirmed on the spot;
  // seats' messages both ways between devices; or a message sent to a computer switched off not
  // delivered there once it is back, or delivered twice.
  it("(A) real processes: start, join, share, send; the one away gets it once; a session by name", {
    timeout: 180_000,
  }, async (t) => {
    const { box, laptop, desk, dev } = await network(t, { inProcess: false });
    assert.equal(box.hubPids().length, 1, "hub start's own process");
    desk.stopLocal();
    assert.equal((await dev.send("qa", "while desk is off"))["relayed"], true);
    await desk.startLocal();
    assert.ok(await desk.connected(60_000), `desk: ${desk.cloudState()}`);
    await rulesHere(desk);
    const queued = await arrives(desk, "qa", "while desk is off");
    assert.equal(queued.filter((b) => b === "while desk is off").length, 1, "once");
    // A session opened by hand on laptop, named team:rev (4.2), claimed by its adapter: rev,
    // not registered anywhere yet, is registered with the hub first (5.0, #82); then the
    // session gets what dev sends it, and what it sends reaches dev.
    const adapter = await connect(laptop.home, {
      client: { kind: "adapter", version: "0.0.0-test" },
      adapter: testDeclaration("testhost", {
        default_capabilities: { push: ["now"], take: [], confirms: false },
      }),
    });
    t.after(() => adapter.close());
    await adapter.stream("adapter.attach", {}, () => {});
    const session = { session_id: "s-rev", pid: 4242 };
    await adapter.request("adapter.sessions", {
      listed: [{}],
      sessions: [{ ...session, name: "team:rev", status: "idle", state: null, host_env: {} }],
    });
    const claimed = (await adapter.request("adapter.claim", {
      line: "team",
      seat: "rev",
      ...session,
      host_env: {},
      capabilities: { push: ["now"], confirms: false },
    })) as { instance: string };
    assert.match(claimed.instance, /^\d+\./, "claimed, the hub's holder in its instance");
    assert.equal((await sendWhenKnown(dev, "rev", "to the session"))["relayed"], true);
    await arrives(laptop, "rev", "to the session");
    // The session's own connection (its marker; no process walk here): the seat rev.
    const rev = await connect(laptop.home, {
      client: { kind: "hook", version: "0.0.0-test" },
      line: "team",
      pid: null,
      sessionHint: { host: "testhost", session_id: "s-rev" },
    });
    t.after(() => rev.close());
    await rev.request("msg.publish", { subject: "seat.dev", body: "from the session" });
    await arrives(box, "dev", "from the session");
    // Never looked for the hub (their cloud.json names 127.0.0.1, the hub's own machine).
    assert.deepEqual([box.seeks(), laptop.seeks(), desk.seeks()], [0, 0, 0]);
  });

  // Fails if the hand-over a person makes breaks: hub handover confirmed on box on the spot, hub
  // accept on laptop starting the new hub; box following it; messages both ways after; or desk,
  // switched off through it, not following it to the new hub and getting its message there
  // once; or anything multicast (everything is on loopback).
  it("(B) handed over: send again; the one away follows and gets it once", {
    timeout: 180_000,
  }, async (t) => {
    const { box, laptop, desk, dev, ops, multicast } = await network(t, { inProcess: true });
    desk.stopLocal();
    assert.equal((await dev.send("qa", "while desk is off"))["relayed"], true);

    const handed = await box.cli(["hub", "handover", "laptop", "--passphrase-file", box.passFile]);
    assert.equal(handed.code, EXIT.ok, handed.stderr);
    const place = await newHubPlace();
    const listen = place.address.includes(":") ? `[${place.address}]` : place.address;
    const accepted = await laptop.cli([
      "hub",
      "accept",
      "--listen",
      `${listen}:${place.port}`,
      "--same-user",
      "--passphrase-file",
      laptop.passFile,
    ]);
    assert.equal(accepted.code, EXIT.ok, accepted.stderr);
    assert.equal(laptop.hubPids().length, 1, "the new hub's pid noted on laptop");
    const moved = () => laptop.cloudFile()?.fingerprint;
    assert.ok(
      await until(
        () => box.cloudFile()?.fingerprint === moved() && box.cloudState() === "connected",
        60_000,
      ),
      `box follows the hand-over: ${box.cloudState()}`,
    );
    assert.ok(await laptop.connected(60_000), `laptop: ${laptop.cloudState()}`);
    await rulesHere(box);
    await rulesHere(laptop);

    assert.equal((await dev.send("ops", "after, to ops"))["relayed"], true);
    await arrives(laptop, "ops", "after, to ops");
    await ops.send("dev", "after, to dev");
    await arrives(box, "dev", "after, to dev");

    await desk.startLocal();
    assert.ok(
      await until(
        () => desk.cloudFile()?.fingerprint === moved() && desk.cloudState() === "connected",
        60_000,
      ),
      `desk follows the hand-over: ${desk.cloudState()}`,
    );
    await rulesHere(desk);
    const queued = await arrives(desk, "qa", "while desk is off");
    assert.equal(queued.filter((b) => b === "while desk is off").length, 1, "once");
    assert.equal(multicast.length, 0, "nothing multicast: a hub on loopback advertises nothing");
    assert.deepEqual([box.seeks(), laptop.seeks(), desk.seeks()], [0, 0, 0], "no hub looked for");
  });

  // Fails if a seat declared on another computer with run: on_message (4.8) is not reachable
  // across devices: its name not registered with the hub once that computer is connected (5.0),
  // a message to it not starting it there (the launcher's launch, answered by its adapter) or not
  // reaching its queue; or, sent while that computer was off, not starting it again once it is
  // back, or not arriving there once.
  it("(C) an on_message seat on another computer: a message starts it there", {
    timeout: 180_000,
  }, async (t) => {
    const { box, desk, dev } = await network(t, { inProcess: false });
    // Not registered anywhere yet: refused at once by box's own local process (unknown_name, the
    // name in no device's hands on the line), nothing sent to the hub.
    await assert.rejects(
      dev.send("rev", "too early"),
      (e: { code?: string }) => e.code === "unknown_name",
    );
    // desk declares rev and tester on team, started on a message by its testhost adapter.
    writeFileSync(
      join(desk.home, "config.json"),
      `${JSON.stringify({
        version: 1,
        seats: [
          {
            line: "team",
            name: "rev",
            kind: "testhost",
            run: "on_message",
            start: { argv: ["testhost"], cwd: desk.home },
          },
          {
            line: "team",
            name: "tester",
            kind: "testhost",
            run: "on_message",
            start: { argv: ["testhost"], cwd: desk.home },
          },
        ],
      })}\n`,
      { mode: 0o600 },
    );
    const adapter = await launchingAdapter(t, desk);
    // Registered with the hub (5.0): its launcher waits for a message.
    for (const seat of ["rev", "tester"]) {
      assert.ok(
        await until(async () => (await launcherCode(desk, seat)) === "waiting_for_message", 60_000),
        `${seat} on desk: ${await launcherCode(desk, seat)}`,
      );
    }
    assert.equal((await sendWhenKnown(dev, "rev", "wake up"))["relayed"], true);
    assert.ok(
      await until(() => adapter.launches.some((l) => l["seat"] === "rev"), 30_000),
      "rev started on desk",
    );
    const first = await arrives(desk, "rev", "wake up");
    assert.ok(!first.includes("too early"), "the refused one never reached desk");

    // desk off: a message to tester (never started) waits at the hub. Back on, it starts tester
    // there, and arrives once.
    desk.stopLocal();
    adapter.close();
    assert.equal((await dev.send("tester", "while desk is off"))["relayed"], true);
    await desk.startLocal();
    assert.ok(await desk.connected(60_000), `desk: ${desk.cloudState()}`);
    const again = await launchingAdapter(t, desk);
    assert.ok(
      await until(() => again.launches.some((l) => l["seat"] === "tester"), 60_000),
      `tester started on desk: ${await launcherCode(desk, "tester")}`,
    );
    const queued = await arrives(desk, "tester", "while desk is off");
    assert.equal(queued.filter((b) => b === "while desk is off").length, 1, "once");
    assert.deepEqual([box.seeks(), desk.seeks()], [0, 0]);
  });

  // Fails if seats on another device of a line on the hub are not shown as 4.13 and 4.14 say:
  // status.get without a seat (and batolin status) lists them with this device's, each on its
  // device (device_name, the same user's devices here) and with its remote_reason; naming one
  // asks the hub for it; a whole-line status.follow (status --follow) includes them.
  it("(D) seats on another device in status: listed, named, and followed", {
    timeout: 120_000,
  }, async (t) => {
    const { box } = await network(t, { inProcess: false });
    const op = await connect(box.home, {
      client: { kind: "cli", version: "0.0.0-test" },
      line: "team",
    });
    t.after(() => op.close());
    type Listed = { seat: string; device_name?: string | null; remote_reason?: string | null };
    const listed = (await op.request("status.get", {})) as Listed[];
    const of = (seat: string) => listed.find((x) => x.seat === seat);
    assert.deepEqual(listed.map((x) => x.seat).sort(), ["dev", "ops", "qa"], "the whole line");
    assert.equal(of("dev")?.remote_reason, undefined, "box's own");
    for (const [seat, device] of [
      ["ops", "laptop"],
      ["qa", "desk"],
    ] as const) {
      assert.equal(of(seat)?.device_name, device, seat);
      assert.ok(
        of(seat)?.remote_reason === null || of(seat)?.remote_reason === "not_reported",
        `${seat}: ${JSON.stringify(of(seat))}`,
      );
    }
    const printed = await box.cli(["status", "team"]);
    assert.equal(printed.code, 0, printed.stderr);
    assert.match(printed.stdout, /\nops +seat +.* on laptop/);
    assert.match(printed.stdout, /\nqa +seat +.* on desk/);
    const named = (await op.request("status.get", { seat: "ops" })) as Listed[];
    assert.deepEqual(
      named.map((x) => [x.seat, x.device_name]),
      [["ops", "laptop"]],
    );
    const followed = new Set<string>();
    const stream = await op.stream("status.follow", {}, (e) => {
      const st = e["status"] as { seat?: string } | undefined;
      if (e.event === "state" && typeof st?.seat === "string") followed.add(st.seat);
    });
    t.after(() => stream.close().catch(() => {}));
    assert.ok(
      await until(() => followed.has("ops") && followed.has("qa"), 30_000),
      `followed: ${[...followed].sort().join(", ")}`,
    );
  });

  // Fails if a wildcard seat on another computer (4.8, 5.10 name.hold) cannot be reached across
  // devices: its prefix not held on the hub once that computer is connected, a message to a new
  // name under it (one no device has) not registered for that computer by the relay, not
  // starting it there with the declaration's start (its prompt's {seat} the name), or not
  // reaching its queue.
  it("(E) a wildcard seat on another computer: a message to a new name starts it there", {
    timeout: 180_000,
  }, async (t) => {
    const { box, desk, dev } = await network(t, { inProcess: false });
    writeFileSync(
      join(desk.home, "config.json"),
      `${JSON.stringify({
        version: 1,
        seats: [
          {
            line: "team",
            name: { prefix: "wk" },
            kind: "testhost",
            run: "on_message",
            start: { argv: ["testhost"], cwd: desk.home, prompt: "You are {seat}." },
          },
        ],
      })}\n`,
      { mode: 0o600 },
    );
    const adapter = await launchingAdapter(t, desk);
    // Held on the hub (local.status's wildcard_seats).
    const hold = async () => {
      const s = (await desk.request("local.status")) as { wildcard_seats?: { hold: string }[] };
      return s.wildcard_seats?.[0]?.hold;
    };
    assert.ok(await until(async () => (await hold()) === "held", 60_000), `hold: ${await hold()}`);
    // box learns the prefix from the hub's holds; until then wk002 is unknown there.
    assert.equal((await sendWhenKnown(dev, "wk002", "a task"))["relayed"], true);
    assert.ok(
      await until(() => adapter.launches.some((l) => l["seat"] === "wk002"), 60_000),
      "wk002 started on desk",
    );
    const l = adapter.launches.find((x) => x["seat"] === "wk002") as Record<string, unknown>;
    assert.equal((l["start"] as { prompt: string }).prompt, "You are wk002.");
    await arrives(desk, "wk002", "a task");
    assert.deepEqual([box.seeks(), desk.seeks()], [0, 0]);
  });
});

/**
 * `from` sends `body` to `seat` on another device once its own local process knows the name: a
 * name just registered on the hub reaches the sender's names a moment later (7.5), refused
 * meanwhile with unknown_name and nothing made, so sent again (for up to 20 s).
 */
async function sendWhenKnown(
  from: { send(to: string, body: string): Promise<Record<string, unknown>> },
  seat: string,
  body: string,
): Promise<Record<string, unknown>> {
  for (let i = 0; ; i++) {
    try {
      return await from.send(seat, body);
    } catch (err) {
      if ((err as { code?: string }).code !== "unknown_name" || i >= 200) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/** The launcher's code for `seat` on `c` (status.get on team): waiting_for_message, …. */
async function launcherCode(c: Computer, seat: string): Promise<string | undefined> {
  const op = await connect(c.home, {
    client: { kind: "cli", version: "0.0.0-test" },
    line: "team",
  });
  try {
    const states = (await op.request("status.get", {})) as {
      seat: string;
      launcher?: { code?: string } | null;
    }[];
    return states.find((x) => x.seat === seat)?.launcher?.code;
  } catch {
    return undefined;
  } finally {
    op.close();
  }
}

/**
 * An adapter of host testhost attached to `c`'s local process, standing in for the host: each
 * launch answered with adapter.started (a session of its own), each launch event kept.
 */
async function launchingAdapter(t: TestContext, c: Computer) {
  const adapter = await connect(c.home, {
    client: { kind: "adapter", version: "0.0.0-test" },
    adapter: testDeclaration("testhost", {
      default_capabilities: { push: ["now"], take: [], confirms: false },
    }),
  });
  t.after(() => adapter.close());
  const launches: Record<string, unknown>[] = [];
  let n = 0;
  await adapter.stream("adapter.attach", {}, (e) => {
    if (e.event !== "launch") return;
    launches.push(e);
    n += 1;
    void adapter
      .request("adapter.started", {
        launch: e["launch"],
        session_id: `s-${n}`,
        pid: 5000 + n,
        capabilities: { push: ["now"], confirms: false },
      })
      .catch(() => {});
  });
  return { launches, close: () => adapter.close() };
}
