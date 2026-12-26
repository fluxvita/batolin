// What OpenCode has, asked of one server of its own (decision 0027), with a stand-in program for
// OpenCode. No real host is ever run.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { promisify } from "node:util";
import { looking } from "../src/adapters/opencode/look.ts";

interface Server {
  /** What it answers, by path; a number is an error's status. */
  has?: Record<string, unknown>;
  /** How often its plugins are asked for before they are there. */
  after?: number;
  /** Its first line, instead of where it listens. */
  says?: string;
  /** It does not end with its input. */
  stays?: boolean;
}

const HAS = {
  "/api/plugin": [{ id: "one" }],
  "/api/config": [{ info: {} }],
  "/api/agent": [{ id: "build" }],
  "/api/integration": [
    { id: "opencode", connections: [] },
    { id: "opencode-go", connections: [{ type: "credential" }] },
  ],
};

function program(t: TestContext, s: Server = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "bl-opencode-look-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const exe = join(cwd, "opencode");
  const given = JSON.stringify({ ...s, has: { ...HAS, ...s.has } });
  writeFileSync(
    exe,
    `#!${process.execPath}
import { createServer } from "node:http";
import { appendFileSync, writeFileSync } from "node:fs";
const s = ${given};
let left = s.after ?? 0;
writeFileSync("pid", String(process.pid));
const pass = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_PASSWORD).toString("base64");
const server = createServer((q, r) => {
  const url = new URL(q.url, "http://x");
  const known = q.headers.authorization === pass && process.env.OPENCODE_PASSWORD.length > 40;
  appendFileSync("asked", [url.pathname, url.searchParams.get("location[directory]"), known].join(" ") + "\\n");
  if (!known) return r.writeHead(401).end();
  let what = s.has[url.pathname];
  if (url.pathname === "/api/plugin" && left-- > 0) what = [];
  if (typeof what === "number") return r.writeHead(what).end("{}");
  r.end(JSON.stringify({ data: what }));
}).listen(0, "127.0.0.1", () =>
  console.log(s.says?.replace("PORT", server.address().port) ?? JSON.stringify({ url: "http://127.0.0.1:" + server.address().port })),
);
if (!s.stays) process.stdin.resume().on("end", () => process.exit(0));
`,
    { mode: 0o755 },
  );
  const asked = () =>
    existsSync(join(cwd, "asked"))
      ? readFileSync(join(cwd, "asked"), "utf8").trim().split("\n")
      : [];
  const runs = () => {
    try {
      return process.kill(Number(readFileSync(join(cwd, "pid"), "utf8")), 0);
    } catch {
      return false;
    }
  };
  const look = (signal: AbortSignal = AbortSignal.timeout(20_000)) =>
    looking({ exe, cwd }, signal)({ PATH: "/usr/bin:/bin" });
  return { look, asked, runs, cwd };
}

// Fails if it is read before its plugins are there, is asked for another directory, or without its
// password; or goes on running.
test("asked once its plugins are there, for the seat's directory; and then it is gone", async (t) => {
  const p = program(t, { after: 3 });
  const seen = await p.look();
  assert.deepEqual(seen, {
    ...{ config: HAS["/api/config"], agents: HAS["/api/agent"], accounts: [] },
  });
  const asked = p.asked();
  assert.ok(
    asked.every((line) => line.endsWith(` ${p.cwd} true`)),
    asked.join("\n"),
  );
  const paths = asked.map((line) => line.split(" ")[0]);
  assert.deepEqual(paths.slice(0, 4), Array(4).fill("/api/plugin"));
  assert.equal(paths.length, 7);
  assert.equal(p.runs(), false);
});

test("the logins that bring settings of their own; not known without OpenCode's own", async (t) => {
  const accounts = async (list: unknown) =>
    (await program(t, { has: { "/api/integration": list } }).look())?.accounts;
  const one = { connections: [{ type: "credential" }] };
  const none = { id: "opencode", connections: [] };
  assert.deepEqual(await accounts([{ id: "opencode", ...one }]), ["opencode"]);
  const theirs = { id: "https://ai.example", ...one };
  assert.deepEqual(await accounts([none, theirs, { id: "openai", ...one }]), [theirs.id]);
  for (const list of [[], [theirs], null]) assert.equal(await accounts(list), null);
});

test("no answer, or another than is known: nothing seen, and it does not go on running", async (t) => {
  for (const s of [
    { has: { "/api/config": 500 } },
    { says: "no" },
    // It would answer there, by a name that may be another computer's.
    { says: '{"url":"http://localhost:PORT"}' },
  ]) {
    const p = program(t, s);
    assert.equal(await p.look(), null, JSON.stringify(s));
    if (s.says !== undefined) assert.deepEqual(p.asked(), [], s.says);
    assert.equal(p.runs(), false);
  }
  const none = looking({ exe: "/nowhere/opencode", cwd: tmpdir() }, AbortSignal.timeout(20_000));
  assert.equal(await none({}), null);
});

test("stopped, or one that stays: it is ended", async (t) => {
  const waits = program(t, { after: 1e9, stays: true });
  const stop = new AbortController();
  const seen = waits.look(stop.signal);
  while (waits.asked().length < 2) await new Promise((r) => setTimeout(r, 20));
  stop.abort();
  assert.equal(await seen, null);
  assert.equal(waits.runs(), false);
  const stays = program(t, { stays: true });
  assert.notEqual(await stays.look(), null);
  assert.equal(stays.runs(), false);
});

// Fails if the password and the person's settings go to the proxy the environment names, as `fetch`
// and requests by the shared agent do. In a process of its own: Node reads these as it starts.
test("asked directly, whatever proxy the environment names", async (t) => {
  let proxied = 0;
  const proxy = createServer((_, r) => {
    proxied++;
    r.writeHead(502).end();
  });
  // Answered, not cut off: Node 24's fetch waits for ever after that.
  proxy.on("connect", (_, socket) => {
    proxied++;
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  t.after(() => proxy.close());
  const at = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const p = program(t);
  const run = async (what: string) => {
    const script = join(p.cwd, "look.mjs");
    writeFileSync(script, what);
    const env = {
      ...{ PATH: "/usr/bin:/bin", NODE_USE_ENV_PROXY: "1" },
      ...{ HTTP_PROXY: at, http_proxy: at, HTTPS_PROXY: at, ALL_PROXY: at },
    };
    return (await promisify(execFile)(process.execPath, [script], { env, cwd: p.cwd })).stdout;
  };
  const module = JSON.stringify(new URL("../src/adapters/opencode/look.ts", import.meta.url).href);
  const where = JSON.stringify({ exe: join(p.cwd, "opencode"), cwd: p.cwd });
  const seen = await run(`import { looking } from ${module};
const seen = await looking(${where}, AbortSignal.timeout(20_000))({ PATH: "/usr/bin:/bin" });
console.log(JSON.stringify(seen?.accounts ?? null));`);
  assert.deepEqual([seen.trim(), proxied], ["[]", 0]);
  // The proxy is one that Node would go by here.
  await run(
    `await fetch("http://127.0.0.1:59999/", { signal: AbortSignal.timeout(10_000) }).catch(() => {});`,
  );
  assert.ok(proxied > 0);
});
