// Times as a person reads them (4.13): by the clock of this computer. Apart from the pages that show
// them, for the commands that load none of them.

const two = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/**
 * A moment in a sentence a command prints, `2026-12-31 15:04`; "?" for what is no time. `at`: Unix
 * milliseconds, or as the local process and the hub write one.
 */
export function localTime(at: unknown): string {
  const d = new Date(typeof at === "number" || typeof at === "string" ? at : Number.NaN);
  if (Number.isNaN(d.getTime())) return "?";
  return `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * On a page or in a list, the date only when it is not today. `s`: Unix seconds; "?" for what is no
 * time.
 */
export function personTime(s: unknown): string {
  if (typeof s !== "number") return "?";
  const at = localTime(s * 1000);
  const today = `${day(new Date())} `;
  return at.startsWith(today) ? at.slice(today.length) : at;
}
