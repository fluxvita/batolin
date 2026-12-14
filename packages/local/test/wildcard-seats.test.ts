import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// Wildcard seats on a line not on the cloud (4.8, decision 0031): a message to a name under the
// prefix registers it and starts it as an on_message seat with the declaration's start, its
// prompt's {seat} the name; max_running and max_names hold; sessions cannot take such a name;
// local.status says what is open. A real local process, a test adapter answering its launches.

const WILD = {
  name: { prefix: "dev" },
  kind: "claude-code",
  run: "on_message",
  start: { argv: ["claude", "--x"], cwd: "/srv/app", prompt: "You are {seat}; wait for orch." },
  max_running: 1,
  max_names: 2,
};

async function serve(t: TestContext, config: Record<string, unknown>) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "default"), { recursive: true, mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  const op = await open();
  ok(await op.request("seat.register", { name: "orch" }));
  const { credential } = store.identities.issueCredential("seat", "default", "orch");
  const orch = await open({ credential });
  const adapter = await open({
    client: { kind: "adapter", version: "9.9" },
    adapter: testDeclaration("claude-code", {
      default_capabilities: { push: ["now"], take: [], confirms: false },
    }),
  });
  const attached = ok(await adapter.request("adapter.attach"));
  void attached;
  const launches: Record<string, unknown>[] = [];
  /** The next launch event of the adapter's stream. */
  const launch = () =>
    adapter
      .next((f) => f["event"] === "launch")
      .then((f) => {
        launches.push(f);
        return f;
      });
  const launcherOf = async (seat: string) => {
    const objects = ok(await op.request("status.get", { seat })) as unknown as {
      launcher: { code: string } | null;
    }[];
    return objects[0]?.launcher?.code ?? null;
  };
  const wildcards = async () =>
    ok(await op.request("local.status"))["wildcard_seats"] as Record<string, unknown>[];
  return { sb, store, op, orch, adapter, launch, launcherOf, wildcards, open };
}

describe("wildcard seats on a line not on the cloud (4.8)", () => {
  // Fails if a message to a name under the prefix is refused, does not register it, or does not
  // start it with the declaration's command and directory and its prompt's {seat} the name; or
  // the prefix alone, or a name under no prefix, is taken.
  it("a message to a new name under the prefix starts it with the declaration's start", async (t) => {
    const s = await serve(t, { version: 1, seats: [WILD] });
    const next = s.launch();
    ok(await s.orch.request("msg.publish", { subject: "seat.dev001", body: "task one" }));
    const l = await next;
    assert.equal(l["seat"], "dev001");
    const start = l["start"] as { argv: string[]; cwd: string; prompt: string | null };
    assert.deepEqual(start.argv, ["claude", "--x"]);
    assert.equal(start.cwd, "/srv/app");
    assert.equal(start.prompt, "You are dev001; wait for orch.");
    assert.equal(s.store.wildcardNames.has("default", "dev001"), true);
    // Another message for it: its idle days start again.
    const before = s.store.wildcardNames.all()[0]?.last_message ?? 0;
    await new Promise((r) => setTimeout(r, 5));
    ok(await s.orch.request("msg.publish", { subject: "seat.dev001", body: "task two" }));
    assert.ok((s.store.wildcardNames.all()[0]?.last_message ?? 0) > before, "touched");
    for (const name of ["dev", "qa001"]) {
      assert.equal(
        code(await s.orch.request("msg.publish", { subject: `seat.${name}`, body: "x" })),
        "unknown_name",
        name,
      );
    }
  });

  // Fails if more of its seats run at once than max_running (one waits, said limit_running), or
  // a name past max_names is taken (limit_reached, nothing registered), or local.status does not
  // give the wildcard seat with its names, running count and hold (local: not on the cloud).
  it("max_running, max_names; local.status's wildcard_seats", async (t) => {
    const s = await serve(t, { version: 1, seats: [WILD] });
    const next = s.launch();
    ok(await s.orch.request("msg.publish", { subject: "seat.dev001", body: "one" }));
    const first = await next;
    ok(
      await s.adapter.request("adapter.started", {
        launch: first["launch"],
        session_id: "s1",
        pid: 4242,
        capabilities: { push: ["now"], confirms: false },
      }),
    );
    ok(await s.orch.request("msg.publish", { subject: "seat.dev002", body: "two" }));
    await until(async () => (await s.launcherOf("dev002")) === "limit_running", 10_000);
    assert.equal(
      code(await s.orch.request("msg.publish", { subject: "seat.dev003", body: "three" })),
      "limit_reached",
    );
    assert.equal(s.store.wildcardNames.has("default", "dev003"), false, "nothing registered");
    const [w] = await s.wildcards();
    assert.deepEqual(
      [w?.["line"], w?.["prefix"], w?.["kind"], w?.["argv"], w?.["cwd"], w?.["permission_mode"]],
      ["default", "dev", "claude-code", ["claude", "--x"], "/srv/app", null],
    );
    assert.deepEqual(
      [w?.["max_running"], w?.["max_names"], w?.["running"], w?.["names"], w?.["hold"]],
      [1, 2, 1, ["dev001", "dev002"], "local"],
    );
    assert.equal(w?.["hold_problem"], null);
  });

  // Fails if a name declared plainly is taken by the wildcard seat (the plain declaration wins),
  // or the rules' names are not checked for a new name (not_allowed, nothing registered).
  it("a plain declaration wins; the rules' names checked", async (t) => {
    const plain = { ...WILD, name: "dev007", max_running: undefined, max_names: undefined };
    const s = await serve(t, { version: 1, seats: [WILD, plain] });
    const next = s.launch();
    ok(await s.orch.request("msg.publish", { subject: "seat.dev007", body: "plain" }));
    const l = await next;
    assert.equal(
      (l["start"] as { prompt: string }).prompt,
      "You are {seat}; wait for orch.",
      "the plain declaration's own prompt, not made of the name",
    );
    assert.equal(s.store.wildcardNames.has("default", "dev007"), false);
    // The rules allow orch, dev001 and dev007 only.
    writeFileSync(
      join(s.sb.home, "lines/default/rules.json"),
      JSON.stringify({ version: 1, names: ["orch", "dev001", "dev007"] }),
      { mode: 0o600 },
    );
    // Once these rules are in effect (a name they leave out is refused to the operator too):
    await until(
      async () => code(await s.op.request("seat.register", { name: "zzz" })) === "not_allowed",
      10_000,
    );
    assert.equal(
      code(await s.orch.request("msg.publish", { subject: "seat.dev002", body: "x" })),
      "not_allowed",
    );
    assert.equal(s.store.wildcardNames.has("default", "dev002"), false);
  });
});
