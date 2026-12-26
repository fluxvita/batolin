import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { declaration as antigravityDeclaration } from "../src/adapters/antigravity/declaration.ts";
import { declaration } from "../src/adapters/claude-code/declaration.ts";
import { declaration as codexDeclaration } from "../src/adapters/codex/declaration.ts";
import { declaration as dshDeclaration } from "../src/adapters/dsh/declaration.ts";
import { parseHello } from "../src/protocol/hello.ts";
import { testDeclaration } from "./helpers.ts";

// An adapter's declaration in hello (4.14 `adapter`): every field required, lists possibly
// empty, two subset rules. Parsed directly; the end-to-end refusal (bad_request, then the
// connection closed) is in protocol.test.ts.

const hello = (adapter: unknown) =>
  parseHello({ op: "hello", v: 1, client: { kind: "adapter" }, adapter });

function refused(adapter: unknown, message: RegExp): void {
  assert.throws(
    () => hello(adapter),
    (err: unknown) =>
      err instanceof ProtocolError && err.code === "bad_request" && message.test(err.message),
    JSON.stringify(adapter),
  );
}

const FULL = testDeclaration("claude-code", {
  host_process: { exe: ["claude"], exclude_args: ["--daemon"], resident_args: [] },
  session_env: ["S"],
  session_only_env: ["S", "T"],
  permission_modes: ["auto", "bypassPermissions"],
  skip_permission_modes: ["bypassPermissions"],
  host_tags: ["<tag"],
  account_env: ["CONFIG_DIR"],
  open_command: ["host-cli", "open", "{session_id}"],
});

// Fails if an adapter can call its host by a short name of the command line's (4.13): `--host agy`
// would mean two hosts.
it("a host is declared by its own name, not by a short one", () => {
  refused({ ...FULL, host: "agy" }, /agy is a short name of antigravity/);
  refused({ ...FULL, host: "claude" }, /claude is a short name of claude-code/);
  assert.equal(hello({ ...FULL, host: "codex-next" }).adapter?.host, "codex-next");
});

const without = (field: string) => {
  const copy: Record<string, unknown> = { ...FULL };
  delete copy[field];
  return copy;
};

describe("an adapter's declaration (4.14)", () => {
  // Fails if a complete declaration, or one with every list empty, is refused, or a field is
  // lost on the way.
  it("a complete declaration is accepted as it is; lists may be empty", () => {
    assert.deepEqual(hello(FULL).adapter, FULL);
    assert.deepEqual(hello(testDeclaration("x")).adapter, testDeclaration("x"));
  });

  // Fails if the Antigravity adapter's declaration does not pass, or its open command puts the
  // conversation id in a word of its own (an id read as an option, as in #283).
  it("the built-in Antigravity adapter's declaration passes; --conversation=<id>", () => {
    const d = antigravityDeclaration();
    assert.deepEqual(hello(d).adapter, d);
    assert.deepEqual(d.open_command, ["agy", "--conversation={session_id}"]);
  });

  // Fails if the dsh adapter's declaration does not pass unchanged (start_options, include_args
  // and per_batch kept).
  it("the built-in dsh adapter's declaration passes", () => {
    const d = dshDeclaration();
    assert.deepEqual(hello(d).adapter, d);
  });

  // Fails if the Codex adapter's declaration does not pass unchanged.
  it("the built-in Codex adapter's declaration passes", () => {
    const d = codexDeclaration();
    assert.deepEqual(hello(d).adapter, d);
  });

  // Fails if the declaration of the adapter batolin ships does not pass.
  it("the built-in Claude Code adapter's declaration passes", () => {
    for (const version of [null, "2.1.330"]) {
      const d = declaration(version);
      assert.deepEqual(hello(d).adapter, d);
    }
  });

  // Fails if any of the ten fields may be left out.
  it("every field is required", () => {
    for (const field of [
      "host",
      "host_process",
      "session_env",
      "session_only_env",
      "default_capabilities",
      "permission_modes",
      "skip_permission_modes",
      "host_tags",
      "account_env",
      "open_command",
    ]) {
      refused(without(field), new RegExp(`adapter\\.${field}`));
    }
  });

  // Fails if host may be empty, or the parts of host_process or default_capabilities may be
  // left out.
  it("host non-empty; host_process and default_capabilities whole", () => {
    refused({ ...FULL, host: "" }, /adapter\.host/);
    refused({ ...FULL, host_process: { exe: [] } }, /adapter\.host_process\.exclude_args/);
    refused({ ...FULL, host_process: { exclude_args: [] } }, /adapter\.host_process\.exe/);
    refused(
      { ...FULL, host_process: { exe: ["claude"], exclude_args: [] } },
      /adapter\.host_process\.resident_args/,
    );
    // resident_args within exclude_args (decision 0008).
    refused(
      { ...FULL, host_process: { exe: ["claude"], exclude_args: ["x"], resident_args: ["y"] } },
      /adapter\.host_process\.resident_args has "y"/,
    );
    refused({ ...FULL, host_process: [] }, /adapter\.host_process/);
    for (const part of ["push", "take", "confirms"]) {
      const caps: Record<string, unknown> = { ...FULL.default_capabilities };
      delete caps[part];
      refused(
        { ...FULL, default_capabilities: caps },
        new RegExp(`default_capabilities\\.${part}`),
      );
    }
  });

  // Fails if a list may hold something other than non-empty strings.
  it("lists hold non-empty strings", () => {
    refused({ ...FULL, host_tags: "<tag" }, /adapter\.host_tags/);
    refused({ ...FULL, account_env: [""] }, /adapter\.account_env/);
    refused({ ...FULL, permission_modes: [1] }, /adapter\.permission_modes/);
  });

  // Fails if either subset rule is not enforced.
  it("skip_permission_modes within permission_modes; session_env within session_only_env", () => {
    refused({ ...FULL, skip_permission_modes: ["yolo"] }, /skip_permission_modes has "yolo"/);
    refused({ ...FULL, session_env: ["U"] }, /session_env has "U"/);
  });

  // Fails if a mode a session may choose may be one the host does not know, or one that skips
  // the asking; if it is required; or if it is lost (or made up) in what is kept.
  it("session_permission_modes: optional; known, never a skipping one", () => {
    const modes = { permission_modes: ["plan", "yolo"], skip_permission_modes: ["yolo"] };
    const given = (list: unknown) => ({ ...FULL, ...modes, session_permission_modes: list });
    assert.deepEqual(hello(given(["plan"])).adapter?.session_permission_modes, ["plan"]);
    assert.equal("session_permission_modes" in (hello({ ...FULL, ...modes }).adapter ?? {}), false);
    refused(given(["other"]), /session_permission_modes has "other".*does not list/);
    refused(given(["yolo"]), /session_permission_modes has "yolo".*skips the asking/);
    refused(given("plan"), /adapter\.session_permission_modes/);
  });

  // Fails if a capability list may hold hold (never handed over), an unknown value, or the same
  // mode twice.
  it("capability lists: now, turn and passive, each once", () => {
    for (const list of ["push", "take"] as const) {
      const caps = (value: unknown[]) => ({
        ...FULL,
        default_capabilities: { push: [], take: [], confirms: false, [list]: value },
      });
      refused(caps(["hold"]), new RegExp(`${list} has "hold"`));
      refused(caps(["now", "later"]), new RegExp(`${list} has "later"`));
      refused(caps(["turn", "turn"]), new RegExp(`${list} lists "turn" twice`));
      assert.deepEqual(
        hello(caps(["now", "turn", "passive"])).adapter?.default_capabilities[list],
        ["now", "turn", "passive"],
      );
    }
  });

  // Fails if confirms may be something other than a boolean.
  it("confirms is a boolean", () => {
    refused(
      { ...FULL, default_capabilities: { push: [], take: [], confirms: "yes" } },
      /default_capabilities\.confirms/,
    );
  });

  // Fails if a field this version does not know is refused instead of ignored (one protocol
  // version only adds optional fields; a receiver ignores those it does not know).
  it("unknown fields are accepted and ignored", () => {
    assert.deepEqual(hello({ ...FULL, later_field: [1, 2] }).adapter, FULL);
  });

  // Fails if a client's value reaches an error message raw (newlines, control characters) or
  // at any length.
  it("values in error messages are quoted and cut short", () => {
    const long = `x${"\n".repeat(10)}${"y".repeat(10_000)}`;
    for (const adapter of [
      { ...FULL, skip_permission_modes: [long] },
      { ...FULL, default_capabilities: { push: [long], take: [], confirms: false } },
    ]) {
      try {
        hello(adapter);
        assert.fail("refused");
      } catch (err) {
        const message = (err as Error).message;
        assert.ok(!message.includes("\n"), message);
        assert.ok(message.length < 200, String(message.length));
        assert.match(message, /"x\\n\\n.*…/);
      }
    }
  });
});

describe("an adapter's open_command (4.14)", () => {
  const withOpen = (open_command: unknown) => ({ ...FULL, open_command });

  // Fails if a declaration leaving it out is not told that it is required (null is the way to
  // say a host has none).
  it("leaving it out is refused as required", () => {
    refused(
      without("open_command"),
      /adapter\.open_command is required: an argv template, or null/,
    );
  });

  // Fails if null (a host with no way to open a session) is refused or changed.
  it("null is accepted", () => {
    assert.equal(hello(withOpen(null)).adapter?.open_command, null);
  });

  // Fails if {session_id} inside an element (not a whole element) is refused or changed.
  it("{session_id} inside an element is accepted as it is", () => {
    const template = ["host-cli", "--session={session_id}"];
    assert.deepEqual(hello(withOpen(template)).adapter?.open_command, template);
  });

  // Fails if an empty array, or something that is not an array of strings, is accepted.
  it("an empty array, a string or a non-string element is refused", () => {
    refused(withOpen([]), /adapter\.open_command must be null or a non-empty array of strings/);
    refused(withOpen("host-cli {session_id}"), /adapter\.open_command must be null/);
    refused(withOpen(["host-cli", 7]), /adapter\.open_command must be null/);
  });

  // Fails if the first element (the program) may be empty.
  it("an empty first element is refused", () => {
    refused(withOpen(["", "{session_id}"]), /adapter\.open_command must not start with an empty/);
  });

  // Fails if a template without {session_id}, or with it twice, is accepted.
  it("{session_id} zero times or twice is refused", () => {
    refused(withOpen(["host-cli"]), /exactly once, not 0:/);
    refused(withOpen(["host-cli", "{session_id}", "{session_id}"]), /exactly once, not 2:/);
    refused(withOpen(["host-cli", "{session_id}{session_id}"]), /exactly once, not 2:/);
  });

  // Fails if {host_id} alone (in an element or inside one) is refused, or a template holding
  // both placeholders, or neither, is accepted: one of the two, exactly once in all.
  it("{host_id} alone is accepted; both placeholders, or neither, are refused", () => {
    const attach = ["host-cli", "attach", "{host_id}"];
    assert.deepEqual(hello(withOpen(attach)).adapter?.open_command, attach);
    const inside = ["host-cli", "--id={host_id}"];
    assert.deepEqual(hello(withOpen(inside)).adapter?.open_command, inside);
    refused(withOpen(["host-cli", "{session_id}", "{host_id}"]), /exactly once, not 2:/);
    refused(withOpen(["host-cli", "{session_id}-{host_id}"]), /exactly once, not 2:/);
    refused(
      withOpen(["host-cli", "--id"]),
      /must hold one of \{session_id\}, \{host_id\} exactly once/,
    );
  });
});

describe("an adapter's attach_command (4.14)", () => {
  const withAttach = (attach_command: unknown) => ({ ...FULL, attach_command });

  // Fails if leaving it out is refused (it is optional), or a declaration without it gets one.
  it("optional: left out, none", () => {
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "attach_command"), false);
    assert.equal(hello(withAttach(null)).adapter?.attach_command, null);
  });

  // Fails if a template with {host_id} once (as a word or inside one) is refused or changed.
  it("{host_id} once is accepted as it is", () => {
    for (const template of [
      ["claude", "attach", "{host_id}"],
      ["agy", "--conversation={host_id}"],
    ]) {
      assert.deepEqual(hello(withAttach(template)).adapter?.attach_command, template);
    }
  });

  // Fails if either adapter's own declaration does not pass with the entering 4.11 and 4.14
  // give it: Claude Code attaches by the short id, an Antigravity CLI conversation is opened by its
  // id (its app's conversations have no host id, so none).
  it("both adapters declare it as the specification gives it", () => {
    const of = (adapter: unknown) =>
      parseHello({ op: "hello", v: 1, client: { kind: "adapter", version: "1" }, pid: 1, adapter })
        .adapter?.attach_command;
    assert.deepEqual(of(declaration("2.1.330")), ["claude", "attach", "{host_id}"]);
    assert.deepEqual(of(antigravityDeclaration()), ["agy", "--conversation={host_id}"]);
  });

  // Fails if a template without {host_id}, with it twice, or with {session_id} (an instance is
  // entered by its host id) is accepted; or one not an argv.
  it("{host_id} not once, {session_id}, or no argv: refused", () => {
    const refusedAs =
      /adapter\.attach_command must hold \{host_id\} exactly once and no \{session_id\}/;
    refused(withAttach(["host-cli"]), refusedAs);
    refused(withAttach(["host-cli", "{host_id}", "{host_id}"]), refusedAs);
    refused(withAttach(["host-cli", "{host_id}", "{session_id}"]), refusedAs);
    refused(withAttach(["host-cli", "{session_id}"]), refusedAs);
    refused(withAttach([]), /adapter\.attach_command must be null or a non-empty array/);
    refused(withAttach("host-cli {host_id}"), /adapter\.attach_command must be null/);
    refused(withAttach(["", "{host_id}"]), /must not start with an empty string/);
    // A first word that is an option: batolin ui runs this command (4.13 "进入").
    refused(withAttach(["-S", "{host_id}"]), /must start with a program, not an option/);
  });
});

describe("an adapter's accounts and instances (4.14)", () => {
  // Fails if a declaration without them gains them on the way (Claude Code's would change in
  // local.status), or the declared values are lost.
  it("absent stays absent; each declared value is kept", () => {
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "accounts"), false);
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "instances"), false);
    for (const accounts of ["config_dir", "single"]) {
      const d = { ...FULL, accounts, account_env: [] };
      assert.equal(hello(d).adapter?.accounts, accounts);
    }
    for (const instances of ["resident", "per_batch"]) {
      assert.equal(hello({ ...FULL, instances }).adapter?.instances, instances);
    }
  });

  // Fails if a value outside each set, or one of another type, is accepted.
  it("another value is refused", () => {
    refused(
      { ...FULL, accounts: "per_dir" },
      /adapter\.accounts must be one of config_dir, single/,
    );
    refused({ ...FULL, accounts: null }, /adapter\.accounts must be one of/);
    refused(
      { ...FULL, instances: "batch" },
      /adapter\.instances must be one of resident, per_batch/,
    );
    refused({ ...FULL, instances: 1 }, /adapter\.instances must be one of/);
  });

  // Fails if a host with one login may still name variables that choose an account: host_env
  // is {} for it (4.14), and such a declaration contradicts itself.
  it("single with account variables is refused", () => {
    refused(
      { ...FULL, accounts: "single" },
      /adapter\.account_env must be empty when adapter\.accounts is single/,
    );
  });
});

describe("an adapter's default_account (4.14)", () => {
  // Fails if a declaration without it gains it, a declared value is lost, or another value is
  // taken.
  it("absent stays absent; implicit and explicit kept; another refused", () => {
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "default_account"), false);
    assert.equal(
      hello({ ...FULL, default_account: "explicit" }).adapter?.default_account,
      "explicit",
    );
    assert.equal(
      hello({ ...FULL, default_account: "implicit" }).adapter?.default_account,
      "implicit",
    );
    refused({ ...FULL, default_account: "later" }, /default_account/);
  });
});

describe("where a host's program is (4.14 exe_paths)", () => {
  // Fails if one that fits nearly any program is taken, or a declaration with one loses it.
  it("the last steps of a path, two of them named", () => {
    const with_ = (exe_paths: unknown) => ({
      ...FULL,
      host_process: { ...FULL.host_process, exe_paths },
    });
    for (const good of [["claude/versions/*"], ["*/a/b"], ["a/b"], []])
      assert.deepEqual(hello(with_(good)).adapter?.host_process.exe_paths, good);
    for (const bad of [
      ...["*", "a/*", "*/*/a", "/a/b", "a//b", "a/b/", "a/../b", "./a/b", "a/**/b", "a/b*", ""],
      `a/${"b".repeat(255)}`,
    ])
      refused(with_([bad]), /adapter\.host_process\.exe_paths/);
    refused(with_(Array.from({ length: 9 }, (_, i) => `a/b${i}`)), /more than 8/);
    refused(with_("a/b"), /exe_paths/);
  });
});

describe("an adapter's start_options and host_process.include_args (4.14)", () => {
  // Fails if a declaration without them gains them, a declared list is lost, or a list that is
  // not distinct non-empty strings is accepted.
  it("absent stays absent; lists kept; bad lists refused", () => {
    const d = hello(FULL).adapter;
    assert.equal(Object.hasOwn(d ?? {}, "start_options"), false);
    assert.equal(Object.hasOwn(d?.host_process ?? {}, "include_args"), false);
    const withBoth = {
      ...FULL,
      start_options: ["provider", "model"],
      host_process: { ...FULL.host_process, include_args: ["@deepseek-ai/dsh/lib/bin.js"] },
    };
    const kept = hello(withBoth).adapter;
    assert.deepEqual(kept?.start_options, ["provider", "model"]);
    assert.deepEqual(kept?.host_process.include_args, ["@deepseek-ai/dsh/lib/bin.js"]);
    assert.deepEqual(hello({ ...FULL, start_options: [] }).adapter?.start_options, []);
    refused(
      { ...FULL, start_options: ["model", "model"] },
      /adapter\.start_options lists a value twice/,
    );
    refused({ ...FULL, start_options: [""] }, /adapter\.start_options must be an array/);
    refused({ ...FULL, start_options: "model" }, /adapter\.start_options must be an array/);
    refused(
      { ...FULL, host_process: { ...FULL.host_process, include_args: [1] } },
      /adapter\.host_process\.include_args must be an array/,
    );
  });
});

describe("an adapter's transcript (4.14)", () => {
  // Fails if a declaration without it gains it, a declared value is lost, or a value that is not
  // a boolean is accepted.
  it("absent stays absent; true and false kept; another value refused", () => {
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "transcript"), false);
    for (const v of [true, false]) {
      assert.equal(hello({ ...FULL, transcript: v }).adapter?.transcript, v);
    }
    refused({ ...FULL, transcript: "yes" }, /adapter\.transcript must be true or false/);
    refused({ ...FULL, transcript: null }, /adapter\.transcript must be true or false/);
  });
});

describe("an adapter's lists_some_sessions (4.14)", () => {
  // Fails if it is lost, made up when absent, or taken when it is no boolean.
  it("kept as given", () => {
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "lists_some_sessions"), false);
    for (const v of [true, false]) {
      assert.equal(hello({ ...FULL, lists_some_sessions: v }).adapter?.lists_some_sessions, v);
    }
    assert.throws(() => hello({ ...FULL, lists_some_sessions: "yes" }), /lists_some_sessions/);
  });

  it("session_titles: likewise", () => {
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "session_titles"), false);
    assert.equal(hello({ ...FULL, session_titles: true }).adapter?.session_titles, true);
    assert.throws(() => hello({ ...FULL, session_titles: 1 }), /session_titles/);
  });
});

describe("an adapter's session_start_hint (4.14)", () => {
  // Fails if a declaration without it gains it (Claude Code's would change), a declared value is
  // lost, or a value that is not a boolean is accepted.
  it("absent stays absent; true and false kept; another value refused", () => {
    assert.equal(Object.hasOwn(hello(FULL).adapter ?? {}, "session_start_hint"), false);
    for (const v of [true, false]) {
      assert.equal(hello({ ...FULL, session_start_hint: v }).adapter?.session_start_hint, v);
    }
    refused(
      { ...FULL, session_start_hint: "no" },
      /adapter\.session_start_hint must be true or false/,
    );
    refused(
      { ...FULL, session_start_hint: null },
      /adapter\.session_start_hint must be true or false/,
    );
  });
});
