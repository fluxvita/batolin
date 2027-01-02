import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { encodeFrame } from "@fluxvita/batolin-protocol/frame.ts";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";
import { isCanonicalUlid, isName } from "@fluxvita/batolin-protocol/names.ts";
import { AbortedError, Client, LocalUnavailable, RequestError } from "../src/client.ts";
import { resolveEndpoint, UnsafeHomeError } from "../src/home.ts";
import {
  type Conn,
  Connections,
  type Handlers,
  MAX_IN_FLIGHT,
  READ_PAUSE_BYTES,
  Stream,
} from "../src/local/connections.ts";
import type { LocalProcess, Registry } from "../src/local/process.ts";
import { LocalLog } from "../src/log.ts";
import { ulid } from "../src/ulid.ts";
import {
  alive,
  connect,
  identity,
  inProcess,
  localPids,
  removeTree,
  Sandbox,
  sleep,
  testDeclaration,
  until,
} from "./helpers.ts";

/** A local process started by a real client, and a raw connection to it. */
async function running(t: TestContext): Promise<Sandbox> {
  const sb = new Sandbox(t);
  await sb.hello();
  return sb;
}

/** A local process run inside the test process with test-only handlers, over a real socket. */
async function serve(t: TestContext, extra: Partial<Registry>): Promise<Sandbox> {
  return (await serveLocal(t, extra)).sb;
}

async function serveLocal(
  t: TestContext,
  extra: Partial<Registry>,
): Promise<{ sb: Sandbox; local: LocalProcess }> {
  const sb = new Sandbox(t);
  const local = inProcess(t, sb, extra);
  await local.start(identity(sb.home));
  return { sb, local };
}

/** A request handler that waits until `release()` is called. */
function gated(): { handler: [string, () => Promise<unknown>]; release: () => void } {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  return {
    handler: [
      "test.slow",
      async () => {
        await gate;
        return { done: true };
      },
    ],
    release,
  };
}

/** `promise`, or a rejection after `ms`: a test that would hang fails instead. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`not settled within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Bytes of `frame` as sent, without its newline. */
function size(frame: Record<string, unknown>): number {
  return Buffer.byteLength(encodeFrame(frame)) - 1;
}

describe("hello (4.14, version and handshake)", () => {
  // Fails if the reply's shape, the placeholder caller or the announced limits differ from 4.14.
  it("answers with the version, the caller and the limits", async (t) => {
    const sb = await running(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    assert.deepEqual(await conn.hello({ ignored_field: 1 }), {
      id: null,
      ok: true,
      v: 1,
      caller: { kind: "operator", line: "default" },
      line: "default",
      line_from: "current",
      limits: { frame: 4 * 1024 * 1024, body: 256 * 1024, batch: 1024 * 1024 },
    });
    const other = await sb.raw();
    t.after(() => other.close());
    assert.deepEqual((await other.hello({ line: "ops" }))["caller"], {
      kind: "operator",
      line: "ops",
    });
  });

  // Fails if a malformed or refused hello is accepted, answered with the wrong code, given an
  // id, or leaves the connection open.
  for (const [label, frame, code, message] of [
    ["not hello first", { id: "1", op: "status.get" }, "bad_request", /first frame must be hello/],
    ["an unknown version", { v: 99 }, "unsupported_version", /version 99/],
    ["a version that is not an integer", { v: "1" }, "bad_request", /v must be an integer/],
    ["no client", { client: undefined }, "bad_request", /client.kind/],
    ["an empty client kind", { client: { kind: "" } }, "bad_request", /client.kind/],
    ["a bad pid", { pid: -1 }, "bad_request", /pid/],
    ["a bad session hint", { session_hint: { host: "x" } }, "bad_request", /session_hint/],
    ["a bad line name", { line: "Ops" }, "bad_request", /line must be a name/],
    ["an empty credential", { credential: "" }, "bad_request", /credential/],
    ["an unknown credential", { credential: "c" }, "bad_credential", /credential is not valid/],
    [
      "an adapter with a credential",
      { client: { kind: "adapter" }, adapter: testDeclaration("claude-code"), credential: "c" },
      "bad_request",
      /cannot carry a credential/,
    ],
    [
      "an adapter without its declaration",
      { client: { kind: "adapter" } },
      "bad_request",
      /adapter/,
    ],
    [
      "an adapter whose session_env is not within session_only_env",
      {
        client: { kind: "adapter" },
        adapter: testDeclaration("claude-code", {
          session_env: ["A", "B"],
          session_only_env: ["A"],
        }),
      },
      "bad_request",
      /session_env has "B"/,
    ],
    [
      "an adapter with a malformed session_only_env",
      {
        client: { kind: "adapter" },
        adapter: { ...testDeclaration("claude-code"), session_only_env: [1] },
      },
      "bad_request",
      /session_only_env/,
    ],
    [
      "an adapter with an unknown delivery mode",
      {
        client: { kind: "adapter" },
        adapter: {
          ...testDeclaration("claude-code"),
          default_capabilities: { push: ["now", "later"], take: [], confirms: false },
        },
      },
      "bad_request",
      /"later"/,
    ],
  ] as const) {
    it(`refuses ${label} and disconnects`, async (t) => {
      const sb = await running(t);
      const conn = await sb.raw();
      t.after(() => conn.close());
      let reply: Record<string, unknown>;
      if ("op" in frame) {
        conn.write(`${JSON.stringify(frame)}\n`);
        reply = await conn.next();
      } else {
        reply = await conn.helloReply(frame);
      }
      assert.equal(reply["id"], null);
      assert.equal(reply["ok"], false);
      const error = reply["error"] as Record<string, unknown>;
      assert.equal(error["code"], code);
      assert.match(String(error["message"]), message);
      if (code === "unsupported_version") assert.deepEqual(error["supported"], [1]);
      await until(() => conn.closed);
      assert.ok(alive(sb.localPid()), "the local process keeps running");
    });
  }

  // Fails if a first frame that is not JSON is accepted or does not disconnect.
  it("refuses a first frame that is not a JSON object", async (t) => {
    const sb = await running(t);
    const conn = await sb.raw();
    conn.write("[1]\n");
    assert.equal(((await conn.next())["error"] as Record<string, unknown>)["code"], "bad_request");
    await until(() => conn.closed);
  });
});

describe("requests, replies and errors (4.14)", () => {
  // Fails if a well-formed request for an unknown op is not answered with unknown_op and its id,
  // or a repeated hello is accepted.
  it("answers unknown requests with unknown_op and refuses a second hello", async (t) => {
    const sb = await running(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    const r = await conn.request("no.such.op");
    assert.equal(r["ok"], false);
    assert.equal((r["error"] as Record<string, unknown>)["code"], "unknown_op");
    const again = await conn.request("hello", { v: 1, client: { kind: "test" } });
    assert.equal((again["error"] as Record<string, unknown>)["code"], "bad_request");
    assert.equal(conn.closed, false);
  });

  // Fails if a request without a usable id, or a frame that is not an object, is answered with
  // an id or closes the connection.
  it("answers frames without a usable id with id null and keeps the connection", async (t) => {
    const sb = await running(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    for (const frame of [
      '{"op":"status.get"}',
      '{"id":7,"op":"status.get"}',
      '{"id":"","op":"x"}',
      '"text"',
      "not json",
    ]) {
      conn.write(`${frame}\n`);
      const r = await conn.next();
      assert.equal(r["id"], null, frame);
      assert.equal((r["error"] as Record<string, unknown>)["code"], "bad_request", frame);
    }
    assert.equal((await conn.request("no.such.op"))["ok"], false, "still answering");
    assert.equal(conn.closed, false);
  });

  // Fails if a frame of exactly the limit is refused, or one byte more is accepted without
  // disconnecting.
  it("accepts a 4 MiB frame and refuses a larger one", async (t) => {
    const sb = await running(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    const frame = { id: "big", op: "no.such.op", pad: "" };
    frame.pad = "x".repeat(LIMITS.frame - size(frame));
    assert.equal(size(frame), LIMITS.frame);
    conn.write(encodeFrame(frame));
    const r = await conn.next((f) => f["id"] === "big", 15000);
    assert.equal((r["error"] as Record<string, unknown>)["code"], "unknown_op");
    frame.pad += "x";
    conn.write(encodeFrame(frame));
    const tooLarge = await conn.next((f) => f["id"] === null, 15000);
    assert.equal((tooLarge["error"] as Record<string, unknown>)["code"], "frame_too_large");
    await until(() => conn.closed);
  });

  // Fails if two requests in flight may share an id, or the refusal is paired with the first
  // (the reply carries id null so it cannot be).
  it("refuses an id still in use on the connection", async (t) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const sb = await serve(t, {
      requests: [
        [
          "test.slow",
          async () => {
            await gate;
            return { done: true };
          },
        ],
      ],
    });
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.write(`${JSON.stringify({ id: "same", op: "test.slow" })}\n`);
    await sleep(20);
    conn.write(`${JSON.stringify({ id: "same", op: "test.slow" })}\n`);
    const dup = await conn.next();
    assert.equal(dup["id"], null);
    assert.match(
      String((dup["error"] as Record<string, unknown>)["message"]),
      /"same" is still in use/,
    );
    release();
    assert.deepEqual(await conn.next((f) => f["id"] === "same"), {
      id: "same",
      ok: true,
      result: { done: true },
    });
    // Free again once answered.
    conn.write(`${JSON.stringify({ id: "same", op: "test.slow" })}\n`);
    assert.equal((await conn.next((f) => f["id"] === "same"))["ok"], true);
  });

  // Fails if a ProtocolError's code and extra fields, or an unexpected exception (as internal,
  // without its details), are not carried in the error object.
  it("carries handler errors in the error object", async (t) => {
    const sb = await serve(t, {
      requests: [
        [
          "test.fail",
          () => {
            throw new ProtocolError("not_found", "no such message", { id: "x" });
          },
        ],
        [
          "test.crash",
          () => {
            throw new Error("secret detail");
          },
        ],
      ],
    });
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    assert.deepEqual((await conn.request("test.fail"))["error"], {
      id: "x",
      code: "not_found",
      message: "no such message",
    });
    assert.deepEqual((await conn.request("test.crash"))["error"], {
      code: "internal",
      message: "internal error",
    });
  });
});

describe("streams (4.14)", () => {
  /** Handlers for stream tests; `opened` collects each stream as it opens. */
  function streams(opened: Stream[], policy: "lossy" | "lossless" = "lossy"): Partial<Registry> {
    return {
      streams: [
        [
          "test.ticks",
          {
            policy,
            open: (_ctx, stream) => {
              opened.push(stream);
              stream.emit("tick", { n: 1 });
              stream.emit("tick", { n: 2 });
              return { opened: true };
            },
          },
        ],
        [
          "test.short",
          {
            policy,
            open: (_ctx, stream) => {
              stream.emit("tick", { n: 1 });
              stream.end("done");
              return {};
            },
          },
        ],
      ],
    };
  }

  // Fails if events emitted while opening come before the reply, or end is missing or early.
  it("sends the reply first, then the events, then end", async (t) => {
    const sb = await serve(t, streams([]));
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.write(`${JSON.stringify({ id: "s", op: "test.short" })}\n`);
    const frames = [await conn.next(), await conn.next(), await conn.next()];
    assert.deepEqual(frames, [
      { id: "s", ok: true, result: {} },
      { event: "tick", stream: "s", n: 1 },
      { event: "end", stream: "s", reason: "done" },
    ]);
    // An ended stream frees its id.
    conn.write(`${JSON.stringify({ id: "s", op: "test.short" })}\n`);
    assert.equal((await conn.next((f) => f["id"] === "s"))["ok"], true);
  });

  // Fails if the client API misses events, delivers end as an event, or does not resolve ended.
  it("client: stream events, end and close", async (t) => {
    const opened: Stream[] = [];
    const sb = await serve(t, streams(opened));
    const client = await connect(sb.home, { autospawn: false });
    t.after(() => client.close());
    const events: unknown[] = [];
    const s = await client.stream("test.ticks", {}, (e) => events.push(e));
    assert.deepEqual(s.result, { opened: true });
    await until(() => events.length === 2);
    assert.deepEqual(events, [
      { event: "tick", stream: s.id, n: 1 },
      { event: "tick", stream: s.id, n: 2 },
    ]);
    let closedOnServer = false;
    opened[0]?.onClose(() => {
      closedOnServer = true;
    });
    await s.close();
    assert.equal(closedOnServer, true, "stream.close reached the handler");
    assert.deepEqual(await s.ended, { reason: "closed" });
    opened[0]?.emit("tick", { n: 3 });
    await sleep(50);
    assert.equal(events.length, 2, "no events after close");
    const short = await client.stream("test.short", {}, () => {});
    assert.deepEqual(await short.ended, { reason: "done" });
  });

  // Fails if closing an unknown stream is accepted, or an open stream's id can be reused.
  it("refuses stream.close for an unknown stream and reuse of an open stream's id", async (t) => {
    const sb = await serve(t, streams([]));
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    const r = await conn.request("stream.close", { stream: "nope" });
    assert.equal((r["error"] as Record<string, unknown>)["code"], "bad_request");
    conn.write(`${JSON.stringify({ id: "open", op: "test.ticks" })}\n`);
    await conn.next((f) => f["id"] === "open");
    conn.write(`${JSON.stringify({ id: "open", op: "test.ticks" })}\n`);
    const dup = await conn.next((f) => f["id"] === null);
    assert.equal((dup["error"] as Record<string, unknown>)["code"], "bad_request");
  });

  // Fails if a dropped connection leaves its streams open on the local process's side.
  it("closes a connection's streams when it drops", async (t) => {
    const opened: Stream[] = [];
    const sb = await serve(t, streams(opened));
    const conn = await sb.raw();
    await conn.hello();
    conn.write(`${JSON.stringify({ id: "s", op: "test.ticks" })}\n`);
    await conn.next((f) => f["id"] === "s");
    let closed = false;
    opened[0]?.onClose(() => {
      closed = true;
    });
    conn.close();
    await until(() => closed);
  });

  // Fails if a lossy stream blocks or buffers without bound for a slow reader, or does not
  // report what it dropped with `lost` (and run its onLost) once the reader catches up.
  it("a lossy stream drops events for a slow reader and reports lost", async (t) => {
    const opened: Stream[] = [];
    const sb = await serve(t, streams(opened, "lossy"));
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.write(`${JSON.stringify({ id: "s", op: "test.ticks" })}\n`);
    await conn.next((f) => f["id"] === "s");
    const stream = opened[0] as Stream;
    let lostRan = false;
    stream.onLost(() => {
      lostRan = true;
      stream.emit("current", { value: "now" });
    });
    conn.socket.pause();
    const pad = "x".repeat(1024);
    for (let n = 0; n < 8000; n++) stream.emit("tick", { n, pad });
    conn.socket.resume();
    const lost = await conn.next((f) => f["event"] === "lost", 15000);
    assert.ok((lost["count"] as number) > 0, "some events were dropped");
    await conn.next((f) => f["event"] === "current", 15000);
    assert.equal(lostRan, true);
    assert.equal(conn.closed, false);
  });

  // Fails if a lossless stream drops events, or keeps a reader that has fallen 8 MiB behind.
  it("a lossless stream disconnects a reader that falls too far behind", async (t) => {
    const opened: Stream[] = [];
    const sb = await serve(t, streams(opened, "lossless"));
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.write(`${JSON.stringify({ id: "s", op: "test.ticks" })}\n`);
    await conn.next((f) => f["id"] === "s");
    conn.socket.pause();
    const stream = opened[0] as Stream;
    const pad = "x".repeat(1024);
    for (let n = 0; n < 10_000 && !stream.closed; n++) stream.emit("tick", { n, pad });
    assert.equal(stream.closed, true, "the connection was dropped, closing the stream");
    conn.socket.resume();
    await until(() => conn.closed, 15000);
  });
});

describe("client (4.14)", () => {
  // Fails if the client cannot receive a frame of the full 4 MiB, or pairs replies wrongly.
  it("receives 4 MiB frames and pairs concurrent replies", async (t) => {
    const sb = await serve(t, {
      requests: [
        [
          "test.big",
          () => {
            const reply = { id: "1", ok: true, result: { pad: "" } };
            return { pad: "x".repeat(LIMITS.frame - size(reply)) };
          },
        ],
        ["test.echo", (ctx) => ({ n: ctx.request.frame["n"] })],
      ],
    });
    const client = await connect(sb.home, { autospawn: false });
    t.after(() => client.close());
    const results = await Promise.all([
      client.request("test.echo", { n: 1 }),
      client.request("test.big"),
      client.request("test.echo", { n: 2 }),
    ]);
    assert.deepEqual(results[0], { n: 1 });
    assert.equal(((results[1] as Record<string, string>)["pad"] ?? "").length > 4_000_000, true);
    assert.deepEqual(results[2], { n: 2 });
  });

  // Fails if error replies resolve, lose their code or details, or an oversized request is sent.
  it("rejects with RequestError and refuses to send an oversized request", async (t) => {
    const sb = await running(t);
    const client = await connect(sb.home);
    t.after(() => client.close());
    await assert.rejects(client.request("no.such.op"), (err: unknown) => {
      return err instanceof RequestError && err.code === "unknown_op";
    });
    await assert.rejects(
      client.request("no.such.op", { pad: "x".repeat(LIMITS.frame) }),
      (err: unknown) => err instanceof RequestError && err.code === "frame_too_large",
    );
    assert.equal(
      await client.request("no.such.op").catch((e: RequestError) => e.code),
      "unknown_op",
      "the connection survived",
    );
  });

  // Fails if a refused hello does not reject connect with its code.
  it("rejects connect when hello is refused", async (t) => {
    const sb = await running(t);
    await assert.rejects(
      connect(sb.home, { credential: "c" }),
      (err: unknown) => err instanceof RequestError && err.code === "bad_credential",
    );
  });

  // Fails if hello does not carry the client kind, this process's pid by default, and only the
  // fields given (the library never reads BATOLIN_CREDENTIAL itself); or if it says that it shows
  // the person the hub's notices without being told so: they would be taken, and never read (#1003).
  it("sends hello with the given fields and this process's pid", async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-p-")));
    t.after(() => removeTree(dir));
    const seen: Record<string, unknown>[] = [];
    const fake = createServer((s) => {
      s.once("data", (d) => {
        seen.push(JSON.parse(d.toString().split("\n")[0] as string) as Record<string, unknown>);
        s.end(
          `${JSON.stringify({ id: null, ok: true, v: 1, caller: { kind: "operator", line: "x" }, limits: LIMITS })}\n`,
        );
      });
    });
    await new Promise<void>((r) => fake.listen(join(dir, "batolin.sock"), r));
    t.after(() => fake.close());
    const old = process.env["BATOLIN_CREDENTIAL"];
    process.env["BATOLIN_CREDENTIAL"] = "from-env";
    t.after(() => {
      if (old === undefined) delete process.env["BATOLIN_CREDENTIAL"];
      else process.env["BATOLIN_CREDENTIAL"] = old;
    });
    (await connect(dir, { autospawn: false, line: "ops" })).close();
    (
      await connect(dir, { autospawn: false, pid: null, client: { kind: "hook", version: "9" } })
    ).close();
    (await connect(dir, { autospawn: false, pid: null, notices: true })).close();
    const quiet = { notices: false };
    assert.deepEqual(seen, [
      { op: "hello", v: 1, client: { kind: "test", ...quiet }, pid: process.pid, line: "ops" },
      { op: "hello", v: 1, client: { kind: "hook", version: "9", ...quiet } },
      { op: "hello", v: 1, client: { kind: "test", notices: true } },
    ]);
  });
});

describe("endpoint lookup (4.14)", () => {
  // Fails if the order is not BATOLIN_SOCKET, BATOLIN_HOME, default, or a BATOLIN_SOCKET not
  // named batolin.sock is given a data directory to start a process in.
  it("finds the endpoint in the order of 4.14", () => {
    assert.deepEqual(resolveEndpoint({ BATOLIN_SOCKET: "/a/batolin.sock", BATOLIN_HOME: "/b" }), {
      socket: "/a/batolin.sock",
      home: "/a",
    });
    assert.deepEqual(resolveEndpoint({ BATOLIN_SOCKET: "/a/other.sock" }), {
      socket: "/a/other.sock",
      home: null,
    });
    assert.deepEqual(resolveEndpoint({ BATOLIN_SOCKET: "", BATOLIN_HOME: "/b" }), {
      socket: "/b/batolin.sock",
      home: "/b",
    });
    assert.deepEqual(resolveEndpoint({}), {
      socket: join(homedir(), ".batolin", "batolin.sock"),
      home: join(homedir(), ".batolin"),
    });
  });

  // Fails if a client using BATOLIN_SOCKET skips the directory check, or starts a process for
  // an endpoint that is not batolin.sock in a data directory.
  it("checks BATOLIN_SOCKET's directory and starts a process only for batolin.sock", async (t) => {
    const sb = new Sandbox(t);
    // A decoy BATOLIN_HOME: should the lookup ever ignore BATOLIN_SOCKET, it lands here (and
    // the test fails), never in a default location.
    const decoy = new Sandbox(t);
    const viaSocket = (socket: string) =>
      Client.connect({
        client: { kind: "test" },
        env: { BATOLIN_SOCKET: socket, BATOLIN_HOME: decoy.home },
      });
    const client = await viaSocket(sb.paths.socket);
    client.close();
    assert.deepEqual(localPids(sb.home), [sb.localPid()], "started through BATOLIN_SOCKET");
    const other = new Sandbox(t);
    await assert.rejects(viaSocket(join(other.home, "other.sock")), LocalUnavailable);
    assert.deepEqual(localPids(other.home), [], "nothing started for another file name");
    chmodSync(other.home, 0o777);
    await assert.rejects(viaSocket(join(other.home, "other.sock")), (err: unknown) => {
      return err instanceof UnsafeHomeError && /has mode 0777/.test(err.message);
    });
    chmodSync(other.home, 0o700);
    assert.deepEqual(localPids(decoy.home), [], "the decoy was never used");
  });
});

describe("names (4.14)", () => {
  // Fails if a name outside [a-z0-9_-]{1,64} passes, or a valid one is refused.
  it("validates names", () => {
    for (const ok of ["a", "dev", "seat_1", "x-y", "a".repeat(64)])
      assert.equal(isName(ok), true, ok);
    for (const bad of ["", "Dev", "a.b", "a b", "a".repeat(65), 1, null]) {
      assert.equal(isName(bad), false, String(bad));
    }
  });

  // Fails if a non-canonical ULID (lowercase, wrong length, I/L/O/U, over 128 bits) passes.
  it("validates canonical ULIDs", () => {
    const id = ulid();
    assert.equal(isCanonicalUlid(id), true);
    for (const bad of [
      id.toLowerCase(),
      id.slice(1),
      `${id}0`,
      `8${id.slice(1)}`,
      `${id.slice(0, 25)}I`,
      `${id.slice(0, 25)}U`,
      null,
    ]) {
      assert.equal(isCanonicalUlid(bad), false, String(bad));
    }
  });
});

describe("robustness", () => {
  // Fails if a valid id loses its answer because the rest of the request is malformed.
  it("answers a malformed request with its id when the id is usable", async (t) => {
    const sb = await running(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    for (const [frame, id] of [
      ['{"id":"x","op":5}', "x"],
      ['{"id":"a"}', "a"],
      ['{"id":"e","op":""}', "e"],
    ] as const) {
      conn.write(`${frame}\n`);
      const r = await conn.next();
      assert.equal(r["id"], id, frame);
      assert.equal((r["error"] as Record<string, unknown>)["code"], "bad_request", frame);
    }
  });

  // Fails if a client that never reads its replies makes the local process buffer without
  // bound: reading its requests must pause until the replies drain.
  it("stops reading a client that does not read its replies, and resumes", {
    timeout: 120_000,
  }, async (t) => {
    const { sb, local } = await serveLocal(t, {});
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.socket.pause();
    conn.write('{"id":"N","op":"nope"}\n'.replace("N", "0"));
    // Enough that their replies, all queued, would come to several times what is allowed below,
    // the system's socket buffers aside; more only takes longer.
    const last = 50_000;
    const burst: string[] = [];
    for (let n = 1; n <= last; n++) burst.push(`{"id":"${n}","op":"nope"}\n`);
    conn.write(burst.join(""));
    await until(() => local.connectionStats().some((c) => !c.reading), 30_000);
    // Were it still reading, it would go on queueing meanwhile.
    await sleep(300);
    const [stats] = local.connectionStats();
    assert.ok(stats !== undefined && !stats.reading, "reading is paused");
    assert.ok(stats.queuedBytes < READ_PAUSE_BYTES * 2, `queued ${stats.queuedBytes} bytes`);
    conn.socket.resume();
    await conn.next((f) => f["id"] === String(last), 60_000);
    assert.equal(conn.closed, false);
  });

  // Fails if replies can pile up past the hard cap instead of the connection being dropped.
  it("drops a connection whose queued replies pass the hard cap", async (t) => {
    const { sb, local } = await serveLocal(t, {
      requests: [["test.huge", () => ({ pad: "x".repeat(3 * 1024 * 1024) })]],
    });
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.socket.pause();
    conn.write(Array.from({ length: 8 }, (_, n) => `{"id":"h${n}","op":"test.huge"}\n`).join(""));
    await until(() => local.connectionStats().length === 0, 15000);
    conn.socket.resume();
    await until(() => conn.closed, 15000);
  });

  // Fails if a connection can hold more than MAX_IN_FLIGHT requests and streams at once.
  it("refuses requests past the in-flight cap, with their id", async (t) => {
    const slow = gated();
    const sb = await serve(t, { requests: [slow.handler] });
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    const frames = Array.from(
      { length: MAX_IN_FLIGHT + 1 },
      (_, n) => `{"id":"q${n}","op":"test.slow"}\n`,
    );
    conn.write(frames.join(""));
    const over = await conn.next((f) => f["id"] === `q${MAX_IN_FLIGHT}`);
    assert.equal((over["error"] as Record<string, unknown>)["code"], "bad_request");
    assert.match(String((over["error"] as Record<string, unknown>)["message"]), /in flight/);
    slow.release();
    assert.equal((await conn.next((f) => f["id"] === "q0"))["ok"], true);
  });

  // Fails if a refused hello leaves the connection open on the local process's side while the
  // peer keeps its own side open, or anything is answered after the refusal.
  it("closes a refused connection even when the peer stays half-open", async (t) => {
    const { sb, local } = await serveLocal(t, {});
    const conn = await sb.raw(true);
    t.after(() => conn.close());
    conn.write(
      `${JSON.stringify({ op: "hello", v: 99, client: { kind: "test" } })}\n{"id":"late","op":"x"}\n`,
    );
    await conn.next();
    await until(() => local.connectionStats().length === 0, 3000);
    await sleep(50);
    assert.equal(conn.pendingFrames(), 0, "nothing answered after the refusal");
  });

  // Fails if a connection that never says hello is kept forever.
  it("closes a connection that does not say hello in time", async (t) => {
    const { sb, local } = await serveLocal(t, { helloTimeoutMs: 200 });
    const conn = await sb.raw(true);
    t.after(() => conn.close());
    await until(() => local.connectionStats().length === 1);
    const r = await conn.next(() => true, 3000);
    assert.match(
      String((r["error"] as Record<string, unknown>)["message"]),
      /no hello within 200 ms/,
    );
    await until(() => local.connectionStats().length === 0, 3000);
  });

  // Fails if invalid UTF-8 is silently repaired instead of refused.
  it("refuses frames that are not valid UTF-8", async (t) => {
    const sb = await running(t);
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.socket.write(Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]));
    const r = await conn.next();
    assert.equal(r["id"], null);
    assert.equal((r["error"] as Record<string, unknown>)["code"], "bad_request");
    assert.equal(conn.closed, false);
    // Inside a JSON string: repaired, it would be a valid request (an unknown op).
    conn.socket.write(
      Buffer.concat([Buffer.from('{"id":"u","op":"x'), Buffer.from([0xff]), Buffer.from('"}\n')]),
    );
    const inside = await conn.next();
    assert.equal(inside["id"], null);
    assert.equal((inside["error"] as Record<string, unknown>)["code"], "bad_request");
    const before = await sb.raw();
    before.socket.write(
      Buffer.concat([
        Buffer.from('{"op":"hello","v":1,"client":{"kind":"t'),
        Buffer.from([0xff]),
        Buffer.from('"}}\n'),
      ]),
    );
    assert.equal(
      ((await before.next())["error"] as Record<string, unknown>)["code"],
      "bad_request",
    );
    await until(() => before.closed);
  });

  // Fails if many lossy streams on one connection each add a drain listener (Node warns past 10).
  it("does not add a drain listener per lossy stream", async (t) => {
    const opened: Stream[] = [];
    const sb = await serve(t, {
      streams: [
        [
          "test.ticks",
          {
            policy: "lossy",
            open: (_ctx, stream) => {
              opened.push(stream);
              return {};
            },
          },
        ],
      ],
    });
    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(w.name);
    process.on("warning", onWarning);
    t.after(() => process.off("warning", onWarning));
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    for (let n = 0; n < 15; n++) {
      conn.write(`{"id":"s${n}","op":"test.ticks"}\n`);
      await conn.next((f) => f["id"] === `s${n}`);
    }
    conn.socket.pause();
    const pad = "x".repeat(4096);
    for (let n = 0; n < 1000; n++) for (const s of opened) s.emit("tick", { n, pad });
    conn.socket.resume();
    await conn.next((f) => f["event"] === "lost", 15000);
    await sleep(50);
    assert.deepEqual(
      warnings.filter((w) => w === "MaxListenersExceededWarning"),
      [],
    );
  });

  // Fails if a lossless stream is disconnected below its 8 MiB limit.
  it("keeps a lossless stream below 8 MiB queued, without dropping", async (t) => {
    const opened: Stream[] = [];
    const sb = await serve(t, {
      streams: [
        [
          "test.ticks",
          {
            policy: "lossless",
            open: (_ctx, stream) => {
              opened.push(stream);
              return {};
            },
          },
        ],
      ],
    });
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello();
    conn.write('{"id":"s","op":"test.ticks"}\n');
    await conn.next((f) => f["id"] === "s");
    conn.socket.pause();
    const stream = opened[0] as Stream;
    const pad = "x".repeat(1024);
    // 6 MiB: below 4.14's 8 MiB (written out, not taken from the constant under test).
    const count = Math.floor((6 * 1024 * 1024) / 1100);
    for (let n = 0; n < count; n++) stream.emit("tick", { n, pad });
    assert.equal(stream.closed, false, "not disconnected below the limit");
    conn.socket.resume();
    await conn.next((f) => f["event"] === "tick" && f["n"] === count - 1, 30000);
    assert.equal(conn.closed, false);
  });

  // Fails if the client delivers stream events before stream() has resolved.
  it("client: no event before stream() resolves", async (t) => {
    const sb = await serve(t, {
      streams: [
        [
          "test.short",
          {
            policy: "lossy",
            open: (_ctx, stream) => {
              stream.emit("tick", { n: 1 });
              stream.emit("tick", { n: 2 });
              stream.end("done");
              return {};
            },
          },
        ],
      ],
    });
    const client = await connect(sb.home, { autospawn: false });
    t.after(() => client.close());
    let resolved = false;
    const seen: unknown[] = [];
    const s = await client.stream("test.short", {}, (e) => {
      assert.equal(resolved, true, "event before stream() resolved");
      seen.push(e["n"]);
    });
    resolved = true;
    assert.deepEqual(await s.ended, { reason: "done" });
    assert.deepEqual(seen, [1, 2], "all events, in order, before end");
  });

  // Fails if a pending request or an open stream is left hanging when the connection drops.
  it("client: pending requests reject and streams end when the connection drops", async (t) => {
    const slow = gated();
    const { sb, local } = await serveLocal(t, {
      requests: [slow.handler],
      streams: [["test.ticks", { policy: "lossy", open: () => ({}) }]],
    });
    const client = await connect(sb.home, { autospawn: false });
    const s = await client.stream("test.ticks", {}, () => {});
    const pending = client.request("test.slow");
    await sleep(20);
    local.stop();
    await assert.rejects(within(pending, 3000), LocalUnavailable);
    assert.deepEqual(await within(s.ended, 3000), { reason: "connection lost" });
    slow.release();
  });

  // Fails if the client ignores the frame limit hello announced, or accepts malformed limits.
  it("client: uses the announced frame limit and refuses malformed limits", async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-p-")));
    t.after(() => removeTree(dir));
    let limits: unknown = { frame: 1024, body: 512, batch: 512 };
    const fake = createServer((s) => {
      s.once("data", () => {
        s.write(
          `${JSON.stringify({ id: null, ok: true, v: 1, caller: { kind: "operator", line: "x" }, limits })}\n`,
        );
      });
    });
    await new Promise<void>((r) => fake.listen(join(dir, "batolin.sock"), r));
    t.after(() => fake.close());
    const client = await connect(dir, { autospawn: false });
    t.after(() => client.close());
    assert.deepEqual(client.limits, { frame: 1024, body: 512, batch: 512 });
    await assert.rejects(
      within(client.request("x", { pad: "y".repeat(2000) }), 3000),
      (err: unknown) => err instanceof RequestError && err.code === "frame_too_large",
    );
    limits = { frame: -1, body: 1, batch: 1 };
    await assert.rejects(connect(dir, { autospawn: false }), /malformed hello reply/);
  });
});

describe("client: cancelling with an AbortSignal", () => {
  /** A server that accepts connections and never answers; counts them and their closes. */
  async function silent(
    t: TestContext,
  ): Promise<{ dir: string; accepted: () => number; closed: () => number }> {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-a-")));
    t.after(() => removeTree(dir));
    let accepted = 0;
    let closed = 0;
    const server = createServer((s) => {
      accepted++;
      s.resume(); // read (and discard) so the peer's close is seen
      s.on("close", () => {
        closed++;
      });
    });
    await new Promise<void>((r) => server.listen(join(dir, "batolin.sock"), r));
    t.after(() => server.close());
    return { dir, accepted: () => accepted, closed: () => closed };
  }

  const isAbort = (err: unknown) => err instanceof AbortedError && err.name === "AbortError";

  // Fails if a connect whose hello is never answered cannot be cancelled, or the socket is
  // left open on the other side after the abort.
  it("aborts a connect waiting for hello and closes the socket", async (t) => {
    const server = await silent(t);
    const ac = new AbortController();
    const connecting = connect(server.dir, { autospawn: false, signal: ac.signal });
    const rejected = assert.rejects(connecting, isAbort);
    await until(() => server.accepted() === 1, 3000);
    ac.abort();
    await rejected;
    await until(() => server.closed() === 1, 3000);
  });

  // Fails if an already aborted signal still connects.
  it("does not connect with a signal that is already aborted", async (t) => {
    const server = await silent(t);
    const ac = new AbortController();
    ac.abort(new Error("cancelled by the caller"));
    await assert.rejects(
      connect(server.dir, { autospawn: false, signal: ac.signal }),
      (err: unknown) => {
        return isAbort(err) && (err as Error).cause instanceof Error;
      },
    );
    await sleep(50);
    assert.equal(server.accepted(), 0);
  });

  // Fails if an aborted request keeps waiting, or the connection stays usable as if the
  // request were cancelled on its own (the protocol cannot cancel one request).
  it("aborts a waiting request by closing the connection", async (t) => {
    const slow = gated();
    const sb = await serve(t, {
      requests: [slow.handler],
      streams: [
        [
          "test.slowstream",
          {
            policy: "lossy",
            open: async () => {
              await new Promise(() => {});
            },
          },
        ],
      ],
    });
    t.after(() => slow.release());
    const client = await connect(sb.home, { autospawn: false });
    // An already aborted signal: rejected without sending, and the connection stays usable.
    await assert.rejects(
      client.request("no.such.op", {}, { signal: AbortSignal.abort() }),
      isAbort,
    );
    await assert.rejects(client.request("no.such.op"), (err: unknown) => {
      return err instanceof RequestError && err.code === "unknown_op";
    });
    const ac = new AbortController();
    const aborted = client.request("test.slow", {}, { signal: ac.signal });
    const other = client.request("test.slow");
    await sleep(20);
    ac.abort();
    await assert.rejects(within(aborted, 2000), isAbort);
    await assert.rejects(within(other, 2000), LocalUnavailable);
    await assert.rejects(client.request("test.slow"), LocalUnavailable);
    const again = await connect(sb.home, { autospawn: false });
    t.after(() => again.close());
    await assert.rejects(
      within(
        again.stream("test.slowstream", {}, () => {}, { signal: AbortSignal.timeout(100) }),
        2000,
      ),
      isAbort,
    );
  });
});

describe("a stream event whose writing is known (4.14 deliver)", () => {
  /** A lossless stream over a fake connection whose writes succeed. */
  function stream() {
    const conn = {
      socket: { writableLength: 0, destroy: () => {} },
      streams: new Map(),
      pending: new Set(),
    } as unknown as Conn;
    const sent: string[] = [];
    const s = new Stream("s1", conn, "lossless", (_c, frame, written) => {
      sent.push(String(frame["event"]));
      written?.(true);
    });
    return { s, sent };
  }

  // Fails if one emitted before the stream opens is dropped or told written before it is, or
  // one whose stream closed before it opened is never told.
  it("waits for the stream to open; told false if it closes first", () => {
    const a = stream();
    const told: boolean[] = [];
    a.s.emitWritten("deliver", {}, (ok) => told.push(ok));
    assert.deepEqual(told, [], "not yet: the stream is not open");
    a.s.opened();
    assert.deepEqual(told, [true]);
    assert.deepEqual(a.sent, ["deliver"]);
    const b = stream();
    const toldB: boolean[] = [];
    b.s.emitWritten("deliver", {}, (ok) => toldB.push(ok));
    b.s.emit("other");
    b.s.close();
    assert.deepEqual(toldB, [false]);
    b.s.opened();
    assert.deepEqual(b.sent, ["other"], "the others still go out");
  });
});

describe("a frame whose writing is known (4.14 deliver: handed once the socket takes it)", () => {
  // Fails if the writer is told a frame was written before the socket took its bytes, or not
  // told it was not when the socket failed first (the adapter gone before reading it): a push
  // would then be handed although it never reached the adapter. The socket here is a stand-in
  // whose write callbacks the test runs, so nothing depends on the kernel's buffer sizes.
  it("told once the socket has taken it, or failed", () => {
    const pending: ((err?: Error | null) => void)[] = [];
    const socket = {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      write: (_data: unknown, cb?: (err?: Error | null) => void) => {
        if (cb !== undefined) pending.push(cb);
        return true;
      },
      destroy: () => {},
      pause: () => {},
    };
    const conn = { socket, closed: false, reading: true } as unknown as Conn;
    const net = new Connections(
      new LocalLog(join(tmpdir(), "batolin-unused.log")),
      {} as unknown as Handlers,
    );
    const told: boolean[] = [];
    net.send(conn, { event: "deliver" }, (ok) => told.push(ok));
    net.send(conn, { event: "deliver" }, (ok) => told.push(ok));
    assert.deepEqual(told, [], "not yet taken");
    pending[0]?.();
    assert.deepEqual(told, [true]);
    pending[1]?.(new Error("EPIPE"));
    assert.deepEqual(told, [true, false]);
  });
});
