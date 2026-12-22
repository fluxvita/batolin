// Operations view (`#view-dev`, spec §4.13):
//   - Run log (`log.follow` / `log.query` / `msg.get`)
//   - Rules (`rules.show`, `rules.read`, `rules.check`, `rules.write` with `base_hash` and
//     explicit widening-change review before writing)
//   - Accounts (`account.list`, `account.add`, `account.remove` using `{ host, env }`)
//   - Doctor (`doctor` grouped by `error` / `warning` / `info`)
// Pure DOM nodes only; 100% CSP safe.

import { accountEnvPayload } from "./capabilities.js";
import { hostIconName, iconEl } from "./icons.js";
import { doctorGroups, logRow, rulesView } from "./model.js";
import { triggerShake } from "./motion.js";
import { textElement } from "./text.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * Finds rule changes between `prev` and `next` that may widen permissions (new grants, new
 * cross-user `open` entries, elevated deliver modes, or wildcard declarations).
 * Surfaced separately for review before calling `rules.write` (spec §4.13).
 * @param {Record<string, unknown> | null} prev
 * @param {Record<string, unknown> | null} next
 * @returns {string[]}
 */
export function findWideningRuleChanges(prev, next) {
  if (next === null || typeof next !== "object") return [];
  /** @type {string[]} */
  const widens = [];
  const prevGrants = new Set(
    (Array.isArray(prev?.["grants"]) ? prev["grants"] : []).map((g) => JSON.stringify(g)),
  );
  const nextGrants = Array.isArray(next["grants"]) ? next["grants"] : [];
  for (const g of nextGrants) {
    if (g === null || typeof g !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (g);
    if (rec["effect"] === "deny" || rec["action"] === "deny") continue;
    const key = JSON.stringify(g);
    if (!prevGrants.has(key)) {
      const seat = String(rec["seat"] ?? rec["from"] ?? "*");
      widens.push(`新增或放宽 grants 规则：${seat}`);
    }
  }
  const prevOpen = new Set(
    (Array.isArray(prev?.["open"]) ? prev["open"] : []).map((o) => JSON.stringify(o)),
  );
  const nextOpen = Array.isArray(next["open"]) ? next["open"] : [];
  for (const op of nextOpen) {
    if (op === null || typeof op !== "object") continue;
    const key = JSON.stringify(op);
    if (!prevOpen.has(key)) {
      const rec = /** @type {Record<string, unknown>} */ (op);
      const deliver = typeof rec["deliver"] === "string" ? rec["deliver"] : "turn";
      widens.push(`新增或变更跨用户 open 规则（deliver: ${deliver}）`);
    }
  }
  const prevHub =
    prev?.["star"] !== null && typeof prev?.["star"] === "object"
      ? /** @type {{ hub?: unknown }} */ (prev["star"]).hub
      : null;
  const nextHub =
    next["star"] !== null && typeof next["star"] === "object"
      ? /** @type {{ hub?: unknown }} */ (next["star"]).hub
      : null;
  if (typeof nextHub === "string" && nextHub !== prevHub) {
    widens.push(`变更 star.hub 主控席位：${String(prevHub ?? "无")} -> ${nextHub}`);
  }
  return widens;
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
  let pendingWideningText = null;
  /** @type {string[]} */
  let pendingWideningLines = [];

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
    target.replaceChildren(t("p", "加载消息中…", { className: "hint" }));
    const r = await deps.ask("msg.get", { message_id: id }, page.line);
    if (!r.ok) return deps.showError(target, r);
    const m = /** @type {Record<string, unknown>} */ (r.result);
    const head = document.createElement("div");
    head.className = "msg-head";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ic-btn sm";
    close.title = "关闭";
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
    v.title = detail || msg;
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
        if (pendingWideningText !== null && pendingWideningText !== ta.value) {
          pendingWideningText = null;
          pendingWideningLines = [];
        }
      });
      /** @type {Node[]} */
      const children = [t("div", page.rulesSourceHeading, { className: "hint" })];
      if (pendingWideningLines.length > 0) {
        const wBox = document.createElement("div");
        wBox.className = "prop-widens";
        wBox.append(
          t("div", "以下改动可能放宽权限，请确认后再次点击保存写入：", {
            className: "prop-widens-head",
          }),
        );
        const ul = document.createElement("ul");
        for (const l of pendingWideningLines) ul.append(t("li", l));
        wBox.append(ul);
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
    if (page.line === null) return;
    pendingWideningText = null;
    pendingWideningLines = [];
    const r = await deps.ask("rules.read", { line: page.line }, page.line);
    if (!r.ok) {
      setRulesVerdict(false, r.error.code, r.error.message ?? "");
      return;
    }
    const raw = /** @type {{ path?: unknown, text?: unknown, hash?: unknown, state?: unknown }} */ (
      r.result
    );
    rulesBaseHash = typeof raw?.hash === "string" ? raw.hash : null;
    page.rulesEditText = typeof raw?.text === "string" ? raw.text : page.rulesRawJson;
    if (typeof raw?.path === "string" && raw.path !== "") {
      page.rulesSourceHeading = `${raw.path}${rulesBaseHash ? ` (${rulesBaseHash.slice(0, 12)})` : ""}`;
    }
    page.rulesEditing = true;
    clearRulesVerdict();
    renderRulesPanel();
  }

  function cancelRulesEdit() {
    page.rulesEditing = false;
    pendingWideningText = null;
    pendingWideningLines = [];
    clearRulesVerdict();
    renderRulesPanel();
  }

  async function checkCurrentRules() {
    if (page.line === null) return;
    let body = page.rulesRawJson;
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    if (page.rulesEditing && ed !== null) body = ed.value;
    try {
      JSON.parse(body);
    } catch (err) {
      setRulesVerdict(false, "JSON 语法错误", err instanceof Error ? err.message : String(err));
      return;
    }
    const r = await deps.ask("rules.check", {}, page.line);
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
      setRulesVerdict(false, `${errs.length} 项错误`, errs.map((e) => e.message ?? "").join("; "));
      return;
    }
    setRulesVerdict(true, problems.length > 0 ? `OK (${problems.length} 警告)` : "OK");
  }

  async function saveEditedRules() {
    if (page.line === null) return;
    const ed = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("rules-editor-input")
    );
    if (ed === null) return;
    const text = ed.value;
    /** @type {Record<string, unknown>} */
    let parsed;
    try {
      parsed = /** @type {Record<string, unknown>} */ (JSON.parse(text));
    } catch (err) {
      setRulesVerdict(false, "JSON 语法错误", err instanceof Error ? err.message : String(err));
      triggerShake(ed);
      return;
    }

    // Spec §4.13: run rules.check and highlight widening changes before rules.write.
    const chk = await deps.ask("rules.check", {}, page.line);
    if (!chk.ok) {
      setRulesVerdict(false, chk.error.code, chk.error.message ?? "");
      triggerShake(ed);
      return;
    }
    const widens = findWideningRuleChanges(page.rules, parsed);
    if (widens.length > 0 && pendingWideningText !== text) {
      pendingWideningText = text;
      pendingWideningLines = widens;
      setRulesVerdict(false, `放宽 ${widens.length} 项，请复核后再次保存`);
      renderRulesPanel();
      return;
    }

    const r = await deps.ask(
      "rules.write",
      { line: page.line, text, base_hash: rulesBaseHash },
      page.line,
    );
    if (!r.ok) {
      const msg =
        r.error.code === "file_changed"
          ? "文件已在外部修改（file_changed），请取消后重新进入编辑。"
          : (r.error.message ?? r.error.code);
      setRulesVerdict(false, r.error.code, msg);
      deps.showReceipt(msg, true);
      triggerShake(ed);
      return;
    }
    const res = /** @type {{ hash?: unknown }} */ (r.result);
    if (typeof res?.hash === "string") rulesBaseHash = res.hash;
    pendingWideningText = null;
    pendingWideningLines = [];
    page.rulesEditing = false;
    setRulesVerdict(true, "已写入");
    await loadRules();
  }

  async function loadRules() {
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
    page.rulesEditing = false;
    clearRulesVerdict();
    renderRulesPanel();
    deps.draw();
  }

  function renderAccountsRack() {
    const target = el("accounts");
    const list = page.rawAccountsList;
    page.localAccounts = list.map((a) => ({
      host: String(a.host ?? "claude-code"),
      ...(typeof a.config_dir === "string" ? { config_dir: a.config_dir } : {}),
      ...(typeof a.hook === "string" ? { hook: a.hook } : {}),
    }));

    /** @type {Map<string, typeof list>} */
    const byHost = new Map();
    for (const item of list) {
      const h = typeof item.host === "string" ? item.host : "other";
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
        row.title = `${host} · ${dir || "single"} · ${hookStr || "unknown"} · ${sessRaw || "none"}`;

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
          starTag.title = "默认账号";
          starTag.append(iconEl(document, "star-solid", { size: 9 }));
          right.append(starTag);
        }
        if (!hookOk) {
          const warnTag = document.createElement("span");
          warnTag.className = "acct-tag is-warn";
          warnTag.title = hookStr || "未安装 hook";
          warnTag.append(iconEl(document, "alert", { size: 9 }));
          right.append(warnTag);
        }
        right.append(t("span", sessRaw || "—", { className: "acct-tag" }));

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "ic-btn sm acct-rm-btn";
        rmBtn.title = `移除账号 (account.remove)`;
        rmBtn.setAttribute("aria-label", `移除 ${host} ${dir}`);
        rmBtn.append(iconEl(document, "trash", { size: 11 }));
        rmBtn.addEventListener("click", async () => {
          rmBtn.disabled = true;
          try {
            const payload = accountEnvPayload(host, dir, adapters);
            const res = await deps.ask("account.remove", payload);
            if (res.ok) {
              deps.showReceipt(`已移除账号 ${host}${dir ? ` (${dir})` : ""}`);
              await loadAccounts();
            } else {
              deps.showReceipt(
                `移除账号失败（${res.error.code}${res.error.message ? `：${res.error.message}` : ""}）`,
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
      ...(nodes.length > 0 ? nodes : [t("p", "无账号", { className: "hint" })]),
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
        `接管账号失败（${r.error.code}${r.error.message ? `：${r.error.message}` : ""}）`,
        true,
      );
      return false;
    }
    deps.showReceipt(`已添加账号 ${host}${dir ? ` (${dir})` : ""}`);
    await loadAccounts();
    return true;
  }

  async function loadDoctor() {
    const target = el("doctor");
    target.replaceChildren(t("p", "检查中…", { className: "hint" }));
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
    checkCurrentRules,
    saveEditedRules,
    loadAccounts,
    renderAccountsRack,
    addAccount,
    loadDoctor,
  };
}
