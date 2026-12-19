// Commands as a POSIX shell reads them back: for a person to copy (seat show's open, batolin ui's
// seat.enter `command.shell`) and for the script a terminal runs (terminal.ts).

/** A word as a POSIX shell reads it back: quoted unless it is plain. */
export function quoteWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** A command and its environment on one line, the environment first, each word quoted. */
export function shellLine(argv: readonly string[], env: Readonly<Record<string, string>>): string {
  const assignments = Object.entries(env).map(([k, v]) => `${k}=${quoteWord(v)}`);
  return [...assignments, ...argv.map(quoteWord)].join(" ");
}
