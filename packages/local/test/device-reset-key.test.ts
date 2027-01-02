import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext, OptionValues } from "../src/cli/command.ts";
import { UsageError } from "../src/cli/command.ts";
import { deviceResetKeyCommand, type ResetKeyDeps } from "../src/cli/commands/device-reset-key.ts";
import { AbortedError, type Client, LocalUnavailable, RequestError } from "../src/client.ts";
import { CLOUD_FILE, writeCloudFile } from "../src/cloud/cloud-file.ts";
import { abortableSleep } from "../src/cloud/join.ts";
import { DEVICE_KEY_FILE, deviceKey } from "../src/device-key.ts";
import { prepareHome } from "../src/home.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// `batolin device reset-key` (4.13, 5.10) against a stand-in local process: the revocation
// proposal submitted and polled through cloud.propose and cloud.proposal, then the data
// directory's steps (cloud/reset-key.ts, tested on their own).

const ORIGIN = "https://cloud.example.test";
const ID = "AbCdEfGhIjKlMnOpQrStUv";
const URL = `${ORIGIN}/confirm/${ID}`;

type Answer = unknown | Error;

interface Rig {
  ctx: CommandContext;
  home: string;
  /** The requests the local process got: op and params. */
  asked: { op: string; params: Record<string, unknown> }[];
  out: Record<string, unknown>[];
  texts: string[];
  errors: string[];
  stop: AbortController;
  /** What it answers, per op, in turn (the last one repeats). */
  answers: Record<string, Answer[]>;
  /** The device id cloud.json names, or null when not joined. */
  joinedAs: string | null;
  files: () => { key: string | null; cloud: string | null };
}

function rig(t: TestContext, o: { join?: boolean; connect?: () => never } = {}): Rig {
  const home = prepareHome(join(new Sandbox(t).home, "home"), undefined, { socket: false }).path;
  const id = deviceKey(home).thumbprint;
  const joinIt = o.join ?? true;
  if (joinIt) writeCloudFile(home, { origin: ORIGIN, device_id: id, device_name: "box" });
  const asked: Rig["asked"] = [];
  const out: Rig["out"] = [];
  const texts: string[] = [];
  const errors: string[] = [];
  const stop = new AbortController();
  const answers: Rig["answers"] = {
    "local.status": [{ cloud: { state: "connected", origin: ORIGIN, device_id: id } }],
  };
  const stderr = new PassThrough();
  stderr.on("data", (d: Buffer) => errors.push(d.toString("utf8")));
  const read = (name: string) => {
    try {
      return readFileSync(join(home, name), "utf8");
    } catch {
      return null;
    }
  };
  const ctx: CommandContext = {
    env: { BATOLIN_HOME: home },
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr,
    signal: stop.signal,
    json: true,
    language: async () => "en",
    connect:
      o.connect ??
      (async () =>
        ({
          request: async (
            op: string,
            params: Record<string, unknown>,
            opts: { signal?: AbortSignal } = {},
          ) => {
            assert.ok(opts.signal, `${op} asked with the command's signal`);
            if (opts.signal.aborted) throw new AbortedError(op, opts.signal.reason);
            asked.push({ op, params });
            const list = answers[op];
            assert.ok(list && list.length > 0, `no answer for ${op}`);
            const a = list.length > 1 ? list.shift() : list[0];
            if (a instanceof Error) throw a;
            return a;
          },
        }) as unknown as Client),
    emit: (result, text) => {
      out.push(result as Record<string, unknown>);
      texts.push(text());
    },
    readStdin: async () => "",
  };
  return {
    ctx,
    home,
    asked,
    out,
    texts,
    errors,
    stop,
    answers,
    joinedAs: joinIt ? id : null,
    files: () => ({ key: read(DEVICE_KEY_FILE), cloud: read(CLOUD_FILE) }),
  };
}

/**
 * Runs the command on a clock of its own: each wait moves it on, and a run still polling two
 * hours on fails at once (a mutation that never ends fails here, not at the test's timeout).
 */
const run = (r: Rig, values: OptionValues = {}, deps: ResetKeyDeps = {}) => {
  let clock = 0;
  let sleeps = 0;
  return deviceResetKeyCommand({
    pollMs: 1,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      if (clock > 2 * 3_600_000 || ++sleeps > 10_000) throw new Error("still polling");
    },
    ...deps,
  }).run(r.ctx, { values, positionals: [] });
};

const submitted = { proposal_id: ID, confirm_url: URL };

describe("batolin device reset-key", () => {
  // Fails if a device that never joined asks the local process anything, or its key is not
  // replaced at once with the reset line printed.
  it("never joined: the key replaced, the local process not asked", async (t) => {
    let connected = 0;
    const r = rig(t, {
      join: false,
      connect: (() => {
        connected++;
        throw new LocalUnavailable("not asked");
      }) as () => never,
    });
    const before = r.files().key;
    assert.equal(await run(r), 0);
    assert.notEqual(r.files().key, before);
    assert.equal(r.out.at(-1)?.["state"], "reset");
    assert.match(r.texts.at(-1) ?? "", /batolin device join <cloud address>/);
    assert.equal(connected, 0, "the local process not asked");
  });

  // Fails if the revocation is not submitted for this device, the confirmation address is not
  // printed (text and --json), the decision is not polled through pending to confirmed, or the
  // key is replaced and cloud.json removed before that.
  it("joined: revoked through the cloud, then reset", async (t) => {
    const r = rig(t);
    const before = r.files();
    r.answers["cloud.propose"] = [submitted];
    const seen: (string | null)[] = [];
    r.answers["cloud.proposal"] = [
      { state: "pending" },
      { state: "pending" },
      { state: "confirmed" },
    ];
    const polled = r.answers["cloud.proposal"];
    const origShift = polled.shift.bind(polled);
    polled.shift = () => {
      seen.push(r.files().cloud);
      return origShift();
    };
    assert.equal(await run(r), 0);
    assert.deepEqual(r.asked.slice(0, 2), [
      { op: "local.status", params: {} },
      { op: "cloud.propose", params: { kind: "device.revoke", params: { device: r.joinedAs } } },
    ]);
    assert.equal(r.asked.filter((a) => a.op === "cloud.proposal").length, 3);
    assert.deepEqual(r.out[0], { state: "pending", ...submitted });
    assert.ok(r.texts[0]?.includes(URL));
    assert.ok(
      seen.every((c) => c === before.cloud),
      "cloud.json kept while waiting",
    );
    assert.equal(r.files().cloud, null);
    assert.notEqual(r.files().key, before.key);
    assert.match(r.texts.at(-1) ?? "", new RegExp(`batolin device join ${ORIGIN}`));
  });

  // Fails if a device the cloud has revoked already is asked to submit a proposal (its key can
  // no longer make one).
  it("revoked already: no proposal", async (t) => {
    const r = rig(t);
    r.answers["local.status"] = [
      { cloud: { state: "revoked", origin: ORIGIN, device_id: r.joinedAs } },
    ];
    assert.equal(await run(r), 0);
    assert.deepEqual(
      r.asked.map((a) => a.op),
      ["local.status"],
    );
    assert.equal(r.files().cloud, null);
  });

  // Fails if a refused, expired, failed or cancelled revocation, a timeout, or an interrupt
  // changes anything, or the code (and reason) is not the command's error: why one failed in words,
  // the hub's code beside them.
  it("refused, expired, timed out, interrupted: nothing changed", async (t) => {
    for (const [state, reason, said] of [
      ["rejected", undefined, ""],
      ["expired", undefined, ""],
      ["failed", "not_allowed", "(you may not do this any more)"],
      ["cancelled", "initiator_revoked", "(initiator_revoked)"],
    ] as const) {
      const r = rig(t);
      const before = r.files();
      r.answers["cloud.propose"] = [submitted];
      r.answers["cloud.proposal"] = [
        { state: "pending" },
        reason === undefined ? { state } : { state, reason },
      ];
      await assert.rejects(
        run(r),
        (err: unknown) =>
          err instanceof RequestError &&
          err.code === state &&
          /nothing changed/.test(err.message) &&
          err.message.includes(said) &&
          err.details["reason"] === reason,
        state,
      );
      assert.deepEqual(r.files(), before, state);
    }
    // --timeout 60, the cloud offline throughout (waits of up to 30 s): it ends at 60 s, not later.
    const slow = rig(t);
    const before = slow.files();
    slow.answers["cloud.propose"] = [submitted];
    slow.answers["cloud.proposal"] = [new RequestError({ code: "offline", message: "down" })];
    let clock = 0;
    let sleeps = 0;
    await assert.rejects(
      run(
        slow,
        { timeout: "60" },
        {
          pollMs: 2_000,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
            if (clock > 2 * 3_600_000 || ++sleeps > 10_000) throw new Error("still polling");
          },
        },
      ),
      (err: unknown) => err instanceof RequestError && err.code === "timeout",
    );
    assert.equal(clock, 60_000, "at the timeout, not past it");
    assert.deepEqual(slow.files(), before);
    // A reason that is not a code is not printed as it is.
    const odd = rig(t);
    odd.answers["cloud.propose"] = [submitted];
    odd.answers["cloud.proposal"] = [{ state: "failed", reason: "no\n\u001b[31mred" }];
    await assert.rejects(
      run(odd),
      (err: unknown) =>
        err instanceof RequestError &&
        err.code === "failed" &&
        !["red", "\n", "\u001b"].some((c) => err.message.includes(c)) &&
        !("reason" in err.details),
    );
    const stopped = rig(t);
    stopped.answers["cloud.propose"] = [submitted];
    stopped.answers["cloud.proposal"] = [{ state: "pending" }];
    setTimeout(() => stopped.stop.abort(new Error("SIGINT")), 50);
    const before2 = stopped.files();
    // The real wait: interrupted at once, well before the next poll.
    const outcome = await Promise.race([
      run(stopped, {}, { pollMs: 60_000, now: Date.now, sleep: abortableSleep }).then(
        () => "ended",
        (err: unknown) => err,
      ),
      new Promise((resolve) => setTimeout(() => resolve("still waiting after 5 s"), 5_000).unref()),
    ]);
    assert.ok(outcome instanceof AbortedError, `interrupted at once, not: ${String(outcome)}`);
    assert.deepEqual(stopped.files(), before2);
  });

  // Fails if cloud.proposal being offline for a moment ends the wait (it only reads), or the
  // default waits a limited time while the cloud answers pending (40 minutes here).
  it("offline while polling: asked again; no limit by default", async (t) => {
    const r = rig(t);
    r.answers["cloud.propose"] = [submitted];
    r.answers["cloud.proposal"] = [
      new RequestError({ code: "offline", message: "not connected" }),
      { state: "pending" },
      { state: "pending" },
      { state: "pending" },
      { state: "confirmed" },
    ];
    let clock = 0;
    assert.equal(await run(r, {}, { now: () => (clock += 600_000) }), 0);
  });

  // Fails if a confirmed revocation, which ends the device's connection so that cloud.proposal
  // can only answer offline, is not seen through local.status (this device revoked), or another
  // device's revoked state is taken for it.
  it("confirmed, then offline: local.status saying this device is revoked", async (t) => {
    const offline = () => new RequestError({ code: "offline", message: "not connected" });
    const r = rig(t);
    const connected = { cloud: { state: "connected", origin: ORIGIN, device_id: r.joinedAs } };
    r.answers["local.status"] = [
      connected,
      { cloud: { state: "revoked", origin: ORIGIN, device_id: "B".repeat(43) } },
      { cloud: { state: "revoked", origin: "https://other.example.test", device_id: r.joinedAs } },
      { cloud: { state: "revoked", origin: ORIGIN, device_id: r.joinedAs } },
    ];
    r.answers["cloud.propose"] = [submitted];
    r.answers["cloud.proposal"] = [{ state: "pending" }, offline()];
    assert.equal(await run(r), 0);
    assert.equal(r.asked.filter((a) => a.op === "local.status").length, 4);
    assert.equal(r.files().cloud, null);
  });

  // Fails if offline answers are asked again without backing off (doubling to 30 s, back to the
  // poll once answered), or without end: past the proposal's expiry (15 minutes and a minute's
  // grace) it stops, saying so, and --timeout ends it sooner. Nothing changed either way.
  it("offline while polling: backed off, and bounded by the proposal's expiry", async (t) => {
    const offline = () => new RequestError({ code: "offline", message: "not connected" });
    const r = rig(t);
    const before = r.files();
    r.answers["cloud.propose"] = [submitted];
    r.answers["cloud.proposal"] = [
      offline(),
      offline(),
      offline(),
      { state: "pending" },
      offline(),
    ];
    let clock = 0;
    const waits: number[] = [];
    const deps = {
      pollMs: 2_000,
      now: () => clock,
      sleep: async (ms: number) => {
        waits.push(ms);
        clock += ms;
        // Without an end it would spin here for ever: fail instead.
        if (clock > 3_600_000 || waits.length > 10_000) throw new Error("still polling");
      },
    };
    await assert.rejects(
      run(r, {}, deps),
      (err: unknown) =>
        err instanceof RequestError &&
        err.code === "offline" &&
        /the time to confirm the revocation is over; nothing changed on this computer/.test(
          err.message,
        ) &&
        /run this again once connected: the computer is then seen revoked/.test(err.message),
    );
    assert.deepEqual(waits.slice(0, 6), [4_000, 8_000, 16_000, 2_000, 4_000, 8_000]);
    assert.ok(Math.max(...waits) === 30_000, "at most 30 s");
    assert.ok(clock >= 16 * 60_000 && clock < 17 * 60_000, `stopped at ${clock} ms`);
    assert.deepEqual(r.files(), before);
    const soon = rig(t);
    soon.answers["cloud.propose"] = [submitted];
    soon.answers["cloud.proposal"] = [offline()];
    clock = 0;
    await assert.rejects(
      run(soon, { timeout: "60" }, deps),
      (err: unknown) =>
        err instanceof RequestError &&
        err.code === "timeout" &&
        /it is not known whether the revocation was confirmed; nothing changed on this computer, the old key stays in use\. Run this again once connected$/.test(
          err.message,
        ),
    );
    assert.ok(clock < 120_000, "--timeout first");
  });

  // Fails if a revocation that cannot be submitted (the local process unreachable, offline,
  // the key refused) is passed over without --force, the message does not point to --force, or
  // with --force the key is not replaced with the loud warning of 8.2.
  it("cannot submit: refused without --force; with it, replaced and warned", async (t) => {
    const unreachable = () => {
      throw new LocalUnavailable("the local process is not running");
    };
    for (const how of ["unreachable", "offline", "not_found"] as const) {
      const make = () => {
        const r = rig(t, how === "unreachable" ? { connect: unreachable as () => never } : {});
        if (how !== "unreachable") {
          r.answers["cloud.propose"] = [new RequestError({ code: how, message: `${how} here` })];
        }
        return r;
      };
      const r = make();
      const before = r.files();
      await assert.rejects(
        run(r),
        (err: unknown) => err instanceof RequestError && /--force/.test(err.message),
        how,
      );
      assert.deepEqual(r.files(), before, how);
      const f = make();
      const keyBefore = f.files().key;
      assert.equal(await run(f, { force: true }), 0, how);
      assert.equal(f.files().cloud, null, how);
      assert.notEqual(f.files().key, keyBefore, `${how}: the key replaced`);
      const warned = f.errors.join("");
      assert.match(warned, /not revoked/, how);
      assert.match(warned, /old private key can still connect/, how);
    }
  });

  // Fails if it is said that whoever has the old key can still connect where the hub itself says that
  // it has no such device (#1197); if that warning is left out when it was said of another device or
  // by another hub; or if without --force the key goes.
  it("--force, the hub not knowing the device: nothing to revoke, no warning", async (t) => {
    const make = (more: object) => {
      const r = rig(t);
      const cloud = { state: "offline", origin: ORIGIN, device_id: r.joinedAs, not_known: true };
      r.answers["local.status"] = [{ cloud: { ...cloud, ...more } }];
      r.answers["cloud.propose"] = [new RequestError({ code: "offline", message: "offline" })];
      return r;
    };
    const r = make({});
    const key = r.files().key;
    assert.equal(await run(r, { force: true }), 0);
    assert.notEqual(r.files().key, key);
    assert.equal(r.files().cloud, null);
    assert.match(
      r.errors.join(""),
      /does not know this computer any more, so there was nothing to revoke on it/,
    );
    assert.doesNotMatch(r.errors.join(""), /WARNING|can still connect/);
    assert.ok(!r.asked.some((a) => a.op === "cloud.propose"));
    for (const other of [
      { not_known: false },
      { origin: "https://other.example" },
      { device_id: "x" },
    ]) {
      const w = make(other);
      assert.equal(await run(w, { force: true }), 0);
      assert.match(w.errors.join(""), /can still connect/, JSON.stringify(other));
    }
    const kept = make({});
    const before = kept.files();
    await assert.rejects(run(kept), /--force/);
    assert.deepEqual(kept.files(), before);
  });

  // Fails if an offline after the proposal went out is reported as not submitted (the local
  // process says it may be there already), or a timeout of the local process or the cloud here
  // gives exit 3 (the command's own wait) instead of 1.
  it("cannot submit: it may be there already; a timeout here is not the wait's", async (t) => {
    const sent = rig(t);
    sent.answers["cloud.propose"] = [
      new RequestError({ code: "offline", message: "no reply in time", sent: true }),
    ];
    await assert.rejects(
      run(sent),
      (err: unknown) =>
        err instanceof RequestError &&
        /may have been submitted already/.test(err.message) &&
        !/could not be submitted/.test(err.message),
    );
    const slow = rig(t);
    slow.answers["cloud.propose"] = [new RequestError({ code: "timeout", message: "slow" })];
    await assert.rejects(
      run(slow),
      (err: unknown) => err instanceof RequestError && err.code !== "timeout",
    );
    // What the local process answers is shown only if it is plain text.
    const odd = rig(t);
    odd.answers["cloud.propose"] = [{ proposal_id: ID, confirm_url: `${URL}\n\u001b[2J` }];
    await assert.rejects(
      run(odd),
      (err: unknown) => err instanceof RequestError && err.code === "internal",
    );
    assert.equal(odd.texts.length, 0, "nothing printed");
  });

  // Fails if --force waits for the confirmation, or does not print the address and the warning.
  it("--force with the proposal submitted: the address printed, not waited for", async (t) => {
    const r = rig(t);
    r.answers["cloud.propose"] = [submitted];
    const keyBefore = r.files().key;
    assert.equal(await run(r, { force: true }), 0);
    assert.notEqual(r.files().key, keyBefore, "the key replaced");
    assert.ok(!r.asked.some((a) => a.op === "cloud.proposal"), "not polled");
    assert.ok(r.texts[0]?.includes(URL));
    // What goes, goes once it is confirmed, and not by now.
    assert.match(
      r.texts[0] ?? "",
      /^The key is replaced now\..* once that is confirmed, its names/,
    );
    assert.match(r.errors.join(""), /old private key can still connect/);
    assert.equal(r.files().cloud, null);
  });

  // Fails if arguments, or a timeout that is not whole seconds, are taken.
  it("its arguments", async (t) => {
    const r = rig(t);
    const cmd = deviceResetKeyCommand();
    await assert.rejects(cmd.run(r.ctx, { values: {}, positionals: ["x"] }), UsageError);
    await assert.rejects(
      cmd.run(r.ctx, { values: { timeout: "-1" }, positionals: [] }),
      UsageError,
    );
    await assert.rejects(
      cmd.run(r.ctx, { values: { timeout: "1.5" }, positionals: [] }),
      UsageError,
    );
    assert.equal(r.asked.length, 0);
  });
});
