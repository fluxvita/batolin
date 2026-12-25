import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import type { Client, RequestError } from "../../src/client.ts";
import { isSeatHere, refusedSeats, refusedText } from "../../src/ui/page/not-delivered.js";
import { connect, STAND_IN_PID, testDeclaration } from "../helpers.ts";
import { type Computer, computer, freePort, until } from "./lan-network.ts";

// A line in use is put on a LAN hub, or taken part in, while seats run on it (5.0 "第一次参加一条
// line"): their names are registered there, their queues, subscriptions and connections stay. A
// real hub process, on loopback only; the sessions are a stand-in adapter's.

/** `c` with its hub started and `line` made, not shared. */
async function box(t: TestContext): Promise<{ c: Computer; port: number }> {
  const c = await computer(t, "box");
  const port = await freePort();
  const listen = ["--listen", `127.0.0.1:${port}`, "--admin", "julian", "--same-user"];
  const r = await c.cli(["hub", "start", ...listen, "--passphrase-file", c.passFile]);
  assert.equal(r.code, EXIT.ok, r.stderr);
  assert.ok(await c.connected(30_000), c.cloudState());
  mkdirSync(join(c.home, "lines", "team"), { recursive: true, mode: 0o700 });
  writeFileSync(join(c.home, "lines", "team", "rules.json"), '{"version": 1}\n', { mode: 0o600 });
  return { c, port };
}

/** Sessions of a host on `c`, each named team:<seat>, claimed, with its own connection. */
async function sessions(t: TestContext, c: Computer, seats: string[]) {
  const adapter = await connect(c.home, {
    client: { kind: "adapter", version: "0.0.0-test" },
    adapter: testDeclaration("testhost", {
      default_capabilities: { push: [], take: [], confirms: false },
    }),
  });
  t.after(() => adapter.close());
  await adapter.stream("adapter.attach", {}, () => {});
  await adapter.request("adapter.sessions", {
    listed: [{}],
    sessions: seats.map((s, i) => ({
      session_id: `s-${s}`,
      pid: STAND_IN_PID + i,
      name: `team:${s}`,
      status: "idle",
      state: null,
      host_env: {},
    })),
  });
  const out: Record<string, { client: Client; closed: () => boolean; instance: string }> = {};
  for (const [i, s] of seats.entries()) {
    const claimed = (await adapter.request("adapter.claim", {
      line: "team",
      seat: s,
      session_id: `s-${s}`,
      pid: STAND_IN_PID + i,
      host_env: {},
      capabilities: { push: [], confirms: false },
    })) as { instance: string };
    const client = await connect(c.home, {
      client: { kind: "hook", version: "0.0.0-test" },
      line: "team",
      sessionHint: { host: "testhost", session_id: `s-${s}` },
    });
    t.after(() => client.close());
    let closed = false;
    client.onClose(() => {
      closed = true;
    });
    out[s] = { client, closed: () => closed, instance: claimed.instance };
  }
  return out;
}

/** What sending came to: "ok", or the error's code (with pending, when it says so). */
const send = (from: Client, subject: string, body: string, more: object = {}) =>
  from.request("msg.publish", { subject, body, ...more }).then(
    () => "ok",
    (e: RequestError) => `${e.code}${e.details["pending"] === true ? ", pending" : ""}`,
  );

/** Shares team on `c`, as a person does; what it said. */
async function share(c: Computer): Promise<{ stdout: string; stderr: string }> {
  const r = await c.cli(["line", "share", "team", "--passphrase-file", c.passFile]);
  assert.equal(r.code, EXIT.ok, r.stderr);
  return r;
}

/** `b` joins the hub at `port`, approved on `a`. */
async function joinTo(b: Computer, a: Computer, port: number): Promise<void> {
  const approvals: Promise<unknown>[] = [];
  const argv = ["device", "join", "--lan", `127.0.0.1:${port}`, "--account", "lan:julian"];
  const r = await b.cli(
    [...argv, "--name", b.name, "--passphrase-file", b.passFile, "--timeout", "30", "--json"],
    {
      onLine: (line) => {
        const f = JSON.parse(line) as Record<string, unknown>;
        if (f["state"] === "pending") approvals.push(a.approve(f["user_code"] as string));
      },
    },
  );
  assert.equal(r.code, EXIT.ok, r.stderr);
  await Promise.all(approvals);
  assert.ok(await b.connected(30_000), b.cloudState());
}

/** The names on team held by `c`'s hub's devices, as `c` has pulled them. */
const statesOf = async (c: Computer) =>
  (await c.request("line.list")) as { line: string; joined: boolean; seats: number }[];

/**
 * Whether `f` comes true in time, so that what does not fails by assertion. Not asked again once
 * it did (until asks once more at its end: `f` may send).
 */
const soon = async (f: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> => {
  let done = false;
  await until(async () => {
    done ||= await f();
    return done;
  }, ms);
  return done;
};

describe("a line shared while seats run on it", () => {
  // Fails if, the line on the hub, the seats that were on it cannot send to each other (nobody
  // registered their names), a message waiting is lost, a subscription is refused and lost (sent
  // before its name), or a session's connection or instance does not stay; if another device
  // cannot reach them; or if leaving the line lets them go here too.
  it("they go on, here and with another device; and after the line is left", {
    timeout: 120_000,
  }, async (t) => {
    const { c, port } = await box(t);
    const s = await sessions(t, c, ["dev", "rev"]);
    const [dev, rev] = [s["dev"], s["rev"]] as [(typeof s)[string], (typeof s)[string]];
    await rev.client.request("sub.add", { subject: "t.demo.news" });
    assert.equal(await send(dev.client, "seat.rev", "before"), "ok");
    await share(c);
    // Until its name is in: not registered yet, never unknown.
    const seen = new Set<string>();
    const ok = await soon(async () => {
      const r = await send(dev.client, "seat.rev", "after");
      seen.add(r);
      return r === "ok";
    });
    assert.ok(ok, [...seen].join(" | "));
    seen.delete("ok");
    seen.delete("not_registered, pending");
    assert.deepEqual([...seen], []);
    assert.equal(await send(rev.client, "seat.dev", "back"), "ok");
    const subs = async () => JSON.stringify(await rev.client.request("sub.list"));
    assert.ok(await soon(async () => (await subs()).includes("t.demo.news")), await subs());
    // Listed while its answer is still on its way: until then publishing to it is refused.
    const last = { came: "" };
    const taken = async () => {
      last.came = await send(dev.client, "t.demo.news", "news");
      return last.came === "ok";
    };
    assert.ok(await soon(taken), last.came);
    const queued = () => c.queuedFor("team", "rev");
    assert.ok(await soon(async () => (await queued()).includes("news")), (await queued()).join());
    const got = await queued();
    for (const body of ["before", "after", "news"]) {
      assert.equal(got.filter((b) => b === body).length, 1, `${body} once: ${got.join(" | ")}`);
    }
    assert.ok(!got.some((b) => /refused/.test(b)), got.join(" | "));
    assert.deepEqual([dev.closed(), rev.closed()], [false, false], "their connections stayed");

    const d = await computer(t, "desk");
    await joinTo(d, c, port);
    const add = await d.cli(["device", "lines", "add", "team", "--passphrase-file", d.passFile]);
    assert.equal(add.code, EXIT.ok, add.stderr);
    const qa = await d.seat("team", "qa");
    assert.ok(await soon(async () => (await qa.send("rev", "from desk"))["id"] !== undefined));
    assert.ok(await soon(async () => (await queued()).includes("from desk")));
    assert.ok(await soon(async () => (await send(rev.client, "seat.qa", "to desk")) === "ok"));
    assert.ok(await soon(async () => (await qa.queued()).includes("to desk")));

    // Left: only the names there go; the seats stay on this device's own line of that name.
    const left = await c.cli(["device", "lines", "remove", "team"]);
    assert.equal(left.code, EXIT.ok, left.stderr);
    assert.equal((await statesOf(c)).find((l) => l.line === "team")?.seats, 2);
    assert.ok(await soon(async () => (await send(dev.client, "seat.rev", "on our own")) === "ok"));
    assert.deepEqual([dev.closed(), rev.closed()], [false, false]);
    assert.ok((await queued()).includes("before"), "its queue too");
    assert.ok((await subs()).includes("t.demo.news"), await subs());
    assert.equal(await send(dev.client, "t.demo.news", "news here"), "ok");
    assert.ok(await soon(async () => (await queued()).includes("news here")), "still subscribed");
  });

  // Fails if, seats publishing to Threads without a stop while the line is shared, one message
  // answered ok does not reach a subscriber here (the relay had it before the subscription), or
  // reaches it twice; or if publishing is refused for anything but the names on their way.
  it("Threads published to all along: each one taken arrives, once", {
    timeout: 120_000,
  }, async (t) => {
    const { c } = await box(t);
    const subscribers = ["s1", "s2", "s3", "s4", "s5"];
    const publishers = ["a1", "p1", "z1"];
    const s = await sessions(t, c, [...publishers, ...subscribers]);
    for (const name of subscribers) {
      await (s[name] as (typeof s)[string]).client.request("sub.add", { subject: "t.load.>" });
    }
    let sharing = true;
    const taken: string[] = [];
    const answers = new Set<string>();
    const publishing = publishers.map(async (p) => {
      const { client } = s[p] as (typeof s)[string];
      let after = 0;
      for (let n = 0; after < 10; n++) {
        const body = `${p}-${n}`;
        const r = await send(client, "t.load.x", body);
        answers.add(r);
        if (r === "ok") taken.push(body);
        if (!sharing && r === "ok") after++;
        await new Promise((res) => setTimeout(res, 5));
      }
    });
    await share(c);
    sharing = false;
    await Promise.all(publishing);
    assert.deepEqual(
      [...answers].filter((a) => a !== "ok" && a !== "not_registered, pending"),
      [],
    );
    for (const name of subscribers) {
      const got = async () => (await c.queuedFor("team", name)).filter((b) => /^[apz]1-/.test(b));
      await soon(async () => (await got()).length >= taken.length);
      const have = await got();
      assert.deepEqual(
        taken.filter((b) => have.filter((h) => h === b).length !== 1),
        [],
        `${name}: not once, of ${taken.length} taken`,
      );
    }
  });

  // Fails if a seat whose name another device has there stays (it could send nothing, without a
  // word), or its session is not told why before it goes, or is not let go; if the senders of
  // what it was never handed are not told, or a wait on such a message goes on; if one it was
  // handed, which may be in its session, is said not to arrive; or if another seat of the line is
  // held up by it.
  it("a name another device has: told, let go, the senders told", {
    timeout: 120_000,
  }, async (t) => {
    const { c, port } = await box(t);
    await share(c);
    await c.seat("team", "rev");
    const d = await computer(t, "desk");
    await joinTo(d, c, port);
    mkdirSync(join(d.home, "lines", "team"), { recursive: true, mode: 0o700 });
    writeFileSync(join(d.home, "lines", "team", "rules.json"), '{"version": 1}\n', { mode: 0o600 });
    const s = await sessions(t, d, ["dev", "rev"]);
    const [dev, rev] = [s["dev"], s["rev"]] as [(typeof s)[string], (typeof s)[string]];
    const { id } = (await dev.client.request("msg.publish", {
      subject: "seat.rev",
      body: "unfinished",
    })) as { id: string };
    const { id: handed } = (await dev.client.request("msg.publish", {
      subject: "seat.rev",
      body: "handed",
    })) as { id: string };
    // As an adapter hands one over that its session has not confirmed.
    const db = new DatabaseSync(d.sb.paths.store);
    db.prepare(
      "UPDATE deliveries SET stage = 'handed', awaits_ack = 1 WHERE message_id = ? AND seat = 'rev'",
    ).run(handed);
    db.close();
    const waitFor = (after: string) =>
      dev.client.request("seat.wait", { seat: "rev", after, until: ["idle"] }).then(
        () => "met",
        (e: RequestError) => e.code,
      );
    const waiting = Promise.all([waitFor(id), waitFor(handed)]);
    const add = await d.cli(["device", "lines", "add", "team", "--passphrase-file", d.passFile]);
    assert.equal(add.code, EXIT.ok, add.stderr);
    assert.match(add.stderr, /^its seats here go on the hub too: dev, rev$/m);
    assert.match(add.stdout, /^registered on the hub: 1 \(dev\)$/m);
    assert.match(add.stdout, /^not registered on the hub: seat rev: name_taken$/m);
    // The notice, while the seat is still there.
    let notice = "";
    await soon(async () => {
      const q = await d.queuedFor("team", "rev").catch(() => [] as string[]);
      notice = q.find((b) => /refused the name rev/.test(b)) ?? notice;
      return notice !== "";
    });
    assert.match(notice, /name_taken/);
    assert.match(notice, /batolin join team:<name>/);
    assert.ok(await soon(() => rev.closed(), 20_000), "its session let go");
    assert.deepEqual(await waiting, ["delivery_failed", "delivery_unconfirmed"]);
    const told = async () => (await d.queuedFor("team", "dev")).join("");
    assert.ok(await soon(async () => (await told()).includes(id)), await told());
    assert.match(await told(), /seat rev is no longer there \(unregistered\)/);
    assert.ok(!(await told()).includes(handed), "it may be in its session");
    // The other one goes on, and rev is the other device's now.
    assert.ok(await soon(async () => (await send(dev.client, "seat.rev", "to box")) === "ok"));
    assert.ok(await soon(async () => (await c.queuedFor("team", "rev")).includes("to box")));
    assert.equal(dev.closed(), false);
    // The page says it, though the other device's rev is among the seats it shows (#731).
    const page = await connect(d.home, {
      client: { kind: "cli", version: "0.0.0-test" },
      line: "team",
    });
    t.after(() => page.close());
    const { events } = (await page.request("log.query", {
      types: ["registration", "claimed"],
    })) as { events: Record<string, unknown>[] };
    const shown = async () =>
      ((await page.request("status.get", {})) as Record<string, unknown>[]).find(
        (o) => o["seat"] === "rev",
      );
    assert.ok(await soon(async () => (await shown()) !== undefined), "the page shows a rev");
    const here = isSeatHere(await shown(), "desk");
    const said = refusedSeats("team", events, () => here, Date.now()).map(refusedText);
    assert.equal(said.length, 1);
    assert.match(said[0] ?? "", /^@rev is no longer a seat of this line here: your computer "/);
  });

  // Fails if a source registered here before the line was shared is lost to it: one the rules bind
  // to no device can send nothing there, its credential kept, local.status saying why; once the
  // rules bind it to this device it sends again, with no registering it again by hand.
  it("a source: refused until the rules bind it to this device, then it sends", {
    timeout: 120_000,
  }, async (t) => {
    const { c } = await box(t);
    const file = join(c.home, "lines", "team", "rules.json");
    const rules = { version: 2, sources: { ci: { publish: ["t.ci.>"] } } };
    writeFileSync(file, JSON.stringify(rules), { mode: 0o600 });
    const op = await connect(c.home, {
      client: { kind: "cli", version: "0.0.0-test" },
      line: "team",
    });
    t.after(() => op.close());
    const made = (await op.request("source.register", { name: "ci" })) as { credential: string };
    const ci = await connect(c.home, {
      client: { kind: "test", version: "0.0.0-test" },
      line: "team",
      credential: made.credential,
    });
    t.after(() => ci.close());
    assert.equal(await send(ci, "t.ci.build", "before", { dedup_key: "before" }), "ok");
    const s = await sessions(t, c, ["dev"]);
    assert.ok(s["dev"]);
    // Said before it is submitted, and what came of each after.
    const said = await share(c);
    assert.match(said.stderr, /^its seats here go on the hub too: dev$/m);
    assert.match(said.stderr, /^its sources here go on the hub too: ci$/m);
    assert.match(said.stderr, /^not registered by the rules of team as they are, .*: ci \(/m);
    assert.match(said.stdout, /^registered on the hub: 1 \(dev\)$/m);
    assert.match(said.stdout, /^not registered on the hub: source ci: not_allowed$/m);
    type Status = { cloud: { device_id: string; registering: { name: string }[] } };
    const cloud = async () => ((await c.request("local.status")) as Status).cloud;
    const why = async () => JSON.stringify((await cloud()).registering);
    assert.ok(await soon(async () => (await why()).includes("not_allowed")), await why());
    assert.equal(
      await send(ci, "t.ci.build", "refused", { dedup_key: "refused" }),
      "not_registered",
    );
    const devices = [{ device: (await cloud()).device_id, match: ["ci"] }];
    writeFileSync(file, JSON.stringify({ ...rules, devices }), { mode: 0o600 });
    const pushed = await c.cli(["rules", "push", "team", "--passphrase-file", c.passFile]);
    assert.equal(pushed.code, EXIT.ok, pushed.stderr);
    assert.ok(
      await soon(
        async () => (await send(ci, "t.ci.build", "after", { dedup_key: "after" })) === "ok",
      ),
      await why(),
    );
    assert.deepEqual((await cloud()).registering, []);
  });
});
