// A time as a person reads it on a page or in a list: their clock's, the date only when it is not
// today. Apart from the pages that show it, for the commands that load none of them.

/** `s`: Unix seconds; "?" for what is no time. */
export function personTime(s: unknown): string {
  if (typeof s !== "number" || !Number.isFinite(s)) return "?";
  const [at, today] = [new Date(s * 1000), new Date()];
  if (Number.isNaN(at.getTime())) return "?";
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return at.toDateString() === today.toDateString()
    ? clock
    : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${clock}`;
}
