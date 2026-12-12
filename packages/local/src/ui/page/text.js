// batolin ui's page: strings from batolin's data made visible as plain text (4.13 "显示").
// Everything from the data goes into the page as text nodes (textContent), never as HTML; here,
// control characters and the characters that change the writing direction become visible
// marks, so that they cannot change how the page looks.
//
// Plain JavaScript, run by the browser as a module and imported by the tests in Node.

/** The characters that change the writing direction (marks, embeddings, overrides, isolates). */
const BIDI = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);

/** `U+XXXX` in angle brackets: how a character that may not be shown as itself is shown. */
function mark(code) {
  return `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`;
}

/**
 * `s` with every C0 and C1 control character, DEL, the line and paragraph separators and every
 * direction-changing character made visible: C0 and DEL as their control pictures (U+2400…),
 * the rest as ⟨U+XXXX⟩. With `multiline`, LF and tab are kept (a message body).
 * @param {unknown} s
 * @param {{ multiline?: boolean }} [options]
 * @returns {string}
 */
export function visible(s, options = {}) {
  const multiline = options.multiline === true;
  let out = "";
  for (const ch of String(s)) {
    const code = ch.codePointAt(0) ?? 0;
    if (multiline && (code === 0x0a || code === 0x09)) out += ch;
    else if (code < 0x20) out += String.fromCodePoint(0x2400 + code);
    else if (code === 0x7f) out += "␡";
    else if ((code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      out += mark(code);
    } else if (BIDI.has(code)) out += mark(code);
    else out += ch;
  }
  return out;
}

/**
 * A new element with `text` as its only content, made visible.
 * @param {Document} doc
 * @param {string} tag
 * @param {unknown} text
 * @param {{ multiline?: boolean, className?: string }} [options]
 */
export function textElement(doc, tag, text, options = {}) {
  const el = doc.createElement(tag);
  if (options.className !== undefined) el.className = options.className;
  el.textContent = visible(text, options);
  return el;
}
