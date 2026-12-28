// Short names of hosts, for the command line alone (4.13 `--host`): what is written into the
// configuration, sent to the local process or declared by an adapter is the host's own name.

const ALIASES: Readonly<Record<string, string>> = { agy: "antigravity", claude: "claude-code" };

/** The host's own name, for one of these or that name itself. */
export const hostNamed = (name: string): string =>
  Object.hasOwn(ALIASES, name) ? (ALIASES[name] as string) : name;

export const isHostAlias = (name: string): boolean => Object.hasOwn(ALIASES, name);
