// What every page of batolin's stands on (4.13), under a page that is not `batolin ui`: one that may
// ask for next to nothing. The checks themselves are tested through `batolin ui`'s server
// (ui-server.test.ts); here, that a page gets nothing it did not ask to have.

import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { describe, it, type TestContext } from "node:test";
import { MAX_BODY_BYTES, PageHost, type PageHostOptions, refusal } from "../src/ui/page-host.ts";

async function page(t: TestContext, o: Partial<PageHostOptions> = {}) {
  const asked: { value: Record<string, unknown>; session: string }[] = [];
  const said: string[] = [];
  const host = new PageHost({
    port: 0,
    assets: new Map([["", { type: "text/html; charset=utf-8", body: Buffer.from("<p>") }]]),
    api: async (value, session) => {
      asked.push({ value, session });
      return value["op"] === "look"
        ? { status: 200, value: { ok: true } }
        : refusal(403, "not_listed");
    },
    say: (line) => said.push(line),
    words: {
      reused: "reused",
      expired: "expired",
      failures: (n) => `failures ${n}`,
      broken: (w) => `broken: ${w}`,
    },
    ...o,
  });
  await host.listen();
  t.after(() => host.stop());
  const own = { host: `127.0.0.1:${host.listeningPort}` };
  const call = (
    method: string,
    name: string,
    body: string | null,
    headers: Record<string, string>,
  ) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          ...{ host: "127.0.0.1", port: host.listeningPort, method },
          ...{ path: `/${host.prefix}/${name}`, headers: { ...own, ...headers } },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c) => {
            text += c;
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
        },
      );
      req.on("upgrade", (_res, socket) => {
        socket.destroy();
        reject(new Error("upgraded"));
      });
      req.on("error", reject);
      req.end(body ?? undefined);
    });
  const origin = `http://${own.host}`;
  const post = (name: string, value: unknown, headers: Record<string, string> = {}) =>
    call("POST", name, JSON.stringify(value), { origin, ...headers });
  const token = new URL(host.url).hash.slice("#token=".length);
  const enter = async () =>
    JSON.parse((await post("session", { token })).body) as { ok: boolean; credential: string };
  return { host, asked, said, call, post, origin, enter };
}

describe("a page of its own", () => {
  // Fails if a request reaches the page's `api` without a credential, or from another origin.
  it("asked only with the credential, from this page", async (t) => {
    const p = await page(t);
    assert.equal((await p.post("api", { op: "look" })).status, 403);
    const { credential } = await p.enter();
    const auth = { authorization: `Bearer ${credential}` };
    const elsewhere = await p.post("api", { op: "look" }, { ...auth, origin: "http://evil.test" });
    assert.equal(elsewhere.status, 403);
    assert.deepEqual(p.asked, []);
    assert.deepEqual(await p.post("api", { op: "look" }, auth), {
      status: 200,
      body: '{"ok":true}',
    });
    assert.equal(p.asked.length, 1);
  });

  // Fails if a request of batolin ui's list is answered by the host itself, whatever the page says.
  it("nothing answered but by the page", async (t) => {
    const p = await page(t);
    const { credential } = await p.enter();
    const auth = { authorization: `Bearer ${credential}` };
    for (const op of ["local.status", "seat.start", "proposal.confirm", "msg.publish"]) {
      const r = await p.post("api", { op, params: {} }, auth);
      assert.deepEqual([r.status, r.body.includes("not_listed")], [403, true], op);
    }
  });

  // Fails if a page that takes no WebSocket has one, or a body past the common limit is taken
  // without the page having said which may be.
  it("no WebSocket and no large body unless it takes them", async (t) => {
    const p = await page(t);
    const r = await p.call("GET", "ws", null, {
      ...{ origin: p.origin, connection: "Upgrade", upgrade: "websocket" },
      ...{ "sec-websocket-version": "13", "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==" },
    });
    assert.equal(r.status, 404);
    const { credential } = await p.enter();
    const big = await p.post(
      "api",
      { op: "look", text: "x".repeat(MAX_BODY_BYTES) },
      { authorization: `Bearer ${credential}` },
    );
    assert.equal(big.status, 413);
    assert.deepEqual(p.asked, []);
  });

  // Fails if a token used twice leaves the first session in, or the page is not told.
  it("the token used twice: every session over, and the page told", async (t) => {
    let revoked = 0;
    const p = await page(t, { revoked: () => revoked++ });
    const { credential } = await p.enter();
    assert.equal((await p.enter()).ok, false);
    const r = await p.post("api", { op: "look" }, { authorization: `Bearer ${credential}` });
    assert.deepEqual([r.status, revoked, p.said], [403, 1, ["reused"]]);
  });

  // Fails if an error of the page's own code gets out: it would end the local process. Or if the
  // page is told what it says, or nothing more is answered after it. (An error that gets out fails
  // the test run itself.)
  it("its own code failing: the request is refused, the rest goes on", async (t) => {
    const boom = () => {
      throw new Error("secret of the page");
    };
    let how = "throws";
    const p = await page(t, {
      api: async () => (how === "throws" ? boom() : { status: 200, value: { ok: true } }),
      large: boom,
      revoked: boom,
      tokenGone: boom,
      upgrade: boom,
    });
    const { credential } = await p.enter();
    const auth = { authorization: `Bearer ${credential}` };
    const failed = await p.post("api", { op: "look" }, auth);
    assert.deepEqual(failed, { status: 500, body: '{"ok":false,"error":{"code":"error"}}' });
    const big = await p.post("api", { text: "x".repeat(MAX_BODY_BYTES) }, auth);
    assert.equal(big.status, 500);
    const ws = p.call("GET", "ws", null, {
      ...{ origin: p.origin, connection: "Upgrade", upgrade: "websocket" },
      ...{ "sec-websocket-version": "13", "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==" },
    });
    await assert.rejects(ws);
    how = "answers";
    assert.equal((await p.post("api", { op: "look" }, auth)).status, 200);
    // The token twice: `revoked` fails too, and the session is over all the same.
    assert.equal((await p.enter()).ok, false);
    assert.equal((await p.post("api", { op: "look" }, auth)).status, 403);
    assert.equal(p.said.filter((l) => l === "broken: secret of the page").length, 5);
  });

  // Fails if the launcher's removal, failing as the token's time is over, ends the process.
  it("its own code failing on a timer", async (t) => {
    const p = await page(t, {
      tokenTtlMs: 1,
      tokenGone: () => {
        throw new Error("no such file");
      },
    });
    while (p.said.length < 2) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(p.said, ["expired", "broken: no such file"]);
  });
});

describe("a page opened by the name localhost", () => {
  const ask = (host: string, port: number, path: string, name = "localhost") =>
    new Promise<number>((resolve, reject) => {
      const headers = { host: `${name}:${port}` };
      const req = request({ host, port, path, headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject).end();
    });
  const make = (first: number[]) =>
    new PageHost({
      ...{ port: 0, name: "localhost" as const, first },
      assets: new Map([["", { type: "text/html", body: Buffer.from("<p>") }]]),
      api: async () => refusal(403, "not_listed"),
      say: () => {},
      words: { reused: "", expired: "", failures: () => "", broken: () => "" },
    });
  const taken = async (t: TestContext) => {
    const other = createServer();
    await new Promise<void>((resolve, reject) => {
      other.once("error", reject).listen({ host: "::1", port: 0 }, () => resolve());
    });
    t.after(() => other.close());
    return (other.address() as { port: number }).port;
  };

  // Fails if a browser that takes the name for ::1 gets somebody else there, or is answered by another
  // name than that: an address of this computer that a page elsewhere made up, say.
  it("is there on both addresses, by that name alone", async (t) => {
    const host = make([]);
    const port = await host.listen();
    t.after(() => host.stop());
    assert.match(host.url, new RegExp(`^http://localhost:${port}/`));
    const path = `/${host.prefix}/`;
    assert.deepEqual(
      [await ask("127.0.0.1", port, path), await ask("::1", port, path)],
      [200, 200],
    );
    for (const name of ["127.0.0.1", "[::1]", "evil.example"])
      assert.equal(await ask("127.0.0.1", port, path, name), 421, name);
    await host.stop();
    for (const at of ["127.0.0.1", "::1"]) await assert.rejects(ask(at, port, path), at);
  });

  // Fails if the address, its token in it, is opened with a port that another program has on ::1.
  it("another program on ::1: another port, on both", async (t) => {
    const theirs = await taken(t);
    const host = make([theirs]);
    const port = await host.listen();
    t.after(() => host.stop());
    assert.notEqual(port, theirs);
    await assert.rejects(ask("127.0.0.1", theirs, "/"), "nothing of ours is left there");
  });
});
