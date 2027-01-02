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
//   - Retention (by default up to 14 days), > 4 KiB inline-batch truncation notice, and one-time confirmation for
//     filenames that look like keys or credentials (`.env`, `id_rsa`, `*.pem`, etc.).
// Pure DOM nodes only; 100% CSP safe; written without the regex `v` flag.

import { seatStateLabel } from "./canvas-shared.js";
import {
  formatSeatAddressFirst,
  isForeignSeat,
  isSeat,
  seatDisplayInfo,
  stateClass,
} from "./graph.js";
import { ours } from "./i18n.js";
import { iconEl } from "./icons.js";
import { quoted, renderPlainText, textElement, visible } from "./text.js";
import { t as say } from "./words-seat.js";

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
export const FILE_RETENTION_NOTE = "Kept as long as the message, by default up to 14 days.";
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
 *   askedText?: string,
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
/**
 * Cuts `text` to at most `maxBytes` UTF-8 bytes on a whole Unicode character boundary.
 * @param {string} text
 * @param {number} maxBytes
 * @returns {{ text: string, cut: boolean, sizeBytes: number }}
 */
function cutUtf8Clean(text, maxBytes) {
  const total = utf8Bytes(text);
  if (total <= maxBytes) return { text, cut: false, sizeBytes: total };
  let size = 0;
  let end = 0;
  for (const ch of text) {
    const b = utf8Bytes(ch);
    if (size + b > maxBytes) break;
    size += b;
    end += ch.length;
  }
  return { text: text.slice(0, end), cut: true, sizeBytes: size };
}

/**
 * Cuts a transcript quote's text to at most `MAX_QUOTE_BYTES` (2 KiB) on a whole Unicode character
 * boundary, matching `quoteText` in `@fluxvita/batolin-protocol/parts.ts`.
 * @param {string} text
 * @returns {{ text: string, cut: boolean, sizeBytes: number }}
 */
export function cutQuoteText(text) {
  return cutUtf8Clean(text, MAX_QUOTE_BYTES);
}

/**
 * Converts staged UI composer parts into protocol `AskedPart[]` for person publish requests:
 *   - Message quote -> `{ kind: "quote", message_id }` ONLY (never sends `seat`, `text`, or `from`).
 *   - Transcript quote -> `{ kind: "quote", seat, text }` (passes `askedText` > 2 KiB when the
 *     passage exceeded 2 KiB so `wholeParts` on the local process cuts it at 2 KiB and sets `cut: true`).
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
      return { kind: "quote", seat: p.seat, text: p.askedText ?? p.text };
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
    return say("compose.maxPartsError", { max: MAX_PARTS });
  }
  let partsTotal = 0;
  for (const p of parts) {
    const limit = p.kind === "file" ? MAX_FILE_BYTES : MAX_QUOTE_BYTES;
    if (p.sizeBytes > limit) {
      return p.kind === "file"
        ? say("compose.fileExceedsLimit", {
            name: quoted(p.name),
            limit: formatByteSizeShort(MAX_FILE_BYTES),
          })
        : say("compose.quoteExceedsLimit", { limit: formatByteSizeShort(MAX_QUOTE_BYTES) });
    }
    partsTotal += p.sizeBytes;
  }
  if (partsTotal > MAX_PARTS_BYTES) {
    return say("compose.partsExceedTotal", { limit: formatByteSizeShort(MAX_PARTS_BYTES) });
  }
  const bodyBytes = utf8Bytes(body);
  if (partsTotal + bodyBytes > MAX_BODY_BYTES) {
    return say("compose.bodyAndPartsExceed", { limit: formatByteSizeShort(MAX_BODY_BYTES) });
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
      reject(new Error(say("compose.fileReaderUnavailable")));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error(say("compose.readFailed")));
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
      error: say("compose.maxPartsError", { max: MAX_PARTS }),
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
      error: say("compose.invalidFileName"),
    };
  }
  if (!isSupportedPlainTextFile({ name: baseName, type: file?.type })) {
    return { ok: false, error: say("compose.binaryUnsupported") };
  }
  const declaredSize = typeof file?.size === "number" && Number.isFinite(file.size) ? file.size : 0;
  if (declaredSize > MAX_FILE_BYTES) {
    return {
      ok: false,
      error: say("compose.fileExceedsLimit", {
        name: quoted(baseName),
        limit: formatByteSizeShort(MAX_FILE_BYTES),
      }),
    };
  }
  let rawText = "";
  try {
    if (typeof file.text === "function") {
      rawText = await file.text();
    } else {
      rawText = await readBlobTextFallback(/** @type {Blob} */ (/** @type {unknown} */ (file)));
    }
  } catch {
    return { ok: false, error: say("compose.couldNotReadFile", { name: quoted(baseName) }) };
  }
  if (
    rawText.includes("\0") ||
    (typeof rawText.isWellFormed === "function" && !rawText.isWellFormed())
  ) {
    return { ok: false, error: say("compose.binaryUnsupported") };
  }
  const byteLen = utf8Bytes(rawText);
  if (byteLen > MAX_FILE_BYTES) {
    return {
      ok: false,
      error: say("compose.fileExceedsLimit", {
        name: quoted(baseName),
        limit: formatByteSizeShort(MAX_FILE_BYTES),
      }),
    };
  }
  if (existingPartsBytes + byteLen > MAX_PARTS_BYTES) {
    return {
      ok: false,
      error: say("compose.partsExceedTotal", { limit: formatByteSizeShort(MAX_PARTS_BYTES) }),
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
  const askedBound = cutUtf8Clean(trimmed, 16 * 1024);
  return {
    id: `part-qtx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind: "quote_tx",
    line,
    seat,
    text: cutRes.text,
    askedText: askedBound.text,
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
  const body = typeof msg["body"] === "string" ? msg["body"].replaceAll("\0", "").trim() : "";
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
 *   localDevice?: string | null,
 *   me: string,
 *   objects: ReadonlyMap<string, Record<string, unknown>>,
 *   cannotAnswer: ReadonlySet<string> | null,
 *   messages?: ReadonlyMap<string, Record<string, unknown>> | null,
 *   extraTargets: ReadonlySet<string>,
 *   stagedPartsCount?: number,
 *   stagedPartsBytes?: number,
 * }} opts
 * @returns {DrawerReferenceItem[]}
 */
export function buildDrawerReferenceItems(opts) {
  const q = opts.query.trim().toLowerCase();
  /** @type {DrawerReferenceItem[]} */
  const items = [];

  if (opts.kind === "hash") {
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
          label: say("compose.quoteCrossLineLabel", { line: quoted(opts.seatLine) }),
          sub: say("compose.quoteCrossLineSub", {
            seat: opts.currentSeat,
            line: quoted(opts.seatLine),
          }),
        },
      ];
    }
    if (!(opts.messages instanceof Map) || opts.messages.size === 0) {
      return [
        {
          key: "info:no-messages",
          action: "info",
          disabled: true,
          label: say("compose.noQuotableMessagesLabel"),
          sub: say("compose.noQuotableMessagesSub", {
            line: quoted(opts.seatLine || say("compose.thisLineFallback")),
          }),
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
          ? say("compose.senderYou")
          : fromObj?.kind === "source"
            ? typeof fromObj.name === "string" && fromObj.name !== ""
              ? say("compose.senderSourceNamed", { name: fromObj.name })
              : say("compose.senderSourcePlain")
            : typeof fromObj?.name === "string" && fromObj.name !== ""
              ? `@${fromObj.name}`
              : say("compose.senderMessageFallback");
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
          ? say("compose.atMostPartsSub", { max: MAX_PARTS })
          : overTotal
            ? say("compose.exceedsPartsLimitSub", { limit: formatByteSizeShort(MAX_PARTS_BYTES) })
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
        if (isForeignSeat(o, opts.me, opts.localDevice ?? null)) return false;
        const name = typeof o["seat"] === "string" ? o["seat"] : "";
        return name !== "" && name !== opts.currentSeat;
      })
      .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));

    const totalSelected = 1 + opts.extraTargets.size;
    const localDev = opts.localDevice ?? null;
    for (const s of ownSeats) {
      const name = String(s["seat"]);
      const info = seatDisplayInfo(s, name, localDev);
      const searchTitle = info.title ?? info.sessionName;
      if (q !== "" && !name.toLowerCase().includes(q) && !searchTitle?.toLowerCase().includes(q)) {
        continue;
      }
      const addrLabel = formatSeatAddressFirst(s, name, localDev);
      const st = s["state"] === "start_failed" ? "start_failed" : stateClass(s["state"]);
      const stLabel = seatStateLabel(s, st);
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
        label: selected
          ? say("compose.fanoutRemove", { label: addrLabel })
          : say("compose.fanoutAlsoSend", { label: addrLabel }),
        sub:
          cannotReply && !selected
            ? say("compose.cannotAnswerSub")
            : capReached
              ? say("compose.maxRecipientsSub", { max: MAX_RECIPIENTS })
              : stLabel,
      });
    }
    return items;
  }

  // `@<query>` in prose (`pickerOnly === false`): name completion ONLY (never adds a recipient!).
  const localDev = opts.localDevice ?? null;
  const lineSeats = [...opts.objects.values()]
    .filter((o) => isSeat(o) && typeof o["seat"] === "string" && o["seat"] !== "")
    .sort((a, b) => {
      const aOwn = isForeignSeat(a, opts.me, localDev) ? 1 : 0;
      const bOwn = isForeignSeat(b, opts.me, localDev) ? 1 : 0;
      return aOwn - bOwn || String(a["seat"]).localeCompare(String(b["seat"]));
    });

  for (const s of lineSeats) {
    const name = String(s["seat"]);
    const owner = typeof s["user"] === "string" ? s["user"] : "";
    const isForeign = isForeignSeat(s, opts.me, localDev);
    const info = !isForeign ? seatDisplayInfo(s, name, localDev) : null;
    const searchTitle = info ? (info.title ?? info.sessionName) : null;
    if (q !== "" && !name.toLowerCase().includes(q) && !searchTitle?.toLowerCase().includes(q)) {
      continue;
    }
    const addrLabel = !isForeign ? formatSeatAddressFirst(s, name, localDev) : `@${name}`;
    const st = s["state"] === "start_failed" ? "start_failed" : stateClass(s["state"]);
    const stLabel = seatStateLabel(s, st);
    const foreignOwnerTag = owner !== "" ? `@${owner}` : say("compose.ownerUnknown");
    items.push({
      key: `mention:${name}`,
      action: "mention",
      seat: name,
      insertText: `@${name}`,
      label: addrLabel,
      sub: isForeign
        ? say("compose.mentionForeignSub", { seat: name, owner: foreignOwnerTag })
        : say("compose.mentionOwnSub", { state: stLabel }),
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
 * @param {string | null} [localDevice]
 */
export function countOtherOwnSeats(objects, currentSeat, me, localDevice = null) {
  let count = 0;
  for (const o of objects.values()) {
    if (!isSeat(o)) continue;
    const name = typeof o["seat"] === "string" ? o["seat"] : "";
    if (name === "" || name === currentSeat) continue;
    if (isForeignSeat(o, me, localDevice)) continue;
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
  if (targets.length === 0) return say("compose.send");
  if (targets.length === 1 && targets[0] === drawerSeat) return say("compose.send");
  return say("compose.sendTo", { targets: targets.map((s) => `@${s}`).join(", ") });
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
    isRetrySubset
      ? say("compose.remainingUnsent")
      : say("compose.toPrimaryPlus", { seat: primarySeat }),
    { className: "drawer-fanout-lbl mono" },
  );
  const chips = shownChips.map((seat) => {
    const blocked = Boolean(cannotAnswer?.has(seat));
    const chip = doc.createElement("span");
    chip.className = `drawer-chip is-seat${blocked ? " is-warn" : ""}`;
    chip.setAttribute("data-fanout-seat", seat);
    if (blocked) chip.title = say("compose.seatCannotReplyTitle");
    chip.append(textElement(doc, "span", `@${seat}`, { className: "mono" }));
    const rmBtn = doc.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "drawer-chip-rm";
    const rmSeatLabel = say("compose.removeSeatChip", { seat });
    rmBtn.title = rmSeatLabel;
    rmBtn.setAttribute("aria-label", rmSeatLabel);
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
      textElement(doc, "span", say("compose.secretFileConfirm", { name: quoted(sec.name) }), {
        className: "drawer-secret-text",
      }),
    );
    const acts = doc.createElement("div");
    acts.className = "drawer-secret-acts";
    const okBtn = doc.createElement("button");
    okBtn.type = "button";
    okBtn.className = "btn-gold sm";
    okBtn.setAttribute("data-confirm-secret", sec.id);
    okBtn.textContent = say("compose.attachFileBtn");
    okBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onConfirmSecret(sec.id);
    });
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.setAttribute("data-cancel-secret", sec.id);
    cancelBtn.textContent = say("compose.cancel");
    cancelBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onCancelSecret(sec.id);
    });
    acts.append(okBtn, cancelBtn);
    prompt.append(acts);
    nodes.push(prompt);
  }

  const retentionNote = say("compose.fileRetentionNote");
  const truncationNote = say("compose.fileTruncationNote");

  if (parts.length > 0) {
    const chipRow = doc.createElement("div");
    chipRow.className = "drawer-parts-chips";
    for (const part of parts) {
      const chip = doc.createElement("span");
      chip.setAttribute("data-part-id", part.id);
      if (part.kind === "file") {
        chip.className = `drawer-chip is-file${part.overInlineLimit ? " is-over-4k" : ""}`;
        chip.setAttribute("data-attach-id", part.id);
        const sizeShort = formatByteSizeShort(part.sizeBytes);
        const metaTxt = part.overInlineLimit
          ? say("compose.sizeOver4k", { size: sizeShort })
          : sizeShort;
        chip.title = part.overInlineLimit
          ? `${part.name} (${sizeShort}) · ${retentionNote} ${truncationNote}`
          : `${part.name} (${sizeShort}) · ${retentionNote}`;
        chip.append(
          iconEl(doc, "paperclip", { size: 10 }),
          textElement(doc, "span", part.name, { className: "drawer-chip-name mono" }),
          textElement(doc, "span", metaTxt, { className: "drawer-chip-meta mono" }),
        );
      } else if (part.kind === "quote_msg") {
        chip.className = "drawer-chip is-quote";
        chip.title = say("compose.quotedMsgTitle", {
          id: part.shortId,
          sender: part.senderLabel,
          snippet: part.snippet,
        });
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
        chip.title = part.cut
          ? say("compose.quotedTxCutTitle", { seat: part.seat, snippet: part.snippet })
          : say("compose.quotedTxTitle", { seat: part.seat, snippet: part.snippet });
        chip.append(
          iconEl(doc, "reply", { size: 10 }),
          textElement(
            doc,
            "span",
            part.cut ? say("compose.quotedTxCutChip", { seat: part.seat }) : `@${part.seat}`,
            {
              className: "drawer-chip-name mono",
            },
          ),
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
          ? say("compose.removeFileChip", { name: part.name })
          : part.kind === "quote_msg"
            ? say("compose.removeQuoteIdChip", { id: part.shortId })
            : say("compose.removeQuoteSeatChip", { seat: part.seat });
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
    const noteText = anyOver4k ? `${retentionNote} ${truncationNote}` : retentionNote;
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
    if (p.kind === "file") return say("compose.summaryFile", { name: quoted(p.name) });
    if (p.kind === "quote_msg") return say("compose.summaryQuoteId", { id: p.shortId });
    return say("compose.summaryQuoteSeat", { seat: p.seat });
  });
  return `[${labels.join(", ")}]`;
}

/**
 * @typedef {{
 *   kind: "quote",
 *   fromKind: "seat" | "source" | "person",
 *   fromName: string,
 *   messageId: string | null,
 *   text: string,
 *   cut: boolean,
 * } | {
 *   kind: "file",
 *   name: string,
 *   text: string,
 *   sizeBytes: number,
 * }} NormalizedMessagePart
 */

/**
 * Normalizes stored / received `msg.parts` (spec §4.14, decision 0059, #774).
 * @param {unknown} rawParts
 * @returns {NormalizedMessagePart[]}
 */
export function normalizeMessageParts(rawParts) {
  if (!Array.isArray(rawParts)) return [];
  /** @type {NormalizedMessagePart[]} */
  const out = [];
  for (const item of rawParts) {
    if (item === null || typeof item !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (item);
    if (rec["kind"] === "file") {
      const name = typeof rec["name"] === "string" ? rec["name"] : "";
      const text = typeof rec["text"] === "string" ? rec["text"] : "";
      if (name === "") continue;
      out.push({
        kind: "file",
        name,
        text,
        sizeBytes: utf8Bytes(text),
      });
    } else if (rec["kind"] === "quote") {
      const from =
        rec["from"] !== null && typeof rec["from"] === "object"
          ? /** @type {Record<string, unknown>} */ (rec["from"])
          : null;
      const rawKind = from?.["kind"];
      const fromKind =
        rawKind === "seat" || rawKind === "source" || rawKind === "person" ? rawKind : "seat";
      const fromName = typeof from?.["name"] === "string" ? from["name"] : "";
      const messageId =
        typeof rec["message_id"] === "string" && rec["message_id"] !== ""
          ? rec["message_id"]
          : null;
      const text = typeof rec["text"] === "string" ? rec["text"] : "";
      if (text.trim() === "") continue;
      out.push({
        kind: "quote",
        fromKind,
        fromName,
        messageId,
        text,
        cut: rec["cut"] === true,
      });
    }
  }
  return out;
}

/**
 * Normalizes `msg.also_to` into unique non-empty seat names.
 * @param {unknown} rawAlsoTo
 * @returns {string[]}
 */
export function normalizeAlsoTo(rawAlsoTo) {
  if (!Array.isArray(rawAlsoTo)) return [];
  return [...new Set(rawAlsoTo.filter((x) => typeof x === "string" && x.trim() !== ""))];
}

/**
 * Returns how many quotes/files a message carries (`parts.length` when `parts` is visible, or
 * `parts_count` when an envelope-only caller may not see the body; spec §4.14, #774).
 * @param {Record<string, unknown> | null | undefined} msg
 * @returns {number}
 */
export function normalizePartsCount(msg) {
  if (msg === null || msg === undefined || typeof msg !== "object") return 0;
  if (Array.isArray(msg["parts"])) {
    return normalizeMessageParts(msg["parts"]).length;
  }
  const raw = msg["parts_count"];
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return 0;
}

/**
 * Formats a concise single-line summary for a message whose `body` may be `""` when `parts` or
 * `parts_count` is present (used for sent-history headers, thread titles, and jump-rail tooltips).
 * @param {Record<string, unknown> | null | undefined} msg
 * @param {Iterable<string>} [allLineIds]
 * @returns {string}
 */
export function summarizeMessageContent(msg, allLineIds) {
  if (msg === null || msg === undefined || typeof msg !== "object") return "";
  const body = typeof msg["body"] === "string" ? msg["body"] : "";
  if (body.trim() !== "") return body;
  const parts = normalizeMessageParts(msg["parts"]);
  if (parts.length > 0) {
    const labels = parts.map((p) => {
      if (p.kind === "file") return say("compose.summaryFile", { name: quoted(p.name) });
      const shortId =
        p.messageId !== null
          ? allLineIds !== undefined
            ? computeShortMessageId(p.messageId, allLineIds)
            : p.messageId.slice(-SHORT_ID_MIN)
          : null;
      if (p.fromKind === "seat" && p.fromName !== "") {
        return shortId !== null
          ? say("compose.summaryQuoteSeatId", { seat: p.fromName, id: shortId })
          : say("compose.summaryQuoteSeat", { seat: p.fromName });
      }
      if (p.fromKind === "source") {
        if (p.fromName !== "") {
          return shortId !== null
            ? say("compose.summaryQuoteSourceNamedId", { name: quoted(p.fromName), id: shortId })
            : say("compose.summaryQuoteSourceNamed", { name: quoted(p.fromName) });
        }
        return shortId !== null
          ? say("compose.summaryQuoteSourceId", { id: shortId })
          : say("compose.summaryQuoteSource");
      }
      return shortId !== null
        ? say("compose.summaryQuoteId", { id: shortId })
        : say("compose.summaryQuotePlain");
    });
    return `[${labels.join(", ")}]`;
  }
  const count = normalizePartsCount(msg);
  if (count > 0) {
    return say("compose.summaryPartsCount", { count });
  }
  return "";
}

/**
 * Formats the quote attribution line matching spec §4.6 (`quoted from seat …, message …`).
 * @param {Extract<NormalizedMessagePart, { kind: "quote" }>} part
 * @param {Iterable<string>} [allLineIds]
 * @returns {string}
 */
export function formatQuoteAttribution(part, allLineIds) {
  const shortId =
    part.messageId !== null
      ? allLineIds !== undefined
        ? computeShortMessageId(part.messageId, allLineIds)
        : part.messageId.slice(-SHORT_ID_MIN)
      : null;
  if (part.fromKind === "person") {
    return shortId !== null
      ? say("compose.attrYourEarlierId", { id: shortId })
      : say("compose.attrYourEarlier");
  }
  if (part.fromKind === "source") {
    const srcLabel =
      part.fromName !== ""
        ? ours(say("compose.senderSourceNamed", { name: quoted(part.fromName) }))
        : ours(say("compose.attrSourceFallback"));
    return shortId !== null
      ? say("compose.attrSourceId", { source: srcLabel, id: shortId })
      : say("compose.attrSource", { source: srcLabel });
  }
  const who = part.fromName !== "" ? `@${part.fromName}` : ours(say("compose.attrSeatFallback"));
  return shortId !== null
    ? say("compose.attrSeatId", { who, id: shortId })
    : say("compose.attrSeatTranscript", { who });
}

/**
 * Renders read-only structured `also_to`, `parts` (quotes with `cut` badge and collapsible UTF-8
 * files), or envelope-only `parts_count` for any displayed message object (Threads, Seat Drawer,
 * Operations message inspector, and `"For you"`). Returns `null` when none are present.
 * @param {Document} doc
 * @param {Record<string, unknown> | null | undefined} msg
 * @param {{
 *   allLineIds?: Iterable<string>,
 *   showAlsoTo?: boolean,
 *   compact?: boolean,
 * }} [opts]
 * @returns {HTMLElement | null}
 */
export function renderMessageExtras(doc, msg, opts = {}) {
  if (msg === null || msg === undefined || typeof msg !== "object") return null;
  const showAlsoTo = opts.showAlsoTo !== false;
  const compact = opts.compact === true;
  const alsoTo = showAlsoTo ? normalizeAlsoTo(msg["also_to"]) : [];
  const parts = normalizeMessageParts(msg["parts"]);
  const partsCount = parts.length > 0 ? 0 : normalizePartsCount(msg);
  if (alsoTo.length === 0 && parts.length === 0 && partsCount === 0) return null;

  const root = doc.createElement("div");
  root.className = `msg-extras${compact ? " is-compact" : ""}`;

  if (alsoTo.length > 0) {
    const alsoRow = textElement(
      doc,
      "p",
      say("compose.alsoAddressedTo", { targets: alsoTo.map((s) => `@${s}`).join(", ") }),
      { className: "msg-also-to mono" },
    );
    alsoRow.setAttribute("data-also-to", alsoTo.join(","));
    root.append(alsoRow);
  }

  if (parts.length > 0) {
    const list = doc.createElement("div");
    list.className = "msg-parts-list";
    for (const part of parts) {
      if (part.kind === "quote") {
        const card = doc.createElement("div");
        card.className = "msg-part is-quote";
        card.setAttribute("data-msg-part", "quote");
        const head = doc.createElement("div");
        head.className = "msg-part-head";
        head.append(
          iconEl(doc, "reply", { size: 10 }),
          textElement(doc, "span", formatQuoteAttribution(part, opts.allLineIds), {
            className: "msg-part-title mono",
          }),
        );
        if (part.cut) {
          head.append(
            textElement(doc, "span", say("compose.cutTo2k"), {
              className: "msg-part-cut mono",
            }),
          );
        }
        card.append(
          head,
          renderPlainText(doc, part.text, {
            className: "msg-part-quote-body",
          }),
        );
        list.append(card);
      } else {
        const det = doc.createElement("details");
        det.className = "msg-part is-file";
        det.setAttribute("data-msg-part", "file");
        if (!compact && part.sizeBytes <= 800 && part.text.split("\n").length <= 12) {
          det.open = true;
        }
        const sum = doc.createElement("summary");
        sum.className = "msg-part-head";
        sum.append(
          iconEl(doc, "paperclip", { size: 10 }),
          textElement(doc, "span", say("compose.fileHeading", { name: quoted(part.name) }), {
            className: "msg-part-title mono",
          }),
          textElement(doc, "span", formatByteSizeShort(part.sizeBytes), {
            className: "msg-part-meta mono",
          }),
        );
        det.append(
          sum,
          textElement(doc, "pre", part.text, {
            multiline: true,
            className: "msg-part-file-body mono",
          }),
        );
        list.append(det);
      }
    }
    root.append(list);
  } else if (partsCount > 0) {
    const countNote = textElement(
      doc,
      "p",
      say("compose.partsAttachedNotShown", { count: partsCount }),
      { className: "msg-parts-count mono" },
    );
    countNote.setAttribute("data-parts-count", String(partsCount));
    root.append(countNote);
  }

  return root;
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

/** Concise Send button tooltip matching Enter-to-send / Shift+Enter-for-newline behavior. */
export const COMPOSE_SEND_SHORTCUT_HINT = "Send (Enter · Shift+Enter for new line)";

/**
 * Returns true when a keydown inside a message textarea should submit immediately:
 * - Plain `Enter` (without `Shift` or `Alt`), or `Cmd/Ctrl+Enter`
 * - Never during IME composition (`isComposing === true` or `keyCode === 229`)
 * @param {{
 *   key?: string,
 *   shiftKey?: boolean,
 *   altKey?: boolean,
 *   metaKey?: boolean,
 *   ctrlKey?: boolean,
 *   isComposing?: boolean,
 *   keyCode?: number,
 * }} ke
 * @returns {boolean}
 */
export function shouldSendOnComposeKeydown(ke) {
  if (ke.isComposing === true || ke.keyCode === 229) return false;
  return ke.key === "Enter" && !ke.shiftKey && !ke.altKey;
}
