// Text shortened to so many bytes: for a report or a reply that has a limit.

/** `text` cut to at most `max` bytes of UTF-8, never inside a character. */
export function cutBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  // No character is less than a byte: what is past so many of them is not looked at.
  const bytes = Buffer.from(text.slice(0, max + 1));
  let end = max;
  // Back to where the character that does not fit whole begins.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.toString("utf8", 0, end);
}
