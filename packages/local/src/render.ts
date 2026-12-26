// Plain-text output for the command line.

import { width } from "./cli/picker.ts";
import { seen } from "./seen.ts";

/**
 * Left-aligned columns separated by two spaces; trailing spaces trimmed. A row is one line. A cell
 * counts for the columns it takes in a terminal: a Chinese character, two, in any command's table
 * (a session's name may have some whatever the language).
 */
export function table(header: string[], given: string[][]): string {
  const rows = given.map((r) => r.map(seen));
  const widths = header.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i] ?? ""))));
  const fmt = (r: string[]) =>
    r
      .map((c, i) => c + " ".repeat(Math.max(0, (widths[i] ?? 0) - width(c))))
      .join("  ")
      .trimEnd();
  return `${[header, ...rows].map(fmt).join("\n")}\n`;
}
