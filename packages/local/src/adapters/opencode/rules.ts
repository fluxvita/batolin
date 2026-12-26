// What an OpenCode seat may do (decision 0027 "OpenCode"): the rules batolin gives OpenCode at each
// start, in its environment, and what is looked at before a start. OpenCode's own configuration is
// not written, and the one in the working directory is not read.
//
// Nothing is allowed first, and then what a mode has is named: tools batolin does not know, of the
// person's servers and plugins or of a later OpenCode, are not in it. Only `allow` and `deny`: there
// is nobody to answer a question. OpenCode says itself that its permissions are no isolation:
// guardrails, all of it (section 8).

import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";

export const PERMISSION_MODES = ["read-only", "edit", "full"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** batolin's own server in ACP's `mcpServers`, and its one tool as OpenCode names it. */
export const SERVER = "batolin";
export const TOOL = "batolin_batolin";

/** The agent a seat runs as: OpenCode's own first one. */
const AGENT = "build";

export interface Rule {
  action: string;
  resource: string;
  effect: "allow" | "deny";
}
const allow = (action: string, resource = "*"): Rule => ({ action, resource, effect: "allow" });
const deny = (action: string, resource = "*"): Rule => ({ action, resource, effect: "deny" });

const READING = ["read", "grep", "glob"] as const;
const FULL = [...READING, "edit", "shell", "webfetch", "websearch", "skill"] as const;

/**
 * Not in `full` either, and so written out at its end: they work on after the batch, whose process
 * ends with it; or ask a person; or are OpenCode's own for managing sessions; or, `execute`, keep
 * batolin's tool out of the session's sight.
 */
const NEVER = [
  ...["subagent", "execute", "question"],
  ...["opencode_session_*", "opencode_worktree_*", "automation_*"],
] as const;

/** OpenCode's own plugin with the tools for sessions and worktrees: off where files may be changed. */
const MANAGING_PLUGIN = "opencode.tools";

/** Not written to in `edit`, wherever in the working directory: a repository's own, hosts' settings, packages. */
const KEPT_DIRECTORIES = [
  ...[".git", ".opencode", ".claude", ".codex", ".gemini", ".agents", ".dsh", ".cursor", ".vscode"],
  ".batolin",
  "node_modules",
] as const;
const KEPT_FILES = ["opencode.json", "opencode.jsonc", ".mcp.json"] as const;

/** Names of OpenCode's own tools (2.6): a pattern for a person's server must fit none of them. */
const OWN_TOOLS = [
  ...["read", "write", "edit", "patch", "grep", "glob", "shell", "execute", "subagent", "question"],
  ...["skill", "webfetch", "websearch", "generate_image", "generate_video", "classify", "cancel"],
  ...["cd", "todowrite", "artifact_publish", "agents"],
  ...["list", "copy", "move", "forward"].map((n) => `machine_${n}`),
  ...["create", "read", "update", "publish"].map((n) => `opencode_artifact_${n}`),
  ...["create", "update", "list", "pause", "resume", "delete"].map((n) => `automation_${n}`),
  ...["create", "prompt", "interrupt", "rename", "move", "search", "read"].map(
    (n) => `opencode_session_${n}`,
  ),
  ...["create", "list", "remove"].map((n) => `opencode_worktree_${n}`),
  ...["models", "list_mcp_events", "list_mcp_resources", "read_mcp_resource"].map(
    (n) => `opencode_${n}`,
  ),
  TOOL,
];

/** OpenCode's wildcards: `*` any characters, `?` one, and a pattern's last ` *` may be missing. */
export function matches(pattern: string, value: string): boolean {
  const source = (p: string) =>
    [...p]
      .map((c) =>
        c === "*" ? "[^]*" : c === "?" ? "[^]" : c.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"),
      )
      .join("");
  if (new RegExp(`^${source(pattern)}$`).test(value)) return true;
  return pattern.endsWith(" *") && new RegExp(`^${source(pattern.slice(0, -2))}$`).test(value);
}

/** Why the tools of a person's MCP server are not given in `full`; null when they are. */
export function serverProblem(name: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) return "its name has other characters than a-z 0-9 _ -";
  if (OWN_TOOLS.some((tool) => matches(`${name}_*`, tool)))
    return "its name is that of tools of OpenCode's own";
  return null;
}

/** A name's letters as a file system that ignores capitals compares them (macOS): taken apart, small. */
const folded = (text: string): string =>
  [...text.normalize("NFD")]
    .flatMap((c) => [...c.toUpperCase()])
    .map((c) => c.toLowerCase())
    .join("")
    .normalize("NFD");

/**
 * What one character beyond ASCII may stand for in a name so compared: a letter with its accent, a
 * long s for an s, a ligature for its letters. By the first character it stands for.
 */
interface Standin {
  as: string;
  c: string;
}
let standins: Map<string, Standin[]> | null = null;
function standinsAt(text: string, at: number): Standin[] {
  if (standins === null) {
    standins = new Map();
    for (let point = 0x80; point < 0x20000; point++) {
      // Half a character; and the one letter that is told apart from its capital's small one.
      if ((point >= 0xd800 && point < 0xe000) || point === 0x131) continue;
      const c = String.fromCodePoint(point);
      const as = folded(c);
      if (as === c) continue;
      const key = as.charAt(0);
      const those = standins.get(key);
      if (those === undefined) standins.set(key, [{ as, c }]);
      else those.push({ as, c });
    }
  }
  return (standins.get(text.charAt(at)) ?? []).filter(({ as }) => text.startsWith(as, at));
}

/** More than this of one name are not written out, but as patterns. */
const SPELLINGS_MAX = 12;

/** Every way to write a name so compared, but for the capitals of a-z; null for too many. */
function written(text: string): string[] | null {
  // From each place on, the last first.
  const from: string[][] = [[""]];
  for (let at = text.length - 1; at >= 0; at--) {
    const rest = (n: number) => from[from.length - n] ?? [];
    const here = rest(1).map((more) => text.charAt(at) + more);
    for (const { as, c } of standinsAt(text, at)) here.push(...rest(as.length).map((m) => c + m));
    if (here.length > SPELLINGS_MAX) return null;
    from.push(here);
  }
  return from.at(-1) ?? null;
}

/**
 * A name as it is, and as else it may be written where a file system takes other characters for the
 * same name. Where those are many, patterns for all of them: `?` for each character there may be, or
 * `*`; other names that fit are then kept as well. Capitals of a-z are not written out: OpenCode
 * goes by the file system there.
 */
export function spellings(name: string): string[] {
  const text = folded(name);
  const all = written(text);
  if (all !== null) return all.length === 1 ? [name] : [...new Set([name, ...all])];
  // The stretches that may be written otherwise: where one ends and in how many characters at least.
  const parts: { literal: string; least: number; most: number }[] = [];
  let end = 0;
  for (let at = 0; at < text.length; at++) {
    const reach = Math.max(0, ...standinsAt(text, at).map(({ as }) => at + as.length));
    const last = parts.at(-1);
    if (reach === 0 && at >= end) parts.push({ literal: text.charAt(at), least: 1, most: 1 });
    else if (last !== undefined && last.literal === "") {
      last.most++;
      // One that begins where no other goes on is one character at least.
      if (at >= end) last.least++;
    } else parts.push({ literal: "", least: 1, most: 1 });
    end = Math.max(end, reach);
  }
  const many = parts.reduce((all, p) => all * (p.most - p.least + 1), 1) > SPELLINGS_MAX;
  let out = [""];
  for (const { literal, least, most } of parts) {
    const ways =
      literal !== ""
        ? [literal]
        : many && most > least
          ? ["*"]
          : Array.from({ length: most - least + 1 }, (_, k) => "?".repeat(least + k));
    out = out.flatMap((so) => ways.map((way) => so + way));
  }
  return [name, ...out];
}

export interface Given {
  mode: PermissionMode;
  /** `edit`: the links in the working directory (linksIn), relative to it. */
  links?: readonly string[];
  /** `full`: the person's own MCP servers, those serverProblem has nothing against. */
  servers?: readonly string[];
  /** Agents beside `build` that are to have the rules as their own (uncovered). */
  agents?: readonly string[];
  /** `<provider>/<model>`, where the seat names one; else the person's own setting holds. */
  model?: string | null;
}

/** The rules of a mode, in OpenCode's order: of those that fit, the last holds. */
export function permissions(given: Given): Rule[] {
  const rules = [deny("*")];
  const named = given.mode === "full" ? FULL : READING;
  rules.push(...named.map((action) => allow(action)));
  if (given.mode === "full") {
    rules.push(allow("external_directory"));
    rules.push(...(given.servers ?? []).map((name) => allow(`${name}_*`)));
  } else {
    rules.push(deny("read", "*.env"), deny("read", "*.env.*"), deny("external_directory"));
  }
  if (given.mode === "edit") {
    rules.push(allow("edit"));
    for (const name of KEPT_DIRECTORIES.flatMap(spellings))
      rules.push(...[name, `${name}/*`, `*/${name}`, `*/${name}/*`].map((p) => deny("edit", p)));
    for (const name of KEPT_FILES.flatMap(spellings))
      rules.push(deny("edit", name), deny("edit", `*/${name}`));
    for (const link of (given.links ?? []).flatMap(spellings))
      rules.push(deny("edit", link), deny("edit", `${link}/*`));
  }
  rules.push(allow(TOOL), ...NEVER.map((action) => deny(action)));
  return rules;
}

/** OpenCode's configuration for one start, for OPENCODE_CONFIG_CONTENT. */
export function configuration(given: Given): Record<string, unknown> {
  const rules = permissions(given);
  const servers = given.mode === "full" ? (given.servers ?? []) : [];
  const tools =
    given.mode === "full" ? FULL : given.mode === "edit" ? [...READING, "edit"] : READING;
  const agents = [...new Set([AGENT, ...(given.agents ?? [])])];
  return {
    permissions: rules,
    agents: Object.fromEntries(agents.map((id) => [id, { permissions: rules }])),
    default_agent: AGENT,
    ...(given.model ? { model: given.model } : {}),
    // Policies go by the action as well, for every agent; here the first configuration's hold.
    policies: [
      deny("tool.use"),
      ...tools.map((name) => allow("tool.use", `${name}:*`)),
      ...(given.mode === "full" ? [allow("tool.use", "external_directory:*")] : []),
      ...servers.map((name) => allow("tool.use", `${name}_*`)),
      allow("tool.use", `${TOOL}:*`),
      deny("mcp.use"),
      ...[...servers, SERVER].map((name) => allow("mcp.use", name)),
      deny("plugin.use"),
    ],
    ...(given.mode === "read-only" ? {} : { plugins: [`-${MANAGING_PLUGIN}`] }),
    autoupdate: false,
    share: "disabled",
  };
}

/** What a start adds to OpenCode's environment. */
export function environment(given: Given): Record<string, string> {
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify(configuration(given)),
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  };
}

export const SCAN = { entries: 100_000, ms: 5_000 } as const;

/**
 * Every symbolic link in a directory, by its path in it; `.git` and `node_modules` are not gone
 * into, for nothing is written there. Null where it takes too long, or a directory cannot be read:
 * the batch is then run reading only.
 */
export function linksIn(
  top: string,
  limits: { entries: number; ms: number } = SCAN,
  now: () => number = Date.now,
): string[] | null {
  const until = now() + limits.ms;
  const links: string[] = [];
  const todo = [""];
  let seen = 0;
  try {
    for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
      const directory = opendirSync(join(top, at));
      try {
        for (let e = directory.readSync(); e !== null; e = directory.readSync()) {
          if (++seen > limits.entries || now() > until) return null;
          const path = at === "" ? e.name : `${at}/${e.name}`;
          // Some file systems do not tell the kind along with the name.
          const known = e.isFile() || e.isDirectory() || e.isSymbolicLink();
          const kind = known ? e : lstatSync(join(top, path));
          if (kind.isSymbolicLink()) links.push(path);
          else if (kind.isDirectory() && e.name !== ".git" && e.name !== "node_modules")
            todo.push(path);
        }
      } finally {
        directory.closeSync();
      }
    }
  } catch {
    return null;
  }
  return links.sort();
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** One of the configurations OpenCode lists; `path` is missing for batolin's own. */
interface Listed {
  path: string | null;
  info: Json;
}
function listed(config: unknown): Listed[] | null {
  if (!Array.isArray(config)) return null;
  return config
    .filter(isObject)
    .filter((entry) => isObject(entry["info"]))
    .map((entry) => ({
      path: typeof entry["path"] === "string" ? entry["path"] : null,
      info: entry["info"] as Json,
    }));
}

/** The person's own MCP servers, as OpenCode lists them: name, and file. */
export function serversOf(config: unknown): { name: string; path: string }[] {
  return (listed(config) ?? []).flatMap(({ path, info }) => {
    const servers = isObject(info["mcp"]) ? info["mcp"]["servers"] : null;
    if (path === null || !isObject(servers)) return [];
    return Object.keys(servers).map((name) => ({ name, path }));
  });
}

/**
 * Why a seat that may not do everything is not started with these logins; null when it is: batolin
 * cannot check all of what such a login brings. `status` has both sentences in Chinese too
 * (cli/words/shared.ts), by their words. A server's address is never put into a command.
 */
export function accountProblem(accounts: readonly string[] | null): string | null {
  if (accounts === null) return "OpenCode does not list its logins";
  const [first] = accounts;
  if (first === undefined) return null;
  if (first === "opencode")
    return "OpenCode is logged in to an OpenCode account, which brings settings of its own, so this seat is not started. Log out: opencode auth logout opencode (your own OpenCode is logged out too). Then log in with a provider's key: opencode auth login opencode-go";
  return `OpenCode is logged in to ${first.slice(0, SERVER_SHOWN)}, which brings settings of its own, so this seat is not started. Log out of it in OpenCode (yours is logged out too), and log in with a provider's key`;
}
/** So much of a server's address, that the sentence is not cut in `status`. */
const SERVER_SHOWN = 70;

/** Why no seat is started with a person's configuration; empty when one is. */
export function configProblems(config: unknown, mode: PermissionMode = "read-only"): string[] {
  const entries = listed(config);
  if (entries === null || entries.length === 0) return ["OpenCode does not list its configuration"];
  const problems: string[] = [];
  // batolin's own is the last of those that are no file's; another that is none counts as well.
  const own = entries.findLast((entry) => entry.path === null);
  for (const entry of entries) {
    if (entry === own) continue;
    const { path, info } = entry;
    const whose = path ?? "settings that are no file's";
    const policies = Array.isArray(info["policies"]) ? info["policies"].filter(isObject) : [];
    for (const { action, resource, effect } of policies) {
      const what = `${String(action)} ${String(resource)}`;
      if (["tool.use", "plugin.use", "mcp.use"].includes(String(action)) && effect !== "deny") {
        // `full` runs with a login that brings settings: what they allow, it may do anyway.
        if (path === null && mode === "full") continue;
        problems.push(`${whose}: policies allow ${what}, which goes before batolin's rules`);
      } else if (
        (action === "mcp.use" && matches(String(resource), SERVER)) ||
        (action === "tool.use" && matches(String(resource), `${TOOL}:*`))
      )
        problems.push(`${whose}: policies deny ${what}, and with it batolin's tool`);
    }
  }
  for (const { name, path } of serversOf(config))
    if (name === SERVER) problems.push(`${path}: an MCP server of the name ${SERVER}`);
  return problems;
}

/**
 * The agents that do not end with the rules given, as OpenCode lists them: what comes after
 * them may only forbid more. Null when it lists no agent, or not the one a seat runs as.
 */
export function uncovered(agents: unknown, given: Given): string[] | null {
  if (!Array.isArray(agents)) return null;
  const known = agents.filter(isObject).filter((a) => typeof a["id"] === "string");
  if (!known.some((a) => a["id"] === AGENT)) return null;
  const want = permissions(given).map(ruleText);
  return known
    .filter((agent) => {
      const list = Array.isArray(agent["permissions"]) ? agent["permissions"].filter(isObject) : [];
      const have = list.map(ruleText);
      for (let at = have.length - want.length; at >= 0; at--)
        if (want.every((text, i) => have[at + i] === text))
          return list.slice(at + want.length).some((rule) => rule["effect"] !== "deny");
      return true;
    })
    .map((agent) => agent["id"] as string);
}
const ruleText = (rule: Rule | Json): string => {
  const r = rule as Json;
  return JSON.stringify([r["action"], r["resource"], r["effect"]]);
};

/** The OpenCode this was tried with (decision 0027): another minor version may go by other rules. */
export const TRIED = "2.6";
export function versionProblem(version: string, mode: PermissionMode): string | null {
  const found = /(\d+)\.(\d+)\.\d+/.exec(version);
  if (found === null) return "opencode does not say its version";
  if (mode === "full" || `${found[1]}.${found[2]}` === TRIED) return null;
  return `OpenCode ${found[0]}: batolin's rules were tried with ${TRIED} only`;
}
