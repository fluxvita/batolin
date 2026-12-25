// Reading and editing a line's name and description from the page (spec §4.13/§4.14, decision 0058, #736).
// Pure DOM nodes only; 100% CSP safe.

import { clip } from "./graph.js";
import { iconEl } from "./icons.js";
import { hideOverlaySurface, showOverlaySurface } from "./motion.js";
import { textElement, visible } from "./text.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/** @param {string} tag @param {string} [cls] */
function h(tag, cls = "") {
  const node = document.createElement(tag);
  if (cls !== "") node.className = cls;
  return node;
}

export const LINE_TITLE_MAX = { chars: 64, bytes: 256 };
export const LINE_ABOUT_MAX = { chars: 500, bytes: 2048 };

/** Required explicit notice whenever editing a line's name or description (decision 0058 §2). */
export const LINE_VISIBILITY_NOTICE =
  "Everyone who takes part in this line sees its name and description.";

/** Shown when `pending === true`: local words have not reached the hub yet (decision 0058 §4). */
export const LINE_PENDING_NOTE =
  "Not on the hub yet — other computers do not see this name or description until connected.";

const LINE_DESC_BLANK_RE = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]*$/u;
const LINE_DESC_UNSEEN_RE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]$/u;
const UTF8_ENCODER = new TextEncoder();

/**
 * Validates `title` or `about` identically to `src/protocol/description.ts` (`describeProblem`),
 * written without regex set-notation flags for broad browser compatibility.
 * @param {"title" | "about"} what
 * @param {string} value
 * @returns {string | null}
 */
export function validateLineDescriptionField(what, value) {
  const max = what === "title" ? LINE_TITLE_MAX : LINE_ABOUT_MAX;
  if (LINE_DESC_BLANK_RE.test(value)) return `${what} is empty: null takes it away`;
  if ([...value].length > max.chars || UTF8_ENCODER.encode(value).length > max.bytes) {
    return `${what} is at most ${max.chars} characters and ${max.bytes} bytes`;
  }
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x200c || code === 0x200d || code === 0xfe0e || code === 0xfe0f) continue;
    if ((code >= 0xd800 && code <= 0xdfff) || LINE_DESC_UNSEEN_RE.test(ch)) {
      return `${what} is one line, without control characters and characters that cannot be seen`;
    }
  }
  return null;
}

/**
 * @typedef {{
 *   line: string,
 *   title: string | null,
 *   about: string | null,
 *   pending: boolean,
 * }} LineMeta
 */

/**
 * Normalizes a `line.list` row or `line.describe` result into validated `LineMeta`.
 * @param {Record<string, unknown> | null | undefined} raw
 * @param {string} [fallbackLine]
 * @returns {LineMeta}
 */
export function normalizeLineMeta(raw, fallbackLine = "") {
  const line = typeof raw?.["line"] === "string" && raw["line"] !== "" ? raw["line"] : fallbackLine;
  const rawTitle = typeof raw?.["title"] === "string" ? raw["title"] : null;
  const title =
    rawTitle !== null && validateLineDescriptionField("title", rawTitle) === null
      ? visible(rawTitle)
      : null;
  const rawAbout = typeof raw?.["about"] === "string" ? raw["about"] : null;
  const about =
    rawAbout !== null && validateLineDescriptionField("about", rawAbout) === null
      ? visible(rawAbout)
      : null;
  return {
    line,
    title,
    about,
    pending: raw?.["pending"] === true,
  };
}

/**
 * Formats a line's display heading so fixed `<line>` ALWAYS appears beside `title` (0058 §5).
 * When `maxTitleChars` is given (e.g. for compact header buttons), truncates `title` while
 * keeping `(<line>)` intact.
 * @param {string | null | undefined} line
 * @param {LineMeta | null | undefined} meta
 * @param {{ maxTitleChars?: number }} [opts]
 * @returns {string}
 */
export function formatLineHeading(line, meta, opts = {}) {
  const cleanLine = visible(line ?? "—");
  if (!line || !meta || meta.title === null || meta.title === "") {
    return cleanLine;
  }
  const shownTitle =
    typeof opts.maxTitleChars === "number" && opts.maxTitleChars > 0
      ? clip(meta.title, opts.maxTitleChars)
      : meta.title;
  return `"${shownTitle}" (${cleanLine})`;
}

/**
 * Renders the top-of-page `#line-about-bar` showing the active line's description and/or
 * `pending` indicator (`0058` §4 & §5).
 * @param {HTMLElement | null} barEl
 * @param {string | null} line
 * @param {LineMeta | null | undefined} meta
 * @param {(line: string) => void} onEdit
 */
export function renderLineAboutBar(barEl, line, meta, onEdit) {
  if (barEl === null) return;
  if (!line || !meta || (meta.about === null && !meta.pending)) {
    barEl.hidden = true;
    barEl.removeAttribute("data-sig");
    barEl.replaceChildren();
    return;
  }
  const sig = `${line}|${meta.title ?? ""}|${meta.about ?? ""}|${meta.pending ? 1 : 0}`;
  if (barEl.getAttribute("data-sig") === sig) return;
  barEl.setAttribute("data-sig", sig);
  barEl.hidden = false;
  barEl.className = `top-note line-about-bar${meta.pending ? " is-warn" : ""}`;

  const mainRow = h("div", "line-about-main");
  const textCol = h("div", "line-about-texts");
  if (meta.about !== null) {
    const p = h("p", "line-about-text");
    p.append(
      t("span", `${formatLineHeading(line, meta)}: `, { className: "line-about-prefix mono" }),
      t("span", `"${meta.about}"`),
    );
    textCol.append(p);
  }
  if (meta.pending) {
    textCol.append(t("p", LINE_PENDING_NOTE, { className: "line-about-pending" }));
  }
  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.id = "line-about-edit-btn";
  editBtn.className = "btn-subtle sm";
  editBtn.textContent = "Edit";
  const targetLine = line;
  editBtn.addEventListener("click", () => onEdit(targetLine));
  mainRow.append(textCol, editBtn);
  barEl.replaceChildren(mainRow);
}

/**
 * @param {{
 *   page: any,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   captureFocusTarget: () => HTMLElement | null,
 *   restoreFocusTarget: (node: HTMLElement | null) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   onLineDescribed?: (line: string, meta: LineMeta) => Promise<void> | void,
 * }} deps
 */
export function createLineDescribeController(deps) {
  const { page } = deps;
  let open = false;
  let writing = false;
  let openSeq = 0;
  /** @type {HTMLElement | null} */
  let lastFocus = null;

  function sheetEl() {
    return /** @type {HTMLElement | null} */ (document.getElementById("line-describe-sheet"));
  }
  function backdropEl() {
    return /** @type {HTMLElement | null} */ (document.getElementById("line-describe-backdrop"));
  }

  /** @param {string} eyebrow @param {string} heading */
  function buildHeader(eyebrow, heading) {
    const head = h("div", "prop-head");
    const left = h("div", "prop-head-left");
    left.append(t("p", eyebrow, { className: "eyebrow" }), t("h2", heading));
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.append(iconEl(document, "close", { size: 14 }));
    closeBtn.addEventListener("click", () => {
      if (!writing) closeLineDescribeSheet();
    });
    head.append(left, closeBtn);
    return head;
  }

  /** @param {boolean} [restoreFocus] */
  function closeLineDescribeSheet(restoreFocus = true) {
    if (!open) return;
    open = false;
    writing = false;
    openSeq++;
    const sheet = sheetEl();
    const backdrop = backdropEl();
    if (sheet !== null && backdrop !== null) {
      hideOverlaySurface(sheet, backdrop);
    }
    if (restoreFocus) deps.restoreFocusTarget(lastFocus);
    lastFocus = null;
  }

  function isLineDescribeOpen() {
    return open;
  }

  function isLineDescribeWriting() {
    return writing;
  }

  /**
   * @param {{
   *   line: string,
   *   initialTitle: string,
   *   initialAbout: string,
   *   pending: boolean,
   *   readError: string | null,
   * }} state
   */
  function renderEditor(state) {
    const sheet = sheetEl();
    if (sheet === null) return;
    let draftTitle = state.initialTitle;
    let draftAbout = state.initialAbout;

    const form = /** @type {HTMLFormElement} */ (h("form", "sf-form"));
    form.id = "ld-form";

    // 0058 §2: Explicitly state participant & collaborator visibility.
    const visNote = h("div", "sf-warn ld-visibility-box");
    visNote.append(
      t("strong", LINE_VISIBILITY_NOTICE),
      t(
        "span",
        " Do not put secrets in a shared line's description. Sessions read it as background context, not instructions.",
      ),
    );
    form.append(visNote);

    if (state.pending) {
      const pendEl = t("p", LINE_PENDING_NOTE, { className: "sf-warn" });
      pendEl.id = "ld-pending-note";
      form.append(pendEl);
    }

    if (state.readError !== null) {
      const readErrEl = t("p", state.readError, { className: "sf-field-err" });
      readErrEl.setAttribute("role", "alert");
      form.append(readErrEl);
    }

    const addrRow = h("div", "sf-field");
    addrRow.append(
      t("span", "Line address (fixed in commands and rules):", { className: "sf-label" }),
      t("p", state.line, { className: "confirm-quoted-name mono" }),
    );
    form.append(addrRow);

    const titleField = h("div", "sf-field");
    const titleLbl = t(
      "label",
      `Name (up to ${LINE_TITLE_MAX.chars} characters, always shown beside ${state.line})`,
      { className: "sf-label" },
    );
    titleLbl.setAttribute("for", "ld-title-input");
    const titleInp = document.createElement("input");
    titleInp.type = "text";
    titleInp.id = "ld-title-input";
    titleInp.maxLength = LINE_TITLE_MAX.chars;
    titleInp.autocomplete = "off";
    titleInp.placeholder = `Optional display name for ${state.line}`;
    titleInp.value = draftTitle;
    titleInp.addEventListener("input", () => {
      draftTitle = titleInp.value;
    });
    titleField.append(titleLbl, titleInp);

    const aboutField = h("div", "sf-field");
    const aboutLbl = t(
      "label",
      `Description (one line, up to ${LINE_ABOUT_MAX.chars} characters — what this line is for)`,
      { className: "sf-label" },
    );
    aboutLbl.setAttribute("for", "ld-about-input");
    const aboutInp = document.createElement("textarea");
    aboutInp.id = "ld-about-input";
    aboutInp.rows = 3;
    aboutInp.maxLength = LINE_ABOUT_MAX.chars;
    aboutInp.placeholder = "What work and seats belong on this line…";
    aboutInp.value = draftAbout;
    aboutInp.addEventListener("input", () => {
      draftAbout = aboutInp.value;
    });
    aboutField.append(aboutLbl, aboutInp);

    const clearHint = t("p", "Leave a field empty and save to clear it.", {
      className: "sf-hint",
    });

    const errEl = t("p", "", { className: "sf-field-err" });
    errEl.id = "ld-error";
    errEl.setAttribute("role", "alert");
    errEl.hidden = true;

    const foot = h("div", "prop-foot");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => {
      if (!writing) closeLineDescribeSheet();
    });

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.id = "ld-save-btn";
    saveBtn.className = "btn-gold sm";
    saveBtn.textContent = "Save";
    foot.append(cancelBtn, saveBtn);

    form.append(titleField, aboutField, clearHint, errEl, foot);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (writing) return;
      const nextTitle = draftTitle === "" ? null : draftTitle;
      const nextAbout = draftAbout === "" ? null : draftAbout;
      if (nextTitle !== null) {
        const prob = validateLineDescriptionField("title", nextTitle);
        if (prob !== null) {
          errEl.hidden = false;
          errEl.textContent = visible(prob);
          return;
        }
      }
      if (nextAbout !== null) {
        const prob = validateLineDescriptionField("about", nextAbout);
        if (prob !== null) {
          errEl.hidden = false;
          errEl.textContent = visible(prob);
          return;
        }
      }
      const mySeq = openSeq;
      writing = true;
      errEl.hidden = true;
      titleInp.disabled = true;
      aboutInp.disabled = true;
      cancelBtn.disabled = true;
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving…";

      const r = await deps.ask(
        "line.describe",
        { line: state.line, title: nextTitle, about: nextAbout },
        state.line,
      );
      if (!open || mySeq !== openSeq) return;
      writing = false;
      if (!r?.ok) {
        const code = r?.error?.code;
        const msg =
          r?.error?.message && String(r.error.message).trim() !== ""
            ? String(r.error.message)
            : code === "not_listed" || code === "unknown_op"
              ? "Restart batolin (batolin start) to edit line names and descriptions from the page."
              : String(code || "Could not update line description.");
        titleInp.disabled = false;
        aboutInp.disabled = false;
        cancelBtn.disabled = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "Save";
        errEl.hidden = false;
        errEl.textContent = visible(msg);
        return;
      }

      const updated = normalizeLineMeta(
        /** @type {Record<string, unknown>} */ (r.result ?? {}),
        state.line,
      );
      if (page.lineMeta instanceof Map) {
        page.lineMeta.set(state.line, updated);
      }
      closeLineDescribeSheet(true);
      await deps.onLineDescribed?.(state.line, updated);
      deps.showReceipt(`Updated name and description for line ${state.line}.`);
    });

    sheet.replaceChildren(
      buildHeader("LINE NAME & DESCRIPTION", `Name & description for ${state.line}`),
      form,
    );
  }

  /**
   * Opens the `"Name & description"` dialog for `lineName`.
   * @param {string} [lineName]
   */
  async function openLineDescribeSheet(lineName) {
    const targetLine = lineName || page.line || "default";
    const sheet = sheetEl();
    const backdrop = backdropEl();
    if (sheet === null || backdrop === null) return;
    const mySeq = ++openSeq;
    lastFocus = deps.captureFocusTarget();
    open = true;
    writing = false;
    sheet.replaceChildren(
      buildHeader("LINE NAME & DESCRIPTION", `Name & description for ${targetLine}`),
      t("p", "Loading line description…", { className: "sf-note" }),
    );
    showOverlaySurface(sheet, backdrop);

    const cached =
      page.lineMeta instanceof Map
        ? /** @type {LineMeta | undefined} */ (page.lineMeta.get(targetLine))
        : undefined;
    const r = await deps.ask("line.describe", { line: targetLine }, targetLine);
    if (!open || mySeq !== openSeq) return;

    if (!r?.ok) {
      const code = r?.error?.code;
      const errMsg =
        r?.error?.message && String(r.error.message).trim() !== ""
          ? String(r.error.message)
          : code === "unknown_op" || code === "not_listed"
            ? "This running batolin process does not support line.describe yet. Run batolin start in a terminal to restart batolin."
            : String(code || "Could not read line description.");
      renderEditor({
        line: targetLine,
        initialTitle: cached?.title ?? "",
        initialAbout: cached?.about ?? "",
        pending: cached?.pending ?? false,
        readError: errMsg,
      });
      return;
    }

    const res = /** @type {{ title?: unknown, about?: unknown, pending?: unknown }} */ (
      r.result ?? {}
    );
    const meta = normalizeLineMeta(/** @type {Record<string, unknown>} */ (res), targetLine);
    if (page.lineMeta instanceof Map) {
      page.lineMeta.set(targetLine, meta);
    }
    renderEditor({
      line: targetLine,
      initialTitle: typeof res.title === "string" ? res.title : "",
      initialAbout: typeof res.about === "string" ? res.about : "",
      pending: Boolean(res.pending),
      readError: null,
    });
  }

  return {
    openLineDescribeSheet,
    closeLineDescribeSheet,
    isLineDescribeOpen,
    isLineDescribeWriting,
  };
}
