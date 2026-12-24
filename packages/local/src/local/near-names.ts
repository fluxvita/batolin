// Names like one that is not there: a line mistyped is answered with the lines there are, the
// likeliest first (4.13 "加入", 4.14 `unknown_name`'s `lines`).

/** The most lines an error names (4.14). */
export const NEAR_LINES_MAX = 20;
/** The most other lines a claimed notice names, for a line that is new (4.6). */
export const OTHER_LINES_MAX = 5;
/** A name this many edits away, or fewer, is likely the one meant. */
const NEAR_EDITS = 2;

/** How many characters to insert, delete or replace to make `a` into `b`. */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const replaced = (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(replaced, (row[j] as number) + 1, (next[j - 1] as number) + 1));
    }
    row = next;
  }
  return row[b.length] as number;
}

/** For a line not among `known`: the others, the nearest first; null when it is one of them. */
export function othersThan(line: string, known: readonly string[]): string[] | null {
  return known.includes(line) ? null : nearestFirst(line, known).slice(0, OTHER_LINES_MAX);
}

/** `names`, those a character or two from `name` first, the nearest of them first; then by name. */
export function nearestFirst(name: string, names: readonly string[]): string[] {
  const far = (n: string) => {
    const d = editDistance(name, n);
    return d <= NEAR_EDITS ? d : NEAR_EDITS + 1;
  };
  return names
    .map((n) => ({ n, d: far(n) }))
    .sort((a, b) => a.d - b.d || (a.n < b.n ? -1 : 1))
    .map(({ n }) => n);
}
