import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { OPENING_MS } from "../../src/local/store/begun.ts";
import { connect, STAND_IN_PID, testDeclaration } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, connected, hubUp, localsUp, PASSPHRASE, seat } from "./steps.ts";

// Seats opened to another person so that messages may wake them (0053), on a computer whose host is
// of a version that batolin did not measure: `now` is all that can be handed to its sessions (#1115).

const MINE = [{ when: PASSPHRASE, type: PASS }];
const SEATS = ["alice-desk", "alice-bare"] as const;
type Seat = (typeof SEATS)[number];

// Fails if a message that may wake a session of another person's waits until somebody writes there; if
// it breaks into a turn; or if one that may not wake it does. alice-bare has no hook.
it("another person's message wakes an idle session, and waits for a turn's end", {
  skip: NOT_AMONG_FEW,
  timeout: 240_000,
}, async (t) => {
  const all = devices(t);
  const [box, laptop] = [all.device("box"), all.device("laptop")];
  const port = await freePort("127.0.0.1");
  await localsUp(all, [box, laptop]);
  await hubUp(all, box, port);
  await box.ok(["line", "init", "team"]);
  await box.ok(["line", "share", "team"], { answers: CONFIRMED });
  const added = await box.ok(["hub", "user", "add", "alice", "--line", "team"], { answers: MINE });
  const code = /\n {2}([0-9A-Z-]{92})\n/.exec(added.stdout)?.[1] ?? "";
  await laptop.ok(["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-"], {
    answers: [
      { when: /not shown\): $/, type: code },
      { when: /New batolin passphrase for this computer: $/, type: PASS },
      { when: /New batolin passphrase for this computer, again: $/, type: PASS },
      { when: /Accept [^◇]*$/, type: "y" },
    ],
  });
  await connected(all, laptop);
  const dev = await seat(box, "dev");

  const got: { seat: string; text: string }[] = [];
  const status: Record<Seat, "idle" | "busy"> = { "alice-desk": "idle", "alice-bare": "idle" };
  const adapter = await connect(laptop.home, {
    client: { kind: "adapter", version: "0.0.0-test" },
    adapter: testDeclaration("testhost", {
      default_capabilities: { push: ["now"], take: [], confirms: false },
    }),
  });
  t.after(() => adapter.close());
  await adapter.stream("adapter.attach", {}, (e: Record<string, unknown>) => {
    if (e["event"] === "deliver") got.push({ seat: String(e["seat"]), text: String(e["text"]) });
  });
  const ids = (n: Seat) => ({ session_id: `s-${n}`, pid: STAND_IN_PID + SEATS.indexOf(n) });
  await adapter.request("adapter.sessions", {
    listed: [{}],
    sessions: SEATS.map((n) => ({
      ...ids(n),
      ...{ name: `team:${n}`, status: "idle", state: null, host_env: {} },
    })),
  });
  const instance = new Map<Seat, unknown>();
  let seq = Date.now();
  const is = async (n: Seat, now: "idle" | "busy") => {
    status[n] = now;
    await adapter.request("seat.report", {
      ...{ seq: ++seq, line: "team", seat: n, instance: instance.get(n) },
      observed: { host_status: now, host_state: now },
    });
  };
  for (const n of SEATS) {
    const claimed = (await adapter.request("adapter.claim", {
      ...{ line: "team", seat: n, ...ids(n), host_env: {} },
      capabilities: { push: ["now"], confirms: false },
    })) as { instance: unknown };
    instance.set(n, claimed.instance);
    await is(n, "idle");
  }
  const hook = await connect(laptop.home, {
    client: { kind: "hook", version: "0.0.0-test" },
    line: "team",
    sessionHint: { host: "testhost", session_id: "s-alice-desk" },
  });
  t.after(() => hook.close());

  const opened = async (deliver: "turn" | "passive") => {
    await box.ok(["rules", "pull", "team"]);
    const draft = join(box.home, "lines", "team", "rules.json");
    const rules = JSON.parse(readFileSync(draft, "utf8")) as Record<string, unknown>;
    const hers = { user: "lan:alice", match: [{ prefix: "alice-" }] };
    const open = [
      { from: hers, to: { match: ["dev"] }, deliver },
      { from: { match: ["dev"] }, to: hers, deliver },
    ];
    writeFileSync(draft, JSON.stringify({ ...rules, version: 3, open }));
    await box.ok(["rules", "push", "team"], { answers: MINE });
  };
  const send = (n: Seat, body: string) =>
    all.wait(`${body} taken for ${n}`, async () => {
      const r = await box.cli(["send", n, "-", "--line", "team"], { ...dev, input: body });
      return r.code === 0 ? true : null;
    });
  const there = (n: Seat, body: string) => got.some((g) => g.seat === n && g.text.includes(body));
  const queued = async (n: Seat, body: string) =>
    (await laptop.ok(["queue", n, "--line", "team", "--json"])).stdout.includes(body);

  await opened("turn");
  // One just opened, or only busy as it opens, is not pushed to: its host may drop that (#1154).
  await is("alice-bare", "busy");
  await is("alice-bare", "idle");
  for (const n of SEATS) await send(n, "just-opened");
  await all.wait("both wait", async () =>
    (await queued("alice-desk", "just-opened")) && (await queued("alice-bare", "just-opened"))
      ? true
      : null,
  );
  await new Promise((r) => setTimeout(r, OPENING_MS));
  assert.deepEqual(got, []);
  // The one with a hook takes it with its first prompt; the other is seen in a turn.
  await hook.request("seat.report", {
    ...{ seq: ++seq, observed: { turn: "start" }, capabilities: { take: ["passive"] } },
  });
  for (const n of SEATS) {
    await is(n, "busy");
    await is(n, "idle");
    await all.wait(`${n} has what waited`, async () => (there(n, "just-opened") ? true : null));
    await is(n, "busy");
    await is(n, "idle");
  }
  for (const n of SEATS) {
    await send(n, "while-idle");
    await all.wait(`${n} woken`, async () => (there(n, "while-idle") ? true : null));
    await is(n, "busy");
    await send(n, "while-busy");
    await all.wait("it is there, and waits", async () =>
      (await queued(n, "while-busy")) ? true : null,
    );
    await new Promise((r) => setTimeout(r, 3_000));
    assert.ok(!there(n, "while-busy"), `${n}: not in the middle of a turn`);
    await is(n, "idle");
    await all.wait(`${n} has it once the turn ended`, async () =>
      there(n, "while-busy") ? true : null,
    );
  }
  // Opened without waking: it stays so.
  await opened("passive");
  await is("alice-desk", "busy");
  await is("alice-desk", "idle");
  await send("alice-desk", "not-to-wake");
  await all.wait("it waits", async () =>
    (await queued("alice-desk", "not-to-wake")) ? true : null,
  );
  await new Promise((r) => setTimeout(r, 3_000));
  assert.ok(!there("alice-desk", "not-to-wake"));
  all.done();
});
