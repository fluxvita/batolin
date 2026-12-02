// The command the hook settings run (launch.ts hookSettings appends the event name).
//
// `batolin hook claude-code <Event>`, a subcommand of the CLI (src/cli/commands/hook.ts). The CLI
// is the one program a session already has, and the hook starts in the same cold-start budget as
// any CLI call (scripts/hook-coldstart.ts measures it). The executable is not looked up on the session's PATH: the local process writes the
// settings with the absolute argv it runs as itself (for example `[process.execPath, <cli.js>]`),
// so a session's PATH cannot redirect the hook to another program.

/** The subcommand after the batolin executable; the event name follows. */
export const HOOK_SUBCOMMAND = ["hook", "claude-code"] as const;

/** The hook command for hookSettings, given the absolute argv of the batolin CLI. */
export function hookCommand(batolin: readonly string[]): string[] {
  if (batolin.length === 0) throw new Error("the batolin command is empty");
  return [...batolin, ...HOOK_SUBCOMMAND];
}
