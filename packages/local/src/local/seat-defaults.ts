// What `batolin seat add` writes when a person gives less (4.13 "声明一个席位", decision 0041):
// each host's default start.argv and the default prompt. The local process checks a session's
// seat.add against the same argv (a session may not give its own: 4.13).

/** The dsh profile a dsh seat runs in unless --profile names another (0041). */
export const DEFAULT_DSH_PROFILE = "batolin";

/**
 * A host's default start.argv; null for a host with none (its argv is to be written). dsh's names
 * its profile. A session's (`session`): for Claude Code without --allowedTools, since a session
 * may not widen what an account's sessions do unasked (0041).
 */
export function defaultArgv(
  host: string,
  profile = DEFAULT_DSH_PROFILE,
  session = false,
): string[] | null {
  switch (host) {
    case "claude-code":
      return session ? ["claude"] : ["claude", "--allowedTools", "Bash(batolin:*)"];
    case "antigravity":
      return ["agy"];
    case "dsh":
      return ["dsh", "--profile", profile];
    case "codex":
      return ["codex"];
    case "opencode":
      return ["opencode"];
    default:
      return null;
  }
}

/** The default prompt of seat `name`. */
export function defaultPrompt(name: string): string {
  return `You are the ${name} seat. Run batolin guide, then do what the messages ask.`;
}

/** A dsh profile's name as seat add takes it: a name, never an option. */
export function isProfileName(v: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v);
}

/**
 * Whether `argv` is what a session's seat of `host` may start with (4.14): the host's default for
 * a session, dsh's with any profile named (whether it is there is the caller's to check).
 */
export function isSessionArgv(host: string, argv: unknown): argv is string[] {
  if (!Array.isArray(argv)) return false;
  const profile: unknown = argv[2];
  const want = defaultArgv(
    host,
    typeof profile === "string" && isProfileName(profile) ? profile : DEFAULT_DSH_PROFILE,
    true,
  );
  return want !== null && want.length === argv.length && want.every((a, i) => a === argv[i]);
}

/**
 * The permission mode a seat's start.argv itself names, where the host has options for it: null
 * for none; `unknown` when it allows commands by rules of its own, which are not read here.
 */
export function argvMode(
  host: string,
  argv: readonly string[],
): { mode: string } | "unknown" | null {
  if (host !== "claude-code") return null;
  if (argv.includes("--dangerously-skip-permissions")) return { mode: "bypassPermissions" };
  let mode: string | null = null;
  argv.forEach((a, i) => {
    if (a === "--permission-mode") mode = argv[i + 1] ?? null;
    else if (a.startsWith("--permission-mode=")) mode = a.slice("--permission-mode=".length);
  });
  if (mode !== null) return { mode };
  const allows = (a: string) => /^--allowed-?tools(=|$)/i.test(a);
  // batolin's own rule aside, which lets batolin's command alone go unasked; more may follow it.
  const own = defaultArgv(host) ?? [];
  const isOwn = own.every((a, i) => a === argv[i]);
  const rest = isOwn ? argv.slice(own.length) : argv;
  const added = isOwn && rest[0] !== undefined && !rest[0].startsWith("-");
  return added || rest.some(allows) ? "unknown" : null;
}
