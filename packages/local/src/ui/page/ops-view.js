// Operations view (`#view-dev`, spec §4.13):
//   - Run log (`log.follow` / `log.query` / `msg.get`)
//   - Rules (`rules.show`, `rules.read`, `rules.check { line, text, base_hash }`, `rules.write`
//     with `base_hash` and `widens_sha256` per #439/#441; fails closed if the ui process does
//     not return the widening judgment)
//   - Accounts (`account.list`, `account.add`, `account.remove` using `{ host, env }`)
//   - Doctor (`doctor` grouped by `error` / `warning` / `info`)
// Pure DOM nodes only; 100% CSP safe.

import {
  accountEnvPayload,
  collectAccountHostOptions,
  extractHandedLogRecord,
  extractRejectedLogRecord,
  extractTurnEndedLogRecord,
  isSingleAccountHost,
  parseCannotAnswer,
} from "./capabilities.js";
import { renderMessageExtras } from "./drawer-compose.js";
import { hostIconName, iconEl } from "./icons.js";
import { classifyLineRole } from "./line-describe.js";
import { doctorGroups, lineChange, logRow, queueStale, rulesView } from "./model.js";
import { triggerShake } from "./motion.js";
import { textElement, visible } from "./text.js";
import { matchLocalAccountRecord, normalizeAccountQuota } from "./threads.js";
import { t as say } from "./words-ops.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * @typedef {{
 *   ok: boolean,
 *   problems: { severity?: string, message?: string }[],
 *   widens: string[] | null,
 *   lines: string[] | null,
 *   takes_effect: boolean | null,
 *   widens_sha256: string | null,
 * }} RulesCheckJudged
 */

/**
 * Dispatches one run-log record. Historical backfill (`live === false`) appends the row and queues
 * referenced message fetches only; line-change updates/refetches and queue-stale refreshes run
 * strictly on live stream records (`live === true`).
 * @param {Record<string, unknown>} record
 * @param {string} line
 * @param {boolean} live
 * @param {{
 *   currentLine: string | null,
 *   queueSeat: string | null,
 *   addLogRow: (record: Record<string, unknown>) => void,
 *   queueMsgFetch: (id: string, line: string) => void,
 *   onRejected?: (rej: { type?: "rejected" | "not_sent" | "expired", messageId: string, line: string, seat: string | null, reason: string, ts: string }) => void,
 *   onHanded?: (handed: { messageId: string, line: string, seat: string | null, ts: string }) => void,
 *   onTurnEnded?: (ended: import("./capabilities.js").TurnEndedLogRecord) => void,
 *   onReplyBlockedCause?: (info: { line: string, seat: string, cause: string }) => void,
 *   onLineChange: (lc: { refetch: boolean, current?: string }) => void,
 *   refreshQueue: () => void,
 * }} ctx
 */
export function applyLogRecord(record, line, live, ctx) {
  if (line === ctx.currentLine) ctx.addLogRow(record);
  const rej = extractRejectedLogRecord(record);
  if (rej !== null) ctx.onRejected?.({ ...rej, line: rej.line || line });
  const handed = extractHandedLogRecord(record);
  if (handed !== null) ctx.onHanded?.({ ...handed, line: handed.line || line });
  const ended = extractTurnEndedLogRecord(record);
  if (ended !== null) ctx.onTurnEnded?.({ ...ended, line: ended.line || line });
  if (
    record["type"] === "degraded" &&
    record["reason"] === "reply_blocked" &&
    typeof record["seat"] === "string" &&
    record["seat"] !== "" &&
    typeof record["message"] === "string" &&
    record["message"].trim() !== ""
  ) {
    const rLine =
      typeof record["line"] === "string" && record["line"] !== "" ? record["line"] : line;
    ctx.onReplyBlockedCause?.({
      line: rLine,
      seat: record["seat"],
      cause: record["message"].trim(),
    });
  }
  const msgId = typeof record["message_id"] === "string" ? record["message_id"] : null;
  if (msgId !== null) ctx.queueMsgFetch(msgId, line);
  if (!live) return;
  const lc = lineChange(/** @type {never} */ (record));
  if (lc.refetch) ctx.onLineChange(lc);
  if (
    line === ctx.currentLine &&
    ctx.queueSeat !== null &&
    queueStale({ event: "log", record }, ctx.queueSeat)
  ) {
    ctx.refreshQueue();
  }
}

/**
 * Validates the `#439`/`#441` response shape for `rules.check { line, text, base_hash }`.
 * Returns `null` when required fields are missing or inconsistent (e.g., pre-`#441` backend),
 * so callers fail closed instead of guessing widenings locally.
 * @param {unknown} raw
 * @returns {RulesCheckJudged | null}
 */
export function parseRulesCheckJudged(raw) {
  if (raw === null || typeof raw !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  if (typeof r["ok"] !== "boolean" || !Array.isArray(r["problems"])) return null;
  const problems = /** @type {{ severity?: string, message?: string }[]} */ (r["problems"]);
  if (!r["ok"]) {
    return {
      ok: false,
      problems,
      widens: null,
      lines: null,
      takes_effect: null,
      widens_sha256: null,
    };
  }
  if (!Array.isArray(r["widens"]) || !Array.isArray(r["lines"])) return null;
  if (typeof r["takes_effect"] !== "boolean") return null;
  const widens = r["widens"].filter((x) => typeof x === "string");
  const lines = r["lines"].filter((x) => typeof x === "string");
  if (widens.length !== r["widens"].length || lines.length !== r["lines"].length) return null;
  const hashRaw = r["widens_sha256"];
  if (hashRaw !== null && (typeof hashRaw !== "string" || hashRaw === "")) return null;
  if (widens.length > 0 && hashRaw === null) return null;
  return {
    ok: true,
    problems,
    widens,
    lines,
    takes_effect: r["takes_effect"],
    widens_sha256: hashRaw,
  };
}

/**
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   showError: (target: HTMLElement, r: { ok: false, error: { code: string, message?: string } }) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   draw: () => void,
 *   maxLogRows?: number,
 * }} deps
 */
export function createOpsViewController(deps) {
  const { page, el } = deps;
  const maxLogRows = deps.maxLogRows ?? 500;
  /**
   * @typedef {{
   *   line: string,
   *   text: string,
   *   baseHash: string | null,
   *   widens: string[],
   *   lines: string[],
   *   widensSha256: string,
   * }} PendingWidening
   *
   * @typedef {{
   *   ok: boolean,
   *   msg: string,
   *   detail?: string,
   * }} RulesVerdict
   *
   * @typedef {{
   *   line: string,
   *   text: string,
   *   originalText: string,
   *   baseHash: string | null,
   *   sourceHeading: string,
   *   pendingWidening: PendingWidening | null,
   *   verdict: RulesVerdict | null,
   * }} RulesDraft
   */

  /** @type {string | null} */
  let rulesBaseHash = null;
  /** @type {string | null} */
  let editingLine = null;
  let rulesOriginalText = "";
  /** @type {RulesVerdict | null} */
  let activeVerdict = null;
  /**
   * Last `#439`/`#441` widening result shown to the operator for confirmation.
   * @type {PendingWidening | null}
   */
  let pendingWidening = null;
  /**
   * Retained unsaved rules drafts keyed by line name until that line's save succeeds
   * (`rules.write` ok) or the user explicitly clicks Cancel.
   * @type {Map<string, RulesDraft>}
   */
  const draftsByLine = new Map();
  /**
   * Per-line cancel sequence bumped only on explicit Cancel for that line.
   * Switching lines never bumps this counter.
   * @type {Map<string, number>}
   */
  const lineCancelSeq = new Map();
  /** @type {Map<string, { count: number, text: string }>} */
  const inFlightSavesByLine = new Map();
  /** @type {Map<string, number>} */
  const inFlightWritesByLine = new Map();
  let inFlightWrites = 0;
  let readSeq = 0;
  let checkSeq = 0;
  let loadSeq = 0;
  /** @type {string | null} */
  let lastShownLine = null;
  let lastShownHeading = "";

  /** @param {string} line */
  function getLineCancelSeq(line) {
    return lineCancelSeq.get(line) ?? 0;
  }

  /** @param {string} line */
  function bumpLineCancelSeq(line) {
    const next = getLineCancelSeq(line) + 1;
    lineCancelSeq.set(line, next);
    return next;
  }

  function currentEditorText() {
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    return ed !== null ? ed.value : page.rulesEditText;
  }

  /** @param {string} line */
  function hasInFlightSaveForLine(line) {
    return (inFlightSavesByLine.get(line)?.count ?? 0) > 0;
  }

  /** @param {string} line */
  function isEditorMountedFor(line) {
    return (
      page.line === line &&
      page.rulesEditing &&
      editingLine === line &&
      document.getElementById("rules-editor-input") !== null
    );
  }

  /** @param {string} line */
  function isEditorVisibleToUser(line) {
    return isEditorMountedFor(line) && (page.view === undefined || page.view === "dev");
  }

  /** @param {Record<string, unknown>} record */
  function addLogRow(record) {
    const row = logRow(/** @type {never} */ (record));
    const li = document.createElement("li");
    li.className = "log-row";
    if (row.messageId !== null) {
      const id = row.messageId;
      const b = t("button", row.text, { className: "log-btn" });
      b.addEventListener("click", () => void showMessage(id));
      li.append(b);
    } else {
      li.append(t("span", row.text));
    }
    const ul = el("log");
    ul.append(li);
    while (ul.children.length > maxLogRows) ul.firstChild?.remove();
    ul.scrollTop = ul.scrollHeight;
  }

  function closeMessageInspector() {
    el("message").replaceChildren();
  }

  /** @param {string} id */
  async function showMessage(id) {
    const target = el("message");
    target.replaceChildren(t("p", say("ops.loadingMessage"), { className: "hint" }));
    const r = await deps.ask("msg.get", { message_id: id }, page.line);
    if (!r.ok) return deps.showError(target, r);
    const m = /** @type {Record<string, unknown>} */ (r.result);
    const head = document.createElement("div");
    head.className = "msg-head";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ic-btn sm";
    close.title = say("ops.close");
    close.append(iconEl(document, "close", { size: 12 }));
    close.addEventListener("click", closeMessageInspector);
    head.append(t("strong", `${String(m["subject"] ?? "")} (${id.slice(0, 10)})`), close);
    const allLineIds = page.messages instanceof Map ? [...page.messages.keys()] : [];
    const extras = renderMessageExtras(document, m, { allLineIds });
    const hasBody = typeof m["body"] === "string";
    /** @type {HTMLElement[]} */
    const nodes = [head];
    if (hasBody) {
      if (String(m["body"]).trim() !== "" || extras === null) {
        nodes.push(t("pre", m["body"], { multiline: true }));
      }
      if (extras !== null) nodes.push(extras);
    } else {
      if (extras !== null) nodes.push(extras);
      nodes.push(t("pre", JSON.stringify(m, null, 2), { multiline: true }));
    }
    target.replaceChildren(...nodes);
  }

  /** @param {boolean} ok @param {string} msg @param {string} [detail] */
  function setRulesVerdict(ok, msg, detail = "") {
    activeVerdict = { ok, msg, detail };
    const v = el("rules-verdict");
    v.hidden = false;
    v.className = `rules-verdict${ok ? "" : " is-bad"}`;
    v.title = visible(detail || msg);
    v.replaceChildren(iconEl(document, ok ? "check" : "alert", { size: 10 }), t("span", msg));
  }

  function clearRulesVerdict() {
    activeVerdict = null;
    const v = el("rules-verdict");
    v.hidden = true;
    v.title = "";
    v.replaceChildren();
  }

  /** @param {string} line @param {string} text */
  function syncDraftFromActive(line, text) {
    const existing = draftsByLine.get(line);
    const pw =
      pendingWidening !== null && pendingWidening.text === text
        ? pendingWidening
        : existing !== undefined &&
            existing.text === text &&
            existing.pendingWidening !== null &&
            existing.pendingWidening.text === text
          ? existing.pendingWidening
          : null;
    const verdict =
      activeVerdict !== null
        ? activeVerdict
        : existing !== undefined && existing.text === text
          ? existing.verdict
          : null;
    const hasErrorVerdict = verdict !== null && !verdict.ok;
    if (
      text !== rulesOriginalText ||
      pw !== null ||
      hasErrorVerdict ||
      hasInFlightSaveForLine(line)
    ) {
      draftsByLine.set(line, {
        line,
        text,
        originalText: rulesOriginalText,
        baseHash: rulesBaseHash,
        sourceHeading: page.rulesSourceHeading || existing?.sourceHeading || "",
        pendingWidening: pw,
        verdict,
      });
    } else {
      draftsByLine.delete(line);
    }
  }

  function stashActiveDraft() {
    if (!page.rulesEditing || editingLine === null) return;
    const text = currentEditorText();
    page.rulesEditText = text;
    syncDraftFromActive(editingLine, text);
  }

  function detachActiveEditor() {
    editingLine = null;
    rulesBaseHash = null;
    rulesOriginalText = "";
    pendingWidening = null;
    page.rulesEditing = false;
    page.rulesEditText = "";
    clearRulesVerdict();
  }

  /** @param {string} line */
  function restoreDraftForLine(line) {
    const draft = draftsByLine.get(line);
    if (draft === undefined) return false;
    editingLine = line;
    rulesBaseHash = draft.baseHash;
    rulesOriginalText = draft.originalText;
    pendingWidening = draft.pendingWidening;
    page.rulesEditText = draft.text;
    if (draft.sourceHeading !== "") {
      page.rulesSourceHeading = draft.sourceHeading;
    }
    page.rulesEditing = true;
    if (draft.verdict !== null) {
      setRulesVerdict(draft.verdict.ok, draft.verdict.msg, draft.verdict.detail ?? "");
    } else {
      clearRulesVerdict();
    }
    renderRulesPanel();
    return true;
  }

  function stashRulesDraft() {
    if (!page.rulesEditing || editingLine === null) return;
    stashActiveDraft();
    detachActiveEditor();
    readSeq++;
    checkSeq++;
  }

  function renderRulesPanel() {
    const target = el("rules");
    el("rules-edit-btn").hidden = page.rulesEditing;
    el("rules-save-btn").hidden = !page.rulesEditing;
    el("rules-cancel-btn").hidden = !page.rulesEditing;
    if (page.rulesEditing) {
      const ta = document.createElement("textarea");
      ta.id = "rules-editor-input";
      ta.className = "rules-editor";
      ta.spellcheck = false;
      ta.value = page.rulesEditText;
      ta.addEventListener("input", () => {
        page.rulesEditText = ta.value;
        if (pendingWidening !== null && pendingWidening.text !== ta.value) {
          pendingWidening = null;
        }
        if (editingLine !== null) {
          syncDraftFromActive(editingLine, ta.value);
        }
      });
      /** @type {Node[]} */
      const children = [t("div", page.rulesSourceHeading, { className: "hint" })];
      if (editingLine !== null && page.line !== null && page.line !== editingLine) {
        children.push(
          t("div", say("ops.rulesEditingOtherLine", { editingLine, currentLine: page.line }), {
            className: "prop-widens-head",
          }),
        );
      }
      if (pendingWidening !== null && pendingWidening.widens.length > 0) {
        const wBox = document.createElement("div");
        wBox.className = "prop-widens";
        wBox.append(
          t("div", say("ops.rulesWidensBanner"), {
            className: "prop-widens-head",
          }),
        );
        const ul = document.createElement("ul");
        for (const l of pendingWidening.widens) ul.append(t("li", l));
        wBox.append(ul);
        if (pendingWidening.lines.length > 0) {
          wBox.append(t("div", say("ops.rulesOtherChanges"), { className: "drawer-subhead" }));
          const otherUl = document.createElement("ul");
          for (const l of pendingWidening.lines) otherUl.append(t("li", l));
          wBox.append(otherUl);
        }
        children.push(wBox);
      }
      children.push(ta);
      target.replaceChildren(...children);
      ta.focus();
    } else {
      target.replaceChildren(
        t("div", page.rulesSourceHeading, { className: "hint" }),
        t("pre", page.rulesRawJson, { multiline: true }),
      );
    }
  }

  async function startRulesEdit() {
    const line = page.line;
    if (line === null) return;
    if (editingLine !== null && editingLine !== line) {
      stashActiveDraft();
      detachActiveEditor();
    }
    if (draftsByLine.has(line)) {
      readSeq++;
      checkSeq++;
      restoreDraftForLine(line);
      return;
    }
    const myRead = ++readSeq;
    checkSeq++;
    pendingWidening = null;
    const r = await deps.ask("rules.read", { line }, line);
    if (readSeq !== myRead || page.line !== line) return;
    if (!r.ok) {
      setRulesVerdict(false, r.error.code, r.error.message ?? "");
      return;
    }
    if (draftsByLine.has(line)) {
      restoreDraftForLine(line);
      return;
    }
    const raw = /** @type {{ path?: unknown, text?: unknown, hash?: unknown, state?: unknown }} */ (
      r.result
    );
    editingLine = line;
    rulesBaseHash = typeof raw?.hash === "string" ? raw.hash : null;
    const loadedText = typeof raw?.text === "string" ? raw.text : page.rulesRawJson;
    rulesOriginalText = loadedText;
    page.rulesEditText = loadedText;
    if (typeof raw?.path === "string" && raw.path !== "") {
      page.rulesSourceHeading = `${raw.path}${rulesBaseHash ? ` (${rulesBaseHash.slice(0, 12)})` : ""}`;
    }
    page.rulesEditing = true;
    clearRulesVerdict();
    renderRulesPanel();
  }

  function cancelRulesEdit() {
    const line = editingLine ?? page.line;
    if (line !== null) {
      draftsByLine.delete(line);
      bumpLineCancelSeq(line);
    }
    readSeq++;
    checkSeq++;
    detachActiveEditor();
    if (page.line !== null && lastShownLine === page.line && lastShownHeading !== "") {
      page.rulesSourceHeading = lastShownHeading;
    }
    renderRulesPanel();
  }

  function isRulesDirty() {
    if (page.rulesEditing && editingLine !== null) {
      return currentEditorText() !== rulesOriginalText;
    }
    if (page.line !== null) {
      const draft = draftsByLine.get(page.line);
      if (draft !== undefined) return draft.text !== draft.originalText;
    }
    return false;
  }

  function getEditingLine() {
    return editingLine;
  }

  function hasInFlightRulesWrite() {
    if (editingLine !== null) {
      if ((inFlightWritesByLine.get(editingLine) ?? 0) > 0) return true;
      const active = inFlightSavesByLine.get(editingLine);
      if (active === undefined || active.count === 0) return false;
      return currentEditorText() === active.text;
    }
    return inFlightWrites > 0;
  }

  async function checkCurrentRules() {
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    if (!page.rulesEditing || ed === null) {
      const myCheck = ++checkSeq;
      const line = page.line;
      if (line === null) return;
      const r = await deps.ask("rules.check", {}, line);
      if (checkSeq !== myCheck || page.line !== line || page.rulesEditing) return;
      if (!r.ok) {
        setRulesVerdict(false, r.error.code, r.error.message ?? "");
        return;
      }
      const res =
        /** @type {{ ok?: boolean, problems?: { severity?: string, message?: string }[] }} */ (
          r.result
        );
      const problems = Array.isArray(res?.problems) ? res.problems : [];
      const errs = problems.filter((p) => p.severity === "error");
      if (res?.ok === false || errs.length > 0) {
        setRulesVerdict(
          false,
          say("ops.rulesErrorsCount", { count: errs.length }),
          errs.map((e) => e.message ?? "").join("; "),
        );
        return;
      }
      setRulesVerdict(
        true,
        problems.length > 0
          ? say("ops.rulesOkWarnings", { count: problems.length })
          : say("ops.rulesOk"),
      );
      return;
    }

    const myCheck = ++checkSeq;
    const line = editingLine;
    const baseHash = rulesBaseHash;
    if (line === null) return;
    const body = ed.value;
    page.rulesEditText = body;
    syncDraftFromActive(line, body);
    try {
      JSON.parse(body);
    } catch (err) {
      setRulesVerdict(
        false,
        say("ops.rulesInvalidJson"),
        err instanceof Error ? err.message : String(err),
      );
      syncDraftFromActive(line, body);
      return;
    }
    const r = await deps.ask("rules.check", { line, text: body, base_hash: baseHash }, line);
    if (checkSeq !== myCheck || !isEditorMountedFor(line) || currentEditorText() !== body) return;
    if (!r.ok) {
      const msg =
        r.error.code === "file_changed"
          ? say("ops.rulesFileChanged")
          : (r.error.message ?? r.error.code);
      setRulesVerdict(false, r.error.code, msg);
      syncDraftFromActive(line, body);
      return;
    }
    const judged = parseRulesCheckJudged(r.result);
    if (judged === null) {
      setRulesVerdict(
        false,
        say("ops.rulesWideningUnavailable"),
        say("ops.rulesCheckMissingFields"),
      );
      syncDraftFromActive(line, body);
      return;
    }
    const errs = judged.problems.filter((p) => p.severity === "error");
    if (!judged.ok || errs.length > 0) {
      setRulesVerdict(
        false,
        say("ops.rulesErrorsCount", { count: errs.length }),
        errs.map((e) => e.message ?? "").join("; "),
      );
      syncDraftFromActive(line, body);
      return;
    }
    const widens = judged.widens ?? [];
    if (judged.takes_effect && widens.length > 0) {
      setRulesVerdict(
        false,
        say("ops.rulesOkWidensLive", { count: widens.length }),
        widens.join("\n"),
      );
      syncDraftFromActive(line, body);
      return;
    }
    if (!judged.takes_effect) {
      setRulesVerdict(
        true,
        widens.length > 0
          ? say("ops.rulesDraftWidens", { count: widens.length })
          : say("ops.rulesDraftOk"),
      );
      syncDraftFromActive(line, body);
      return;
    }
    setRulesVerdict(
      true,
      judged.problems.length > 0
        ? say("ops.rulesOkWarnings", { count: judged.problems.length })
        : say("ops.rulesOk"),
    );
    syncDraftFromActive(line, body);
  }

  async function saveEditedRules() {
    const line = editingLine;
    const baseHash = rulesBaseHash;
    const originalText = rulesOriginalText;
    const sourceHeading = page.rulesSourceHeading;
    if (!page.rulesEditing || line === null) return;
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    if (ed === null) return;
    const text = ed.value;
    page.rulesEditText = text;
    const myCancelSeq = getLineCancelSeq(line);

    // Snapshot the unsaved draft immediately before any check/await so switching lines
    // in the same tick can never lose the text.
    const existingDraft = draftsByLine.get(line);
    const activePending =
      pendingWidening !== null && pendingWidening.line === line && pendingWidening.text === text
        ? pendingWidening
        : existingDraft !== undefined &&
            existingDraft.pendingWidening !== null &&
            existingDraft.pendingWidening.text === text
          ? existingDraft.pendingWidening
          : null;
    draftsByLine.set(line, {
      line,
      text,
      originalText,
      baseHash,
      sourceHeading: sourceHeading || existingDraft?.sourceHeading || "",
      pendingWidening: activePending,
      verdict: activeVerdict ?? (existingDraft?.text === text ? existingDraft.verdict : null),
    });

    /**
     * Retains `line`'s draft with updated widening/verdict unless the user explicitly
     * cancelled `line` or has already edited `line` to different text.
     * @param {{ pendingWidening?: PendingWidening | null, verdict: RulesVerdict }} update
     */
    const retainDraftOutcome = (update) => {
      if (getLineCancelSeq(line) !== myCancelSeq) return false;
      const liveText = isEditorMountedFor(line) ? currentEditorText() : null;
      if (liveText !== null && liveText !== text) return false;
      const cur = draftsByLine.get(line);
      if (cur !== undefined && cur.text !== text) return false;
      const nextWidening =
        update.pendingWidening !== undefined
          ? update.pendingWidening
          : (cur?.pendingWidening ?? null);
      draftsByLine.set(line, {
        line,
        text,
        originalText: cur?.originalText ?? originalText,
        baseHash: cur?.baseHash ?? baseHash,
        sourceHeading: cur?.sourceHeading || sourceHeading,
        pendingWidening: nextWidening,
        verdict: update.verdict,
      });
      return true;
    };

    /**
     * Retains the draft with an error verdict, surfaces a receipt naming `line`,
     * and updates/shakes the editor if it is still mounted for `line` with the same text.
     * @param {string} verdictMsg
     * @param {string} detail
     * @param {{ clearWidening?: boolean, receipt?: string }} [opts]
     */
    const reportSaveFailure = (verdictMsg, detail, opts = {}) => {
      const verdict = { ok: false, msg: verdictMsg, detail: detail || verdictMsg };
      const retained = retainDraftOutcome({
        ...(opts.clearWidening ? { pendingWidening: null } : {}),
        verdict,
      });
      deps.showReceipt(
        opts.receipt ?? say("ops.rulesSaveFailed", { line, detail: detail || verdictMsg }),
        true,
      );
      if (isEditorMountedFor(line) && currentEditorText() === text && retained) {
        if (opts.clearWidening) pendingWidening = null;
        setRulesVerdict(false, verdictMsg, detail);
        const curEd = /** @type {HTMLTextAreaElement | null} */ (
          document.getElementById("rules-editor-input")
        );
        if (curEd !== null) triggerShake(curEd);
      }
    };

    try {
      JSON.parse(text);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const verdict = { ok: false, msg: say("ops.rulesInvalidJson"), detail };
      retainDraftOutcome({ pendingWidening: null, verdict });
      if (isEditorMountedFor(line)) {
        pendingWidening = null;
        setRulesVerdict(false, verdict.msg, detail);
        triggerShake(ed);
      }
      if (!isEditorVisibleToUser(line)) {
        deps.showReceipt(say("ops.rulesSaveInvalidJson", { line, detail }), true);
      }
      return;
    }

    // Spec §4.13 (#439/#441): ask the ui process what the unsaved text widens against base_hash.
    const prevInFlight = inFlightSavesByLine.get(line);
    inFlightSavesByLine.set(line, { count: (prevInFlight?.count ?? 0) + 1, text });
    try {
      let chk;
      try {
        chk = await deps.ask("rules.check", { line, text, base_hash: baseHash }, line);
      } catch (err) {
        reportSaveFailure("check_failed", err instanceof Error ? err.message : String(err));
        return;
      }

      if (getLineCancelSeq(line) !== myCancelSeq) {
        deps.showReceipt(say("ops.rulesSaveCancelled", { line }), true);
        return;
      }

      if (!chk.ok) {
        const msg =
          chk.error.code === "file_changed"
            ? say("ops.rulesFileChanged")
            : (chk.error.message ?? chk.error.code);
        reportSaveFailure(chk.error.code, msg, {
          clearWidening: chk.error.code === "file_changed",
        });
        return;
      }

      const judged = parseRulesCheckJudged(chk.result);
      if (judged === null) {
        reportSaveFailure(
          say("ops.rulesWideningUnavailable"),
          say("ops.rulesCheckMissingFieldsNotWritten"),
        );
        return;
      }

      const errs = judged.problems.filter((p) => p.severity === "error");
      if (!judged.ok || errs.length > 0) {
        const errDetail = errs
          .map((e) => e.message ?? "")
          .filter(Boolean)
          .join("; ");
        const errLabel =
          errs.length > 0
            ? say("ops.rulesErrorsCount", { count: errs.length })
            : say("ops.rulesCheckFailed");
        reportSaveFailure(errLabel, errDetail);
        return;
      }

      const widens = judged.widens ?? [];
      const lines = judged.lines ?? [];
      const widensSha = judged.widens_sha256;
      const needsSeenHash = judged.takes_effect === true && widens.length > 0;
      if (needsSeenHash) {
        if (
          widensSha === null ||
          activePending === null ||
          activePending.line !== line ||
          activePending.text !== text ||
          activePending.baseHash !== baseHash ||
          activePending.widensSha256 !== widensSha
        ) {
          const nextPending =
            widensSha !== null
              ? {
                  line,
                  text,
                  baseHash,
                  widens,
                  lines,
                  widensSha256: widensSha,
                }
              : null;
          const verdict = {
            ok: false,
            msg: say("ops.rulesWidensReviewAgain", { count: widens.length }),
            detail: widens.join("\n"),
          };
          const retained = retainDraftOutcome({ pendingWidening: nextPending, verdict });
          if (isEditorMountedFor(line) && currentEditorText() === text && retained) {
            page.rulesEditText = text;
            pendingWidening = nextPending;
            setRulesVerdict(false, verdict.msg, verdict.detail);
            renderRulesPanel();
          }
          if (!isEditorVisibleToUser(line)) {
            deps.showReceipt(say("ops.rulesWidensSwitchBack", { line }), true);
          }
          return;
        }
      }

      if (getLineCancelSeq(line) !== myCancelSeq) {
        deps.showReceipt(say("ops.rulesSaveCancelled", { line }), true);
        return;
      }

      /** @type {Record<string, unknown>} */
      const writeParams = { line, text, base_hash: baseHash };
      if (needsSeenHash && widensSha !== null) {
        writeParams["widens_sha256"] = widensSha;
      }
      const cancelSeqBeforeWrite = getLineCancelSeq(line);
      inFlightWrites++;
      inFlightWritesByLine.set(line, (inFlightWritesByLine.get(line) ?? 0) + 1);
      let r;
      try {
        r = await deps.ask("rules.write", writeParams, line);
      } catch (err) {
        reportSaveFailure("write_failed", err instanceof Error ? err.message : String(err));
        return;
      } finally {
        inFlightWrites--;
        const remW = (inFlightWritesByLine.get(line) ?? 1) - 1;
        if (remW <= 0) inFlightWritesByLine.delete(line);
        else inFlightWritesByLine.set(line, remW);
      }

      if (!r.ok) {
        if (r.error.code === "widens_unseen") {
          const msg = say("ops.rulesWidensUnseen", { line });
          const errWidens = Array.isArray(r.error.widens) ? r.error.widens : [];
          const errSha = typeof r.error.widens_sha256 === "string" ? r.error.widens_sha256 : null;
          const nextPending =
            errWidens.length > 0 && errSha !== null
              ? {
                  line,
                  text,
                  baseHash,
                  widens: errWidens,
                  lines: [],
                  widensSha256: errSha,
                }
              : null;
          const verdict = { ok: false, msg: "widens_unseen", detail: msg };
          const retained = retainDraftOutcome({
            ...(nextPending !== null ? { pendingWidening: nextPending } : {}),
            verdict,
          });
          deps.showReceipt(
            isEditorVisibleToUser(line) ? msg : say("ops.rulesWidensUnseenSwitchBack", { line }),
            true,
          );
          if (isEditorMountedFor(line) && currentEditorText() === text && retained) {
            if (nextPending !== null) {
              page.rulesEditText = text;
              pendingWidening = nextPending;
              renderRulesPanel();
            }
            setRulesVerdict(false, "widens_unseen", msg);
            const curEd = /** @type {HTMLTextAreaElement | null} */ (
              document.getElementById("rules-editor-input")
            );
            if (curEd !== null) triggerShake(curEd);
          }
          return;
        }
        const detail =
          r.error.code === "file_changed"
            ? say("ops.rulesFileChanged")
            : (r.error.message ?? r.error.code);
        reportSaveFailure(r.error.code, detail, { clearWidening: r.error.code === "file_changed" });
        return;
      }

      const res = /** @type {{ hash?: unknown }} */ (r.result);
      const newHash = typeof res?.hash === "string" ? res.hash : null;
      const savedMsg = judged.takes_effect
        ? say("ops.rulesSavedLive", { line })
        : say("ops.rulesSavedDraft", { line });
      deps.showReceipt(savedMsg);

      // If the user explicitly cancelled this line while rules.write was in flight
      // (and possibly re-opened Edit on the previous revision), only report that the
      // write landed; never alter the current editor, draft, or base hash.
      if (getLineCancelSeq(line) !== cancelSeqBeforeWrite) {
        return;
      }

      const curDraft = draftsByLine.get(line);
      const liveText = isEditorMountedFor(line) ? currentEditorText() : null;
      const newerEdits =
        (liveText !== null && liveText !== text) ||
        (curDraft !== undefined && curDraft.text !== text);
      if (newerEdits) {
        if (curDraft !== undefined) {
          draftsByLine.set(line, {
            ...curDraft,
            originalText: text,
            baseHash: newHash,
            pendingWidening: null,
          });
        }
        if (isEditorMountedFor(line)) {
          rulesBaseHash = newHash;
          rulesOriginalText = text;
          pendingWidening = null;
        }
        return;
      }

      draftsByLine.delete(line);

      if (page.line === line) {
        rulesBaseHash = newHash;
        editingLine = null;
        rulesOriginalText = "";
        pendingWidening = null;
        page.rulesEditing = false;
        const verdictMsg = judged.takes_effect
          ? say("ops.rulesVerdictSavedLive")
          : say("ops.rulesVerdictSavedDraft");
        await loadRules({ keepVerdict: { ok: true, msg: verdictMsg, detail: savedMsg } });
      } else if (editingLine === line) {
        detachActiveEditor();
        renderRulesPanel();
      }
    } finally {
      const entry = inFlightSavesByLine.get(line);
      if (entry !== undefined) {
        if (entry.count <= 1) inFlightSavesByLine.delete(line);
        else inFlightSavesByLine.set(line, { ...entry, count: entry.count - 1 });
      }
    }
  }

  /** @param {{ keepVerdict?: { ok: boolean, msg: string, detail?: string } }} [opts] */
  async function loadRules(opts = {}) {
    const target = el("rules");
    const line = page.line;
    if (line === null) return;
    const myLoad = ++loadSeq;
    readSeq++;
    checkSeq++;

    // Synchronously stash any active edit from another line before awaiting rules.show so an
    // in-flight save for that previous line immediately sees its editor is no longer mounted.
    if (editingLine !== null && editingLine !== line) {
      stashActiveDraft();
      detachActiveEditor();
    }

    if (opts.keepVerdict === undefined && draftsByLine.has(line) && !isEditorMountedFor(line)) {
      restoreDraftForLine(line);
    }

    const r = await deps.ask("rules.show", { line }, line);
    if (loadSeq !== myLoad || page.line !== line) return;
    if (!r.ok) {
      if (page.lineRoles instanceof Map) {
        page.lineRoles.set(line, "unknown");
        deps.draw();
      }
      if (!isEditorMountedFor(line)) deps.showError(target, r);
      return;
    }
    if (page.lineRoles instanceof Map) {
      page.lineRoles.set(line, classifyLineRole(r.result));
    }
    const shown = /** @type {{ rules: Record<string, unknown> | null }} */ (r.result);
    page.rules = shown.rules;
    const cannot = parseCannotAnswer(r.result);
    if (cannot !== null && page.cannotAnswerByLine instanceof Map) {
      page.cannotAnswerByLine.set(line, cannot);
    }
    page.rulesRev++;
    const v = rulesView(/** @type {never} */ (r.result));
    lastShownLine = line;
    lastShownHeading = v.heading;
    page.rulesRawJson = v.json;

    const draft = draftsByLine.get(line);
    if (draft !== undefined) {
      if (isEditorMountedFor(line)) {
        if (page.rulesSourceHeading === "") page.rulesSourceHeading = v.heading;
      } else {
        page.rulesSourceHeading = draft.sourceHeading || v.heading;
        restoreDraftForLine(line);
      }
      deps.draw();
      return;
    }

    page.rulesSourceHeading = v.heading;
    editingLine = null;
    rulesBaseHash = null;
    rulesOriginalText = "";
    pendingWidening = null;
    page.rulesEditing = false;
    if (opts.keepVerdict !== undefined) {
      setRulesVerdict(opts.keepVerdict.ok, opts.keepVerdict.msg, opts.keepVerdict.detail ?? "");
    } else {
      clearRulesVerdict();
    }
    renderRulesPanel();
    deps.draw();
  }

  function syncAccountHostSelect() {
    const hostSel = /** @type {HTMLSelectElement | null} */ (
      document.getElementById("acct-add-host")
    );
    const dirInp = /** @type {HTMLInputElement | null} */ (document.getElementById("acct-add-dir"));
    if (hostSel === null) return;
    const prev = hostSel.value;
    const hosts = collectAccountHostOptions(page.localRawStatus, page.rawAccountsList);
    if (prev !== "" && !hosts.includes(prev)) hosts.push(prev);
    const currentOpts = Array.from(hostSel.options ?? []).map((o) => o.value);
    if (currentOpts.length !== hosts.length || currentOpts.some((val, idx) => val !== hosts[idx])) {
      hostSel.replaceChildren(
        ...hosts.map((h) => {
          const opt = document.createElement("option");
          opt.value = h;
          opt.textContent = h;
          opt.selected = h === prev;
          return opt;
        }),
      );
      if (prev !== "" && hosts.includes(prev)) hostSel.value = prev;
      else if (hosts[0] !== undefined) hostSel.value = hosts[0];
    }
    if (dirInp !== null) {
      const adapters = Array.isArray(page.localRawStatus?.["adapters"])
        ? page.localRawStatus["adapters"]
        : [];
      const single = isSingleAccountHost(hostSel.value || hosts[0] || "", adapters);
      dirInp.disabled = single;
      if (single) {
        dirInp.value = "";
        dirInp.placeholder = say("ops.acctSingleLoginNoDir");
      } else {
        dirInp.placeholder = say("ops.acctConfigDirPlaceholder");
      }
    }
  }

  function renderAccountsRack() {
    syncAccountHostSelect();
    const target = el("accounts");
    /**
     * As local.status gives them; each is looked at before it is used.
     * @type {{ host?: unknown, config_dir?: unknown, hook?: unknown, sessions?: unknown, account_ref?: unknown, account_label?: unknown, label?: unknown, quota?: unknown, default?: unknown }[]}
     */
    const list = page.rawAccountsList;
    page.localAccounts = list.map((a) => ({
      host: typeof a.host === "string" && a.host !== "" ? a.host : "unknown",
      ...(typeof a.config_dir === "string" ? { config_dir: a.config_dir } : {}),
      ...(typeof a.hook === "string" ? { hook: a.hook } : {}),
    }));

    /** @type {Map<string, typeof list>} */
    const byHost = new Map();
    for (const item of list) {
      const h = typeof item.host === "string" && item.host !== "" ? item.host : "unknown";
      const arr = byHost.get(h) ?? [];
      arr.push(item);
      byHost.set(h, arr);
    }

    const adapters = Array.isArray(page.localRawStatus?.["adapters"])
      ? page.localRawStatus["adapters"]
      : [];
    const liveAccounts = Array.isArray(page.localRawStatus?.["accounts"])
      ? /** @type {Record<string, unknown>[]} */ (page.localRawStatus["accounts"])
      : [];

    const nodes = [];
    for (const [host, items] of byHost) {
      const g = document.createElement("div");
      g.className = "acct-group";
      g.append(t("h4", host));
      for (const acc of items) {
        const dir = typeof acc.config_dir === "string" ? acc.config_dir : "";
        const hookStr = typeof acc.hook === "string" ? acc.hook : "";
        const hookOk = hookStr.includes("installed") && !hookStr.includes("not");
        const sessRaw = acc.sessions !== undefined ? String(acc.sessions) : "";
        const accRef =
          typeof acc.account_ref === "string" && acc.account_ref.trim() !== ""
            ? acc.account_ref.trim()
            : null;
        const rawAccLabel =
          typeof acc.account_label === "string" && acc.account_label.trim() !== ""
            ? acc.account_label.trim()
            : typeof acc.label === "string" && acc.label.trim() !== ""
              ? acc.label.trim()
              : null;
        const matchedRec = matchLocalAccountRecord(
          host,
          dir !== "" ? dir : null,
          accRef,
          liveAccounts,
          { allowSingleLogin: dir === "", accountLabel: rawAccLabel },
        );
        const recLabel =
          typeof matchedRec?.["account_label"] === "string" &&
          matchedRec["account_label"].trim() !== ""
            ? matchedRec["account_label"].trim()
            : null;
        const acctLabel = rawAccLabel ?? recLabel;
        const quotaInfo =
          matchedRec !== null
            ? normalizeAccountQuota(matchedRec["quota"], Date.now())
            : acc.quota !== undefined && acc.quota !== null
              ? normalizeAccountQuota(acc.quota, Date.now())
              : null;

        const row = document.createElement("div");
        row.className = "acct-row-item";
        const acctTitle =
          acctLabel !== null && dir !== "" && acctLabel !== dir
            ? `${acctLabel} (${dir})`
            : (acctLabel ?? (dir || say("ops.acctSingle")));
        row.title = visible(
          `${host} · ${acctTitle} · ${hookStr || say("ops.acctUnknown")} · ${sessRaw || say("ops.acctNone")}${quotaInfo ? ` · ${quotaInfo.detail}` : ` · ${say("ops.acctQuotaUnreported")}`}`,
        );

        const left = document.createElement("div");
        left.className = "acct-row-left";
        const led = document.createElement("i");
        led.className = `acct-led${hookOk ? "" : " is-warn"}`;
        left.append(
          led,
          iconEl(document, hostIconName(host), { size: 12 }),
          t("span", acctLabel ?? (dir || say("ops.acctSingleLogin")), { className: "acct-dir" }),
        );

        const right = document.createElement("div");
        right.className = "acct-row-right";
        if (acc.default === true) {
          const starTag = document.createElement("span");
          starTag.className = "acct-tag is-gold";
          starTag.title = say("ops.acctDefault");
          starTag.append(iconEl(document, "star-solid", { size: 9 }));
          right.append(starTag);
        }
        if (!hookOk) {
          const warnTag = document.createElement("span");
          warnTag.className = "acct-tag is-warn";
          warnTag.title = visible(hookStr || say("ops.acctHookNotInstalled"));
          warnTag.append(iconEl(document, "alert", { size: 9 }));
          right.append(warnTag);
        }
        const qCls =
          quotaInfo !== null && (quotaInfo.state === "limited" || quotaInfo.level === "at")
            ? "acct-tag is-bad"
            : quotaInfo !== null && quotaInfo.level === "near"
              ? "acct-tag is-warn"
              : quotaInfo !== null && quotaInfo.state === "known"
                ? "acct-tag is-ok"
                : "acct-tag is-muted";
        const qText =
          quotaInfo !== null && (quotaInfo.state === "known" || quotaInfo.state === "limited")
            ? quotaInfo.observedLabel
              ? `${quotaInfo.summary} · ${quotaInfo.observedLabel}`
              : quotaInfo.summary
            : say("ops.acctQuotaUnreportedShort");
        const qTag = t("span", qText, { className: qCls });
        qTag.setAttribute("data-acct-quota", "1");
        qTag.title = visible(quotaInfo?.detail ?? say("ops.acctQuotaUnreported"));
        right.append(qTag);
        right.append(t("span", sessRaw || "—", { className: "acct-tag" }));

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "ic-btn sm acct-rm-btn";
        rmBtn.title = say("ops.acctRemoveTitle");
        rmBtn.setAttribute("aria-label", say("ops.acctRemoveAria", { host, dir }));
        rmBtn.append(iconEl(document, "trash", { size: 11 }));
        rmBtn.addEventListener("click", async () => {
          rmBtn.disabled = true;
          try {
            const payload = accountEnvPayload(host, dir, adapters);
            const res = await deps.ask("account.remove", payload);
            if (res.ok) {
              deps.showReceipt(
                dir
                  ? say("ops.acctRemovedWithDir", { host, dir })
                  : say("ops.acctRemoved", { host }),
              );
              await loadAccounts();
            } else {
              const detail = `${res.error.code}${res.error.message ? `: ${res.error.message}` : ""}`;
              deps.showReceipt(say("ops.acctRemoveFailed", { detail }), true);
              triggerShake(row);
            }
          } finally {
            rmBtn.disabled = false;
          }
        });
        right.append(rmBtn);

        row.append(left, right);
        g.append(row);
      }
      nodes.push(g);
    }
    target.replaceChildren(
      ...(nodes.length > 0 ? nodes : [t("p", say("ops.acctNoAccounts"), { className: "hint" })]),
    );
  }

  async function loadAccounts() {
    const target = el("accounts");
    const r = await deps.ask("account.list");
    if (!r.ok) return deps.showError(target, r);
    page.rawAccountsList = Array.isArray(r.result)
      ? /** @type {{ host?: string, config_dir?: string, default?: boolean, hook?: string, sessions?: string | number, label?: string | null, account_label?: string | null, account_ref?: string | null, quota?: unknown }[]} */ (
          r.result
        )
      : [];
    renderAccountsRack();
  }

  /** @param {string} host @param {string} dir */
  async function addAccount(host, dir) {
    const adapters = Array.isArray(page.localRawStatus?.["adapters"])
      ? page.localRawStatus["adapters"]
      : [];
    const payload = accountEnvPayload(host, dir, adapters);
    const r = await deps.ask("account.add", payload);
    if (!r.ok) {
      const detail = `${r.error.code}${r.error.message ? `: ${r.error.message}` : ""}`;
      deps.showReceipt(say("ops.acctAddFailed", { detail }), true);
      return false;
    }
    deps.showReceipt(
      dir ? say("ops.acctAddedWithDir", { host, dir }) : say("ops.acctAdded", { host }),
    );
    await loadAccounts();
    return true;
  }

  async function loadDoctor() {
    const target = el("doctor");
    target.replaceChildren(t("p", say("ops.doctorChecking"), { className: "hint" }));
    const r = await deps.ask("doctor");
    if (!r.ok) return deps.showError(target, r);
    const groups = doctorGroups(/** @type {never} */ (r.result));
    page.doctorWarnings = [...groups.error, ...groups.warning];
    const nodes = [];
    for (const level of /** @type {const} */ (["error", "warning", "info"])) {
      if (groups[level].length === 0) continue;
      const g = document.createElement("div");
      g.className = "doc-group";
      const heading =
        level === "error"
          ? say("ops.doctorGroupError", { count: groups[level].length })
          : level === "warning"
            ? say("ops.doctorGroupWarning", { count: groups[level].length })
            : say("ops.doctorGroupInfo", { count: groups[level].length });
      g.append(t("h4", heading));
      for (const c of groups[level]) {
        g.append(t("div", `${c.code}: ${c.message}`, { className: `doc-row ${level}` }));
      }
      nodes.push(g);
    }
    target.replaceChildren(...nodes);
  }

  return {
    addLogRow,
    showMessage,
    closeMessageInspector,
    loadRules,
    renderRulesPanel,
    startRulesEdit,
    cancelRulesEdit,
    stashRulesDraft,
    isRulesDirty,
    getEditingLine,
    hasInFlightRulesWrite,
    checkCurrentRules,
    saveEditedRules,
    loadAccounts,
    renderAccountsRack,
    syncAccountHostSelect,
    addAccount,
    loadDoctor,
  };
}
