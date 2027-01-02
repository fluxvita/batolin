// Hub and cloud notices in batolin ui (spec §4.13 & §4.14, #1004):
//   - Driven by `notices: { waiting, rev }` from `board.follow` and `local.status` / `local.follow`.
//   - Fetches `notice.list` (`said: false` for waiting notices; `said: true` with `before` cursor
//     on demand for the last 90 days of history).
//   - Never auto-dismisses on show, reload, view switch, or close.
//   - Dismisses strictly one notice at a time via explicit click calling `notice.dismiss({ ids: [id] })`
//     (by `id`, never by `seq`), with no "Put all away" bulk action.
//   - Account-safety notices (`of_own_account`) stay collapsed until opened so the person reads the
//     full text alongside `not_you` advice before "Put away" becomes enabled.
//   - Pure DOM nodes only; 100% CSP safe.

import { getLanguage } from "./i18n.js";
import { iconEl } from "./icons.js";
import { textElement, visible } from "./text.js";
import { t as say } from "./words-ops.js";

const OWN_ACCOUNT_RE =
  /^(?:passkey\..+|device\.added|confirm_key\..+|user\.reset|hub\.(?:superseded|followed))$/;

/**
 * @typedef {{
 *   waiting: number,
 *   rev: number,
 * }} HubNoticesSummary
 */

/**
 * @typedef {{
 *   id: string,
 *   action: string,
 *   at: number | null,
 *   saidAt: number | null,
 *   putAwayAt: number | null,
 *   text: string,
 *   ofOwnAccount: boolean,
 *   notYou: string | null,
 * }} HubNoticeItem
 */

/**
 * Parses `notices: { waiting, rev }` from `board.follow` or `local.status` / `local.follow`.
 * Returns `null` when absent or malformed (older local process).
 * @param {unknown} raw
 * @returns {HubNoticesSummary | null}
 */
export function parseNoticesCount(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = /** @type {Record<string, unknown>} */ (raw);
  const waiting = rec["waiting"];
  const rev = rec["rev"];
  if (
    typeof waiting !== "number" ||
    !Number.isSafeInteger(waiting) ||
    waiting < 0 ||
    typeof rev !== "number" ||
    !Number.isSafeInteger(rev) ||
    rev < 0
  ) {
    return null;
  }
  return { waiting, rev };
}

/**
 * Validates and normalizes one entry returned by `notice.list`.
 * @param {unknown} raw
 * @returns {HubNoticeItem | null}
 */
export function normalizeHubNotice(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = /** @type {Record<string, unknown>} */ (raw);
  const id = rec["id"];
  if (typeof id !== "string" || id === "") return null;
  const action = typeof rec["action"] === "string" ? rec["action"] : "";
  const rawText = typeof rec["text"] === "string" && rec["text"] !== "" ? rec["text"] : action;
  const at = typeof rec["at"] === "number" && Number.isFinite(rec["at"]) ? rec["at"] : null;
  const saidAt =
    typeof rec["said_at"] === "number" && Number.isFinite(rec["said_at"]) ? rec["said_at"] : null;
  const putAwayAt =
    typeof rec["put_away_at"] === "number" && Number.isFinite(rec["put_away_at"])
      ? rec["put_away_at"]
      : null;
  const ofOwnAccount =
    typeof rec["of_own_account"] === "boolean"
      ? rec["of_own_account"]
      : OWN_ACCOUNT_RE.test(action);
  const notYou =
    typeof rec["not_you"] === "string" && rec["not_you"] !== "" ? rec["not_you"] : null;
  return {
    id,
    action,
    at,
    saidAt,
    putAwayAt,
    text: rawText,
    ofOwnAccount,
    notYou,
  };
}

/**
 * Formats a Unix-second notice timestamp as local `YYYY-MM-DD HH:MM`.
 * @param {number | null} unixSec
 * @returns {string}
 */
export function formatNoticeTime(unixSec) {
  if (unixSec === null || !Number.isFinite(unixSec)) return "";
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Formats a Unix-second notice timestamp as a compact human-friendly time (`12:36` today,
 * `MM-DD 12:36` same year, or `YYYY-MM-DD 12:36` older).
 * @param {number | null} unixSec
 * @returns {string}
 */
export function formatNoticeFriendlyTime(unixSec) {
  if (unixSec === null || !Number.isFinite(unixSec)) return "";
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const now = new Date();
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return hm;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${hm}`;
  }
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${hm}`;
}

/**
 * Chooses deployment-aware heading text from `local.status.cloud`.
 * @param {unknown} cloud
 * @returns {string}
 */
export function hubNoticesHeading(cloud) {
  const mode =
    cloud !== null && typeof cloud === "object"
      ? /** @type {Record<string, unknown>} */ (cloud)["mode"]
      : null;
  return mode === "lan" ? say("notices.fromHub") : say("notices.fromCloud");
}

/**
 * @param {string} tag
 * @param {unknown} text
 * @param {{ className?: string }} [o]
 */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * @param {{
 *   page: { localRawStatus?: Record<string, unknown> | null },
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<{ ok: boolean, result?: unknown, error?: { code?: string, message?: string } }>,
 *   topEl: () => HTMLElement | null,
 *   opsEl: () => HTMLElement | null,
 *   pillEl?: () => HTMLButtonElement | null,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 * }} deps
 */
export function createHubNoticesController(deps) {
  let supported = false;
  let waitingCount = 0;
  /** @type {number | null} */
  let lastRev = null;
  /** @type {HubNoticeItem[]} */
  let waitingItems = [];
  /** @type {string | null} */
  let waitingNext = null;
  let waitingLoading = false;
  let waitingInFlight = false;
  let waitingRefreshQueued = false;
  let waitingReqSeq = 0;

  /** Whether the top banner's waiting list is expanded (collapsed to a compact 1-row bar by default). */
  let listOpen = false;
  /** Whether the user explicitly closed the floating banner (reopenable via `#hub-notices-pill`). */
  let bannerHidden = false;
  /** Account-safety notice IDs currently opened for reading. @type {Set<string>} */
  const openedIds = new Set();
  /** Notice IDs currently being dismissed. @type {Set<string>} */
  const dismissingIds = new Set();

  let historyOpen = false;
  /** @type {HubNoticeItem[]} */
  let historyItems = [];
  /** @type {string | null} */
  let historyNext = null;
  let historyLoading = false;
  let historyReqSeq = 0;
  /** @type {string | null} */
  let historyError = null;
  let lastRenderSig = "";

  /** Only an unknown `notice.list` op means an older local process / server; never `not_allowed`. @param {string | undefined} code */
  function isListUnknownError(code) {
    return code === "not_listed" || code === "unknown_op";
  }

  function disableUnsupported() {
    supported = false;
    waitingCount = 0;
    lastRev = null;
    waitingItems = [];
    waitingNext = null;
    waitingLoading = false;
    listOpen = false;
    openedIds.clear();
    dismissingIds.clear();
    historyOpen = false;
    historyItems = [];
    historyNext = null;
    historyLoading = false;
    historyError = null;
    render();
  }

  /**
   * Parses `{ notices, next }` from `notice.list`.
   * @param {unknown} result
   * @returns {{ notices: HubNoticeItem[], next: string | null }}
   */
  function parseListResult(result) {
    if (result === null || result === undefined || typeof result !== "object") {
      return { notices: [], next: null };
    }
    const rec = /** @type {Record<string, unknown>} */ (result);
    const raw = Array.isArray(rec["notices"]) ? rec["notices"] : [];
    /** @type {HubNoticeItem[]} */
    const notices = [];
    const seen = new Set();
    for (const entry of raw) {
      const n = normalizeHubNotice(entry);
      if (n !== null && !seen.has(n.id)) {
        seen.add(n.id);
        notices.push(n);
      }
    }
    const next = typeof rec["next"] === "string" && rec["next"] !== "" ? rec["next"] : null;
    return { notices, next };
  }

  /**
   * Re-fetches waiting notices (`said: false`) with single-flight coalescing.
   */
  async function refreshWaiting() {
    if (!supported) return;
    if (waitingInFlight) {
      waitingRefreshQueued = true;
      return;
    }
    waitingInFlight = true;
    const reqSeq = ++waitingReqSeq;
    if (waitingItems.length === 0) {
      waitingLoading = true;
      render();
    }
    try {
      const r = await deps.ask("notice.list", { said: false, limit: 50 });
      if (reqSeq !== waitingReqSeq) return;
      if (!r.ok) {
        if (isListUnknownError(r.error?.code)) {
          disableUnsupported();
          return;
        }
        return;
      }
      const parsed = parseListResult(r.result);
      waitingItems = parsed.notices;
      waitingNext = parsed.next;
      if (waitingNext === null) {
        waitingCount = waitingItems.length;
      } else {
        waitingCount = Math.max(waitingCount, waitingItems.length);
      }
      const keep = new Set(waitingItems.map((n) => n.id));
      for (const id of [...openedIds]) {
        if (!keep.has(id)) openedIds.delete(id);
      }
      if (historyOpen) void loadHistory({ append: false });
    } finally {
      waitingInFlight = false;
      waitingLoading = false;
      render();
      if (waitingRefreshQueued && supported) {
        waitingRefreshQueued = false;
        void refreshWaiting();
      }
    }
  }

  async function loadMoreWaiting() {
    if (!supported || waitingNext === null || waitingInFlight) return;
    waitingInFlight = true;
    const cursor = waitingNext;
    const reqSeq = ++waitingReqSeq;
    render();
    try {
      const r = await deps.ask("notice.list", { said: false, limit: 50, before: cursor });
      if (reqSeq !== waitingReqSeq) return;
      if (!r.ok) {
        if (isListUnknownError(r.error?.code)) {
          disableUnsupported();
          return;
        }
        return;
      }
      const parsed = parseListResult(r.result);
      const seen = new Set(waitingItems.map((n) => n.id));
      for (const item of parsed.notices) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          waitingItems.push(item);
        }
      }
      waitingNext = parsed.next;
      if (waitingNext === null) waitingCount = waitingItems.length;
    } finally {
      waitingInFlight = false;
      render();
    }
  }

  /**
   * Loads past 90-day notices (`said: true`) on demand, supporting cursor pagination.
   * @param {{ append?: boolean }} [opts]
   */
  async function loadHistory(opts = {}) {
    if (!supported) return;
    const append = opts.append === true;
    const cursor = append ? historyNext : null;
    if (append && cursor === null) return;
    const reqSeq = ++historyReqSeq;
    historyLoading = true;
    historyError = null;
    render();
    try {
      const params =
        cursor !== null ? { said: true, limit: 50, before: cursor } : { said: true, limit: 50 };
      const r = await deps.ask("notice.list", params);
      if (reqSeq !== historyReqSeq) return;
      if (!r.ok) {
        if (isListUnknownError(r.error?.code)) {
          disableUnsupported();
          return;
        }
        historyError = visible(r.error?.message || r.error?.code || say("notices.errLoadPast"));
        return;
      }
      const parsed = parseListResult(r.result);
      const pastOnly = parsed.notices.filter((n) => n.saidAt !== null || n.putAwayAt !== null);
      if (append) {
        const seen = new Set(historyItems.map((n) => n.id));
        for (const item of pastOnly) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            historyItems.push(item);
          }
        }
      } else {
        historyItems = pastOnly;
      }
      historyNext = parsed.next;
    } finally {
      if (reqSeq === historyReqSeq) {
        historyLoading = false;
        render();
      }
    }
  }

  function toggleHistory() {
    if (!supported) return;
    historyOpen = !historyOpen;
    if (historyOpen) {
      void loadHistory({ append: false });
    } else {
      render();
    }
  }

  /**
   * Explicitly puts away one notice by `id`. Never called automatically.
   * Refuses unopened account-safety notices.
   * @param {HubNoticeItem} item
   */
  async function dismissNotice(item) {
    if (!supported) return;
    if (item.ofOwnAccount && !openedIds.has(item.id)) return;
    if (dismissingIds.has(item.id)) return;
    dismissingIds.add(item.id);
    render();
    try {
      const r = await deps.ask("notice.dismiss", { ids: [item.id] });
      if (!r.ok) {
        deps.showReceipt(
          say("notices.errPutAway", {
            reason: visible(r.error?.message || r.error?.code || say("notices.unknownError")),
          }),
          true,
        );
        return;
      }
      openedIds.delete(item.id);
      waitingItems = waitingItems.filter((n) => n.id !== item.id);
      waitingCount = Math.max(waitingItems.length, waitingCount - 1);
      if (waitingItems.length === 0 && waitingNext === null) waitingCount = 0;
      if (historyOpen) void loadHistory({ append: false });
    } finally {
      dismissingIds.delete(item.id);
      render();
    }
  }

  /** Resets the revision high-water mark when the live stream disconnects/reconnects. */
  function resetStream() {
    lastRev = null;
  }

  /**
   * Applies a `notices: { waiting, rev }` summary from `board.follow`.
   * Ignores late summaries with a smaller `rev` until `resetStream()` is called on reconnect, and
   * deduplicates identical `rev` values so duplicate pushes never spam `notice.list`.
   * @param {unknown} raw
   * @param {{ initial?: boolean, reset?: boolean }} [opts]
   */
  function applySummary(raw, opts = {}) {
    if (opts.reset === true) lastRev = null;
    const summary = parseNoticesCount(raw);
    if (summary === null) {
      if (opts.initial === true && !supported) {
        render();
      }
      return;
    }
    if (lastRev !== null && summary.rev < lastRev) {
      return;
    }
    supported = true;
    const revChanged = lastRev !== summary.rev;
    const prevWaiting = waitingCount;
    lastRev = summary.rev;
    waitingCount = summary.waiting;
    if (revChanged && summary.waiting > prevWaiting) {
      bannerHidden = false;
    }
    if (summary.waiting === 0) {
      waitingItems = [];
      waitingNext = null;
      listOpen = false;
      bannerHidden = false;
      openedIds.clear();
      if (revChanged && historyOpen) void loadHistory({ append: false });
      render();
      return;
    }
    if (revChanged || (waitingItems.length === 0 && !waitingInFlight)) {
      void refreshWaiting();
    } else {
      render();
    }
  }

  /** @param {HubNoticeItem} item */
  function buildWaitingRow(item) {
    const li = document.createElement("li");
    li.dataset["noticeId"] = item.id;
    li.dataset["ownAccount"] = item.ofOwnAccount ? "1" : "0";
    const isBusy = dismissingIds.has(item.id);
    const fullTimeStr = formatNoticeTime(item.at);
    const shortTimeStr = formatNoticeFriendlyTime(item.at);

    if (item.ofOwnAccount) {
      const expanded = openedIds.has(item.id);
      li.className = `hn-item is-account ${expanded ? "is-expanded" : "is-collapsed"}`;

      const head = document.createElement("div");
      head.className = "hn-item-head";
      const meta = document.createElement("div");
      meta.className = "hn-item-meta";
      meta.append(t("span", say("notices.accountSecurity"), { className: "hn-tag is-account" }));
      if (shortTimeStr !== "") {
        const tm = t("span", shortTimeStr, { className: "hn-time mono" });
        tm.title = fullTimeStr;
        meta.append(tm);
      }

      const acts = document.createElement("div");
      acts.className = "hn-item-acts";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "hn-action-pill hn-open-btn";
      openBtn.setAttribute("aria-expanded", String(expanded));
      openBtn.textContent = expanded ? say("notices.fold") : say("notices.read");
      openBtn.addEventListener("click", () => {
        if (openedIds.has(item.id)) openedIds.delete(item.id);
        else openedIds.add(item.id);
        render();
      });

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = `hn-action-pill hn-dismiss-btn${expanded ? " is-primary" : ""}`;
      dismissBtn.disabled = !expanded || isBusy;
      dismissBtn.hidden = !expanded;
      dismissBtn.title = expanded
        ? say("notices.acknowledgeDismiss")
        : say("notices.readFullFirst");
      dismissBtn.append(
        iconEl(document, "check", { size: 11 }),
        t("span", isBusy ? "…" : say("notices.gotIt")),
      );
      dismissBtn.addEventListener("click", (ev) => {
        ev?.stopPropagation?.();
        void dismissNotice(item);
      });

      acts.append(openBtn, dismissBtn);
      head.append(meta, acts);
      li.append(head);

      if (!expanded) {
        li.append(
          t("p", say("notices.clickToReview"), {
            className: "hn-preview",
          }),
        );
        li.addEventListener("click", (ev) => {
          const tgt = ev.target instanceof Element ? ev.target : null;
          if (tgt !== null && tgt.closest("button") !== null) return;
          openedIds.add(item.id);
          render();
        });
      } else {
        const body = document.createElement("div");
        body.className = "hn-detail-body";
        body.append(t("p", item.text, { className: "hn-text" }));
        if (item.notYou !== null) {
          const advice = document.createElement("aside");
          advice.className = "hn-not-you";
          advice.append(
            t("span", say("notices.ifNotYou"), { className: "hn-not-you-lbl" }),
            t("p", item.notYou, { className: "hn-not-you-text" }),
          );
          body.append(advice);
        }
        li.append(body);
      }
      return li;
    }

    li.className = "hn-item";
    const row = document.createElement("div");
    row.className = "hn-item-row";
    const copy = document.createElement("div");
    copy.className = "hn-item-copy";
    copy.append(t("p", item.text, { className: "hn-text" }));
    if (shortTimeStr !== "") {
      const tm = t("span", shortTimeStr, { className: "hn-time mono" });
      tm.title = fullTimeStr;
      copy.append(tm);
    }

    const acts = document.createElement("div");
    acts.className = "hn-item-acts";
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "hn-action-pill hn-dismiss-btn";
    dismissBtn.disabled = isBusy;
    dismissBtn.title = say("notices.dismissNotice");
    dismissBtn.setAttribute("aria-label", say("notices.dismissNotice"));
    dismissBtn.append(
      iconEl(document, "check", { size: 11 }),
      t("span", isBusy ? "…" : say("notices.gotIt")),
    );
    dismissBtn.addEventListener("click", () => {
      void dismissNotice(item);
    });
    acts.append(dismissBtn);

    row.append(copy, acts);
    li.append(row);
    return li;
  }

  /** @param {HubNoticeItem} item */
  function buildHistoryRow(item) {
    const li = document.createElement("li");
    li.className = `hn-hist-item${item.ofOwnAccount ? " is-account" : ""}`;
    li.dataset["noticeId"] = item.id;
    const meta = document.createElement("div");
    meta.className = "hn-hist-meta";
    const atStr = formatNoticeTime(item.at);
    if (atStr !== "") meta.append(t("span", atStr, { className: "hn-time mono" }));
    if (item.ofOwnAccount) {
      meta.append(t("span", say("notices.accountSecurity"), { className: "hn-tag is-account" }));
    }
    const statusText =
      item.putAwayAt !== null
        ? say("notices.putAwayAt", { time: formatNoticeTime(item.putAwayAt) })
        : item.saidAt !== null
          ? say("notices.shownAt", { time: formatNoticeTime(item.saidAt) })
          : say("notices.past");
    meta.append(t("span", statusText, { className: "hn-hist-state mono" }));
    li.append(meta);

    const body = document.createElement("div");
    body.className = "hn-detail-body";
    body.append(t("p", item.text, { className: "hn-text" }));
    if (item.ofOwnAccount && item.notYou !== null) {
      const advice = document.createElement("aside");
      advice.className = "hn-not-you";
      advice.append(
        t("span", say("notices.ifNotYou"), { className: "hn-not-you-lbl" }),
        t("p", item.notYou, { className: "hn-not-you-text" }),
      );
      body.append(advice);
    }
    li.append(body);
    return li;
  }

  function buildHistoryBlock() {
    const wrap = document.createElement("div");
    wrap.className = "hn-history";
    if (historyError !== null) {
      wrap.append(t("p", historyError, { className: "hn-empty is-err" }));
      return wrap;
    }
    if (historyLoading && historyItems.length === 0) {
      wrap.append(t("p", say("notices.loadingPast90d"), { className: "hn-empty" }));
      return wrap;
    }
    if (historyItems.length === 0) {
      wrap.append(t("p", say("notices.noPast90d"), { className: "hn-empty" }));
      return wrap;
    }
    const ul = document.createElement("ul");
    ul.className = "hn-hist-list";
    for (const item of historyItems) ul.append(buildHistoryRow(item));
    wrap.append(ul);
    if (historyNext !== null) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "btn-subtle sm hn-more-btn";
      moreBtn.disabled = historyLoading;
      moreBtn.textContent = historyLoading ? say("notices.loading") : say("notices.loadOlder");
      moreBtn.addEventListener("click", () => void loadHistory({ append: true }));
      wrap.append(moreBtn);
    }
    return wrap;
  }

  function collapseTopList() {
    if (!listOpen) return;
    listOpen = false;
    historyOpen = false;
    render();
  }

  function syncHeaderPill() {
    const pill = deps.pillEl?.() ?? null;
    if (pill === null) return;
    const showPill = supported && waitingCount > 0 && bannerHidden;
    pill.hidden = !showPill;
    pill.setAttribute("aria-expanded", String(!bannerHidden && listOpen));
    if (!showPill) return;
    const hasAccountSafety = waitingItems.some((n) => n.ofOwnAccount);
    const heading = hubNoticesHeading(deps.page.localRawStatus?.["cloud"]);
    pill.classList.toggle("is-warn", hasAccountSafety);
    pill.dataset["accountSafety"] = hasAccountSafety ? "1" : "0";
    pill.dataset["waitingCount"] = String(waitingCount);
    const pillSummary = hasAccountSafety
      ? say("notices.pillWithSecurity", { heading, count: waitingCount })
      : say("notices.pillNormal", { heading, count: waitingCount });
    pill.title = say("notices.pillClickOpen", { summary: pillSummary });
    pill.setAttribute("aria-label", pillSummary);
    pill.replaceChildren(
      iconEl(document, hasAccountSafety ? "shield" : "bell", { size: 12 }),
      t("span", String(waitingCount), { className: "hn-pill-cnt mono" }),
    );
    if (pill.dataset["hnBound"] !== "1") {
      pill.dataset["hnBound"] = "1";
      pill.addEventListener("click", (ev) => {
        ev?.stopPropagation?.();
        bannerHidden = false;
        listOpen = true;
        render();
      });
    }
  }

  function renderTopBanner() {
    syncHeaderPill();
    const box = deps.topEl();
    if (box === null) return;
    if (!supported || (waitingItems.length === 0 && waitingCount === 0) || bannerHidden) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    box.hidden = false;
    const hasAccountSafety = waitingItems.some((n) => n.ofOwnAccount);
    const heading = hubNoticesHeading(deps.page.localRawStatus?.["cloud"]);
    const firstItem = waitingItems[0] ?? null;
    const singleNormal =
      waitingCount === 1 &&
      waitingItems.length === 1 &&
      firstItem !== null &&
      !firstItem.ofOwnAccount;

    const card = document.createElement("div");
    card.className = `hn-toast${listOpen ? " is-open" : " is-pill"}${hasAccountSafety ? " is-warn" : ""}`;

    const orb = document.createElement("span");
    orb.className = `hn-orb${hasAccountSafety ? " is-warn" : ""}`;
    orb.append(
      iconEl(document, hasAccountSafety ? "shield" : "bell", { size: 13, className: "hn-ic" }),
    );

    if (!listOpen) {
      // Compact floating Dynamic-Island / macOS toast pill
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "hn-pill-main hn-list-toggle";
      trigger.setAttribute("aria-expanded", "false");
      trigger.title = heading;

      const labelText = hasAccountSafety
        ? waitingCount > 1
          ? say("notices.toastSecurityAndMore", { count: waitingCount - 1 })
          : say("notices.toastSecuritySingle")
        : firstItem !== null
          ? firstItem.text
          : heading;

      trigger.append(orb, t("span", labelText, { className: "hn-pill-text" }));
      if (waitingCount > 1) {
        trigger.append(t("span", String(waitingCount), { className: "hn-count mono" }));
      } else if (firstItem !== null && !hasAccountSafety) {
        const tm = formatNoticeFriendlyTime(firstItem.at);
        if (tm !== "") trigger.append(t("span", tm, { className: "hn-pill-time mono" }));
      }
      trigger.append(iconEl(document, "chevron-down", { size: 12, className: "hn-chev" }));
      trigger.addEventListener("click", () => {
        listOpen = true;
        render();
      });
      card.append(trigger);

      if (singleNormal && firstItem !== null) {
        const isBusy = dismissingIds.has(firstItem.id);
        const quickDismiss = document.createElement("button");
        quickDismiss.type = "button";
        quickDismiss.className = "hn-pill-check";
        quickDismiss.disabled = isBusy;
        quickDismiss.title = say("notices.dismissNotice");
        quickDismiss.setAttribute("aria-label", say("notices.dismissNotice"));
        quickDismiss.append(iconEl(document, "check", { size: 12 }));
        quickDismiss.addEventListener("click", (ev) => {
          ev?.stopPropagation?.();
          void dismissNotice(firstItem);
        });
        card.append(quickDismiss);
      }

      const hideBtn = document.createElement("button");
      hideBtn.type = "button";
      hideBtn.className = "hn-pill-close";
      hideBtn.title = say("notices.closeBannerTitle");
      hideBtn.setAttribute("aria-label", say("notices.closeBannerAria"));
      hideBtn.append(iconEl(document, "close", { size: 11 }));
      hideBtn.addEventListener("click", (ev) => {
        ev?.stopPropagation?.();
        bannerHidden = true;
        listOpen = false;
        historyOpen = false;
        render();
      });
      card.append(hideBtn);

      box.replaceChildren(card);
      return;
    }

    // Expanded sleek floating macOS notification popover card (zero nested boxes)
    const head = document.createElement("div");
    head.className = "hn-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "hn-title-wrap";
    titleWrap.append(orb, t("strong", heading, { className: "hn-title" }));
    if (waitingCount > 1) {
      titleWrap.append(t("span", String(waitingCount), { className: "hn-count mono" }));
    }

    const headActs = document.createElement("div");
    headActs.className = "hn-head-acts";
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "hn-collapse-btn hn-list-toggle";
    toggleBtn.setAttribute("aria-expanded", "true");
    toggleBtn.setAttribute("aria-label", say("notices.closeNoticesAria"));
    toggleBtn.title = say("notices.closeReopenTitle");
    toggleBtn.append(iconEl(document, "close", { size: 13 }));
    toggleBtn.addEventListener("click", () => {
      bannerHidden = true;
      listOpen = false;
      historyOpen = false;
      render();
    });
    headActs.append(toggleBtn);
    head.append(titleWrap, headActs);
    card.append(head);

    if (waitingLoading && waitingItems.length === 0) {
      card.append(t("p", say("notices.loadingNotices"), { className: "hn-empty" }));
    } else if (waitingItems.length > 0) {
      const ul = document.createElement("ul");
      ul.className = "hn-list";
      for (const item of waitingItems) ul.append(buildWaitingRow(item));
      card.append(ul);
      if (waitingNext !== null) {
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "hn-action-pill hn-more-btn";
        moreBtn.disabled = waitingInFlight;
        moreBtn.textContent = waitingInFlight ? say("notices.loading") : say("notices.loadMore");
        moreBtn.addEventListener("click", () => void loadMoreWaiting());
        card.append(moreBtn);
      }
    }
    if (historyOpen) {
      card.append(buildHistoryBlock());
    }
    box.replaceChildren(card);
  }

  function renderOpsPanel() {
    const panel = deps.opsEl();
    if (panel === null) return;
    if (!supported) {
      panel.hidden = true;
      panel.replaceChildren();
      return;
    }
    panel.hidden = false;
    const head = document.createElement("div");
    head.className = "card-head";
    const left = document.createElement("div");
    left.className = "hn-ops-head-left";
    left.append(
      t("h3", hubNoticesHeading(deps.page.localRawStatus?.["cloud"])),
      t("span", say("notices.waitingCount", { count: waitingCount }), {
        className: "hn-count mono",
      }),
    );
    const histBtn = document.createElement("button");
    histBtn.type = "button";
    histBtn.className = "btn-subtle sm hn-hist-toggle";
    histBtn.setAttribute("aria-expanded", String(historyOpen));
    histBtn.textContent = historyOpen ? say("notices.hidePast90d") : say("notices.past90d");
    histBtn.addEventListener("click", toggleHistory);
    head.append(left, histBtn);

    /** @type {Node[]} */
    const children = [head];
    if (waitingCount > 0) {
      children.push(
        t("p", say("notices.opsWaitingNote", { count: waitingCount }), {
          className: "hn-ops-note",
        }),
      );
    } else if (!historyOpen) {
      children.push(
        t("p", say("notices.opsNoWaiting"), {
          className: "hn-empty",
        }),
      );
    }
    if (historyOpen) children.push(buildHistoryBlock());
    panel.replaceChildren(...children);
  }

  function render() {
    const sig = JSON.stringify({
      lang: getLanguage(),
      supported,
      heading: hubNoticesHeading(deps.page.localRawStatus?.["cloud"]),
      waitingCount,
      waitingLoading,
      waitingNext,
      waitingItems,
      listOpen,
      bannerHidden,
      opened: [...openedIds].sort(),
      dismissing: [...dismissingIds].sort(),
      historyOpen,
      historyLoading,
      historyError,
      historyNext,
      historyItems,
    });
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;
    renderTopBanner();
    renderOpsPanel();
  }

  return {
    applySummary,
    resetStream,
    refreshWaiting,
    toggleHistory,
    loadHistory,
    collapseTopList,
    isTopListOpen: () => listOpen,
    render,
    isSupported: () => supported,
    waitingCount: () => waitingCount,
  };
}
