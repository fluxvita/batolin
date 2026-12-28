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

/**
 * Copies text via callback or Clipboard API with subtle inline button feedback.
 * @param {string} text
 * @param {HTMLButtonElement} btn
 * @param {((text: string, btn?: HTMLButtonElement | null) => void) | undefined} onCopy
 */
function copyWithFeedback(text, btn, onCopy) {
  if (typeof onCopy === "function") {
    onCopy(text, btn);
    return;
  }
  try {
    void globalThis.navigator?.clipboard?.writeText(text);
  } catch {
    // Ignore clipboard unavailability in restricted frames.
  }
  const prev = btn.textContent ?? "";
  btn.textContent = "Copied";
  btn.classList?.add("is-copied");
  globalThis.setTimeout?.(() => {
    btn.textContent = prev;
    btn.classList?.remove("is-copied");
  }, 1100);
}

/**
 * Safely decodes a `file://` URL into a local path string (keeping `#L...` anchor if present).
 * @param {string} href
 * @returns {string}
 */
function decodeFileHref(href) {
  const stripped = href.replace(/^file:\/\//i, "");
  try {
    return decodeURIComponent(stripped);
  } catch {
    return stripped;
  }
}

/**
 * Derives a compact display label for a `file://` capsule (basename + optional line suffix).
 * @param {string} localPath
 * @param {string | null} [rawLabel]
 * @returns {string}
 */
function shortFileChipLabel(localPath, rawLabel = null) {
  const hashIdx = localPath.indexOf("#");
  const pathOnly = hashIdx >= 0 ? localPath.slice(0, hashIdx) : localPath;
  const anchor = hashIdx >= 0 ? localPath.slice(hashIdx) : "";
  const lbl = rawLabel !== null ? rawLabel.trim() : "";
  if (lbl !== "" && !lbl.includes("/") && !lbl.includes("\\") && !/^file:/i.test(lbl)) {
    return visible(anchor !== "" && !lbl.includes("#") ? `${lbl}${anchor}` : lbl);
  }
  const trimmed = pathOnly.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter((p) => p !== "");
  const base = parts[parts.length - 1] ?? (trimmed || localPath);
  return visible(`${base}${anchor}`);
}

/**
 * Derives a compact display label for a `conversation://` capsule.
 * @param {string} href
 * @param {string | null} [rawLabel]
 * @returns {string}
 */
function shortConversationLabel(href, rawLabel = null) {
  const lbl = rawLabel !== null ? rawLabel.trim() : "";
  if (lbl !== "" && !/^conversation:\/\//i.test(lbl)) return visible(lbl);
  const id = href.replace(/^conversation:\/\//i, "").trim();
  const shortId = id.length > 10 ? id.slice(0, 8) : id;
  return visible(shortId !== "" ? `session ${shortId}` : "session");
}

/**
 * Splits a Markdown table row `| a | b |` into trimmed cell strings.
 * @param {string} line
 * @returns {string[]}
 */
function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

/** @param {string} line */
function isTableSepLine(line) {
  const s = line.trim();
  if (!s.includes("-") || !s.includes("|")) return false;
  const cells = splitTableRow(s);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/**
 * @typedef {{
 *   className?: string,
 *   collapsible?: boolean,
 *   expanded?: boolean,
 *   compactClamp?: boolean,
 *   onToggleExpand?: (expanded: boolean) => void,
 *   collapseChars?: number,
 *   collapseLines?: number,
 *   onCopy?: (text: string, btn?: HTMLButtonElement | null) => void,
 *   canOpenExternalLink?: (url: string) => boolean,
 *   onExternalLink?: (url: string, label: string, btn: HTMLButtonElement) => void,
 * }} RenderMarkdownOptions
 */

/**
 * Appends inline Markdown nodes using pure DOM calls only (zero HTML parsing, every character
 * routed through `visible()`). `file://` and `conversation://` become copy-only capsules; `http(s)`
 * links route through `onExternalLink` (0048 confirmation dialog) and never open directly.
 * @param {Document} doc
 * @param {Node} parent
 * @param {string} line
 * @param {RenderMarkdownOptions} [opts]
 */
function appendInlineMarkdown(doc, parent, line, opts = {}) {
  const tokenRe =
    /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*|(file:\/\/\/[^\s<>()]+[^\s<>().,;:!?"'\]])|(conversation:\/\/[^\s<>()]+[^\s<>().,;:!?"'\]])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?"'\]])/gi;
  let last = 0;

  /** @param {string} href @param {string | null} label */
  const appendFileCapsule = (href, label) => {
    const localPath = decodeFileHref(href);
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "md-file-chip";
    btn.title = `Copy path: ${visible(localPath)}`;
    btn.setAttribute("data-copy-target", localPath);
    btn.textContent = shortFileChipLabel(localPath, label);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      copyWithFeedback(localPath, btn, opts.onCopy);
    });
    parent.appendChild(btn);
  };

  /** @param {string} href @param {string | null} label */
  const appendConvCapsule = (href, label) => {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "md-file-chip is-conv";
    btn.title = `Copy conversation link: ${visible(href)}`;
    btn.setAttribute("data-copy-target", href);
    btn.textContent = shortConversationLabel(href, label);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      copyWithFeedback(href, btn, opts.onCopy);
    });
    parent.appendChild(btn);
  };

  /** @param {string} url @param {string} label */
  const appendExternalLink = (url, label) => {
    const allowed =
      typeof opts.onExternalLink === "function" &&
      (typeof opts.canOpenExternalLink !== "function" || opts.canOpenExternalLink(url));
    if (allowed) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "md-link md-ext-link";
      btn.title = `Open external link (requires confirmation): ${visible(url)}`;
      btn.setAttribute("data-ext-url", url);
      btn.textContent = visible(label);
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        opts.onExternalLink?.(url, label, btn);
      });
      parent.appendChild(btn);
    } else {
      parent.appendChild(doc.createTextNode(visible(label)));
    }
  };

  for (const m of line.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      parent.appendChild(doc.createTextNode(visible(line.slice(last, idx))));
    }
    if (m[1] !== undefined) {
      const code = doc.createElement("code");
      code.className = "md-inline-code";
      code.textContent = visible(m[1]);
      parent.appendChild(code);
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const label = m[2];
      const href = m[3];
      if (/^file:\/\//i.test(href)) {
        appendFileCapsule(href, label);
      } else if (/^conversation:\/\//i.test(href)) {
        appendConvCapsule(href, label);
      } else if (/^https?:\/\//i.test(href)) {
        appendExternalLink(href, label);
      } else {
        parent.appendChild(doc.createTextNode(visible(label)));
      }
    } else if (m[4] !== undefined) {
      const strong = doc.createElement("strong");
      appendInlineMarkdown(doc, strong, m[4], opts);
      parent.appendChild(strong);
    } else if (m[5] !== undefined) {
      const del = doc.createElement("del");
      appendInlineMarkdown(doc, del, m[5], opts);
      parent.appendChild(del);
    } else if (m[6] !== undefined) {
      const em = doc.createElement("em");
      appendInlineMarkdown(doc, em, m[6], opts);
      parent.appendChild(em);
    } else if (m[7] !== undefined) {
      appendFileCapsule(m[7], null);
    } else if (m[8] !== undefined) {
      appendConvCapsule(m[8], null);
    } else if (m[9] !== undefined) {
      appendExternalLink(m[9], m[9]);
    }
    last = idx + m[0].length;
  }
  if (last < line.length) {
    parent.appendChild(doc.createTextNode(visible(line.slice(last))));
  }
}

/**
 * Pure-DOM, 100% CSP-safe Markdown renderer for read-only assistant transcript turns.
 * Never parses HTML strings; routes every visible character through `visible()`.
 *
 * - `file://` and `conversation://` render as compact copy-only capsules (Decision 0048).
 * - `http(s)://` links route through `onExternalLink` confirmation dialog (Decision 0048).
 * - GFM tables preserve every column even on jagged rows.
 * - Long replies support smooth collapsible clamping with persistent expand state.
 *
 * @param {Document} doc
 * @param {unknown} rawText
 * @param {RenderMarkdownOptions} [options]
 * @returns {HTMLElement}
 */
export function renderMarkdown(doc, rawText, options = {}) {
  const source = String(rawText ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  const root = doc.createElement("div");
  root.className = options.className ? `md-root ${options.className}` : "md-root";

  const content = doc.createElement("div");
  content.className = "md-content";
  root.appendChild(content);

  if (source === "") return root;

  const lines = source.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed === "") {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fence = /^```([^\s`]*)\s*$/.exec(trimmed);
    if (fence !== null) {
      const lang = fence[1] ?? "";
      /** @type {string[]} */
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test((lines[i] ?? "").trim())) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeStr = codeLines.join("\n");
      const wrap = doc.createElement("div");
      wrap.className = "md-code-wrap";
      const bar = doc.createElement("div");
      bar.className = "md-code-bar";
      bar.appendChild(textElement(doc, "span", lang || "code", { className: "md-code-lang" }));
      const cpBtn = doc.createElement("button");
      cpBtn.type = "button";
      cpBtn.className = "md-code-copy";
      cpBtn.textContent = "Copy";
      cpBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        copyWithFeedback(codeStr, cpBtn, options.onCopy);
      });
      bar.appendChild(cpBtn);
      const pre = doc.createElement("pre");
      pre.className = "md-code";
      const codeEl = doc.createElement("code");
      codeEl.textContent = visible(codeStr, { multiline: true });
      pre.appendChild(codeEl);
      wrap.append(bar, pre);
      content.appendChild(wrap);
      continue;
    }

    // 2. Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      const hr = doc.createElement("hr");
      hr.className = "md-hr";
      content.appendChild(hr);
      i += 1;
      continue;
    }

    // 3. Heading (# .. ####)
    const hd = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hd !== null) {
      const lvl = Math.min(4, (hd[1] ?? "#").length);
      const tag = lvl === 1 ? "h3" : lvl === 2 ? "h4" : lvl === 3 ? "h5" : "h6";
      const hEl = doc.createElement(tag);
      hEl.className = `md-h md-h${lvl}`;
      appendInlineMarkdown(doc, hEl, (hd[2] ?? "").trim(), options);
      content.appendChild(hEl);
      i += 1;
      continue;
    }

    // 4. GFM Table (preserves extra columns on jagged rows)
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSepLine(lines[i + 1] ?? "")) {
      const headers = splitTableRow(trimmed);
      i += 2;
      /** @type {string[][]} */
      const bodyRows = [];
      while (i < lines.length) {
        const rowLine = (lines[i] ?? "").trim();
        if (rowLine === "" || !rowLine.includes("|")) break;
        bodyRows.push(splitTableRow(rowLine));
        i += 1;
      }
      const colCount = Math.max(headers.length, ...bodyRows.map((r) => r.length));
      const tw = doc.createElement("div");
      tw.className = "md-table-wrap";
      const tbl = doc.createElement("table");
      tbl.className = "md-table";
      const thead = doc.createElement("thead");
      const htr = doc.createElement("tr");
      for (let c = 0; c < colCount; c += 1) {
        const th = doc.createElement("th");
        appendInlineMarkdown(doc, th, headers[c] ?? "", options);
        htr.appendChild(th);
      }
      thead.appendChild(htr);
      tbl.appendChild(thead);
      const tbody = doc.createElement("tbody");
      for (const r of bodyRows) {
        const tr = doc.createElement("tr");
        for (let c = 0; c < colCount; c += 1) {
          const td = doc.createElement("td");
          appendInlineMarkdown(doc, td, r[c] ?? "", options);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      tw.appendChild(tbl);
      content.appendChild(tw);
      continue;
    }

    // 5. Blockquote
    if (/^>\s?/.test(trimmed)) {
      const bq = doc.createElement("blockquote");
      bq.className = "md-quote";
      /** @type {string[]} */
      const qLines = [];
      while (i < lines.length && /^>\s?/.test((lines[i] ?? "").trim())) {
        qLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      qLines.forEach((ql, idx) => {
        if (idx > 0) bq.appendChild(doc.createElement("br"));
        appendInlineMarkdown(doc, bq, ql, options);
      });
      content.appendChild(bq);
      continue;
    }

    // 6. Unordered or ordered list
    const ulMatch = /^\s*[-*•]\s+(.+)$/.exec(line);
    const olMatch = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (ulMatch !== null || olMatch !== null) {
      const ordered = olMatch !== null;
      const listEl = doc.createElement(ordered ? "ol" : "ul");
      listEl.className = ordered ? "md-ol" : "md-ul";
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        const mItem = ordered ? /^\s*\d+[.)]\s+(.+)$/.exec(cur) : /^\s*[-*•]\s+(.+)$/.exec(cur);
        if (mItem === null) break;
        const li = doc.createElement("li");
        appendInlineMarkdown(doc, li, mItem[1] ?? "", options);
        listEl.appendChild(li);
        i += 1;
      }
      content.appendChild(listEl);
      continue;
    }

    // 7. Paragraph
    /** @type {string[]} */
    const pLines = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      const ct = cur.trim();
      if (
        ct === "" ||
        /^```/.test(ct) ||
        /^#{1,4}\s+/.test(ct) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(ct) ||
        /^>\s?/.test(ct) ||
        /^\s*[-*•]\s+/.test(cur) ||
        /^\s*\d+[.)]\s+/.test(cur) ||
        (ct.includes("|") && i + 1 < lines.length && isTableSepLine(lines[i + 1] ?? ""))
      ) {
        break;
      }
      pLines.push(ct);
      i += 1;
    }
    if (pLines.length > 0) {
      const p = doc.createElement("p");
      p.className = "md-p";
      pLines.forEach((pl, idx) => {
        if (idx > 0) p.appendChild(doc.createElement("br"));
        appendInlineMarkdown(doc, p, pl, options);
      });
      content.appendChild(p);
    } else {
      const p = doc.createElement("p");
      p.className = "md-p";
      appendInlineMarkdown(doc, p, trimmed, options);
      content.appendChild(p);
      i += 1;
    }
  }

  const maxChars = options.collapseChars ?? 1800;
  const maxLines = options.collapseLines ?? 24;
  const shouldClamp =
    options.collapsible === true && (source.length > maxChars || lines.length > maxLines);
  if (shouldClamp) {
    const startExpanded = options.expanded === true;
    const expandLabel =
      lines.length > 3 ? `Show full reply (${lines.length} lines)` : "Show full reply";
    if (!startExpanded) {
      content.classList.add("is-clamped");
      if (options.compactClamp === true) content.classList.add("is-compact-clamp");
    }
    const toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "md-expand-btn";
    toggle.textContent = startExpanded ? "Collapse" : expandLabel;
    toggle.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const nextExpanded = content.classList.contains("is-clamped");
      content.classList.toggle("is-clamped", !nextExpanded);
      if (options.compactClamp === true) {
        content.classList.toggle("is-compact-clamp", !nextExpanded);
      }
      toggle.textContent = nextExpanded ? "Collapse" : expandLabel;
      options.onToggleExpand?.(nextExpanded);
    });
    root.appendChild(toggle);
  }

  return root;
}

/**
 * Strips Markdown punctuation for compact single-line previews (jump rail tooltips, summaries).
 * @param {unknown} raw
 * @returns {string}
 */
export function stripMarkdownPlain(raw) {
  return visible(String(raw ?? ""))
    .replace(/\[([^\]\n]+)\]\((?:[^)\s]+)\)/g, "$1")
    .replace(/(?:^|\s)#{1,6}\s+/g, " ")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
