// Reading and editing a line's name and description from the page (spec §4.13/§4.14, decision 0058, #736).
// Pure DOM nodes only; 100% CSP safe.

import { clip } from "./graph.js";
import { getLanguage, ours } from "./i18n.js";
import { iconEl } from "./icons.js";
import { hideOverlaySurface, showOverlaySurface } from "./motion.js";
import { quoted, textElement, visible } from "./text.js";
import { t as say } from "./words-chrome.js";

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
export const LINE_PENDING_NOTE = "Not on the hub yet: other computers do not see them.";

/** Shown when ownership cannot be confirmed on the page, or when a collaborator views the sheet (0058 §3). */
export const LINE_OWNER_ONLY_NOTICE = "Only the line's owner can change these.";

const LINE_DESC_BLANK_RE = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]*$/u;
const LINE_DESC_UNSEEN_RE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]$/u;
const UTF8_ENCODER = new TextEncoder();

/**
 * Validates `title` or `about` identically to `src/protocol/description.ts` (`describeProblem`),
 * written without regex set-notation flags for broad browser compatibility, and using plain page
 * wording for blank whitespace-only values.
 * @param {"title" | "about"} what
 * @param {string} value
 * @returns {string | null}
 */
export function validateLineDescriptionField(what, value) {
  const max = what === "title" ? LINE_TITLE_MAX : LINE_ABOUT_MAX;
  const field =
    getLanguage() === "zh"
      ? ours(say(what === "title" ? "lineDesc.fieldName" : "lineDesc.fieldDescription"))
      : what;
  if (LINE_DESC_BLANK_RE.test(value)) return say("lineDesc.blankError");
  if ([...value].length > max.chars || UTF8_ENCODER.encode(value).length > max.bytes) {
    return say("lineDesc.tooLongError", { field, chars: max.chars, bytes: max.bytes });
  }
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x200c || code === 0x200d || code === 0xfe0e || code === 0xfe0f) continue;
    if ((code >= 0xd800 && code <= 0xdfff) || LINE_DESC_UNSEEN_RE.test(ch)) {
      return say("lineDesc.singleLineError", { field });
    }
  }
  return null;
}

/**
 * @typedef {"owner" | "collaborator" | "unknown"} LineRole
 */

/**
 * Classifies whether this computer is the line's `"owner"`, a `"collaborator"` (`rules.show`
 * `source === "view"` / `view === "collaborator"`), or `"unknown"` (`stale`, `invalid`, or unread).
 * @param {unknown} rulesShown
 * @returns {LineRole}
 */
export function classifyLineRole(rulesShown) {
  if (rulesShown === null || typeof rulesShown !== "object") return "unknown";
  const rec = /** @type {Record<string, unknown>} */ (rulesShown);
  if (rec["source"] === "view" || rec["view"] === "collaborator") return "collaborator";
  if (
    rec["source"] === "file" ||
    rec["source"] === "default" ||
    rec["source"] === "cloud" ||
    rec["view"] === "owner"
  ) {
    return "owner";
  }
  return "unknown";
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
 * Formats a line's display heading so fixed `<line>` ALWAYS appears beside `title`, quoted with
 * `quoted()` from `text.js` so no name can pass for another line's (0058 §5).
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
  return `${quoted(shownTitle)} (${cleanLine})`;
}

/**
 * Renders the top-of-page `#line-about-bar` showing the active line's description and/or
 * `pending` indicator (`0058` §3, §4 & §5).
 * For collaborators (`role === "collaborator"`), attributes the words (`from the line's owner`)
 * and omits `"Edit"`.
 * @param {HTMLElement | null} barEl
 * @param {string | null} line
 * @param {LineMeta | null | undefined} meta
 * @param {(line: string) => void} onEdit
 * @param {{ role?: LineRole }} [opts]
 */
export function renderLineAboutBar(barEl, line, meta, onEdit, opts = {}) {
  if (barEl === null) return;
  if (!line || !meta || (meta.about === null && !meta.pending)) {
    barEl.hidden = true;
    barEl.removeAttribute("data-sig");
    barEl.replaceChildren();
    return;
  }
  const role = opts.role ?? "unknown";
  const lang = getLanguage();
  const sig = `${lang}|${line}|${meta.title ?? ""}|${meta.about ?? ""}|${meta.pending ? 1 : 0}|${role}`;
  if (barEl.getAttribute("data-sig") === sig) return;
  barEl.setAttribute("data-sig", sig);
  barEl.hidden = false;
  barEl.className = `top-note line-about-bar${meta.pending ? " is-warn" : ""}`;

  const mainRow = h("div", "line-about-main");
  const textCol = h("div", "line-about-texts");
  if (meta.about !== null) {
    const p = h("p", "line-about-text");
    const attribution = role === "collaborator" ? say("lineDesc.fromOwnerSuffix") : "";
    const colon = lang === "zh" ? "：" : ": ";
    p.append(
      t("span", `${formatLineHeading(line, meta)}${attribution}${colon}`, {
        className: "line-about-prefix mono",
      }),
      t("span", quoted(meta.about)),
    );
    textCol.append(p);
  }
  if (meta.pending) {
    textCol.append(t("p", say("lineDesc.pendingNote"), { className: "line-about-pending" }));
  }
  mainRow.append(textCol);
  if (role !== "collaborator") {
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.id = "line-about-edit-btn";
    editBtn.className = "btn-subtle sm";
    editBtn.textContent = say("lineDesc.edit");
    const targetLine = line;
    editBtn.addEventListener("click", () => onEdit(targetLine));
    mainRow.append(editBtn);
  }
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
    closeBtn.title = say("shell.titleCloseEsc");
    closeBtn.setAttribute("aria-label", say("lineDesc.close"));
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
   * Renders an error state when reading `line.describe` failed, with `"Try again"` and NO `"Save"`
   * so an unreadable line's remote fields can never be accidentally overwritten.
   * @param {string} targetLine
   * @param {string} errorMessage
   */
  function renderReadError(targetLine, errorMessage) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const body = h("div", "sf-confirm");
    const errEl = t("p", errorMessage, { className: "sf-field-err" });
    errEl.id = "ld-read-error";
    errEl.setAttribute("role", "alert");
    body.append(errEl);

    const foot = h("div", "prop-foot");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-subtle sm";
    closeBtn.textContent = say("lineDesc.close");
    closeBtn.addEventListener("click", () => closeLineDescribeSheet());

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.id = "ld-retry-btn";
    retryBtn.className = "btn-gold sm";
    retryBtn.textContent = say("lineDesc.tryAgain");
    retryBtn.addEventListener("click", () => {
      void loadAndRender(targetLine);
    });
    foot.append(closeBtn, retryBtn);

    sheet.replaceChildren(
      buildHeader(say("lineDesc.kicker"), say("lineDesc.heading", { line: targetLine })),
      body,
      foot,
    );
  }

  /**
   * Renders a read-only sheet when `rules.show` reveals that this computer is a collaborator.
   * @param {string} targetLine
   * @param {LineMeta} meta
   */
  function renderCollaboratorReadOnly(targetLine, meta) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const body = h("div", "sf-confirm");
    body.append(t("p", say("lineDesc.ownerOnly"), { className: "sf-warn" }));
    if (meta.title !== null) {
      body.append(
        t("p", say("lineDesc.ownerName"), { className: "confirm-label" }),
        t("p", quoted(meta.title), { className: "confirm-quoted-name mono" }),
      );
    }
    if (meta.about !== null) {
      body.append(
        t("p", say("lineDesc.ownerDesc"), { className: "confirm-label" }),
        t("p", quoted(meta.about), { className: "confirm-quoted-name mono" }),
      );
    }
    const foot = h("div", "prop-foot");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-subtle sm";
    closeBtn.textContent = say("lineDesc.close");
    closeBtn.addEventListener("click", () => closeLineDescribeSheet());
    foot.append(closeBtn);
    sheet.replaceChildren(
      buildHeader(say("lineDesc.kicker"), say("lineDesc.heading", { line: targetLine })),
      body,
      foot,
    );
  }

  /**
   * @param {{
   *   line: string,
   *   initialTitle: string | null,
   *   initialAbout: string | null,
   *   pending: boolean,
   *   role: "owner" | "unknown",
   * }} state
   */
  function renderEditor(state) {
    const sheet = sheetEl();
    if (sheet === null) return;
    let draftTitle = state.initialTitle ?? "";
    let draftAbout = state.initialAbout ?? "";

    const form = /** @type {HTMLFormElement} */ (h("form", "sf-form"));
    form.id = "ld-form";

    // 0058 §2: Explicitly state participant & collaborator visibility.
    const visNote = h("div", "sf-warn ld-visibility-box");
    const sep = getLanguage() === "zh" ? "" : " ";
    visNote.append(
      t("strong", say("lineDesc.sharedNotice")),
      t("span", `${sep}${say("lineDesc.secretWarning")}`),
    );
    form.append(visNote);

    if (state.role !== "owner") {
      const ownerEl = t("p", say("lineDesc.ownerOnly"), { className: "sf-warn" });
      ownerEl.id = "ld-owner-only-note";
      form.append(ownerEl);
    }

    if (state.pending) {
      const pendEl = t("p", say("lineDesc.pendingNote"), { className: "sf-warn" });
      pendEl.id = "ld-pending-note";
      form.append(pendEl);
    }

    const addrRow = h("div", "sf-field");
    addrRow.append(
      t("span", say("lineDesc.addressLabel"), { className: "sf-label" }),
      t("p", state.line, { className: "confirm-quoted-name mono" }),
    );
    form.append(addrRow);

    const titleField = h("div", "sf-field");
    const titleLbl = t(
      "label",
      say("lineDesc.nameLabel", { chars: LINE_TITLE_MAX.chars, line: state.line }),
      { className: "sf-label" },
    );
    titleLbl.setAttribute("for", "ld-title-input");
    const titleInp = document.createElement("input");
    titleInp.type = "text";
    titleInp.id = "ld-title-input";
    titleInp.maxLength = LINE_TITLE_MAX.chars;
    titleInp.autocomplete = "off";
    titleInp.placeholder = say("lineDesc.namePlaceholder", { line: state.line });
    titleInp.value = draftTitle;
    titleInp.addEventListener("input", () => {
      draftTitle = titleInp.value;
    });
    titleField.append(titleLbl, titleInp);

    const aboutField = h("div", "sf-field");
    const aboutLbl = t("label", say("lineDesc.descLabel", { chars: LINE_ABOUT_MAX.chars }), {
      className: "sf-label",
    });
    aboutLbl.setAttribute("for", "ld-about-input");
    const aboutInp = document.createElement("textarea");
    aboutInp.id = "ld-about-input";
    aboutInp.rows = 3;
    aboutInp.maxLength = LINE_ABOUT_MAX.chars;
    aboutInp.placeholder = say("lineDesc.descPlaceholder");
    aboutInp.value = draftAbout;
    aboutInp.addEventListener("input", () => {
      draftAbout = aboutInp.value;
    });
    aboutField.append(aboutLbl, aboutInp);

    const clearHint = t("p", say("lineDesc.clearHint"), {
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
    cancelBtn.textContent = say("lineDesc.cancel");
    cancelBtn.addEventListener("click", () => {
      if (!writing) closeLineDescribeSheet();
    });

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.id = "ld-save-btn";
    saveBtn.className = "btn-gold sm";
    saveBtn.textContent = say("lineDesc.save");
    foot.append(cancelBtn, saveBtn);

    form.append(titleField, aboutField, clearHint, errEl, foot);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (writing) return;
      const nextTitle = draftTitle === "" ? null : draftTitle;
      const nextAbout = draftAbout === "" ? null : draftAbout;
      const titleChanged = nextTitle !== state.initialTitle;
      const aboutChanged = nextAbout !== state.initialAbout;
      if (titleChanged && nextTitle !== null) {
        const prob = validateLineDescriptionField("title", nextTitle);
        if (prob !== null) {
          errEl.hidden = false;
          errEl.textContent = visible(prob);
          return;
        }
      }
      if (aboutChanged && nextAbout !== null) {
        const prob = validateLineDescriptionField("about", nextAbout);
        if (prob !== null) {
          errEl.hidden = false;
          errEl.textContent = visible(prob);
          return;
        }
      }
      if (!titleChanged && !aboutChanged) {
        closeLineDescribeSheet(true);
        return;
      }
      /** @type {Record<string, unknown>} */
      const reqParams = { line: state.line };
      if (titleChanged) reqParams["title"] = nextTitle;
      if (aboutChanged) reqParams["about"] = nextAbout;

      const mySeq = openSeq;
      writing = true;
      errEl.hidden = true;
      titleInp.disabled = true;
      aboutInp.disabled = true;
      cancelBtn.disabled = true;
      saveBtn.disabled = true;
      saveBtn.textContent = say("lineDesc.saving");

      const r = await deps.ask("line.describe", reqParams, state.line);
      if (!open || mySeq !== openSeq) return;
      writing = false;
      if (!r?.ok) {
        const code = r?.error?.code;
        const msg =
          r?.error?.message && String(r.error.message).trim() !== ""
            ? String(r.error.message)
            : code === "not_listed" || code === "unknown_op"
              ? say("lineDesc.restartToEdit")
              : String(code || say("lineDesc.updateFailed"));
        titleInp.disabled = false;
        aboutInp.disabled = false;
        cancelBtn.disabled = false;
        saveBtn.disabled = false;
        saveBtn.textContent = say("lineDesc.save");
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
      deps.showReceipt(say("lineDesc.updatedReceipt", { line: state.line }));
    });

    sheet.replaceChildren(
      buildHeader(say("lineDesc.kicker"), say("lineDesc.heading", { line: state.line })),
      form,
    );
  }

  /** @param {string} targetLine */
  async function loadAndRender(targetLine) {
    const sheet = sheetEl();
    if (sheet === null) return;
    const mySeq = ++openSeq;
    writing = false;
    sheet.replaceChildren(
      buildHeader(say("lineDesc.kicker"), say("lineDesc.heading", { line: targetLine })),
      t("p", say("lineDesc.loading"), { className: "sf-note" }),
    );

    const cachedRole =
      page.lineRoles instanceof Map
        ? /** @type {LineRole | undefined} */ (page.lineRoles.get(targetLine))
        : undefined;
    const needRoleFetch = cachedRole !== "owner" && cachedRole !== "collaborator";
    const [r, rulesRes] = await Promise.all([
      deps.ask("line.describe", { line: targetLine }, targetLine),
      needRoleFetch
        ? deps.ask("rules.show", { line: targetLine }, targetLine).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (!open || mySeq !== openSeq) return;

    /** @type {LineRole} */
    let role = cachedRole ?? "unknown";
    if (rulesRes?.ok) {
      role = classifyLineRole(rulesRes.result);
      if (page.lineRoles instanceof Map) {
        page.lineRoles.set(targetLine, role);
      }
    }

    if (!r?.ok) {
      const code = r?.error?.code;
      const errMsg =
        r?.error?.message && String(r.error.message).trim() !== ""
          ? String(r.error.message)
          : code === "unknown_op" || code === "not_listed"
            ? say("lineDesc.unsupportedOld")
            : String(code || say("lineDesc.readFailed"));
      renderReadError(targetLine, errMsg);
      return;
    }

    const res = /** @type {{ title?: unknown, about?: unknown, pending?: unknown }} */ (
      r.result ?? {}
    );
    const meta = normalizeLineMeta(/** @type {Record<string, unknown>} */ (res), targetLine);
    if (page.lineMeta instanceof Map) {
      page.lineMeta.set(targetLine, meta);
    }
    if (role === "collaborator") {
      renderCollaboratorReadOnly(targetLine, meta);
      return;
    }
    renderEditor({
      line: targetLine,
      initialTitle: typeof res.title === "string" ? res.title : null,
      initialAbout: typeof res.about === "string" ? res.about : null,
      pending: Boolean(res.pending),
      role,
    });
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
    lastFocus = deps.captureFocusTarget();
    open = true;
    showOverlaySurface(sheet, backdrop);
    await loadAndRender(targetLine);
  }

  return {
    openLineDescribeSheet,
    closeLineDescribeSheet,
    isLineDescribeOpen,
    isLineDescribeWriting,
  };
}
