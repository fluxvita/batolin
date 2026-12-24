// Operations view (`#view-dev`, spec §4.13):
//   - Run log (`log.follow` / `log.query` / `msg.get`)
//   - Rules (`rules.show`, `rules.read`, `rules.check { line, text, base_hash }`, `rules.write`
//     with `base_hash` and `widens_sha256` per #439/#441; fails closed if the ui process does
//     not return the widening judgment)
//   - Accounts (`account.list`, `account.add`, `account.remove` using `{ host, env }`)
//   - Doctor (`doctor` grouped by `error` / `warning` / `info`)
// Pure DOM nodes only; 100% CSP safe.

import { accountEnvPayload } from "./capabilities.js";
import { hostIconName, iconEl } from "./icons.js";
import { doctorGroups, lineChange, logRow, queueStale, rulesView } from "./model.js";
import { triggerShake } from "./motion.js";
import { textElement, visible } from "./text.js";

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
 *   onLineChange: (lc: { refetch: boolean, current?: string }) => void,
 *   refreshQueue: () => void,
 * }} ctx
 */
export function applyLogRecord(record, line, live, ctx) {
  if (line === ctx.currentLine) ctx.addLogRow(record);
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
  /** @type {string | null} */
  let rulesBaseHash = null;
  /** @type {string | null} */
  let editingLine = null;
  let rulesOriginalText = "";
  let inFlightSaves = 0;
  let inFlightWrites = 0;
  /** @type {string | null} */
  let activeSaveLine = null;
  /** @type {string | null} */
  let activeSaveText = null;
  let editSeq = 0;
  /**
   * Last `#439`/`#441` widening result shown to the operator for confirmation.
   * @type {{ line: string, text: string, baseHash: string | null, widens: string[], lines: string[], widensSha256: string } | null}
   */
  let pendingWidening = null;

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
    target.replaceChildren(t("p", "Loading message…", { className: "hint" }));
    const r = await deps.ask("msg.get", { message_id: id }, page.line);
    if (!r.ok) return deps.showError(target, r);
    const m = /** @type {Record<string, unknown>} */ (r.result);
    const head = document.createElement("div");
    head.className = "msg-head";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ic-btn sm";
    close.title = "Close";
    close.append(iconEl(document, "close", { size: 12 }));
    close.addEventListener("click", closeMessageInspector);
    head.append(t("strong", `${String(m["subject"] ?? "")} (${id.slice(0, 10)})`), close);
    target.replaceChildren(
      head,
      t("pre", typeof m["body"] === "string" ? m["body"] : JSON.stringify(m, null, 2), {
        multiline: true,
      }),
    );
  }

  /** @param {boolean} ok @param {string} msg @param {string} [detail] */
  function setRulesVerdict(ok, msg, detail = "") {
    const v = el("rules-verdict");
    v.hidden = false;
    v.className = `rules-verdict${ok ? "" : " is-bad"}`;
    v.title = visible(detail || msg);
    v.replaceChildren(iconEl(document, ok ? "check" : "alert", { size: 10 }), t("span", msg));
  }

  function clearRulesVerdict() {
    const v = el("rules-verdict");
    v.hidden = true;
    v.title = "";
    v.replaceChildren();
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
      });
      /** @type {Node[]} */
      const children = [t("div", page.rulesSourceHeading, { className: "hint" })];
      if (editingLine !== null && page.line !== null && page.line !== editingLine) {
        children.push(
          t(
            "div",
            `Editing rules for ${editingLine} (current view: ${page.line}). Save will write ${editingLine}.`,
            { className: "prop-widens-head" },
          ),
        );
      }
      if (pendingWidening !== null && pendingWidening.widens.length > 0) {
        const wBox = document.createElement("div");
        wBox.className = "prop-widens";
        wBox.append(
          t(
            "div",
            "These changes may widen access and take effect immediately. Review and click Save again to write:",
            {
              className: "prop-widens-head",
            },
          ),
        );
        const ul = document.createElement("ul");
        for (const l of pendingWidening.widens) ul.append(t("li", l));
        wBox.append(ul);
        if (pendingWidening.lines.length > 0) {
          wBox.append(t("div", "Other changes:", { className: "drawer-subhead" }));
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
    const myEdit = ++editSeq;
    pendingWidening = null;
    const r = await deps.ask("rules.read", { line }, line);
    if (editSeq !== myEdit || page.line !== line) return;
    if (!r.ok) {
      setRulesVerdict(false, r.error.code, r.error.message ?? "");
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
    editSeq++;
    editingLine = null;
    rulesBaseHash = null;
    rulesOriginalText = "";
    page.rulesEditing = false;
    pendingWidening = null;
    clearRulesVerdict();
    renderRulesPanel();
  }

  function isRulesDirty() {
    if (!page.rulesEditing) return false;
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    const cur = ed !== null ? ed.value : page.rulesEditText;
    return cur !== rulesOriginalText;
  }

  function getEditingLine() {
    return editingLine;
  }

  function hasInFlightRulesWrite() {
    if (inFlightWrites > 0) return true;
    if (inFlightSaves === 0 || activeSaveLine === null || activeSaveLine !== editingLine) {
      return false;
    }
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    const cur = ed !== null ? ed.value : page.rulesEditText;
    return cur === activeSaveText;
  }

  async function checkCurrentRules() {
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    if (!page.rulesEditing || ed === null) {
      const myEdit = editSeq;
      const line = page.line;
      if (line === null) return;
      const r = await deps.ask("rules.check", {}, line);
      if (editSeq !== myEdit || page.line !== line) return;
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
          `${errs.length} errors`,
          errs.map((e) => e.message ?? "").join("; "),
        );
        return;
      }
      setRulesVerdict(true, problems.length > 0 ? `OK (${problems.length} warnings)` : "OK");
      return;
    }

    const myEdit = editSeq;
    const line = editingLine;
    const baseHash = rulesBaseHash;
    if (line === null) return;
    const body = ed.value;
    try {
      JSON.parse(body);
    } catch (err) {
      setRulesVerdict(false, "Invalid JSON", err instanceof Error ? err.message : String(err));
      return;
    }
    const r = await deps.ask("rules.check", { line, text: body, base_hash: baseHash }, line);
    if (editSeq !== myEdit) return;
    if (!r.ok) {
      const msg =
        r.error.code === "file_changed"
          ? "File changed on disk (file_changed); cancel and re-open edit mode."
          : (r.error.message ?? r.error.code);
      setRulesVerdict(false, r.error.code, msg);
      return;
    }
    const judged = parseRulesCheckJudged(r.result);
    if (judged === null) {
      setRulesVerdict(
        false,
        "Widening check unavailable",
        "This UI process did not return widens/lines/takes_effect/widens_sha256 from rules.check (requires #439/#441).",
      );
      return;
    }
    const errs = judged.problems.filter((p) => p.severity === "error");
    if (!judged.ok || errs.length > 0) {
      setRulesVerdict(false, `${errs.length} errors`, errs.map((e) => e.message ?? "").join("; "));
      return;
    }
    const widens = judged.widens ?? [];
    if (judged.takes_effect && widens.length > 0) {
      setRulesVerdict(false, `OK · widens ${widens.length} (live)`, widens.join("\n"));
      return;
    }
    if (!judged.takes_effect) {
      setRulesVerdict(
        true,
        widens.length > 0 ? `Draft (widens ${widens.length}; confirm to apply)` : "Draft OK",
      );
      return;
    }
    setRulesVerdict(
      true,
      judged.problems.length > 0 ? `OK (${judged.problems.length} warnings)` : "OK",
    );
  }

  async function saveEditedRules() {
    const myEdit = editSeq;
    const line = editingLine;
    const baseHash = rulesBaseHash;
    if (!page.rulesEditing || line === null) return;
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    if (ed === null) return;
    const text = ed.value;
    try {
      JSON.parse(text);
    } catch (err) {
      setRulesVerdict(false, "Invalid JSON", err instanceof Error ? err.message : String(err));
      triggerShake(ed);
      return;
    }

    // Spec §4.13 (#439/#441): ask the ui process what the unsaved text widens against base_hash.
    inFlightSaves++;
    activeSaveLine = line;
    activeSaveText = text;
    try {
      const chk = await deps.ask("rules.check", { line, text, base_hash: baseHash }, line);
      if (!chk.ok) {
        const msg =
          chk.error.code === "file_changed"
            ? "File changed on disk (file_changed); cancel and re-open edit mode."
            : (chk.error.message ?? chk.error.code);
        deps.showReceipt(`Failed to save rules for ${line}: ${msg}`, true);
        if (editSeq !== myEdit) return;
        if (chk.error.code === "file_changed") pendingWidening = null;
        setRulesVerdict(false, chk.error.code, msg);
        triggerShake(ed);
        return;
      }
      const judged = parseRulesCheckJudged(chk.result);
      if (judged === null) {
        const msg =
          "This UI process did not return widens/lines/takes_effect/widens_sha256 from rules.check (requires #439/#441); nothing was written.";
        deps.showReceipt(`Failed to save rules for ${line}: ${msg}`, true);
        if (editSeq !== myEdit) return;
        setRulesVerdict(false, "Widening check unavailable", msg);
        triggerShake(ed);
        return;
      }
      const errs = judged.problems.filter((p) => p.severity === "error");
      if (!judged.ok || errs.length > 0) {
        const errDetail = errs.map((e) => e.message ?? "").join("; ");
        deps.showReceipt(
          `Failed to save rules for ${line}: ${errDetail || `${errs.length} errors`}`,
          true,
        );
        if (editSeq !== myEdit) return;
        setRulesVerdict(false, `${errs.length} errors`, errDetail);
        triggerShake(ed);
        return;
      }
      const widens = judged.widens ?? [];
      const lines = judged.lines ?? [];
      const widensSha = judged.widens_sha256;
      const needsSeenHash = judged.takes_effect === true && widens.length > 0;
      if (needsSeenHash) {
        if (
          widensSha === null ||
          pendingWidening === null ||
          pendingWidening.line !== line ||
          pendingWidening.text !== text ||
          pendingWidening.baseHash !== baseHash ||
          pendingWidening.widensSha256 !== widensSha
        ) {
          if (editSeq !== myEdit) {
            deps.showReceipt(
              `Rules for ${line} widen access; switch back to ${line} to review and confirm.`,
              true,
            );
            return;
          }
          if (widensSha !== null) {
            page.rulesEditText = text;
            pendingWidening = {
              line,
              text,
              baseHash,
              widens,
              lines,
              widensSha256: widensSha,
            };
          }
          setRulesVerdict(
            false,
            `Widens ${widens.length}; review and save again`,
            widens.join("\n"),
          );
          renderRulesPanel();
          return;
        }
      }
      if (editSeq !== myEdit) {
        deps.showReceipt(
          `Rules save for ${line} was cancelled after starting another edit; re-open ${line} to save.`,
          true,
        );
        return;
      }

      /** @type {Record<string, unknown>} */
      const writeParams = { line, text, base_hash: baseHash };
      if (needsSeenHash && widensSha !== null) {
        writeParams["widens_sha256"] = widensSha;
      }
      inFlightWrites++;
      let r;
      try {
        r = await deps.ask("rules.write", writeParams, line);
      } finally {
        inFlightWrites--;
      }
      if (!r.ok) {
        if (r.error.code === "widens_unseen") {
          const msg = `Unreviewed widening changes for ${line} (widens_unseen); confirm and save again.`;
          deps.showReceipt(msg, true);
          if (editSeq !== myEdit || editingLine !== line) return;
          const errWidens = Array.isArray(r.error.widens) ? r.error.widens : [];
          const errSha = typeof r.error.widens_sha256 === "string" ? r.error.widens_sha256 : null;
          if (errWidens.length > 0 && errSha !== null) {
            page.rulesEditText = text;
            pendingWidening = {
              line,
              text,
              baseHash,
              widens: errWidens,
              lines: [],
              widensSha256: errSha,
            };
            renderRulesPanel();
          }
          setRulesVerdict(false, "widens_unseen", msg);
          triggerShake(ed);
          return;
        }
        const detail =
          r.error.code === "file_changed"
            ? "File changed on disk (file_changed); cancel and re-open edit mode."
            : (r.error.message ?? r.error.code);
        deps.showReceipt(`Failed to save rules for ${line}: ${detail}`, true);
        if (editSeq !== myEdit || editingLine !== line) return;
        if (r.error.code === "file_changed") pendingWidening = null;
        setRulesVerdict(false, r.error.code, detail);
        triggerShake(ed);
        return;
      }
      const res = /** @type {{ hash?: unknown }} */ (r.result);
      const savedMsg = judged.takes_effect
        ? `Saved rules for ${line} (live).`
        : `Saved draft rules for ${line} (not yet in effect).`;
      deps.showReceipt(savedMsg);
      if (editSeq !== myEdit) {
        return;
      }
      editSeq++;
      rulesBaseHash = typeof res?.hash === "string" ? res.hash : null;
      editingLine = null;
      rulesOriginalText = "";
      pendingWidening = null;
      page.rulesEditing = false;
      if (page.line === line) {
        const verdictMsg = judged.takes_effect ? "Saved (live)" : "Saved draft";
        await loadRules({ keepVerdict: { ok: true, msg: verdictMsg, detail: savedMsg } });
      } else {
        renderRulesPanel();
      }
    } finally {
      inFlightSaves--;
      if (inFlightSaves === 0) {
        activeSaveLine = null;
        activeSaveText = null;
      }
    }
  }

  /** @param {{ keepVerdict?: { ok: boolean, msg: string, detail?: string } }} [opts] */
  async function loadRules(opts = {}) {
    const target = el("rules");
    const line = page.line;
    if (line === null) return;
    const r = await deps.ask("rules.show", { line }, line);
    if (page.line !== line) return;
    if (!r.ok) return deps.showError(target, r);
    const shown = /** @type {{ rules: Record<string, unknown> | null }} */ (r.result);
    page.rules = shown.rules;
    page.rulesRev++;
    const v = rulesView(/** @type {never} */ (r.result));
    page.rulesSourceHeading = v.heading;
    page.rulesRawJson = v.json;
    editSeq++;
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

  function renderAccountsRack() {
    const target = el("accounts");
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

        const row = document.createElement("div");
        row.className = "acct-row-item";
        row.title = visible(
          `${host} · ${dir || "single"} · ${hookStr || "unknown"} · ${sessRaw || "none"}`,
        );

        const left = document.createElement("div");
        left.className = "acct-row-left";
        const led = document.createElement("i");
        led.className = `acct-led${hookOk ? "" : " is-warn"}`;
        left.append(
          led,
          iconEl(document, hostIconName(host), { size: 12 }),
          t("span", dir || "(single login)", { className: "acct-dir" }),
        );

        const right = document.createElement("div");
        right.className = "acct-row-right";
        if (acc.default === true) {
          const starTag = document.createElement("span");
          starTag.className = "acct-tag is-gold";
          starTag.title = "Default account";
          starTag.append(iconEl(document, "star-solid", { size: 9 }));
          right.append(starTag);
        }
        if (!hookOk) {
          const warnTag = document.createElement("span");
          warnTag.className = "acct-tag is-warn";
          warnTag.title = visible(hookStr || "Hook not installed");
          warnTag.append(iconEl(document, "alert", { size: 9 }));
          right.append(warnTag);
        }
        right.append(t("span", sessRaw || "—", { className: "acct-tag" }));

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "ic-btn sm acct-rm-btn";
        rmBtn.title = `Remove account (account.remove)`;
        rmBtn.setAttribute("aria-label", `Remove ${host} ${dir}`);
        rmBtn.append(iconEl(document, "trash", { size: 11 }));
        rmBtn.addEventListener("click", async () => {
          rmBtn.disabled = true;
          try {
            const payload = accountEnvPayload(host, dir, adapters);
            const res = await deps.ask("account.remove", payload);
            if (res.ok) {
              deps.showReceipt(`Removed account ${host}${dir ? ` (${dir})` : ""}`);
              await loadAccounts();
            } else {
              deps.showReceipt(
                `Remove account failed (${res.error.code}${res.error.message ? `: ${res.error.message}` : ""})`,
                true,
              );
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
      ...(nodes.length > 0 ? nodes : [t("p", "No accounts", { className: "hint" })]),
    );
  }

  async function loadAccounts() {
    const target = el("accounts");
    const r = await deps.ask("account.list");
    if (!r.ok) return deps.showError(target, r);
    page.rawAccountsList = Array.isArray(r.result)
      ? /** @type {{ host?: string, config_dir?: string, default?: boolean, hook?: string, sessions?: string | number }[]} */ (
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
      deps.showReceipt(
        `Add account failed (${r.error.code}${r.error.message ? `: ${r.error.message}` : ""})`,
        true,
      );
      return false;
    }
    deps.showReceipt(`Added account ${host}${dir ? ` (${dir})` : ""}`);
    await loadAccounts();
    return true;
  }

  async function loadDoctor() {
    const target = el("doctor");
    target.replaceChildren(t("p", "Checking…", { className: "hint" }));
    const r = await deps.ask("doctor");
    if (!r.ok) return deps.showError(target, r);
    const groups = doctorGroups(/** @type {never} */ (r.result));
    page.doctorWarnings = [...groups.error, ...groups.warning];
    const nodes = [];
    for (const level of /** @type {const} */ (["error", "warning", "info"])) {
      if (groups[level].length === 0) continue;
      const g = document.createElement("div");
      g.className = "doc-group";
      g.append(t("h4", `${level} (${groups[level].length})`));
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
    isRulesDirty,
    getEditingLine,
    hasInFlightRulesWrite,
    checkCurrentRules,
    saveEditedRules,
    loadAccounts,
    renderAccountsRack,
    addAccount,
    loadDoctor,
  };
}
