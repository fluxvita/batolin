// `batolin ui` (4.13): through main in-process against a local process in a sandbox. Operators
// only; a port in use exits 1; --no-open prints the address and writes no file; opening the
// browser gives it the launcher file's path only, and the file goes once the token is used;
// the disabled mark is reported, and nothing is forwarded meanwhile. No browser is started:
// the browser command is a stand-in recording its arguments.

import assert from "node:assert/strict";
import { existsSync, writeFileSync as fsWrite, mkdirSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { uiHooks } from "../src/cli/commands/ui.ts";
import { main } from "../src/cli/main.ts";
import { BUILT_IN_SESSION_ENV } from "../src/cli/session-env.ts";
import { DISABLED_FILE } from "../src/home.ts";
import { localParts } from "../src/local/process.ts";
import { type CliBackend, MAX_LINE_CONNECTIONS } from "../src/ui/backend.ts";
import type { UiServer } from "../src/ui/server.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox } from "./helpers.ts";

assertNotRoot();

async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  /** The connections the local process has open now. */
  const conns = () => (local as unknown as { net: { stats(): unknown[] } }).net.stats().length;
  return { sb, env: { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv, conns };
}

/** Runs `batolin ui …` until stop() (its Ctrl-C); the server is handed over once it listens. */
function runUi(t: TestContext, argv: string[], env: NodeJS.ProcessEnv) {
  const stop = new AbortController();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  let resolveServer: (s: UiServer) => void = () => {};
  const listening = new Promise<UiServer>((r) => {
    resolveServer = r;
  });
  let backend: CliBackend | null = null;
  const saved = { ...uiHooks };
  uiHooks.listening = (s, b) => {
    backend = b;
    resolveServer(s);
  };
  t.after(() => {
    Object.assign(uiHooks, saved);
    stop.abort();
  });
  const done = main(["ui", ...argv], {
    env,
    stdin: Readable.from([]),
    stdout,
    stderr,
    signal: stop.signal,
  });
  return {
    done,
    listening,
    stop: () => stop.abort(),
    backend: () => backend as unknown as CliBackend,
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

/** The credential, as the page gets it. */
async function credentialOf(server: UiServer): Promise<string> {
  const url = new URL(server.url);
  const r = await fetch(new URL("session", url), {
    method: "POST",
    headers: { origin: url.origin },
    body: JSON.stringify({ token: url.hash.slice("#token=".length) }),
  });
  return ((await r.json()) as { credential: string }).credential;
}

/** One request of the list, as the page makes it. */
async function api(server: UiServer, credential: string, body: Record<string, unknown>) {
  const url = new URL(server.url);
  const r = await fetch(new URL("api", url), {
    method: "POST",
    headers: { origin: url.origin, authorization: `Bearer ${credential}` },
    body: JSON.stringify(body),
  });
  return (await r.json()) as { ok: boolean; result?: unknown; error?: { code: string } };
}

/** The token exchanged, as the page does. */
async function exchange(server: UiServer): Promise<number> {
  const url = new URL(server.url);
  const token = url.hash.slice("#token=".length);
  const r = await fetch(new URL("session", url), {
    method: "POST",
    headers: { origin: url.origin, "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  return r.status;
}

describe("batolin ui", () => {
  // Fails if a command line with a session's variables runs the interface (a session would get
  // an operator's view in a browser).
  it("in a session: not_allowed, exit 1, nothing listened on", async (t) => {
    const { env } = await serve(t);
    const name = BUILT_IN_SESSION_ENV[0]?.env[0] as string;
    const r = runUi(t, ["--no-open"], { ...env, [name]: "some-session" });
    assert.equal(await r.done, EXIT.error);
    assert.match(r.stderr(), /not_allowed|for operators/);
  });

  // Fails if a --port in use is not an error with exit 1, or --port is not checked.
  it("--port in use: exit 1; a port that is not one: exit 2", async (t) => {
    const { env } = await serve(t);
    const busy = createServer();
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", () => r()));
    t.after(() => busy.close());
    const port = (busy.address() as { port: number }).port;
    const r = runUi(t, ["--no-open", "--port", String(port)], env);
    assert.equal(await r.done, EXIT.error);
    assert.match(r.stderr(), new RegExp(`port ${port} is in use`));
    for (const bad of ["0", "65536", "80x", "-1"]) {
      const b = runUi(t, ["--no-open", "--port", bad], env);
      assert.equal(await b.done, EXIT.usage, bad);
    }
  });

  // Fails if --no-open writes the launcher file or tries a browser, or does not print the
  // address with its token; or Ctrl-C does not end it with 0.
  it("--no-open: the address printed, no file, no browser", async (t) => {
    const { sb, env } = await serve(t);
    const tried: string[] = [];
    const r = runUi(t, ["--no-open"], env);
    uiHooks.run = async (cmd) => {
      tried.push(cmd);
      return { code: 0, stdout: "" };
    };
    const server = await r.listening;
    await new Promise((res) => setImmediate(res));
    assert.ok(r.stdout().includes(server.url), r.stdout());
    assert.equal(existsSync(join(sb.home, "ui")), false);
    assert.deepEqual(tried, []);
    r.stop();
    assert.equal(await r.done, EXIT.ok);
  });

  // Fails if the browser is given anything but the launcher file's path (the token in a
  // command line), the file is not 0600, it stays after the token is used, or the address is
  // printed when the browser opened.
  it("the browser gets the file's path only; the file goes once the token is used", async (t) => {
    const { sb, env } = await serve(t);
    const calls: [string, readonly string[]][] = [];
    uiHooks.browserCommand = async (file) => ({ cmd: "stand-in-browser", args: [file] });
    uiHooks.run = async (cmd, args) => {
      calls.push([cmd, args]);
      return { code: 0, stdout: "" };
    };
    const r = runUi(t, [], env);
    const server = await r.listening;
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(calls.length, 1);
    const [cmd, args] = calls[0] as [string, readonly string[]];
    assert.equal(cmd, "stand-in-browser");
    const token = new URL(server.url).hash.slice("#token=".length);
    assert.ok(!JSON.stringify(calls).includes(token), "no token in the command line");
    const file = args[0] as string;
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!r.stdout().includes(token), "the address is not printed");
    assert.equal(await exchange(server), 200);
    assert.equal(existsSync(file), false, "gone once used");
    r.stop();
    assert.equal(await r.done, EXIT.ok);
    assert.deepEqual(readdirSync(join(sb.home, "ui")), []);
  });

  // Fails if a browser that cannot be started leaves the file behind, or the address is not
  // printed for the person to open.
  it("no browser: the address printed, no file left", async (t) => {
    const { sb, env } = await serve(t);
    uiHooks.browserCommand = async () => null;
    const r = runUi(t, [], env);
    const server = await r.listening;
    await new Promise((res) => setTimeout(res, 50));
    assert.ok(r.stdout().includes(server.url));
    assert.match(r.stdout(), /could not open a browser/);
    assert.deepEqual(readdirSync(join(sb.home, "ui")), []);
    r.stop();
    await r.done;
  });

  // Fails if, with the disabled mark, the interface does not say so, or forwards a request.
  it("disabled: the state says so, nothing forwarded", async (t) => {
    const { sb, env } = await serve(t);
    fsWrite(join(sb.home, DISABLED_FILE), "", { mode: 0o600 });
    const r = runUi(t, ["--no-open"], env);
    const server = await r.listening;
    const url = new URL(server.url);
    const token = url.hash.slice("#token=".length);
    const s = await fetch(new URL("session", url), {
      method: "POST",
      headers: { origin: url.origin },
      body: JSON.stringify({ token }),
    });
    const { credential } = (await s.json()) as { credential: string };
    const api = await fetch(new URL("api", url), {
      method: "POST",
      headers: { origin: url.origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({ op: "line.list" }),
    });
    assert.equal(api.status, 503);
    assert.deepEqual(await api.json(), { ok: false, error: { code: "disabled" } });
    r.stop();
    await r.done;
  });

  // Fails if doctor's connections to the local process are kept (each run would leave one
  // open until batolin ui exits), or they are this command's own (kept the same way).
  it("doctor ten times: no connection kept", async (t) => {
    const { env, conns } = await serve(t);
    const r = runUi(t, ["--no-open"], env);
    const server = await r.listening;
    const credential = await credentialOf(server);
    const before = conns();
    for (let i = 0; i < 10; i++) {
      const d = await api(server, credential, { op: "doctor" });
      assert.equal(d.ok, true, JSON.stringify(d));
    }
    // The closes reach the local process a moment later.
    for (let i = 0; i < 100 && conns() > before; i++)
      await new Promise((res) => setTimeout(res, 10));
    assert.equal(conns(), before, "the local process has as many connections as before");
    assert.equal(r.backend().openConnections, 1);
    r.stop();
    await r.done;
  });

  // Fails if a line that is not on this device gets a connection (every name asked would add
  // one), or the connections for lines are not capped.
  // It starts one connection after another: some 6 s, and on a computer five times slower all of the
  // time a test has by default.
  it("line connections: only for lines there, at most MAX_LINE_CONNECTIONS", {
    timeout: 120_000,
  }, async (t) => {
    const { sb, env } = await serve(t);
    const names = Array.from({ length: MAX_LINE_CONNECTIONS + 3 }, (_, i) => `l${i}`);
    for (const n of names) mkdirSync(join(sb.home, "lines", n), { recursive: true, mode: 0o700 });
    const r = runUi(t, ["--no-open"], env);
    const server = await r.listening;
    const credential = await credentialOf(server);
    const none = await api(server, credential, { op: "status.get", line: "nosuch" });
    assert.deepEqual([none.ok, none.error?.code], [false, "unknown_name"]);
    assert.equal(r.backend().openConnections, 1, "no connection for a line not there");
    const ask = async (line: string) => {
      const g = await api(server, credential, { op: "status.get", line });
      assert.equal(g.ok, true, `${line}: ${JSON.stringify(g)}`);
      assert.ok(r.backend().openConnections <= 1 + MAX_LINE_CONNECTIONS);
    };
    // Up to the cap side by side (one after another they take most of the time a test has, on a
    // busy computer all of it), then past it one at a time.
    await Promise.all(names.slice(0, MAX_LINE_CONNECTIONS).map(ask));
    assert.equal(r.backend().openConnections, 1 + MAX_LINE_CONNECTIONS);
    for (const line of names.slice(MAX_LINE_CONNECTIONS)) await ask(line);
    assert.equal(r.backend().openConnections, 1 + MAX_LINE_CONNECTIONS);
    r.stop();
    await r.done;
  });
});
