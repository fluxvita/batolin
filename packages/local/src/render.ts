// Plain-text output for the command line.

import { seen } from "./seen.ts";

/** Left-aligned columns separated by two spaces; trailing spaces trimmed. A row is one line. */
export function table(header: string[], given: string[][]): string {
  const rows = given.map((r) => r.map(seen));
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const fmt = (r: string[]) =>
    r
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join("  ")
      .trimEnd();
  return `${[header, ...rows].map(fmt).join("\n")}\n`;
}
