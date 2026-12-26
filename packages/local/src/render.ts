// Plain-text output for the command line.

import { seen } from "./seen.ts";

/** Left-aligned columns separated by two spaces; trailing spaces trimmed. A row is one line. */
export function table(
  header: string[],
  given: string[][],
  /** How many columns a text takes: its length, unless it may be wider (Chinese). */
  wide: (text: string) => number = (text) => text.length,
): string {
  const rows = given.map((r) => r.map(seen));
  const widths = header.map((h, i) => Math.max(wide(h), ...rows.map((r) => wide(r[i] ?? ""))));
  const fmt = (r: string[]) =>
    r
      .map((c, i) => c + " ".repeat(Math.max(0, (widths[i] ?? 0) - wide(c))))
      .join("  ")
      .trimEnd();
  return `${[header, ...rows].map(fmt).join("\n")}\n`;
}
