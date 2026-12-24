// The separator markers of delivered messages (4.6 "分隔行"), found again in a text that holds
// whole batches: what a host gives its hook says so which messages entered the session (4.14
// "结束"). Pure: no I/O; the hook loads it, so it imports nothing.

/** The most markers one report carries (4.14 `entered`, initial value). */
export const ENTERED_MAX = 256;

/** One marker. */
export const MARKER = /^[0-9a-f]{8}$/;

const OPENS = /^<<< (?:refs |author )?([0-9a-f]{8})\r?$/;

/**
 * The markers of the messages that are whole in `text`, in order, each once, the first
 * ENTERED_MAX. What stands between a marker's two lines is a message's own text and is passed over:
 * no line in it counts, however much it looks like a marker's (its own marker is never in it).
 */
export function markersIn(text: string): string[] {
  const lines = text.split("\n");
  /** Where each closing line is; the last of the same ones. */
  const closes = new Map<string, number>();
  for (const [i, line] of lines.entries()) if (line.startsWith(">>> ")) closes.set(line.trim(), i);
  const found = new Set<string>();
  for (let i = 0; i < lines.length && found.size < ENTERED_MAX; i++) {
    const marker = OPENS.exec(lines[i] as string)?.[1];
    if (marker === undefined) continue;
    const close = closes.get(`>>> ${marker}`);
    // Its end is not there: not a whole message, or a line someone typed.
    if (close === undefined || close < i) continue;
    found.add(marker);
    i = close;
  }
  return [...found];
}
