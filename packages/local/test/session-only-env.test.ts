// What the adapters declared, kept by the local process (4.14 `adapter`), and the session-only
// variables an instance never gets (4.11): the built-in list's and every one an adapter of a host
// has declared in hello (`session_only_env`). They apply while the adapter is offline, after a
// restart too, and the local process clears them from its own environment at start.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { SESSION_ONLY_ENV as CLAUDE_CODE_SESSION_ONLY_ENV } from "../src/adapters/claude-code/declaration.ts";
import type { AdapterHello } from "../src/adapters/claude-code/link.ts";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { clearSessionOnly, SESSION_VARIABLES, withoutSessionVariables } from "../src/env.ts";
import type { AdapterPort, InstanceRef, LaunchEvent } from "../src/launcher/driver.ts";
import { localParts, ownSessionOnly } from "../src/local/process.ts";
import { Store } from "../src/local/store/store.ts";
import { parseAdapter } from "../src/protocol/hello.ts";
import {
  identity,
  inProcessWithStore,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";

/** Not in the built-in list: only an adapter's declaration makes it session-only. */
const DECLARED = "EXAMPLE_HOST_SESSION_MARK";
/** An ordinary variable passed the same way, which the instance gets. */
const KEPT = "EXAMPLE_PROXY_HINT";

describe("the variable names an adapter declares (4.14, 4.15)", () => {
  // Fails if a session-only variable that clearing would break the local process with (a base
  // variable, LC_*, a batolin variable) or a malformed name is accepted, a malformed account or
  // session variable is accepted, or an ordinary name is refused.
  it("session-only: no base or batolin variable, and variable names only", () => {
    const refused = (over: Record<string, string[]>) =>
      assert.throws(
        () => parseAdapter(testDeclaration("claude-code", over)),
        (e: unknown) => e instanceof ProtocolError && e.code === "bad_request",
        JSON.stringify(over),
      );
    for (const name of ["PATH", "HOME", "TMPDIR", "LC_ALL", "BATOLIN", "BATOLIN_HOME", "A-B", "1X"])
      refused({ session_only_env: [name] });
    refused({ account_env: ["CONFIG DIR"] });
    refused({ session_env: ["9X"], session_only_env: ["9X"] });
    const d = parseAdapter(
      testDeclaration("claude-code", {
        session_only_env: [DECLARED, "_X1"],
        session_env: [DECLARED],
        account_env: ["CLAUDE_CONFIG_DIR"],
      }),
    );
    assert.deepEqual(d.session_only_env, [DECLARED, "_X1"]);
  });
});

describe("what the adapters declared, in the store", () => {
  // Fails if a declaration is not read back after a reopen, the latest does not replace the
  // earlier one, a session-only variable a later declaration leaves out is dropped, one host's
  // declaration touches another's, or a name that may not be session-only is kept.
  it("the latest declaration per host; session-only variables only ever added", (t) => {
    const sb = new Sandbox(t);
    const store = Store.open(sb.paths.store);
    store.recordAdapterDeclaration(
      testDeclaration("claude-code", { session_only_env: ["A_SESSION", "B_SESSION"] }),
    );
    store.recordAdapterDeclaration(
      testDeclaration("other-host", { session_only_env: ["C_SESSION"] }),
    );
    store.close();
    const again = Store.open(sb.paths.store);
    t.after(() => again.close());
    assert.deepEqual(
      again.adapterDeclarations().map((d) => [d.host, d.session_only_env]),
      [
        ["claude-code", ["A_SESSION", "B_SESSION"]],
        ["other-host", ["C_SESSION"]],
      ],
    );
    assert.deepEqual(again.sessionOnlyEnv(), ["A_SESSION", "B_SESSION", "C_SESSION"]);
    // A later declaration leaves A_SESSION out: it stays session-only.
    again.recordAdapterDeclaration(
      testDeclaration("claude-code", { session_only_env: ["B_SESSION"] }),
    );
    assert.deepEqual(again.adapterDeclarations()[0]?.session_only_env, ["B_SESSION"]);
    assert.deepEqual(again.sessionOnlyEnv(), ["A_SESSION", "B_SESSION", "C_SESSION"]);
    // Not through hello: the store checks again, on writing and on reading back.
    again.recordAdapterDeclaration(
      testDeclaration("claude-code", { session_only_env: ["D_SESSION", "PATH", "BATOLIN_HOME"] }),
    );
    assert.deepEqual(again.sessionOnlyEnv(), ["A_SESSION", "B_SESSION", "C_SESSION", "D_SESSION"]);
    assert.deepEqual(
      again.adapterDeclarations().map((d) => d.host),
      ["other-host"],
      "a declaration that fails the checks is as if never declared",
    );
  });
});

describe("a declaration stored in an earlier format", () => {
  // Fails if a declaration an earlier local process stored, now failing the checks (here
  // without host_process.resident_args, decision 0008), makes reading the declarations or
  // starting the local process fail, or is used: it counts as never declared until its adapter
  // says hello again.
  it("is left out, and the local process starts", async (t) => {
    const sb = new Sandbox(t);
    const store = Store.open(sb.paths.store);
    store.close();
    const old = testDeclaration("claude-code", { permission_modes: ["auto"] }) as unknown as {
      host_process: Record<string, unknown>;
    };
    old.host_process = { exe: ["claude"], exclude_args: ["daemon run"] };
    const raw = new DatabaseSync(sb.paths.store);
    raw
      .prepare("INSERT INTO adapter_declarations (host, declaration, declared) VALUES (?, ?, ?)")
      .run("claude-code", JSON.stringify(old), "2026-12-01T00:00:00.000Z");
    raw.close();
    const reopened = Store.open(sb.paths.store);
    assert.deepEqual(reopened.adapterDeclarations(), []);
    reopened.close();
    const local = inProcessWithStore(t, sb, (st) => localParts(sb.paths, st, () => {}));
    await local.start(identity(sb.home));
    assert.equal(local.declarations.get("claude-code"), undefined);
  });
});

describe("clearing the local process's own environment (4.11)", () => {
  // Fails if a recorded variable stays, a variable that is not recorded goes, or a name that may
  // not be session-only (were one in the store) is removed.
  it("removes the recorded session-only variables, and only those", () => {
    const env: NodeJS.ProcessEnv = { [DECLARED]: "1", PATH: "/usr/bin", [KEPT]: "k", HOME: "/h" };
    const removed = clearSessionOnly({ sessionOnlyEnv: () => [DECLARED, "PATH", "ABSENT"] }, env);
    assert.deepEqual(removed, [DECLARED]);
    assert.deepEqual(env, { PATH: "/usr/bin", [KEPT]: "k", HOME: "/h" });
  });
});

describe("the built-in hosts' session variables, before any adapter said hello (4.11)", () => {
  const conversation = {
    ANTIGRAVITY_CONVERSATION_ID: "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c",
    ANTIGRAVITY_CSRF_TOKEN: "an-example-token",
    ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1",
    CLAUDE_CODE_SESSION_ID: "s1",
    ANTIGRAVITY_USER_SETTING: "kept",
    PATH: "/usr/bin",
  };

  // Fails if the local process the command line starts from inside an Antigravity conversation
  // gets the conversation's variables (its local interface's credential among them) when no
  // Antigravity adapter has said hello yet: its builtin adapters would inherit them. A variable
  // of the same prefix the user set is kept (named one by one, never by prefix).
  it("the command line starts the local process without them", () => {
    const env = withoutSessionVariables({ ...conversation });
    assert.deepEqual(env, { ANTIGRAVITY_USER_SETTING: "kept", PATH: "/usr/bin" });
  });

  // Fails if a local process started otherwise (by a service manager, say) keeps them in its own
  // environment, which its builtin adapters are started with, while nothing is recorded yet.
  it("the local process clears them from its own environment at start", () => {
    const env: NodeJS.ProcessEnv = { ...conversation };
    clearSessionOnly(ownSessionOnly({ sessionOnlyEnv: () => [] }), env);
    assert.deepEqual(env, { ANTIGRAVITY_USER_SETTING: "kept", PATH: "/usr/bin" });
    assert.ok(SESSION_VARIABLES.includes("ANTIGRAVITY_CSRF_TOKEN"));
  });

  // Fails if Claude Code's declaration (what its adapter says in hello) takes in another host's
  // variables now that the built-in list holds both hosts'.
  it("Claude Code's declaration is Claude Code's own", () => {
    assert.ok(!CLAUDE_CODE_SESSION_ONLY_ENV.some((n) => n.startsWith("ANTIGRAVITY_")));
    assert.ok(CLAUDE_CODE_SESSION_ONLY_ENV.includes("CLAUDE_CODE_SESSION_ID"));
  });
});

describe("session-only variables an adapter declared (4.11)", () => {
  // Fails if a variable an adapter declared session-only reaches an instance started after a
  // restart with that adapter offline, or an ordinary variable passed beside it does not. The
  // adapter is of another host than the seat's, and the seat's host has declared nothing: no
  // host-dependent check runs for it (4.15), so the seat is started and only the instance's
  // environment keeps the variable out.
  it("never reach an instance, with the adapter offline after a restart", async (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
    const writeConfig = (run: string) =>
      writeFileSync(
        join(sb.home, "config.json"),
        JSON.stringify({
          version: 1,
          seats: [
            {
              line: "default",
              name: "dev",
              kind: "claude-code",
              run,
              start: { argv: ["claude"], cwd: "/srv", env_pass: [DECLARED, KEPT] },
            },
          ],
        }),
        { mode: 0o600 },
      );
    const saved = { [DECLARED]: process.env[DECLARED], [KEPT]: process.env[KEPT] };
    process.env[DECLARED] = "from-a-session";
    process.env[KEPT] = "kept";
    t.after(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    // First run: an adapter of another host declares the variable session-only, then goes away.
    writeConfig("manual");
    const first = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await first.start(identity(sb.home));
    const hello: AdapterHello = {
      op: "hello",
      v: 1,
      client: { kind: "adapter", version: "0.0.0" },
      pid: process.pid,
      adapter: testDeclaration("other-host", { session_only_env: [DECLARED] }),
    };
    (await connectAdapter(hello, { home: sb.home })).close();
    first.stop();

    // Second run, no adapter has connected: the seat is started through an online port.
    writeConfig("always");
    const launches: LaunchEvent[] = [];
    const port: AdapterPort = {
      online: () => true,
      launch: (_kind, e) => launches.push(e),
      stop: (_kind: string, _ref: InstanceRef) => {},
    };
    const second = inProcessWithStore(t, sb, (store) =>
      localParts(sb.paths, store, () => {}, port),
    );
    await second.start(identity(sb.home));
    assert.ok(second.declarations.get("other-host") !== undefined, "read back at start");
    assert.equal(second.declarations.get("claude-code"), undefined);
    await until(() => launches.length === 1);
    const env = launches[0]?.start.env ?? {};
    assert.equal(env[KEPT], "kept", "env_pass works");
    assert.equal(env[DECLARED], undefined, "the declared session-only variable is not passed");
  });
});
