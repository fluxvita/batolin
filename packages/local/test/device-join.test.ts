// `batolin device join` (4.13, 5.10): the device code flow and the join key against a fake cloud
// on a loopback address (the cloud's address is https; fetch is pointed at the fake), cloud.json
// as 4.15 gives it, and the wait for local.status's cloud.state (a stub local process). Nothing
// here talks to a real cloud.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { deviceJoinCommand } from "../src/cli/commands/device-join.ts";
import { AbortedError, type Client, RequestError } from "../src/client.ts";
import { cloudAddress } from "../src/cloud/address.ts";
import { CLOUD_FILE } from "../src/cloud/cloud-file.ts";
import { checkCode, deviceNameProblem, joinCloud, type Pending } from "../src/cloud/join.ts";
import { readDeviceKey, thumbprint } from "../src/device-key.ts";
import { prepareHome } from "../src/home.ts";

const ORIGIN = "https://batolin.example.com";
const ADDRESS = cloudAddress(ORIGIN);
const TOKEN = "an-access-token-never-kept-on-disk-0123456789";

type Reply = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

/** A fake cloud: what each endpoint answers, in turn, and what it was asked. */
async function fakeCloud(t: TestContext) {
  const asked: { path: string; form: URLSearchParams; dpop: string | undefined }[] = [];
  const replies: Record<string, Reply[]> = {
    "/oauth/device_authorization": [],
    "/oauth/token": [],
  };
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    for await (const c of req) body += c;
    const path = req.url ?? "";
    asked.push({ path, form: new URLSearchParams(body), dpop: req.headers["dpop"] as string });
    const r = replies[path]?.shift() ?? { status: 500, body: { error: "server_error" } };
    res.writeHead(r.status, { "content-type": "application/json", ...r.headers });
    res.end(JSON.stringify(r.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as AddressInfo).port;
  // The cloud's https address, reached on the loopback.
  const fakeFetch: typeof fetch = (input, init) =>
    fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${port}`), init);
  return { asked, replies, fetch: fakeFetch };
}

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-join-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return prepareHome(join(dir, "home"), undefined, { socket: false }).path;
}

const authorization = (o: Record<string, unknown> = {}): Reply => ({
  status: 200,
  body: {
    device_code: "the-device-code",
    user_code: "BCDF-GHJK",
    verification_uri: `${ORIGIN}/device`,
    verification_uri_complete: `${ORIGIN}/device?user_code=BCDF-GHJK`,
    expires_in: 600,
    interval: 5,
    ...o,
  },
});
const pending = (): Reply => ({ status: 400, body: { error: "authorization_pending" } });
const token = (deviceId: string): Reply => ({
  status: 200,
  body: { access_token: TOKEN, token_type: "DPoP", expires_in: 3600, device_id: deviceId },
});

/** A sleep that waits for nothing, moving a fake clock and recording each wait. */
function clock() {
  let now = 1_800_000_000_000;
  const waits: number[] = [];
  return {
    now: () => now,
    waits,
    sleep: async (ms: number, signal: AbortSignal) => {
      if (signal.aborted) throw new AbortedError("waiting", signal.reason);
      waits.push(ms);
      now += ms;
    },
  };
}

describe("the check code", () => {
  // Fails if the check code is not the thumbprint's first 10 Crockford base32 characters in two
  // groups (vectors computed apart from this code; the cloud's page checks the same ones).
  it("as the cloud's page shows it", () => {
    assert.equal(checkCode("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"), "000G4-0R40M");
    assert.equal(checkCode("__________________________________________8"), "ZZZZZ-ZZZZZ");
    assert.equal(checkCode("3ExETK_6Yg0_EP3s4mqsWqWIQs0kXT7vw9BdhKIRyWE"), "VH648-K5FZ9");
  });

  // Fails if a name the cloud refuses is taken here, or one it takes is refused.
  it("device names as the cloud takes them", () => {
    assert.equal(deviceNameProblem("build-box", "en"), null);
    assert.equal(deviceNameProblem("é".repeat(32), "en"), null, "64 bytes");
    assert.match(deviceNameProblem("", "en") ?? "", /empty/);
    assert.match(deviceNameProblem(`${"é".repeat(32)}x`, "en") ?? "", /64 bytes/);
    assert.match(deviceNameProblem("lap​top", "en") ?? "", /not seen/);
  });
});

describe("joinCloud", () => {
  // Fails if the device code flow does not ask with this device's public key and name, show
  // the person the user code, the address and this device's check code, poll with client_id
  // (the interval growing after slow_down), and write cloud.json (0600) with no token on disk.
  it("the device code flow: shown, polled, recorded", async (t) => {
    const cloud = await fakeCloud(t);
    const dir = home(t);
    const c = clock();
    const shown: Pending[] = [];
    // The key is made by joinCloud; its thumbprint is known once it is.
    cloud.replies["/oauth/device_authorization"]?.push(authorization());
    cloud.replies["/oauth/token"]?.push(pending(), { status: 400, body: { error: "slow_down" } });
    const pendingToken: Reply = { status: 0, body: {} };
    cloud.replies["/oauth/token"]?.push(pendingToken);
    const joined = joinCloud({
      home: dir,
      address: ADDRESS,
      name: "build-box",
      joinKey: null,
      language: "en" as const,
      signal: new AbortController().signal,
      onPending: (p) => {
        shown.push(p);
        const key = readDeviceKey(dir);
        assert.equal(key.kind, "present");
        if (key.kind === "present") Object.assign(pendingToken, token(key.key.thumbprint));
      },
      fetch: cloud.fetch,
      now: c.now,
      sleep: c.sleep,
    });
    const result = await joined;
    const key = readDeviceKey(dir);
    assert.ok(key.kind === "present");
    const id = key.key.thumbprint;
    assert.equal(result.already, false);
    assert.deepEqual(result.file, {
      origin: ORIGIN,
      device_id: id,
      device_name: "build-box",
    });
    const first = cloud.asked[0];
    assert.equal(first?.path, "/oauth/device_authorization");
    assert.equal(first?.form.get("client_id"), "batolin");
    assert.equal(first?.form.get("device_name"), "build-box");
    const jwk = JSON.parse(first?.form.get("device_jwk") ?? "{}");
    assert.equal(thumbprint(jwk), id, "the device's own public key");
    assert.equal("d" in jwk, false, "never its private part");
    assert.ok(first?.dpop, "with a DPoP proof");
    assert.deepEqual(shown, [
      {
        user_code: "BCDF-GHJK",
        verification_uri: `${ORIGIN}/device`,
        verification_uri_complete: `${ORIGIN}/device?user_code=BCDF-GHJK`,
        check_code: checkCode(id),
        expires_in: 600,
      },
    ]);
    const polls = cloud.asked.filter((a) => a.path === "/oauth/token");
    assert.equal(polls.length, 3);
    for (const p of polls) {
      assert.equal(p.form.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
      assert.equal(p.form.get("device_code"), "the-device-code");
      assert.equal(p.form.get("client_id"), "batolin");
    }
    assert.deepEqual(c.waits, [5000, 5000, 10_000], "5 s, then 10 s after slow_down");
    const file = join(dir, CLOUD_FILE);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, ...result.file });
    for (const name of readdirSync(dir)) {
      assert.ok(!readFileSync(join(dir, name), "utf8").includes(TOKEN), `no token in ${name}`);
    }
  });

  // Fails if a refusal does not end the flow with the cloud's code and reason, writes
  // cloud.json, or the flow outlasts its code.
  it("refused, or past its code: an error with the cloud's reason; nothing written", async (t) => {
    for (const [what, reply, code] of [
      [
        "access_denied, failed",
        { status: 400, body: { error: "access_denied", batolin_error: "not_allowed" } },
        "access_denied",
      ],
      ["expired_token", { status: 400, body: { error: "expired_token" } }, "expired_token"],
    ] as const) {
      const cloud = await fakeCloud(t);
      const dir = home(t);
      const c = clock();
      cloud.replies["/oauth/device_authorization"]?.push(authorization());
      cloud.replies["/oauth/token"]?.push(reply);
      await assert.rejects(
        joinCloud({
          home: dir,
          address: ADDRESS,
          name: "x",
          joinKey: null,
          language: "en" as const,
          signal: new AbortController().signal,
          onPending: () => {},
          fetch: cloud.fetch,
          now: c.now,
          sleep: c.sleep,
        }),
        (err: unknown) =>
          err instanceof RequestError &&
          err.code === code &&
          (code !== "access_denied" || err.details["batolin_error"] === "not_allowed"),
        what,
      );
      assert.throws(() => statSync(join(dir, CLOUD_FILE)), what);
    }
    // The cloud keeps saying pending past the code's life: the device stops.
    const cloud = await fakeCloud(t);
    const dir = home(t);
    const c = clock();
    cloud.replies["/oauth/device_authorization"]?.push(
      authorization({ expires_in: 12, interval: 5 }),
    );
    cloud.replies["/oauth/token"]?.push(pending(), pending(), pending());
    await assert.rejects(
      joinCloud({
        home: dir,
        address: ADDRESS,
        name: "x",
        joinKey: null,
        language: "en" as const,
        signal: new AbortController().signal,
        onPending: () => {},
        fetch: cloud.fetch,
        now: c.now,
        sleep: c.sleep,
      }),
      (err: unknown) => err instanceof RequestError && err.code === "expired_token",
    );
    // A refused device_authorization (over its limit): its code and Retry-After.
    const limited = await fakeCloud(t);
    limited.replies["/oauth/device_authorization"]?.push({
      status: 429,
      body: { error: "temporarily_unavailable", batolin_error: "limit_reached" },
      headers: { "retry-after": "60" },
    });
    await assert.rejects(
      joinCloud({
        home: home(t),
        address: ADDRESS,
        name: "x",
        joinKey: null,
        language: "en" as const,
        signal: new AbortController().signal,
        onPending: () => assert.fail("not pending"),
        fetch: limited.fetch,
      }),
      (err: unknown) =>
        err instanceof RequestError &&
        err.code === "temporarily_unavailable" &&
        err.details["batolin_error"] === "limit_reached" &&
        err.details["retry_after"] === 60,
    );
  });

  // Fails if a join key is not redeemed with this device's key and name in one request, or its
  // refusal is not reported with the cloud's reason.
  it("a join key: redeemed at once", async (t) => {
    const cloud = await fakeCloud(t);
    const dir = home(t);
    const c = clock();
    // The answer names the device the key is made for: known only once made, so made first.
    const made = await import("../src/device-key.ts").then((m) => m.deviceKey(dir));
    cloud.replies["/oauth/token"]?.push(token(made.thumbprint));
    const result = await joinCloud({
      home: dir,
      address: ADDRESS,
      name: "ci-runner",
      joinKey: "bjk_the-key",
      language: "en" as const,
      signal: new AbortController().signal,
      onPending: () => assert.fail("no user code with a join key"),
      fetch: cloud.fetch,
      now: c.now,
      sleep: c.sleep,
    });
    assert.equal(result.file.device_id, made.thumbprint);
    assert.equal(cloud.asked.length, 1);
    const form = cloud.asked[0]?.form;
    assert.equal(form?.get("grant_type"), "urn:batolin:params:oauth:grant-type:join_key");
    assert.equal(form?.get("join_key"), "bjk_the-key");
    assert.equal(form?.get("device_name"), "ci-runner");
    assert.equal(thumbprint(JSON.parse(form?.get("device_jwk") ?? "{}")), made.thumbprint);
    // Refused: the cloud's code and reason.
    const other = await fakeCloud(t);
    other.replies["/oauth/token"]?.push({
      status: 400,
      body: { error: "access_denied", batolin_error: "revoked" },
    });
    await assert.rejects(
      joinCloud({
        home: home(t),
        address: ADDRESS,
        name: "x",
        joinKey: "bjk_x",
        language: "en" as const,
        signal: new AbortController().signal,
        onPending: () => {},
        fetch: other.fetch,
      }),
      (err: unknown) => err instanceof RequestError && err.details["batolin_error"] === "revoked",
    );
  });

  // Fails if a device registered with this cloud asks again, or one registered with another
  // cloud (or under another key) is let join a second.
  it("cloud.json there: this cloud and key, nothing asked; else refused", async (t) => {
    const cloud = await fakeCloud(t);
    const dir = home(t);
    const made = await import("../src/device-key.ts").then((m) => m.deviceKey(dir));
    cloud.replies["/oauth/token"]?.push(token(made.thumbprint));
    const base = {
      home: dir,
      name: "x",
      joinKey: "bjk_x",
      language: "en" as const,
      signal: new AbortController().signal,
      onPending: () => {},
      fetch: cloud.fetch,
    };
    await joinCloud({ ...base, address: ADDRESS });
    const again = await joinCloud({ ...base, address: ADDRESS });
    assert.equal(again.already, true);
    assert.equal(cloud.asked.length, 1, "nothing asked the second time");
    await assert.rejects(
      joinCloud({ ...base, address: cloudAddress("https://other.example.com") }),
      (err: unknown) => err instanceof RequestError && err.code === "not_allowed",
    );
  });

  // Fails if an interrupt while waiting for the confirmation does not stop the flow, or leaves
  // cloud.json behind.
  it("interrupted while waiting: stopped, nothing written", async (t) => {
    const cloud = await fakeCloud(t);
    const dir = home(t);
    const c = clock();
    const stop = new AbortController();
    cloud.replies["/oauth/device_authorization"]?.push(authorization());
    await assert.rejects(
      joinCloud({
        home: dir,
        address: ADDRESS,
        name: "x",
        joinKey: null,
        language: "en" as const,
        signal: stop.signal,
        onPending: () => stop.abort(),
        fetch: cloud.fetch,
        now: c.now,
        sleep: c.sleep,
      }),
      AbortedError,
    );
    assert.throws(() => statSync(join(dir, CLOUD_FILE)));
  });
});

describe("batolin device join", () => {
  /** A command context on a fresh data directory, with a stub local process for local.status. */
  function context(t: TestContext, states: string[], stdin = "") {
    const dir = mkdtempSync(join(tmpdir(), "bl-joincmd-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const out: unknown[] = [];
    const texts: string[] = [];
    const errors: string[] = [];
    const stop = new AbortController();
    const input = new PassThrough();
    input.end(stdin);
    const ctx: CommandContext = {
      env: { BATOLIN_HOME: join(dir, "home") },
      stdin: input,
      stdout: new PassThrough(),
      stderr: Object.assign(new PassThrough(), {
        write: (s: string) => {
          errors.push(s);
          return true;
        },
      }) as unknown as CommandContext["stderr"],
      signal: stop.signal,
      json: true,
      language: async () => "en",
      connect: async () =>
        ({
          request: async (op: string, _p: unknown, o: { signal?: AbortSignal } = {}) => {
            assert.equal(op, "local.status");
            assert.ok(o.signal, "local.status asked with the command's signal");
            if (o.signal.aborted) throw new AbortedError("local.status", o.signal.reason);
            const state = states.length > 1 ? states.shift() : states[0];
            const file = join(ctx.env["BATOLIN_HOME"] as string, "cloud.json");
            const { device_id } = JSON.parse(readFileSync(file, "utf8")) as { device_id: string };
            const cloud = { state, origin: ORIGIN, device_id };
            // Of the registration before: the new one is not read yet.
            if (state === "before") {
              return { cloud: { ...cloud, state: "revoked", device_id: "x", not_known: true } };
            }
            return {
              cloud:
                state === "not_known" ? { ...cloud, state: "offline", not_known: true } : cloud,
            };
          },
        }) as unknown as Client,
      emit: (result, text) => {
        out.push(result);
        texts.push(text());
      },
      readStdin: async () => stdin,
    };
    return { ctx, out, texts, errors, stop, home: join(dir, "home") };
  }

  // Fails if the command takes what it must refuse: an http address, a join key on the command
  // line, an empty one on standard input, a name the cloud would refuse.
  it("its arguments", async (t) => {
    const cmd = deviceJoinCommand();
    const run = (ctx: CommandContext, values: Record<string, string>, positionals: string[]) =>
      cmd.run(ctx, { values, positionals });
    const { ctx } = context(t, ["connected"]);
    await assert.rejects(run(ctx, {}, []), /takes the cloud's address/);
    await assert.rejects(run(ctx, {}, ["http://batolin.example.com"]), /https/);
    await assert.rejects(run(ctx, { "join-key": "bjk_x" }, [ORIGIN]), /standard input/);
    await assert.rejects(run(ctx, { name: "lap​top" }, [ORIGIN]), /not seen/);
    await assert.rejects(run(ctx, { timeout: "1.5" }, [ORIGIN]), /whole seconds/);
    const empty = context(t, ["connected"], "\n").ctx;
    await assert.rejects(run(empty, { "join-key": "-" }, [ORIGIN]), /no join key/);
  });

  // Fails if the command reports success before local.status says connected, does not give up
  // at once on a state that never connects, or does not time out (exit 3) otherwise.
  it("waits for cloud.state connected", async (t) => {
    const cloud = await fakeCloud(t);
    const deps = { fetch: cloud.fetch, statusPollMs: 1 };
    const ok = context(t, ["none", "connecting", "connected"], "bjk_key\n");
    const made = await import("../src/device-key.ts").then((m) =>
      m.deviceKey(prepareHome(ok.home, undefined, { socket: false }).path),
    );
    cloud.replies["/oauth/token"]?.push(token(made.thumbprint));
    const cmd = deviceJoinCommand(deps);
    assert.equal(
      await cmd.run(ok.ctx, { values: { "join-key": "-", name: "ci" }, positionals: [ORIGIN] }),
      0,
    );
    assert.deepEqual(ok.out.at(-1), {
      state: "connected",
      origin: ORIGIN,
      device_id: made.thumbprint,
      device_name: "ci",
    });
    assert.equal(cloud.asked[0]?.form.get("join_key"), "bjk_key", "read from standard input");
    // Only the line's end is taken off (4.13).
    const crlf = context(t, ["connected"], " bjk_spaced\r\n");
    let seen = "";
    await deviceJoinCommand({
      fetch: async (_input, init) => {
        seen = new URLSearchParams(String(init?.body)).get("join_key") ?? "";
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      },
    })
      .run(crlf.ctx, { values: { "join-key": "-" }, positionals: [ORIGIN] })
      .catch(() => {});
    assert.equal(seen, " bjk_spaced", "a CRLF line end off, nothing else");
    // Joined already: a state that never connects ends it at once, saying so.
    const revoked = context(t, ["revoked"]);
    revoked.ctx.env = ok.ctx.env;
    await assert.rejects(
      cmd.run(revoked.ctx, { values: {}, positionals: [ORIGIN] }),
      (err: unknown) => err instanceof RequestError && err.code === "revoked",
    );
    // Nor is a hub waited for that has no such device: said as it is, with what to do.
    const unknown = context(t, ["connecting", "not_known"]);
    unknown.ctx.env = ok.ctx.env;
    await assert.rejects(
      cmd.run(unknown.ctx, { values: {}, positionals: [ORIGIN] }),
      (err: unknown) =>
        err instanceof RequestError && /does not know this computer/.test(err.message),
    );
    // Fails too if what is said of the device registered here before is taken for this one's.
    const before = context(t, ["before", "connected"]);
    before.ctx.env = ok.ctx.env;
    assert.equal(await cmd.run(before.ctx, { values: {}, positionals: [ORIGIN] }), 0);
    // Never connecting: a timeout.
    const slow = context(t, ["connecting"]);
    slow.ctx.env = ok.ctx.env;
    await assert.rejects(
      cmd.run(slow.ctx, { values: { timeout: "1" }, positionals: [ORIGIN] }),
      (err: unknown) => err instanceof RequestError && err.code === "timeout",
    );
  });

  /** A cloud that asks the person, says pending once, then gives this device's token. */
  async function approving(t: TestContext, o: Record<string, unknown> = {}) {
    const cloud = await fakeCloud(t);
    cloud.replies["/oauth/device_authorization"]?.push(authorization(o));
    return cloud;
  }

  // Fails if any state after which the device never connects is waited on to the timeout, or
  // replaced does not point to batolin device connect.
  it("gives up at once on not_admitted, reregister_required and replaced", async (t) => {
    const cloud = await fakeCloud(t);
    const cmd = deviceJoinCommand({ fetch: cloud.fetch, statusPollMs: 1 });
    const first = context(t, ["connected"], "bjk_k\n");
    const made = await import("../src/device-key.ts").then((m) =>
      m.deviceKey(prepareHome(first.home, undefined, { socket: false }).path),
    );
    cloud.replies["/oauth/token"]?.push(token(made.thumbprint));
    await cmd.run(first.ctx, { values: { "join-key": "-" }, positionals: [ORIGIN] });
    for (const [state, hint] of [
      ["not_admitted", /admission list/],
      ["reregister_required", /register again/],
      ["replaced", /batolin device connect/],
    ] as const) {
      const c = context(t, [state]);
      c.ctx.env = first.ctx.env;
      await assert.rejects(
        cmd.run(c.ctx, { values: { timeout: "3600" }, positionals: [ORIGIN] }),
        (err: unknown) =>
          err instanceof RequestError && err.code === state && hint.test(err.message),
        state,
      );
    }
    // The timeout says cloud.json is written and the local process goes on.
    const slow = context(t, ["connecting"]);
    slow.ctx.env = first.ctx.env;
    await assert.rejects(
      cmd.run(slow.ctx, { values: { timeout: "1" }, positionals: [ORIGIN] }),
      (err: unknown) =>
        err instanceof RequestError &&
        /cloud\.json is written/.test(err.message) &&
        /keeps trying/.test(err.message),
    );
    // --timeout 0 waits without a limit (4.13, as batolin wait): hours pass, then connected.
    let clockMs = 0;
    const patient = context(t, ["connecting", "connecting", "connecting", "connected"]);
    patient.ctx.env = first.ctx.env;
    const forever = deviceJoinCommand({
      fetch: cloud.fetch,
      statusPollMs: 1,
      now: () => (clockMs += 3_600_000),
    });
    assert.equal(
      await forever.run(patient.ctx, { values: { timeout: "0" }, positionals: [ORIGIN] }),
      0,
    );
  });

  // Fails if an interrupt while waiting for connected is not taken at once (with --timeout 3600
  // it would never end), or the status request does not carry the command's signal.
  it("interrupted while waiting for connected: at once", async (t) => {
    const cloud = await fakeCloud(t);
    const c = context(t, ["connecting"], "bjk_k\n");
    const made = await import("../src/device-key.ts").then((m) =>
      m.deviceKey(prepareHome(c.home, undefined, { socket: false }).path),
    );
    cloud.replies["/oauth/token"]?.push(token(made.thumbprint));
    // Hold setTimeout so the 60 s poll can never fire; only the abort can end the wait.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let polled: () => void = () => {};
    const firstPoll = new Promise<void>((r) => {
      polled = r;
    });
    const baseConnect = c.ctx.connect;
    c.ctx.connect = async () => {
      const client = await baseConnect();
      return {
        request: async (op, params, opts) => {
          const reply = await client.request(op, params, opts);
          polled();
          return reply;
        },
      } as Client;
    };
    try {
      const rejected = assert.rejects(
        deviceJoinCommand({ fetch: cloud.fetch, statusPollMs: 60_000 }).run(c.ctx, {
          values: { "join-key": "-", timeout: "3600" },
          positionals: [ORIGIN],
        }),
        AbortedError,
      );
      await firstPoll;
      await new Promise<void>((r) => setImmediate(r));
      c.stop.abort(new Error("SIGINT"));
      await rejected;
    } finally {
      t.mock.timers.reset();
    }
  });

  // Fails if the text and --json outputs lack what 4.13 lists (the pending line, the check code
  // to compare), or repeat the address when the cloud gives no verification_uri_complete.
  it("what it prints while pending", async (t) => {
    const key = await import("../src/device-key.ts");
    for (const complete of [true, false]) {
      const cloud = await approving(t, complete ? {} : { verification_uri_complete: undefined });
      const c = context(t, ["connected"]);
      const id = key.deviceKey(prepareHome(c.home, undefined, { socket: false }).path).thumbprint;
      cloud.replies["/oauth/token"]?.push(token(id));
      const clk = clock();
      await deviceJoinCommand({
        fetch: cloud.fetch,
        now: clk.now,
        sleep: clk.sleep,
        statusPollMs: 1,
      }).run(c.ctx, { values: { name: "box" }, positionals: [ORIGIN] });
      const pendingLine = c.out[0] as Record<string, unknown>;
      assert.equal(pendingLine["state"], "pending");
      assert.equal(pendingLine["check_code"], checkCode(id));
      assert.equal(pendingLine["user_code"], "BCDF-GHJK");
      assert.equal(typeof pendingLine["expires_in"], "number");
      const text = c.texts[0] ?? "";
      assert.ok(text.includes(checkCode(id)), "the check code in the text");
      assert.match(text, /Check that the page shows this check code/);
      assert.equal(
        text.split(`${ORIGIN}/device`).length - 1,
        complete ? 2 : 1,
        "the address once when that is all",
      );
    }
  });

  // Fails if --name is not trimmed, a join key's input loses more than its line's end, a
  // mistaken address is echoed (it may be a join key), or a different --name on a device joined
  // already is not told to stay the registered one.
  it("the name trimmed; one line end off the key; no echo; the registered name kept", async (t) => {
    const key = await import("../src/device-key.ts");
    const cloud = await fakeCloud(t);
    const c = context(t, ["connected"], "bjk_key\n\n");
    const id = key.deviceKey(prepareHome(c.home, undefined, { socket: false }).path).thumbprint;
    cloud.replies["/oauth/token"]?.push(token(id));
    const cmd = deviceJoinCommand({ fetch: cloud.fetch, statusPollMs: 1 });
    await cmd.run(c.ctx, {
      values: { "join-key": "-", name: "  ci-box  " },
      positionals: [ORIGIN],
    });
    assert.equal(cloud.asked[0]?.form.get("join_key"), "bjk_key\n", "only the last line end");
    assert.equal(cloud.asked[0]?.form.get("device_name"), "ci-box", "trimmed");
    await assert.rejects(
      cmd.run(c.ctx, { values: {}, positionals: ["bjk_a-secret-key"] }),
      (err: unknown) => err instanceof Error && !err.message.includes("bjk_a-secret-key"),
    );
    const again = context(t, ["connected"]);
    again.ctx.env = c.ctx.env;
    await cmd.run(again.ctx, { values: { name: "other" }, positionals: [ORIGIN] });
    assert.ok(again.errors.some((e) => /stays the registered one, “ci-box”/.test(e)));
  });
});

describe("joinCloud, after review", () => {
  // Fails if an interrupt during a poll that the cloud answers with the token still writes
  // cloud.json (4.13: interrupted, nothing written).
  it("interrupted during the poll that brings the token: nothing written", async (t) => {
    const dir = home(t);
    const made = (await import("../src/device-key.ts")).deviceKey(dir);
    const stop = new AbortController();
    const cloud = await fakeCloud(t);
    cloud.replies["/oauth/device_authorization"]?.push(authorization());
    cloud.replies["/oauth/token"]?.push(token(made.thumbprint));
    const c = clock();
    const interrupting: typeof fetch = async (input, init) => {
      const res = await cloud.fetch(input, init);
      if (String(input).endsWith("/oauth/token")) stop.abort(new Error("SIGINT"));
      return res;
    };
    await assert.rejects(
      joinCloud({
        home: dir,
        address: ADDRESS,
        name: "x",
        joinKey: null,
        language: "en" as const,
        signal: stop.signal,
        onPending: () => {},
        fetch: interrupting,
        now: c.now,
        sleep: c.sleep,
      }),
      AbortedError,
    );
    assert.throws(() => statSync(join(dir, CLOUD_FILE)), "nothing written");
  });

  // Fails if cloud.json for this cloud but another key is taken as joined, a refused key file is
  // reported as another registration, invalid_grant keeps the polling going, the cloud's interval
  // is not the one waited, or the cloud's reason is not in the message.
  it("another key; a refused key file; invalid_grant; the cloud's interval; its reason", async (t) => {
    const { writeCloudFile } = await import("../src/cloud/cloud-file.ts");
    const dir = home(t);
    (await import("../src/device-key.ts")).deviceKey(dir);
    writeCloudFile(dir, { origin: ORIGIN, device_id: "A".repeat(43), device_name: "x" });
    const base = {
      address: ADDRESS,
      name: "x",
      joinKey: "bjk_x",
      language: "en" as const,
      onPending: () => {},
    };
    await assert.rejects(
      joinCloud({ ...base, home: dir, signal: new AbortController().signal }),
      (err: unknown) => err instanceof RequestError && err.code === "not_allowed",
      "this cloud, another key",
    );
    const { chmodSync } = await import("node:fs");
    chmodSync(join(dir, "device-key.json"), 0o644);
    await assert.rejects(
      joinCloud({ ...base, home: dir, signal: new AbortController().signal }),
      (err: unknown) =>
        err instanceof RequestError &&
        /device key is refused/.test(err.message) &&
        /doctor/.test(err.message),
    );
    // invalid_grant ends it; the cloud's interval (7 s) is the one waited.
    const cloud = await fakeCloud(t);
    cloud.replies["/oauth/device_authorization"]?.push(authorization({ interval: 7 }));
    cloud.replies["/oauth/token"]?.push(pending(), {
      status: 400,
      body: {
        error: "invalid_grant",
        error_description: "used already",
        batolin_error: "bad_credential",
      },
    });
    const c = clock();
    await assert.rejects(
      joinCloud({
        home: home(t),
        address: ADDRESS,
        name: "x",
        joinKey: null,
        language: "en" as const,
        signal: new AbortController().signal,
        onPending: () => {},
        fetch: cloud.fetch,
        now: c.now,
        sleep: c.sleep,
      }),
      (err: unknown) =>
        err instanceof RequestError &&
        err.code === "invalid_grant" &&
        /used already/.test(err.message) &&
        /bad_credential/.test(err.message),
    );
    assert.deepEqual(
      c.waits,
      [7000, 7000],
      "the cloud's interval, and no poll after invalid_grant",
    );
  });

  // Fails if the real wait cannot be interrupted (every other case gives its own sleep).
  it("the real wait is interrupted at once", async (t) => {
    const { abortableSleep } = await import("../src/cloud/join.ts");
    // Hold setTimeout so the 60 s wait can never finish unless abort interrupts it.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const stop = new AbortController();
      const rejected = assert.rejects(abortableSleep(60_000, stop.signal), AbortedError);
      stop.abort(new Error("SIGINT"));
      await rejected;
      await assert.rejects(abortableSleep(10, stop.signal), AbortedError, "already aborted");
    } finally {
      t.mock.timers.reset();
    }
  });
});
