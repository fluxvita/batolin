// Seat drawer composer helpers (spec §4.6, §4.13, §4.14; decisions 0037, 0042, 0059):
//   - Structured `parts` staging for message quotes (`{ kind: "quote", message_id }`), transcript
//     quotes (`{ kind: "quote", seat, text }` cut cleanly at 2 KiB), and UTF-8 plain-text files
//     (`{ kind: "file", name, text }` up to 64 KiB; 8 parts and 128 KiB total; zero concatenation
//     into `body`).
//   - Batolin short message IDs (`0037` shortest unique suffix >= 4 chars) for `#…` quoting on the
//     seat's own line (excluding `$sys.*` notices and other users' messages).
//   - Inline `@name` mention completion in prose (completes name only; adds zero recipients).
//   - Explicit `"Also to…"` multi-seat picker (up to 5 own seats on the same line, `also_to`
//     carrying 1..4 other seats, mutually exclusive with `"Now"`, naming all recipients on Send).
//   - Retention (14 days), > 4 KiB inline-batch truncation notice, and one-time confirmation for
//     filenames that look like keys or credentials (`.env`, `id_rsa`, `*.pem`, etc.).
// Pure DOM nodes only; 100% CSP safe; written without the regex `v` flag.

import { isSeat, seatTitle, stateClass } from "./graph.js";
import { iconEl } from "./icons.js";
import { quoted, textElement, visible } from "./text.js";

/** Envelope version required for `parts` (spec §5.10, decision 0059). */
export const PARTS_ENVELOPE = 3;

/** Protocol limits for `parts` and `also_to` (spec §4.14, decision 0059, #771). */
export const MAX_PARTS = 8;
export const MAX_QUOTE_BYTES = 2 * 1024;
export const MAX_FILE_BYTES = 64 * 1024;
export const MAX_PARTS_BYTES = 128 * 1024;
export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_FILE_NAME_BYTES = 255;
export const INLINE_PREVIEW_BYTES = 4 * 1024;
export const MAX_ALSO_TO = 4;
export const MAX_RECIPIENTS = 1 + MAX_ALSO_TO;
export const SHORT_ID_MIN = 4;

/** Backward-compatible aliases for byte-limit constants. */
export const MAX_TEXT_ATTACHMENT_BYTES = MAX_FILE_BYTES;
export const MAX_TOTAL_TEXT_ATTACHMENT_BYTES = MAX_PARTS_BYTES;

export const BINARY_ATTACHMENT_UNSUPPORTED_NOTE =
  "Only UTF-8 plain-text files can be attached (binary and image files are not supported).";
export const FILE_RETENTION_NOTE = "Kept as long as the message (14 days).";
export const FILE_TRUNCATION_NOTE =
  "Over 4 KiB: the session sees the beginning first and has to fetch the rest.";

const ENCODER = new TextEncoder();

/** @param {string} text */
export function utf8Bytes(text) {
  return ENCODER.encode(text).byteLength;
}

/** Disallowed filename characters (`parts.ts` `NOT_IN_A_NAME`, using `u` without the `v` flag). */
const NOT_IN_A_NAME = /[/\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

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

const SUPPORTED_TEXT_EXTS = new Set([
  "txt",
  "log",
  "md",
  "markdown",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "pem",
  "key",
  "pub",
  "crt",
  "csr",
  "csv",
  "tsv",
  "diff",
  "patch",
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "css",
  "scss",
  "html",
  "htm",
  "xml",
  "svg",
  "py",
  "rs",
  "go",
  "rb",
  "java",
  "kt",
  "swift",
  "c",
  "cc",
  "cpp",
  "h",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "fish",
  "sql",
  "graphql",
  "proto",
]);

const SPECIAL_TEXT_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "gnumakefile",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".env",
  ".npmrc",
  ".netrc",
  ".pypirc",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
]);

const SAFE_ENV_SUFFIXES = new Set([".example", ".sample", ".template", ".dist"]);

/**
 * @typedef {{ kind: "quote", message_id: string }
 *   | { kind: "quote", seat: string, text: string }
 *   | { kind: "file", name: string, text: string }} AskedPart
 */

/**
 * @typedef {{
 *   id: string,
 *   kind: "quote_msg",
 *   line: string,
 *   messageId: string,
 *   shortId: string,
 *   senderLabel: string,
 *   snippet: string,
 *   sizeBytes: number,
 * } | {
 *   id: string,
 *   kind: "quote_tx",
 *   line: string,
 *   seat: string,
 *   text: string,
 *   cut: boolean,
 *   snippet: string,
 *   sizeBytes: number,
 * } | {
 *   id: string,
 *   kind: "file",
 *   name: string,
 *   text: string,
 *   sizeBytes: number,
 *   overInlineLimit: boolean,
 *   secretConfirmed?: boolean,
 * }} StagedComposerPart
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
 *   action: "fanout" | "mention" | "quote_msg" | "info",
 *   seat?: string,
 *   messageId?: string,
 *   shortId?: string,
 *   senderLabel?: string,
 *   snippet?: string,
 *   estimatedBytes?: number,
 *   insertText?: string,
 *   label: string,
 *   sub: string,
 *   disabled?: boolean,
 *   active?: boolean,
 * }} DrawerReferenceItem
 */

/**
 * Computes Batolin's short message ID (spec §4.6, decision 0037, `Store.shortId`):
 * the shortest suffix of at least 4 characters (`SHORT_ID_MIN`) that no other message ID kept on
 * the line ends with; returns `id` itself if no shorter suffix is unique.
 * @param {string} id
 * @param {Iterable<string>} allLineIds
 * @returns {string}
 */
export function computeShortMessageId(id, allLineIds) {
  if (typeof id !== "string" || id.length <= SHORT_ID_MIN) return String(id ?? "");
  /** @type {string[]} */
  const others = [];
  for (const other of allLineIds) {
    if (typeof other === "string" && other !== "" && other !== id) others.push(other);
  }
  for (let k = SHORT_ID_MIN; k < id.length; k += 1) {
    const suffix = id.slice(-k);
    if (!others.some((o) => o.endsWith(suffix))) return suffix;
  }
  return id;
}

/**
 * Cuts a transcript quote's text to at most `MAX_QUOTE_BYTES` (2 KiB) on a whole Unicode character
 * boundary, matching `quoteText` in `@fluxvita/batolin-protocol/parts.ts`.
 * @param {string} text
 * @returns {{ text: string, cut: boolean, sizeBytes: number }}
 */
export function cutQuoteText(text) {
  const total = utf8Bytes(text);
  if (total <= MAX_QUOTE_BYTES) return { text, cut: false, sizeBytes: total };
  let size = 0;
  let end = 0;
  for (const ch of text) {
    const b = utf8Bytes(ch);
    if (size + b > MAX_QUOTE_BYTES) break;
    size += b;
    end += ch.length;
  }
  return { text: text.slice(0, end), cut: true, sizeBytes: size };
}

/**
 * Converts staged UI composer parts into protocol `AskedPart[]` for person publish requests:
 *   - Message quote -> `{ kind: "quote", message_id }` ONLY (never sends `seat`, `text`, or `from`).
 *   - Transcript quote -> `{ kind: "quote", seat, text }`.
 *   - File -> `{ kind: "file", name, text }`.
 * @param {readonly StagedComposerPart[]} parts
 * @returns {AskedPart[]}
 */
export function toAskedParts(parts) {
  return parts.map((p) => {
    if (p.kind === "quote_msg") {
      return { kind: "quote", message_id: p.messageId };
    }
    if (p.kind === "quote_tx") {
      return { kind: "quote", seat: p.seat, text: p.text };
    }
    return { kind: "file", name: p.name, text: p.text };
  });
}

/**
 * Checks `parts` count and UTF-8 byte totals together with `body` against §4.14 limits.
 * @param {readonly StagedComposerPart[]} parts
 * @param {string} body
 * @returns {string | null} null when valid; plain-English error otherwise.
 */
export function validatePartsAndBody(parts, body) {
  if (parts.length > MAX_PARTS) {
    return `At most ${MAX_PARTS} quotes and files can be attached per message.`;
  }
  let partsTotal = 0;
  for (const p of parts) {
    const limit = p.kind === "file" ? MAX_FILE_BYTES : MAX_QUOTE_BYTES;
    if (p.sizeBytes > limit) {
      return p.kind === "file"
        ? `${quoted(p.name)} exceeds the ${formatByteSizeShort(MAX_FILE_BYTES)} file limit.`
        : `Quote exceeds the ${formatByteSizeShort(MAX_QUOTE_BYTES)} limit.`;
    }
    partsTotal += p.sizeBytes;
  }
  if (partsTotal > MAX_PARTS_BYTES) {
    return `Quotes and files together exceed ${formatByteSizeShort(MAX_PARTS_BYTES)}.`;
  }
  const bodyBytes = utf8Bytes(body);
  if (partsTotal + bodyBytes > MAX_BODY_BYTES) {
    return `The message and its quotes/files exceed ${formatByteSizeShort(MAX_BODY_BYTES)}.`;
  }
  return null;
}

/** @param {string} rawName */
function cleanBaseFilename(rawName) {
  const parts = rawName.trim().split(/[\\/]/);
  return parts[parts.length - 1]?.trim() ?? "";
}

/** @param {string} name */
function inferFileExtension(name) {
  const base = cleanBaseFilename(name).toLowerCase();
  if (SPECIAL_TEXT_FILENAMES.has(base)) return base.replace(/^\./, "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1);
}

/**
 * Returns true when a filename looks like a key, token, or credentials file (decision 0059 §5:
 * `.env`, `id_rsa`, `*.pem`, etc.) so the composer asks once before staging it.
 * @param {string} rawName
 * @returns {boolean}
 */
export function isLikelySecretFilename(rawName) {
  const base = cleanBaseFilename(rawName).toLowerCase();
  if (base === "") return false;
  if (base === ".env" || base.startsWith(".env.")) {
    for (const safe of SAFE_ENV_SUFFIXES) {
      if (base.endsWith(safe)) return false;
    }
    return true;
  }
  if (
    base === "id_rsa" ||
    base === "id_dsa" ||
    base === "id_ecdsa" ||
    base === "id_ed25519" ||
    base.startsWith("id_rsa.") ||
    base.startsWith("id_ed25519.") ||
    base.startsWith("id_ecdsa.")
  ) {
    return !base.endsWith(".pub");
  }
  if (
    base === ".npmrc" ||
    base === ".netrc" ||
    base === ".pypirc" ||
    base === "credentials.json" ||
    base === "client_secret.json" ||
    /^service[-_]account.*\.json$/.test(base)
  ) {
    return true;
  }
  const ext = inferFileExtension(base);
  if (
    ext === "pem" ||
    ext === "key" ||
    ext === "p12" ||
    ext === "pfx" ||
    ext === "keystore" ||
    ext === "jks" ||
    ext === "kdbx"
  ) {
    return true;
  }
  if (/(?:^|[-_.])(secret|secrets|apikey|api_key|private_key)(?:$|[-_.])/.test(base)) {
    return true;
  }
  return false;
}

/**
 * Returns true if `file` has a recognized UTF-8 plain-text MIME type or filename extension.
 * @param {{ name?: unknown, type?: unknown }} file
 */
export function isSupportedPlainTextFile(file) {
  const mime =
    typeof file?.type === "string" ? (file.type.split(";")[0]?.trim().toLowerCase() ?? "") : "";
  const rawName = typeof file?.name === "string" ? file.name : "";
  const base = cleanBaseFilename(rawName).toLowerCase();
  const ext = inferFileExtension(rawName);
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return false;
  if (mime.startsWith("audio/") || mime.startsWith("video/")) return false;
  if (mime === "application/pdf" || mime === "application/zip" || mime === "application/gzip") {
    return false;
  }
  if (mime.startsWith("text/") || SUPPORTED_TEXT_MIMES.has(mime)) return true;
  if (
    SUPPORTED_TEXT_EXTS.has(ext) ||
    SPECIAL_TEXT_FILENAMES.has(base) ||
    base.startsWith(".env.")
  ) {
    return true;
  }
  return false;
}

/** @param {number} bytes */
export function formatByteSizeShort(bytes) {
  const n = Math.max(0, Math.round(bytes));
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KiB`;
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
 * Validates and reads a plain-text file on the client into a structured `file` part candidate
 * (strictly UTF-8 without NUL, valid filename <= 255 bytes without `/` or unseen chars, <= 64 KiB,
 * total parts <= 8 and <= 128 KiB).
 * @param {{ name?: string, type?: string, size?: number, text?: () => Promise<string> }} file
 * @param {number} [existingPartsBytes]
 * @param {number} [existingPartsCount]
 * @returns {Promise<{ ok: true, item: Extract<StagedComposerPart, { kind: "file" }>, needsSecretConfirm: boolean } | { ok: false, error: string }>}
 */
export async function readPlainTextFile(file, existingPartsBytes = 0, existingPartsCount = 0) {
  if (existingPartsCount >= MAX_PARTS) {
    return {
      ok: false,
      error: `At most ${MAX_PARTS} quotes and files can be attached per message.`,
    };
  }
  const rawName = typeof file?.name === "string" ? file.name : "";
  const baseName = cleanBaseFilename(rawName) || "snippet.txt";
  if (
    utf8Bytes(baseName) > MAX_FILE_NAME_BYTES ||
    NOT_IN_A_NAME.test(baseName) ||
    (typeof baseName.isWellFormed === "function" && !baseName.isWellFormed())
  ) {
    return {
      ok: false,
      error: "File name is invalid (at most 255 bytes, with no slashes or control characters).",
    };
  }
  if (!isSupportedPlainTextFile({ name: baseName, type: file?.type })) {
    return { ok: false, error: BINARY_ATTACHMENT_UNSUPPORTED_NOTE };
  }
  const declaredSize = typeof file?.size === "number" && Number.isFinite(file.size) ? file.size : 0;
  if (declaredSize > MAX_FILE_BYTES) {
    return {
      ok: false,
      error: `${quoted(baseName)} exceeds the ${formatByteSizeShort(MAX_FILE_BYTES)} file limit.`,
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
    return { ok: false, error: `Could not read ${quoted(baseName)}.` };
  }
  if (
    rawText.includes("\0") ||
    (typeof rawText.isWellFormed === "function" && !rawText.isWellFormed())
  ) {
    return { ok: false, error: BINARY_ATTACHMENT_UNSUPPORTED_NOTE };
  }
  const byteLen = utf8Bytes(rawText);
  if (byteLen > MAX_FILE_BYTES) {
    return {
      ok: false,
      error: `${quoted(baseName)} exceeds the ${formatByteSizeShort(MAX_FILE_BYTES)} file limit.`,
    };
  }
  if (existingPartsBytes + byteLen > MAX_PARTS_BYTES) {
    return {
      ok: false,
      error: `Quotes and files together exceed ${formatByteSizeShort(MAX_PARTS_BYTES)}.`,
    };
  }
  return {
    ok: true,
    needsSecretConfirm: isLikelySecretFilename(baseName),
    item: {
      id: `part-file-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: "file",
      name: baseName,
      text: rawText,
      sizeBytes: byteLen,
      overInlineLimit: byteLen > INLINE_PREVIEW_BYTES,
    },
  };
}

/**
 * Produces a single-line plain-text snippet for UI chips and autocomplete previews.
 * @param {unknown} raw
 * @param {number} [maxLen]
 */
export function stripQuoteSnippet(raw, maxLen = 120) {
  const flat = visible(
    String(raw ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Builds a staged transcript quote part (`{ kind: "quote", seat, text }`), cutting `rawText`
 * cleanly at 2 KiB (`MAX_QUOTE_BYTES`). Returns `null` when `rawText` is blank.
 * @param {string} line
 * @param {string} seat
 * @param {string} rawText
 * @returns {Extract<StagedComposerPart, { kind: "quote_tx" }> | null}
 */
export function createTranscriptQuotePart(line, seat, rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (trimmed === "" || seat.trim() === "") return null;
  if (
    trimmed.includes("\0") ||
    (typeof trimmed.isWellFormed === "function" && !trimmed.isWellFormed())
  ) {
    return null;
  }
  const cutRes = cutQuoteText(trimmed);
  if (cutRes.text.trim() === "") return null;
  return {
    id: `part-qtx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind: "quote_tx",
    line,
    seat,
    text: cutRes.text,
    cut: cutRes.cut,
    snippet: stripQuoteSnippet(cutRes.text, 96),
    sizeBytes: cutRes.sizeBytes,
  };
}

/**
 * Checks whether a stored line message can be quoted in a person's message on `seatLine` (0059 §1):
 *   - Must belong to `seatLine` (messages of another line cannot be quoted).
 *   - Cannot be a `batolin` system notice (`$sys.*` subject or `from.kind === "system"`).
 *   - Cannot be a message sent by another user (`from.kind === "person"` with `from.user !== me`).
 *   - Must have a non-empty `id` and non-empty plain-text `body`.
 * @param {Record<string, unknown>} msg
 * @param {string} seatLine
 * @param {string} me
 * @returns {boolean}
 */
export function isQuotableMessage(msg, seatLine, me) {
  if (msg === null || typeof msg !== "object") return false;
  const id = typeof msg["id"] === "string" ? msg["id"] : "";
  if (id === "") return false;
  const msgLine = typeof msg["line"] === "string" ? msg["line"] : "";
  if (msgLine !== "" && seatLine !== "" && msgLine !== seatLine) return false;
  const subj = typeof msg["subject"] === "string" ? msg["subject"] : "";
  if (subj.startsWith("$sys.")) return false;
  const from = /** @type {{ kind?: unknown, name?: unknown, user?: unknown } | undefined} */ (
    msg["from"]
  );
  if (from === null || from === undefined || typeof from !== "object") return false;
  if (from.kind !== "seat" && from.kind !== "source" && from.kind !== "person") return false;
  if (from.kind === "person") {
    const fUser = typeof from.user === "string" ? from.user : "";
    if (fUser !== "" && me !== "" && fUser !== me) return false;
  }
  const body = typeof msg["body"] === "string" ? msg["body"].trim() : "";
  return body !== "";
}

/**
 * Detects an active `@<query>` or `#<query>` token immediately preceding `caretPos`.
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
 * Completes an inline `@<seat>` mention right at the caret without adding extra newlines or
 * mutating recipients (decision 0059 §4).
 * @param {string} value
 * @param {number} caretPos
 * @param {ReferenceTrigger | null} trigger
 * @param {string} mentionText e.g. `"@review"`
 */
export function applyInlineMentionCompletion(value, caretPos, trigger, mentionText) {
  const start = trigger !== null ? trigger.tokenStart : caretPos;
  const end = trigger !== null ? trigger.tokenEnd : caretPos;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const needsSpace = after === "" || !/^[\s.,!?;:)\]]/.test(after);
  const inserted = `${before}${mentionText}${needsSpace ? " " : ""}`;
  return {
    value: `${inserted}${after}`,
    caret: inserted.length,
  };
}

/**
 * Removes a typed `#<query>` trigger token from `body` once the message is staged into `parts`.
 * @param {string} value
 * @param {number} caretPos
 * @param {ReferenceTrigger | null} trigger
 */
export function stripReferenceTriggerToken(value, caretPos, trigger) {
  if (trigger === null) return { value, caret: caretPos };
  const before = value.slice(0, trigger.tokenStart);
  const after = value.slice(trigger.tokenEnd);
  const cleanAfter = before.endsWith(" ") && after.startsWith(" ") ? after.slice(1) : after;
  return {
    value: `${before}${cleanAfter}`,
    caret: before.length,
  };
}

/**
 * Builds keyboard-navigable items for `#drawer-ref-popover`:
 *   - `@` in prose (`pickerOnly: false`): completes `@<seat>` inline ONLY (adds nobody to `also_to`).
 *   - `"Also to…"` (`pickerOnly: true`): toggles own seats on the same line (up to 5 total seats;
 *     `cannot_answer` marked disabled).
 *   - `#` in prose (`kind: "hash"`): lists same-line quotable messages using Batolin's short ID
 *     (the last >= 4 characters, decision 0037) to stage `{ kind: "quote", message_id }` into
 *     `parts`; explains clearly when quoting is unavailable (cross-line seat or older computer).
 *
 * @param {{
 *   kind: "at" | "hash",
 *   query: string,
 *   pickerOnly?: boolean,
 *   currentSeat: string,
 *   seatLine: string,
 *   activeBoardLine?: string | null,
 *   me: string,
 *   objects: ReadonlyMap<string, Record<string, unknown>>,
 *   cannotAnswer: ReadonlySet<string> | null,
 *   messages?: ReadonlyMap<string, Record<string, unknown>> | null,
 *   extraTargets: ReadonlySet<string>,
 *   stagedPartsCount?: number,
 *   stagedPartsBytes?: number,
 *   partsUnavailableReason?: string | null,
 * }} opts
 * @returns {DrawerReferenceItem[]}
 */
export function buildDrawerReferenceItems(opts) {
  const q = opts.query.trim().toLowerCase();
  /** @type {DrawerReferenceItem[]} */
  const items = [];

  if (opts.kind === "hash") {
    if (typeof opts.partsUnavailableReason === "string" && opts.partsUnavailableReason !== "") {
      return [
        {
          key: "info:parts-unavailable",
          action: "info",
          disabled: true,
          label: "Quotes are unavailable",
          sub: opts.partsUnavailableReason,
        },
      ];
    }
    const crossLineNoMessages =
      opts.activeBoardLine !== undefined &&
      opts.activeBoardLine !== null &&
      opts.activeBoardLine !== "" &&
      opts.seatLine !== "" &&
      opts.seatLine !== opts.activeBoardLine &&
      (!(opts.messages instanceof Map) || opts.messages.size === 0);
    if (crossLineNoMessages) {
      return [
        {
          key: "info:cross-line",
          action: "info",
          disabled: true,
          label: `Only messages on ${quoted(opts.seatLine)} can be quoted`,
          sub: `@${opts.currentSeat} is on line ${quoted(opts.seatLine)}; switch to that line to quote its messages.`,
        },
      ];
    }
    if (!(opts.messages instanceof Map) || opts.messages.size === 0) {
      return [
        {
          key: "info:no-messages",
          action: "info",
          disabled: true,
          label: "No quotable messages on this line yet",
          sub: `Only messages on ${quoted(opts.seatLine || "this line")} (excluding batolin notices) can be quoted.`,
        },
      ];
    }

    const partsCount = opts.stagedPartsCount ?? 0;
    const partsBytes = opts.stagedPartsBytes ?? 0;
    const atCap = partsCount >= MAX_PARTS;

    // All message IDs kept on `seatLine` participate in short-id suffix uniqueness (0037).
    /** @type {string[]} */
    const allLineIds = [];
    /** @type {Record<string, unknown>[]} */
    const quotable = [];
    for (const m of opts.messages.values()) {
      const id = typeof m["id"] === "string" ? m["id"] : "";
      const mLine = typeof m["line"] === "string" ? m["line"] : "";
      if (id !== "" && (mLine === "" || mLine === opts.seatLine)) {
        allLineIds.push(id);
      }
      if (isQuotableMessage(m, opts.seatLine, opts.me)) {
        quotable.push(m);
      }
    }
    quotable.sort((a, b) => String(b["ts"] ?? "").localeCompare(String(a["ts"] ?? "")));

    for (const m of quotable) {
      const id = String(m["id"]);
      const shortId = computeShortMessageId(id, allLineIds);
      const fromObj = /** @type {{ kind?: unknown, name?: unknown } | undefined} */ (m["from"]);
      const senderLabel =
        fromObj?.kind === "person"
          ? "you"
          : fromObj?.kind === "source"
            ? `source ${typeof fromObj.name === "string" && fromObj.name !== "" ? fromObj.name : ""}`.trim()
            : typeof fromObj?.name === "string" && fromObj.name !== ""
              ? `@${fromObj.name}`
              : "message";
      const bodyStr = typeof m["body"] === "string" ? m["body"] : "";
      const snip = stripQuoteSnippet(bodyStr, 100);
      if (
        q !== "" &&
        !shortId.toLowerCase().includes(q) &&
        !id.toLowerCase().endsWith(q) &&
        !senderLabel.toLowerCase().includes(q) &&
        !snip.toLowerCase().includes(q)
      ) {
        continue;
      }
      const estBytes = Math.min(MAX_QUOTE_BYTES, utf8Bytes(bodyStr));
      const overTotal = partsBytes + estBytes > MAX_PARTS_BYTES;
      const disabled = atCap || overTotal;
      items.push({
        key: `msg:${id}`,
        action: "quote_msg",
        messageId: id,
        shortId,
        senderLabel,
        snippet: snip,
        estimatedBytes: estBytes,
        disabled,
        label: `#${shortId} · ${senderLabel}`,
        sub: atCap
          ? `At most ${MAX_PARTS} quotes and files per message`
          : overTotal
            ? `Exceeds ${formatByteSizeShort(MAX_PARTS_BYTES)} total parts limit`
            : snip,
      });
      if (items.length >= 8) break;
    }
    return items;
  }

  // `pickerOnly === true` ("Also to…"): strictly own seats on the same line, up to 5 total seats.
  if (opts.pickerOnly) {
    const ownSeats = [...opts.objects.values()]
      .filter((o) => {
        if (!isSeat(o)) return false;
        const owner = typeof o["user"] === "string" ? o["user"] : "";
        if (owner !== "" && opts.me !== "" && owner !== opts.me) return false;
        const name = typeof o["seat"] === "string" ? o["seat"] : "";
        return name !== "" && name !== opts.currentSeat;
      })
      .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));

    const totalSelected = 1 + opts.extraTargets.size;
    for (const s of ownSeats) {
      const name = String(s["seat"]);
      const title = seatTitle(s, name);
      if (q !== "" && !name.toLowerCase().includes(q) && !title?.toLowerCase().includes(q)) {
        continue;
      }
      const st = stateClass(s["state"]);
      const cannotReply = Boolean(opts.cannotAnswer?.has(name));
      const selected = opts.extraTargets.has(name);
      const capReached = !selected && totalSelected >= MAX_RECIPIENTS;
      const disabled = (cannotReply && !selected) || capReached;
      items.push({
        key: `fanout:${name}`,
        action: "fanout",
        seat: name,
        disabled,
        active: selected,
        label: selected ? `Remove @${name}` : `Also send to @${name}`,
        sub:
          cannotReply && !selected
            ? "Cannot answer you under current rules"
            : capReached
              ? `At most ${MAX_RECIPIENTS} seats per message`
              : `${title ? `${title} · ` : ""}${st}`,
      });
    }
    return items;
  }

  // `@<query>` in prose (`pickerOnly === false`): name completion ONLY (never adds a recipient!).
  const lineSeats = [...opts.objects.values()]
    .filter((o) => isSeat(o) && typeof o["seat"] === "string" && o["seat"] !== "")
    .sort((a, b) => {
      const aOwn =
        typeof a["user"] !== "string" || a["user"] === "" || a["user"] === opts.me ? 0 : 1;
      const bOwn =
        typeof b["user"] !== "string" || b["user"] === "" || b["user"] === opts.me ? 0 : 1;
      return aOwn - bOwn || String(a["seat"]).localeCompare(String(b["seat"]));
    });

  for (const s of lineSeats) {
    const name = String(s["seat"]);
    const owner = typeof s["user"] === "string" ? s["user"] : "";
    const isForeign = owner !== "" && opts.me !== "" && owner !== opts.me;
    const title = !isForeign ? seatTitle(s, name) : null;
    if (q !== "" && !name.toLowerCase().includes(q) && !title?.toLowerCase().includes(q)) {
      continue;
    }
    const st = stateClass(s["state"]);
    items.push({
      key: `mention:${name}`,
      action: "mention",
      seat: name,
      insertText: `@${name}`,
      label: `@${name}`,
      sub: isForeign
        ? `Mention @${name} in text (@${owner} · does not add recipient)`
        : `${title ? `${title} · ` : ""}${st} · mention in text`,
    });
    if (items.length >= 10) break;
  }
  return items;
}

/**
 * Counts how many other own seats exist on the line so `"Also to…"` only shows when meaningful.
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
 * Formats the Send button label (decision 0059 §4: names all recipients when sending to more than
 * one seat, or when retrying a partial send whose remaining recipient differs from `drawerSeat`).
 * @param {readonly string[]} targets
 * @param {string} drawerSeat
 * @returns {string}
 */
export function formatSendButtonLabel(targets, drawerSeat) {
  if (targets.length === 0) return "Send";
  if (targets.length === 1 && targets[0] === drawerSeat) return "Send";
  return `Send to ${targets.map((s) => `@${s}`).join(", ")}`;
}

/**
 * Renders the explicit 1-to-N recipient bar (`To @primary + @extra ×`, or `Remaining: @failed ×`
 * after a partial multi-seat failure).
 * @param {Document} doc
 * @param {HTMLElement} hostEl
 * @param {{
 *   primarySeat: string,
 *   targets: readonly string[],
 *   isRetrySubset: boolean,
 *   cannotAnswer: ReadonlySet<string> | null,
 *   onRemove: (seat: string) => void,
 * }} opts
 */
export function renderDrawerFanoutBar(doc, hostEl, opts) {
  const { primarySeat, targets, isRetrySubset, cannotAnswer, onRemove } = opts;
  if (!isRetrySubset && targets.length <= 1) {
    hostEl.hidden = true;
    hostEl.replaceChildren();
    return;
  }
  hostEl.hidden = false;
  const shownChips = isRetrySubset ? targets : targets.filter((s) => s !== primarySeat);
  const label = textElement(
    doc,
    "span",
    isRetrySubset ? "Remaining unsent:" : `To @${primarySeat} +`,
    { className: "drawer-fanout-lbl mono" },
  );
  const chips = shownChips.map((seat) => {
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
 * Renders staged `parts` chips (message quotes, transcript quotes, plain-text files), one-time
 * key-filename confirmation prompts, and §4.6 / §5 file retention & >4 KiB truncation notices.
 * @param {Document} doc
 * @param {HTMLElement} hostEl
 * @param {{
 *   parts: readonly StagedComposerPart[],
 *   pendingSecrets: readonly Extract<StagedComposerPart, { kind: "file" }>[],
 *   onRemovePart: (id: string) => void,
 *   onConfirmSecret: (id: string) => void,
 *   onCancelSecret: (id: string) => void,
 * }} opts
 */
export function renderDrawerPartsTray(doc, hostEl, opts) {
  const { parts, pendingSecrets, onRemovePart, onConfirmSecret, onCancelSecret } = opts;
  if (parts.length === 0 && pendingSecrets.length === 0) {
    hostEl.hidden = true;
    hostEl.replaceChildren();
    return;
  }
  hostEl.hidden = false;
  /** @type {HTMLElement[]} */
  const nodes = [];

  for (const sec of pendingSecrets) {
    const prompt = doc.createElement("div");
    prompt.className = "drawer-secret-prompt";
    prompt.setAttribute("data-secret-prompt", sec.name);
    prompt.append(
      textElement(
        doc,
        "span",
        `Attach ${quoted(sec.name)}? Its name looks like a key or secret file, and files are kept as long as the message (14 days).`,
        { className: "drawer-secret-text" },
      ),
    );
    const acts = doc.createElement("div");
    acts.className = "drawer-secret-acts";
    const okBtn = doc.createElement("button");
    okBtn.type = "button";
    okBtn.className = "btn-gold sm";
    okBtn.setAttribute("data-confirm-secret", sec.id);
    okBtn.textContent = "Attach file";
    okBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onConfirmSecret(sec.id);
    });
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.setAttribute("data-cancel-secret", sec.id);
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onCancelSecret(sec.id);
    });
    acts.append(okBtn, cancelBtn);
    prompt.append(acts);
    nodes.push(prompt);
  }

  if (parts.length > 0) {
    const chipRow = doc.createElement("div");
    chipRow.className = "drawer-parts-chips";
    for (const part of parts) {
      const chip = doc.createElement("span");
      chip.setAttribute("data-part-id", part.id);
      if (part.kind === "file") {
        chip.className = `drawer-chip is-file${part.overInlineLimit ? " is-over-4k" : ""}`;
        chip.setAttribute("data-attach-id", part.id);
        const metaTxt = part.overInlineLimit
          ? `${formatByteSizeShort(part.sizeBytes)} · >4 KiB`
          : formatByteSizeShort(part.sizeBytes);
        chip.title = part.overInlineLimit
          ? `${part.name} (${formatByteSizeShort(part.sizeBytes)}) · ${FILE_RETENTION_NOTE} ${FILE_TRUNCATION_NOTE}`
          : `${part.name} (${formatByteSizeShort(part.sizeBytes)}) · ${FILE_RETENTION_NOTE}`;
        chip.append(
          iconEl(doc, "paperclip", { size: 10 }),
          textElement(doc, "span", part.name, { className: "drawer-chip-name mono" }),
          textElement(doc, "span", metaTxt, { className: "drawer-chip-meta mono" }),
        );
      } else if (part.kind === "quote_msg") {
        chip.className = "drawer-chip is-quote";
        chip.title = `Quoted message #${part.shortId} (${part.senderLabel}): ${part.snippet}`;
        chip.append(
          iconEl(doc, "reply", { size: 10 }),
          textElement(doc, "span", `#${part.shortId} · ${part.senderLabel}`, {
            className: "drawer-chip-name mono",
          }),
          textElement(doc, "span", stripQuoteSnippet(part.snippet, 34), {
            className: "drawer-chip-meta",
          }),
        );
      } else {
        chip.className = "drawer-chip is-quote";
        const cutTag = part.cut ? " (cut to 2 KiB)" : "";
        chip.title = `Quoted from @${part.seat}'s transcript${cutTag}: ${part.snippet}`;
        chip.append(
          iconEl(doc, "reply", { size: 10 }),
          textElement(doc, "span", `@${part.seat}${cutTag}`, {
            className: "drawer-chip-name mono",
          }),
          textElement(doc, "span", stripQuoteSnippet(part.snippet, 34), {
            className: "drawer-chip-meta",
          }),
        );
      }
      const rmBtn = doc.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "drawer-chip-rm";
      const rmLabel =
        part.kind === "file"
          ? `Remove ${part.name}`
          : part.kind === "quote_msg"
            ? `Remove quote #${part.shortId}`
            : `Remove quote from @${part.seat}`;
      rmBtn.title = rmLabel;
      rmBtn.setAttribute("aria-label", rmLabel);
      rmBtn.append(iconEl(doc, "close", { size: 9 }));
      rmBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onRemovePart(part.id);
      });
      chip.append(rmBtn);
      chipRow.append(chip);
    }
    nodes.push(chipRow);
  }

  const fileParts = parts.filter((p) => p.kind === "file");
  if (fileParts.length > 0) {
    const anyOver4k = fileParts.some((p) => p.kind === "file" && p.overInlineLimit);
    const noteText = anyOver4k
      ? `${FILE_RETENTION_NOTE} ${FILE_TRUNCATION_NOTE}`
      : FILE_RETENTION_NOTE;
    nodes.push(textElement(doc, "p", noteText, { className: "drawer-parts-note" }));
  }

  hostEl.replaceChildren(...nodes);
}

/**
 * Summarizes staged parts for local sent-history rows when `body` is empty.
 * @param {readonly StagedComposerPart[]} parts
 * @returns {string}
 */
export function summarizeStagedParts(parts) {
  if (parts.length === 0) return "";
  const labels = parts.map((p) => {
    if (p.kind === "file") return `file ${quoted(p.name)}`;
    if (p.kind === "quote_msg") return `quote #${p.shortId}`;
    return `quote @${p.seat}`;
  });
  return `[${labels.join(", ")}]`;
}

/**
 * Renders the keyboard-navigable `@` / `#` / `"Also to…"` popover inside `#drawer-composer`.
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
    btn.className = `drawer-ref-item${i === state.idx && !item.disabled ? " is-active" : ""}${
      item.active ? " is-selected" : ""
    }${item.disabled ? " is-disabled" : ""}`;
    const main = doc.createElement("div");
    main.className = "drawer-ref-main";
    const icName =
      item.action === "fanout" || item.action === "mention"
        ? "at"
        : item.action === "quote_msg"
          ? "reply"
          : "alert";
    main.append(
      iconEl(doc, icName, { size: 11 }),
      textElement(doc, "span", item.label, { className: "drawer-ref-lbl" }),
    );
    btn.append(main);
    if (item.sub !== "") {
      btn.append(textElement(doc, "span", item.sub, { className: "drawer-ref-sub" }));
    }
    btn.addEventListener("pointerdown", (ev) => {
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
