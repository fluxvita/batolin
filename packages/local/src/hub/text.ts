// Text from someone else as it is checked (decision 0028: the hub's and the cloud's): the
// characters that are not seen as they are.

/**
 * Characters that are not seen as they are: control characters (Cc: C0, DEL, C1), format
 * characters (Cf: bidirectional controls, zero-width ones, U+FFF9–FFFB), the line and paragraph
 * separators, every default-ignorable code point (U+00AD, U+034F, the Hangul fillers, the
 * variation selectors, …) and the tag characters U+E0000–E007F (ASCII hidden in plain sight).
 * Removed by stripUnsafe, written as visible escapes by visible(). By code point (the u flag), so
 * a character beyond the BMP is one match.
 */
export const UNSAFE =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{E0000}-\u{E007F}]/gu;

/** `text` with the characters of UNSAFE removed. */
export function stripUnsafe(text: string): string {
  return text.replace(UNSAFE, "");
}

/** Whether `text` has a character that is not seen as it is (see UNSAFE). */
export function hasUnsafe(text: string): boolean {
  UNSAFE.lastIndex = 0;
  return UNSAFE.test(text);
}
