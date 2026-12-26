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

/**
 * `U+XXXX` in angle brackets: how a character that may not be shown as itself is shown.
 * @param {number} code
 */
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

// A name somebody else chose, as src/names.ts has it: the page's own copy, for it cannot load that
// one. Written without the `v` flag, which would keep an older browser from loading the page at all;
// a test holds the two against each other, character by character.

/** What is not seen, but for the joiners and selectors that emoji and Persian are written with. */
const UNSEEN =
  /(?!\u200c|\u200d|\ufe0e|\ufe0f)[\p{Cc}\p{Zl}\p{Zp}\ufff9-\ufffb\p{Default_Ignorable_Code_Point}]/gu;
/** What could pass for the closing mark, and the backslash; two single marks together, too. */
const MARKS = /[\p{Quotation_Mark}\u2033\u2036\u02ba\u02dd\u02ee\u05f4\u3003\\]/gu;
const SINGLE = /['\u2018\u2019\u201a\u201b\u2039\u203a\uff07]/;
const PAIR = /(?<=['\u2018\u2019\u201a\u201b\uff07])['\u2018\u2019\u201a\u201b\uff07]/gu;
/** A blank after another one. */
const BLANKS = /(?<=[\p{Zs}\u2800])[\p{Zs}\u2800]/gu;

/**
 * A name somebody else chose, in quotes: where it ends is seen, whatever is in it.
 * @param {unknown} name
 */
export function quoted(name) {
  const inside = String(name)
    .replace(UNSEEN, "?")
    .replace(MARKS, (c) => (SINGLE.test(c) ? c : `\\${c}`))
    .replace(PAIR, (c) => `\\${c}`)
    .replace(BLANKS, "\u2423");
  return `"${inside}"`;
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

/**
 * Formats a duration in milliseconds as a concise human string (`42s`, `3m12s`, `1h04m`).
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationShort(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec > 0 ? `${min}m${String(sec).padStart(2, "0")}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr}h${String(remMin).padStart(2, "0")}m` : `${hr}h`;
}

/**
 * Formats an ISO timestamp relative to `nowMs` (`刚刚`, `3分钟前`, `2小时前`, or `HH:MM`).
 * @param {string} iso
 * @param {number} [nowMs]
 * @returns {string}
 */
export function formatRelativeShort(iso, nowMs = Date.now()) {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (diffSec < 45) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
  const d = new Date(ts);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Strict plain-text renderer for messages, transcripts, and completion bodies (spec §4.13).
 * Uses pure DOM calls only (zero HTML parsing, zero link rewriting, zero dropped table columns),
 * and passes every character through `visible(..., { multiline: true })`.
 *
 * @param {Document} doc
 * @param {unknown} rawText
 * @param {{
 *   className?: string,
 *   collapsible?: boolean,
 *   expanded?: boolean,
 *   onToggleExpand?: (expanded: boolean) => void,
 *   collapseChars?: number,
 *   collapseLines?: number,
 * }} [options]
 * @returns {HTMLElement}
 */
export function renderPlainText(doc, rawText, options = {}) {
  const source = String(rawText ?? "").replace(/\r\n?/g, "\n");
  const root = doc.createElement("div");
  root.className = options.className ? `md-root ${options.className}` : "md-root";

  const content = textElement(doc, "div", source, {
    className: "md-content plain-text",
    multiline: true,
  });
  root.appendChild(content);

  if (source === "") return root;

  const lines = source.split("\n");
  const maxChars = options.collapseChars ?? 1050;
  const maxLines = options.collapseLines ?? 18;
  const shouldClamp =
    options.collapsible === true && (source.length > maxChars || lines.length > maxLines);
  if (shouldClamp) {
    const startExpanded = options.expanded === true;
    if (!startExpanded) content.classList.add("is-clamped");
    const toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "md-expand-btn";
    toggle.textContent = startExpanded ? "Collapse" : "Show more";
    toggle.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const nextExpanded = content.classList.contains("is-clamped");
      content.classList.toggle("is-clamped", !nextExpanded);
      toggle.textContent = nextExpanded ? "Collapse" : "Show more";
      options.onToggleExpand?.(nextExpanded);
    });
    root.appendChild(toggle);
  }

  return root;
}
