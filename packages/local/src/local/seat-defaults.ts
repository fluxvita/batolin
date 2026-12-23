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
 * Whether `argv` is the host's default for a session (dsh's with any profile name): what a session
 * may write (4.13: never an argv of its own).
 */
export function isDefaultArgv(host: string, argv: readonly string[]): boolean {
  if (host === "dsh") {
    const [cmd, flag, profile] = argv;
    return (
      argv.length === 3 && cmd === "dsh" && flag === "--profile" && isProfileName(profile ?? "")
    );
  }
  const want = defaultArgv(host, DEFAULT_DSH_PROFILE, true);
  return want !== null && want.length === argv.length && want.every((a, i) => a === argv[i]);
}
