// The rules an OpenCode seat is given, and what is looked at before a start (decision 0027).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
  accountProblem,
  configProblems,
  configuration,
  environment,
  type Given,
  linksIn,
  matches,
  PERMISSION_MODES,
  permissions,
  type Rule,
  serverProblem,
  serversOf,
  spellings,
  TOOL,
  uncovered,
  versionProblem,
} from "../src/adapters/opencode/rules.ts";
import { sharedWords } from "../src/cli/words/shared.ts";
import { START_FAILED_MESSAGE_MAX } from "../src/launcher/driver.ts";

/** What OpenCode makes of the rules: the last that fits. */
function effect(rules: readonly Rule[], action: string, resource = "x"): string {
  const found = rules.findLast((r) => matches(r.action, action) && matches(r.resource, resource));
  return found?.effect ?? "ask";
}
/** Some of the tools of OpenCode 2.6, and some it does not have. */
const TOOLS = [
  ...["read", "grep", "glob", "edit", "shell", "webfetch", "websearch", "skill", TOOL],
  ...["subagent", "execute", "question", "patch", "automation_create", "opencode_models"],
  ...["opencode_session_create", "opencode_worktree_remove", "docs_search", "new_in_2_7"],
];
const allowed = (given: Given) =>
  TOOLS.filter((tool) => effect(permissions(given), tool) === "allow");

it("a pattern: any characters, one, and a last word that may be missing", () => {
  assert.ok(matches("*", ""));
  assert.ok(matches("a/*", "a/b/c"));
  assert.ok(!matches("a/*", "a"));
  assert.ok(matches("*.env", "deep/.env"));
  assert.ok(!matches("a.b", "axb"));
  assert.ok(matches("a?c", "abc"));
  assert.ok(matches("git status *", "git status"));
  assert.ok(matches("a[1]/*", "a[1]/x"));
  assert.ok(matches("*", "two\nlines"));
});

it("each mode has the tools named for it, and no other", () => {
  assert.deepEqual(allowed({ mode: "read-only" }), ["read", "grep", "glob", TOOL]);
  assert.deepEqual(allowed({ mode: "edit" }), ["read", "grep", "glob", "edit", TOOL]);
  assert.deepEqual(allowed({ mode: "full", servers: ["docs"] }), [
    ...["read", "grep", "glob", "edit", "shell", "webfetch", "websearch", "skill", TOOL],
    "docs_search",
  ]);
  assert.ok(!allowed({ mode: "full" }).includes("docs_search"));
  // What a mode never has is said last: nothing named before it brings it back.
  const wide = permissions({ mode: "full", servers: ["opencode", "automation"] });
  for (const tool of ["opencode_session_create", "opencode_worktree_remove", "automation_create"])
    assert.equal(effect(wide, tool), "deny", tool);
  // Another mode's are not taken over.
  assert.ok(!allowed({ mode: "edit", servers: ["docs"] }).includes("docs_search"));
});

it("nothing is ever asked", () => {
  for (const mode of PERMISSION_MODES) {
    const given = { mode, links: ["l"], servers: ["docs"] };
    for (const rule of permissions(given)) assert.match(rule.effect, /^(allow|deny)$/);
    for (const tool of TOOLS) assert.notEqual(effect(permissions(given), tool), "ask");
  }
});

it("edit: files in the working directory, but for those kept and the links", () => {
  const rules = permissions({ mode: "edit", links: ["out", "deep/a b"] });
  const edit = (path: string) => effect(rules, "edit", path);
  for (const path of ["README.md", "src/a.ts", ".github/x.yml", "outer/a", "deep/a", "AGENTS.md"])
    assert.equal(edit(path), "allow", path);
  for (const path of [
    ...[".git", ".git/config", "deep/.git/config", ".claude/settings.json", "a/.codex/x"],
    ...["opencode.json", "a/opencode.jsonc", ".mcp.json", "node_modules/a/b", "p/node_modules/a"],
    ...["out", "out/a/b", "deep/a b", "deep/a b/c"],
  ])
    assert.equal(edit(path), "deny", path);
  assert.equal(effect(rules, "external_directory", "/etc/*"), "deny");
  assert.equal(effect(rules, "read", "deep/.env.local"), "deny");
});

it("a person's MCP server: by a plain name that is none of OpenCode's own", () => {
  for (const name of ["docs", "my-server_2", "opencodex", "shell2"])
    assert.equal(serverProblem(name), null, name);
  for (const name of ["", "*", "a*", "a?", "a.b", "a b", "x".repeat(65), "é"])
    assert.match(serverProblem(name) ?? "", /other characters/, name);
  for (const name of ["opencode", "opencode_session", "automation", "machine", "batolin"])
    assert.match(serverProblem(name) ?? "", /OpenCode's own/, name);
});

it("the configuration: rules for everything, and for the agent; its policies say the same", () => {
  for (const mode of PERMISSION_MODES) {
    const given: Given = { mode, servers: ["docs"], links: ["l"], agents: ["mine"] };
    const c = configuration(given) as {
      permissions: Rule[];
      agents: Record<string, { permissions: Rule[] }>;
      default_agent: string;
      policies: Rule[];
      plugins?: string[];
    };
    assert.deepEqual(c.permissions, permissions(given));
    assert.deepEqual(Object.keys(c.agents), ["build", "mine"]);
    for (const agent of Object.values(c.agents)) assert.deepEqual(agent.permissions, c.permissions);
    assert.equal(c.default_agent, "build");
    for (const tool of TOOLS)
      assert.equal(
        effect(c.policies, "tool.use", `${tool}:x`),
        effect(c.permissions, tool),
        `${mode}: ${tool}`,
      );
    assert.equal(effect(c.policies, "mcp.use", "batolin"), "allow");
    assert.equal(effect(c.policies, "mcp.use", "docs"), mode === "full" ? "allow" : "deny");
    assert.equal(effect(c.policies, "plugin.use", "/a/plugin"), "deny");
    assert.deepEqual(c.plugins, mode === "read-only" ? undefined : ["-opencode.tools"]);
    const env = environment(given);
    assert.deepEqual(
      JSON.parse(env["OPENCODE_CONFIG_CONTENT"] ?? ""),
      JSON.parse(JSON.stringify(c)),
    );
    assert.equal(env["OPENCODE_CONFIG_PROJECT_DISABLE"], "1");
    // How the session's commands find batolin is not a matter of its environment.
    assert.ok(!Object.keys(env).some((name) => name.startsWith("BATOLIN")));
  }
});

function directory(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "batolin-opencode-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

it("the links of a directory: each by its own path, wherever it points", (t) => {
  const dir = directory(t);
  for (const d of ["deep/er", ".git", "node_modules"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "file"), "");
  symlinkSync("/nowhere", join(dir, "gone"));
  symlinkSync(join(dir, "deep"), join(dir, "inside"));
  symlinkSync("../../file", join(dir, "deep/er/with space"));
  symlinkSync("x", join(dir, ".git/not looked at"));
  symlinkSync("x", join(dir, "node_modules/nor this"));
  assert.deepEqual(linksIn(dir), ["deep/er/with space", "gone", "inside"]);
});

it("links that cannot all be found in time are not known", (t) => {
  const dir = directory(t);
  for (const name of ["a", "b", "c"]) writeFileSync(join(dir, name), "");
  assert.deepEqual(linksIn(dir, { entries: 3, ms: 1_000 }), []);
  assert.equal(linksIn(dir, { entries: 2, ms: 1_000 }), null);
  let clock = 0;
  assert.equal(
    linksIn(dir, { entries: 9, ms: 10 }, () => (clock += 6)),
    null,
  );
  assert.equal(linksIn(join(dir, "nothing here")), null);
});

const FILE = "/Users/alice/.config/opencode/opencode.json";
const theirs = (info: object) => [
  { type: "document", path: FILE, info },
  { type: "directory", path: "/Users/alice/.config/opencode" },
  { type: "document", info: configuration({ mode: "read-only" }) },
];

it("a configuration of the person's that says otherwise: no start, and which file", () => {
  assert.deepEqual(configProblems(theirs({ model: "a/b" })), []);
  const policy = (action: string, resource: string, effect: string) =>
    configProblems(theirs({ policies: [{ action, resource, effect }] }));
  assert.deepEqual(policy("provider.use", "*", "allow"), []);
  assert.deepEqual(policy("tool.use", "shell:*", "deny"), []);
  assert.deepEqual(policy("mcp.use", "other", "deny"), []);
  for (const action of ["tool.use", "plugin.use", "mcp.use"]) {
    const [problem, ...more] = policy(action, "x*", "allow");
    assert.ok(problem?.startsWith(`${FILE}: policies allow ${action} x*`), problem);
    assert.deepEqual(more, []);
  }
  assert.match(policy("mcp.use", "*", "deny")[0] ?? "", /and with it batolin's tool$/);
  assert.match(policy("tool.use", "batolin_*", "deny")[0] ?? "", /and with it batolin's tool$/);
  assert.match(
    configProblems(theirs({ mcp: { servers: { batolin: {} } } }))[0] ?? "",
    /an MCP server of the name batolin$/,
  );
  for (const nothing of [null, {}, [], "x", [{ type: "directory" }]])
    assert.deepEqual(configProblems(nothing), ["OpenCode does not list its configuration"]);
});

// Fails if settings that came without a file, before batolin's own, are passed over.
it("settings that are no file's count too; batolin's own are the last of them", () => {
  const policies = [{ action: "plugin.use", resource: "*", effect: "allow" }];
  const [problem, ...more] = configProblems([{ info: { policies } }, ...theirs({})]);
  assert.match(problem ?? "", /^settings that are no file's: policies allow plugin\.use \*/);
  assert.deepEqual(more, []);
  assert.deepEqual(configProblems([{ info: { policies } }, ...theirs({})], "full"), []);
  // What a file of the person's says counts for every mode, and so does what takes the tool away.
  assert.equal(configProblems(theirs({ policies }), "full").length, 1);
  const deny = [{ action: "mcp.use", resource: "*", effect: "deny" }];
  assert.equal(configProblems([{ info: { policies: deny } }, ...theirs({})], "full").length, 1);
});

it("a login that brings settings of its own: no start, and how to go on", () => {
  assert.equal(accountProblem([]), null);
  // `status` shows no more of a reason than this, and knows them by their words.
  const far = `https://${"a".repeat(300)}.example`;
  const en = sharedWords("en");
  for (const [login, words] of [
    ["opencode", en("opencode_account")],
    ["https://ai.example", en("opencode_server", { server: "https://ai.example" })],
    [far, en("opencode_server", { server: far.slice(0, 70) })],
  ] as const) {
    const why = accountProblem([login]) ?? "";
    assert.equal(why, words);
    assert.ok(why.length <= START_FAILED_MESSAGE_MAX, `${why.length}`);
  }
  // Nothing of an address gets into what a person might paste.
  assert.ok(!(accountProblem(["https://x/; rm -rf y"]) ?? "").includes("opencode auth"));
  assert.equal(accountProblem(null), "OpenCode does not list its logins");
});

it("the person's servers are told with their file; batolin's own configuration has none", () => {
  const config = theirs({ mcp: { servers: { docs: { type: "local" }, "a.b": {} } } });
  assert.deepEqual(serversOf(config), [
    { name: "docs", path: FILE },
    { name: "a.b", path: FILE },
  ]);
  assert.deepEqual(serversOf(theirs({ mcp: { servers: ["docs"] } })), []);
});

it("every agent ends with the rules; what comes after them may only forbid", () => {
  const given: Given = { mode: "edit", links: ["l"] };
  const rules = permissions(given);
  const agent = (id: string, list: unknown[]) => ({ id, permissions: list });
  const base = [{ action: "*", resource: "*", effect: "allow" }];
  const build = agent("build", [...base, ...rules, ...rules]);
  const more = { action: "browser", resource: "*", effect: "deny" };
  assert.deepEqual(uncovered([build, agent("plan", [...rules, more])], given), []);
  assert.deepEqual(uncovered([build, agent("mine", [...rules, ...base])], given), ["mine"]);
  const asks = { action: "read", resource: "*", effect: "ask" };
  assert.deepEqual(uncovered([build, agent("mine", [...rules, asks])], given), ["mine"]);
  assert.deepEqual(uncovered([agent("build", rules.slice(1))], given), ["build"]);
  assert.deepEqual(uncovered([agent("build", [])], given), ["build"]);
  // Rules of another start, with other links, are not these.
  assert.deepEqual(uncovered([build], { mode: "edit", links: ["m"] }), ["build"]);
  for (const nothing of [null, [], {}, [agent("plan", rules)]])
    assert.equal(uncovered(nothing, given), null);
});

it("another minor version is started with everything a person has chosen, and else not", () => {
  assert.equal(versionProblem("opencode v2.6.7", "read-only"), null);
  assert.equal(versionProblem("2.6.12", "edit"), null);
  assert.match(versionProblem("2.7.0", "read-only") ?? "", /^OpenCode 2\.7\.0: .* 2\.6 only$/);
  assert.match(versionProblem("12.6.0", "edit") ?? "", /12\.6\.0/);
  assert.equal(versionProblem("2.7.0", "full"), null);
  assert.match(versionProblem("", "full") ?? "", /does not say/);
});

// Fails if a name kept from an `edit` seat can be written to by other characters that the file system
// takes for the same name; or if a name with none is widened, and more is kept than has to be.
it("edit: what is kept, in every spelling of its name", () => {
  const accented = "caf\u00e9";
  const links = [accented, "\u94fe\u63a5", "test", "office", "sst", "\ud55c\uae00"];
  const rules = permissions({ mode: "edit", links });
  // Capitals are OpenCode's to tell.
  const may = (path: string) =>
    rules
      .filter((r) => matches(r.action, "edit"))
      .filter((r) => matches(r.resource.toLowerCase(), path.toLowerCase()))
      .at(-1)?.effect;
  for (const path of [
    ...[".v\u017fcode/x", "a/node_module\u017f/x", "opencode.j\u017fon", ".batolin/config.json"],
    ...[`${accented}/x`, `${accented.normalize("NFD")}/x`, "caf\u00c9/x", "\u94fe\u63a5/x"],
    ...["te\ufb06/x", "te\ufb05/x", "o\ufb03ce/x", "o\ufb00ice/x", "of\ufb01ce/x"],
    ...["\u00dft/x", "s\ufb06/x", "\ud55c\uae00/x", `${"\ud55c\uae00".normalize("NFD")}/x`],
  ])
    assert.equal(may(path), "deny", path);
  for (const path of ["src/a.ts", "package.json", "\u94fe/x", "vscode/x", "skills/x", "a.ts"])
    assert.equal(may(path), "allow", path);
  assert.deepEqual(spellings("a/\u94fe.txt"), ["a/\u94fe.txt"]);
  assert.deepEqual(spellings(".git"), [".git"]);
  assert.deepEqual(spellings("node_modules"), ["node_modules", "node_module\u017f"]);
  // Too many ways to write out: patterns, and one where those are too many as well.
  assert.deepEqual(spellings("s-s-s-s-s").slice(1), ["?-?-?-?-?"]);
  assert.deepEqual(spellings("\u00e9-".repeat(6)).at(-1), "*-".repeat(6));
  // As many characters as there are letters at least: five here, each of one to three.
  const lengths = spellings("\ud55c\uad6d\uc5b4\ubb38\uc11c").map((p) => p.length);
  assert.equal(Math.min(...lengths), 5);
});
