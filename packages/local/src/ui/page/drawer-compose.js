// Seat drawer composer helpers:
//   - `@seat` and `#message` / `#thread` reference autocomplete & transcript quote formatting,
//     strictly scoped to the operator's own seats on the active line (decision 0042).
//   - Explicit multi-seat recipient chip rendering for 1-to-N person fan-out (with `cannot_answer`
//     seats clearly marked disabled).
//   - Client-side plain-text / source-code file attachment validation and safe fenced formatting
//     (zero binary uploads, zero non-spec fields).
// Pure DOM nodes only; 100% CSP safe.

import { isSeat, seatQuestion, seatTitle, stateClass } from "./graph.js";
import { iconEl } from "./icons.js";
import { textElement, visible } from "./text.js";

export const MAX_TEXT_ATTACHMENT_BYTES = 64 * 1024;
export const MAX_TOTAL_TEXT_ATTACHMENT_BYTES = 128 * 1024;
export const MAX_TEXT_ATTACHMENTS = 5;
export const BINARY_ATTACHMENT_UNSUPPORTED_NOTE =
  "Only plain-text files can be attached inline (binary and image uploads are not supported).";

const SUPPORTED_TEXT_MIMES = new Set([
  "application/json",
  "application/ld+json",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/xml",
  "application/xhtml+xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-sh",
  "application/sql",
  "image/svg+xml",
]);

/** @type {ReadonlyMap<string, string>} */
const EXT_TO_LANG = new Map([
  ["txt", "text"],
  ["log", "log"],
  ["md", "md"],
  ["markdown", "md"],
  ["json", "json"],
  ["jsonl", "json"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["toml", "toml"],
  ["ini", "ini"],
  ["cfg", "ini"],
  ["conf", "ini"],
  ["csv", "csv"],
  ["tsv", "tsv"],
  ["diff", "diff"],
  ["patch", "diff"],
  ["ts", "ts"],
  ["tsx", "tsx"],
  ["mts", "ts"],
  ["cts", "ts"],
  ["js", "js"],
  ["jsx", "jsx"],
  ["mjs", "js"],
  ["cjs", "js"],
  ["css", "css"],
  ["scss", "scss"],
  ["html", "html"],
  ["htm", "html"],
  ["xml", "xml"],
  ["svg", "xml"],
  ["py", "py"],
  ["rs", "rs"],
  ["go", "go"],
  ["rb", "rb"],
  ["java", "java"],
  ["kt", "kt"],
  ["swift", "swift"],
  ["c", "c"],
  ["cc", "cpp"],
  ["cpp", "cpp"],
  ["h", "c"],
  ["hpp", "cpp"],
  ["cs", "cs"],
  ["php", "php"],
  ["sh", "sh"],
  ["bash", "sh"],
  ["zsh", "sh"],
  ["fish", "sh"],
  ["sql", "sql"],
  ["graphql", "graphql"],
  ["proto", "proto"],
]);

const SPECIAL_TEXT_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "gnumakefile",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
]);

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   sizeBytes: number,
 *   lang: string,
 *   content: string,
 * }} TextAttachmentItem
 */

/**
 * @typedef {{
 *   kind: "at" | "hash",
 *   query: string,
 *   tokenStart: number,
 *   tokenEnd: number,
 * }} ReferenceTrigger
 */

/**
 * @typedef {{
 *   key: string,
 *   action: "fanout" | "insert",
 *   seat?: string,
 *   label: string,
 *   sub: string,
 *   insertText?: string,
 *   disabled?: boolean,
 *   active?: boolean,
 * }} DrawerReferenceItem
 */

/** @param {string} name */
function inferFileExtension(name) {
  const base = name.trim().split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (SPECIAL_TEXT_FILENAMES.has(base)) return base.replace(/^\./, "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1);
}

/**
 * Returns true if `file` has a recognized plain-text / source-code MIME type or filename extension.
 * @param {{ name?: unknown, type?: unknown }} file
 */
export function isSupportedPlainTextFile(file) {
  const mime =
    typeof file?.type === "string" ? (file.type.split(";")[0]?.trim().toLowerCase() ?? "") : "";
  const name = typeof file?.name === "string" ? file.name : "";
  const ext = inferFileExtension(name);
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return false;
  if (mime.startsWith("audio/") || mime.startsWith("video/")) return false;
  if (mime === "application/pdf" || mime === "application/zip" || mime === "application/gzip") {
    return false;
  }
  if (mime.startsWith("text/") || SUPPORTED_TEXT_MIMES.has(mime)) return true;
  if (EXT_TO_LANG.has(ext) || SPECIAL_TEXT_FILENAMES.has(name.trim().toLowerCase())) return true;
  return false;
}

/** @param {number} bytes */
export function formatByteSizeShort(bytes) {
  const n = Math.max(0, Math.round(bytes));
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
}

/** @param {Blob} file @returns {Promise<string>} */
function readBlobTextFallback(file) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader !== "function") {
      reject(new Error("FileReader unavailable"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
    reader.readAsText(file, "utf-8");
  });
}

/**
 * Validates and reads a plain-text file completely on the client without touching the server.
 * @param {{ name?: string, type?: string, size?: number, text?: () => Promise<string> }} file
 * @param {number} [existingTotalBytes]
 * @param {number} [existingCount]
 * @returns {Promise<{ ok: true, item: TextAttachmentItem } | { ok: false, error: string }>}
 */
export async function readPlainTextFile(file, existingTotalBytes = 0, existingCount = 0) {
  if (existingCount >= MAX_TEXT_ATTACHMENTS) {
    return {
      ok: false,
      error: `Up to ${MAX_TEXT_ATTACHMENTS} plain-text files can be attached per message.`,
    };
  }
  const safeName = visible(
    typeof file?.name === "string" && file.name.trim() !== "" ? file.name.trim() : "snippet.txt",
  );
  if (!isSupportedPlainTextFile(file)) {
    return { ok: false, error: BINARY_ATTACHMENT_UNSUPPORTED_NOTE };
  }
  const declaredSize = typeof file?.size === "number" && Number.isFinite(file.size) ? file.size : 0;
  if (declaredSize > MAX_TEXT_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `${safeName} exceeds the ${formatByteSizeShort(MAX_TEXT_ATTACHMENT_BYTES)} inline text attachment limit.`,
    };
  }
  let rawText = "";
  try {
    if (typeof file.text === "function") {
      rawText = await file.text();
    } else {
      rawText = await readBlobTextFallback(/** @type {unknown as Blob} */ (file));
    }
  } catch {
    return { ok: false, error: `Could not read ${safeName}.` };
  }
  if (rawText.includes("\0")) {
    return { ok: false, error: BINARY_ATTACHMENT_UNSUPPORTED_NOTE };
  }
  const normalized = rawText.replace(/\r\n?/g, "\n");
  const byteLen = new TextEncoder().encode(normalized).byteLength;
  if (byteLen > MAX_TEXT_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `${safeName} exceeds the ${formatByteSizeShort(MAX_TEXT_ATTACHMENT_BYTES)} inline text attachment limit.`,
    };
  }
  if (existingTotalBytes + byteLen > MAX_TOTAL_TEXT_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `Total inline text attachments exceed ${formatByteSizeShort(MAX_TOTAL_TEXT_ATTACHMENT_BYTES)}.`,
    };
  }
  const ext = inferFileExtension(safeName);
  const lang = EXT_TO_LANG.get(ext) ?? "";
  return {
    ok: true,
    item: {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: safeName,
      sizeBytes: byteLen,
      lang,
      content: normalized,
    },
  };
}

/** @param {string} content */
function chooseSafeFence(content) {
  let maxRun = 2;
  for (const m of content.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return "`".repeat(maxRun + 1);
}

/**
 * Formats a composer draft together with staged plain-text files into a standard string body.
 * Dynamically lengthens backtick fences so file contents containing triple backticks never escape.
 *
 * @param {string} draft
 * @param {readonly TextAttachmentItem[]} attachments
 * @returns {string}
 */
export function composeMessageWithTextAttachments(draft, attachments) {
  if (!attachments || attachments.length === 0) return draft;
  const blocks = attachments.map((att) => {
    const fence = chooseSafeFence(att.content);
    const body = att.content.endsWith("\n") ? att.content.slice(0, -1) : att.content;
    return `File: ${att.name}\n${fence}${att.lang}\n${body}\n${fence}`;
  });
  const trimmed = draft.trimEnd();
  return trimmed === "" ? blocks.join("\n\n") : `${trimmed}\n\n${blocks.join("\n\n")}`;
}

/**
 * Produces a single-line plain-text snippet suitable for inline quotes and autocomplete subtitles.
 * @param {unknown} raw
 * @param {number} [maxLen]
 */
export function stripQuoteSnippet(raw, maxLen = 140) {
  const flat = visible(
    String(raw ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Formats a transcript quote block ready to insert into the drawer composer.
 * @param {string} who
 * @param {string} rawText
 */
export function formatTranscriptQuoteBlock(who, rawText) {
  const snippet = stripQuoteSnippet(rawText, 140);
  return snippet === "" ? "" : `> [${visible(who)}] ${snippet}\n`;
}

/**
 * Detects an active `@<query>` or `#<query>` reference token immediately preceding `caretPos`.
 * @param {string} value
 * @param {number} caretPos
 * @returns {ReferenceTrigger | null}
 */
export function detectReferenceTrigger(value, caretPos) {
  const pos = Math.max(0, Math.min(value.length, caretPos));
  const before = value.slice(0, pos);
  const m = /(?:^|[\s(])([@#])([^\s@#]*)$/.exec(before);
  if (m === null) return null;
  const sym = m[1];
  const query = m[2] ?? "";
  const tokenStart = pos - query.length - 1;
  return {
    kind: sym === "#" ? "hash" : "at",
    query,
    tokenStart,
    tokenEnd: pos,
  };
}

/**
 * Replaces an active `@`/`#` trigger token with `insertText` on its own quote line.
 * @param {string} value
 * @param {number} caretPos
 * @param {ReferenceTrigger | null} trigger
 * @param {string} insertText
 */
export function applyReferenceInsertion(value, caretPos, trigger, insertText) {
  const start = trigger !== null ? trigger.tokenStart : caretPos;
  const end = trigger !== null ? trigger.tokenEnd : caretPos;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const trail = after.startsWith("\n") ? "" : "\n";
  const inserted = `${before}${lead}${insertText}${trail}`;
  return {
    value: `${inserted}${after}`,
    caret: inserted.length,
  };
}

/**
 * Removes the typed `@query` trigger token after adding a seat to the explicit fan-out chip bar.
 * @param {string} value
 * @param {number} caretPos
 * @param {ReferenceTrigger | null} trigger
 */
export function stripReferenceTriggerToken(value, caretPos, trigger) {
  if (trigger === null) return { value, caret: caretPos };
  const before = value.slice(0, trigger.tokenStart);
  const after = value.slice(trigger.tokenEnd).replace(/^ +/, "");
  return {
    value: `${before}${after}`,
    caret: before.length,
  };
}

/**
 * Builds keyboard-navigable autocomplete items for `#seat-drawer`:
 *   - `@` strictly lists the operator's own seats on the line (excluding foreign seats and
 *     inbound `source` objects per decision 0042), marking `cannot_answer` seats disabled.
 *   - `#` lists recent line threads and messages for plain-text quoting.
 *
 * @param {{
 *   kind: "at" | "hash",
 *   query: string,
 *   pickerOnly?: boolean,
 *   currentSeat: string,
 *   me: string,
 *   objects: ReadonlyMap<string, Record<string, unknown>>,
 *   cannotAnswer: ReadonlySet<string> | null,
 *   threads?: ReadonlyMap<string, { id: string, title?: string, updatedTs?: string, messages?: readonly { id?: string, body?: string, from?: string, ts?: string }[] }> | null,
 *   messages?: ReadonlyMap<string, Record<string, unknown>> | null,
 *   extraTargets: ReadonlySet<string>,
 * }} opts
 * @returns {DrawerReferenceItem[]}
 */
export function buildDrawerReferenceItems(opts) {
  const q = opts.query.trim().toLowerCase();
  /** @type {DrawerReferenceItem[]} */
  const items = [];

  if (opts.kind === "hash") {
    const seenIds = new Set();
    if (opts.threads instanceof Map) {
      const thList = [...opts.threads.values()].sort((a, b) =>
        String(b.updatedTs ?? "").localeCompare(String(a.updatedTs ?? "")),
      );
      for (const th of thList) {
        const lastMsg =
          Array.isArray(th.messages) && th.messages.length > 0
            ? th.messages[th.messages.length - 1]
            : undefined;
        const msgId = typeof lastMsg?.id === "string" && lastMsg.id !== "" ? lastMsg.id : th.id;
        const shortId = msgId.slice(0, 12);
        const title = visible(th.title ?? shortId);
        const snip = stripQuoteSnippet(lastMsg?.body ?? title, 100);
        if (
          q !== "" &&
          !msgId.toLowerCase().includes(q) &&
          !title.toLowerCase().includes(q) &&
          !snip.toLowerCase().includes(q)
        ) {
          continue;
        }
        seenIds.add(msgId);
        items.push({
          key: `th:${th.id}`,
          action: "insert",
          label: `#${shortId} · ${stripQuoteSnippet(title, 36)}`,
          sub: snip || "Thread reference",
          insertText: `> [#${shortId} · ${stripQuoteSnippet(title, 36)}]${snip ? ` ${snip}` : ""}`,
        });
        if (items.length >= 8) return items;
      }
    }
    if (opts.messages instanceof Map) {
      const msgList = [...opts.messages.values()].sort((a, b) =>
        String(b["ts"] ?? "").localeCompare(String(a["ts"] ?? "")),
      );
      for (const m of msgList) {
        const id = typeof m["id"] === "string" ? m["id"] : "";
        if (id === "" || seenIds.has(id)) continue;
        const subj = typeof m["subject"] === "string" ? m["subject"] : "";
        if (subj.startsWith("$sys.")) continue;
        const fromObj = /** @type {{ kind?: unknown, name?: unknown } | undefined} */ (m["from"]);
        const sender =
          fromObj?.kind === "person"
            ? "You"
            : typeof fromObj?.name === "string" && fromObj.name !== ""
              ? `@${fromObj.name}`
              : "message";
        const snip = stripQuoteSnippet(m["body"] ?? subj, 100);
        if (
          q !== "" &&
          !id.toLowerCase().includes(q) &&
          !sender.toLowerCase().includes(q) &&
          !snip.toLowerCase().includes(q)
        ) {
          continue;
        }
        const shortId = id.slice(0, 12);
        seenIds.add(id);
        items.push({
          key: `msg:${id}`,
          action: "insert",
          label: `#${shortId} · ${sender}`,
          sub: snip || subj,
          insertText: `> [#${shortId} · ${sender}]${snip ? ` ${snip}` : ""}`,
        });
        if (items.length >= 8) break;
      }
    }
    return items;
  }

  // `kind === "at"`: strictly own seats only (never foreign seats, never inbound `source` connectors).
  const ownSeats = [...opts.objects.values()]
    .filter((o) => {
      if (!isSeat(o)) return false;
      const owner = typeof o["user"] === "string" ? o["user"] : "";
      if (owner !== "" && opts.me !== "" && owner !== opts.me) return false;
      return typeof o["seat"] === "string" && o["seat"] !== "";
    })
    .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));

  for (const s of ownSeats) {
    const name = String(s["seat"]);
    const title = seatTitle(s, name);
    if (q !== "" && !name.toLowerCase().includes(q) && !title?.toLowerCase().includes(q)) {
      continue;
    }
    const st = stateClass(s["state"]);
    const cannotReply = Boolean(opts.cannotAnswer?.has(name));
    const selected = opts.extraTargets.has(name);

    if (name !== opts.currentSeat) {
      items.push({
        key: `fanout:${name}`,
        action: "fanout",
        seat: name,
        disabled: cannotReply && !selected,
        active: selected,
        label: selected ? `Remove @${name} from recipients` : `Also send to @${name}`,
        sub:
          cannotReply && !selected
            ? "Cannot answer you under current rules"
            : `${title ? `${title} · ` : ""}${st}`,
      });
    }

    if (!opts.pickerOnly) {
      const sq = seatQuestion(s);
      const waitTxt = typeof s["waiting_for"] === "string" ? s["waiting_for"] : "";
      const errTxt = typeof s["error"] === "string" ? s["error"] : "";
      const contextRaw = sq?.text || waitTxt || errTxt || title || st;
      const snip = stripQuoteSnippet(contextRaw, 96);
      items.push({
        key: `quote:${name}`,
        action: "insert",
        seat: name,
        label: `Quote @${name}`,
        sub: snip,
        insertText: `> [@${name}]${snip ? ` ${snip}` : ""}`,
      });
    }
  }

  return items.slice(0, 10);
}

/**
 * Counts how many other own seats exist on the line so `#drawer-compose-at` only shows when fan-out is meaningful.
 * @param {ReadonlyMap<string, Record<string, unknown>>} objects
 * @param {string} currentSeat
 * @param {string} me
 */
export function countOtherOwnSeats(objects, currentSeat, me) {
  let count = 0;
  for (const o of objects.values()) {
    if (!isSeat(o)) continue;
    const name = typeof o["seat"] === "string" ? o["seat"] : "";
    if (name === "" || name === currentSeat) continue;
    const owner = typeof o["user"] === "string" ? o["user"] : "";
    if (owner !== "" && me !== "" && owner !== me) continue;
    count += 1;
  }
  return count;
}

/**
 * Renders the explicit 1-to-N recipient bar (`To: @primary` + removable `@extra ×` chips).
 * @param {Document} doc
 * @param {HTMLElement} hostEl
 * @param {string} primarySeat
 * @param {readonly string[]} extraSeats
 * @param {ReadonlySet<string> | null} cannotAnswer
 * @param {(seat: string) => void} onRemove
 */
export function renderDrawerFanoutBar(
  doc,
  hostEl,
  primarySeat,
  extraSeats,
  cannotAnswer,
  onRemove,
) {
  if (extraSeats.length === 0) {
    hostEl.hidden = true;
    hostEl.replaceChildren();
    return;
  }
  hostEl.hidden = false;
  const label = textElement(doc, "span", `To @${primarySeat} +`, {
    className: "drawer-fanout-lbl mono",
  });
  const chips = extraSeats.map((seat) => {
    const blocked = Boolean(cannotAnswer?.has(seat));
    const chip = doc.createElement("span");
    chip.className = `drawer-chip is-seat${blocked ? " is-warn" : ""}`;
    chip.setAttribute("data-fanout-seat", seat);
    if (blocked) chip.title = "This seat cannot reply to you under current rules.";
    chip.append(textElement(doc, "span", `@${seat}`, { className: "mono" }));
    const rmBtn = doc.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "drawer-chip-rm";
    rmBtn.title = `Remove @${seat}`;
    rmBtn.setAttribute("aria-label", `Remove @${seat}`);
    rmBtn.append(iconEl(doc, "close", { size: 9 }));
    rmBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onRemove(seat);
    });
    chip.append(rmBtn);
    return chip;
  });
  hostEl.replaceChildren(label, ...chips);
}

/**
 * Renders staged plain-text attachment chips (`filename · size ×`).
 * @param {Document} doc
 * @param {HTMLElement} hostEl
 * @param {readonly TextAttachmentItem[]} items
 * @param {(id: string) => void} onRemove
 */
export function renderDrawerAttachTray(doc, hostEl, items, onRemove) {
  if (items.length === 0) {
    hostEl.hidden = true;
    hostEl.replaceChildren();
    return;
  }
  hostEl.hidden = false;
  const chips = items.map((item) => {
    const chip = doc.createElement("span");
    chip.className = "drawer-chip is-file";
    chip.setAttribute("data-attach-id", item.id);
    chip.append(
      iconEl(doc, "paperclip", { size: 10 }),
      textElement(doc, "span", item.name, { className: "drawer-chip-name mono" }),
      textElement(doc, "span", formatByteSizeShort(item.sizeBytes), {
        className: "drawer-chip-meta mono",
      }),
    );
    const rmBtn = doc.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "drawer-chip-rm";
    rmBtn.title = `Remove ${item.name}`;
    rmBtn.setAttribute("aria-label", `Remove ${item.name}`);
    rmBtn.append(iconEl(doc, "close", { size: 9 }));
    rmBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onRemove(item.id);
    });
    chip.append(rmBtn);
    return chip;
  });
  hostEl.replaceChildren(...chips);
}

/**
 * Renders the keyboard-navigable `@seat` / `#message` reference popover inside `#drawer-composer`.
 * @param {Document} doc
 * @param {HTMLElement} hostEl
 * @param {{ open: boolean, items: readonly DrawerReferenceItem[], idx: number }} state
 * @param {(item: DrawerReferenceItem) => void} onPick
 */
export function renderDrawerRefPopover(doc, hostEl, state, onPick) {
  if (!state.open || state.items.length === 0) {
    hostEl.hidden = true;
    hostEl.replaceChildren();
    return;
  }
  hostEl.hidden = false;
  const rows = state.items.map((item, i) => {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(i === state.idx));
    btn.setAttribute("data-ref-key", item.key);
    if (item.disabled) {
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
    }
    btn.className = `drawer-ref-item${i === state.idx ? " is-active" : ""}${
      item.active ? " is-selected" : ""
    }${item.disabled ? " is-disabled" : ""}`;
    const main = doc.createElement("div");
    main.className = "drawer-ref-main";
    main.append(
      iconEl(doc, item.action === "fanout" ? "at" : "reply", { size: 11 }),
      textElement(doc, "span", item.label, { className: "drawer-ref-lbl" }),
    );
    btn.append(main);
    if (item.sub !== "") {
      btn.append(textElement(doc, "span", item.sub, { className: "drawer-ref-sub" }));
    }
    btn.addEventListener("pointerdown", (ev) => {
      // Keep focus inside textarea when clicking an autocomplete row.
      ev.preventDefault();
    });
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!item.disabled) onPick(item);
    });
    return btn;
  });
  hostEl.replaceChildren(...rows);
}
