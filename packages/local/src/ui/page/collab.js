// batolin ui's second page "消息线程" (decision 0034):
//
// - Honest 4-state thread list (`等你 / 活跃 / 静默 / 已结束`) with 24h quiet threads auto-folded
//   into a collapsible "较早静默" group and done threads in a collapsible "已结束" group.
// - Explicit cross-device visibility coverage banner when remote devices exist.
// - Pure causal timeline (`reply_to` messages + `refs` spawn cards), typed envelope `kind` chips
//   (ignored on external/system origins), delivery stage badges, and inline hard-blocker gates.
// - Pure causal relation map (parent / children via `refs` ONLY — zero fake shared-seat arrows;
//   concurrent shared seats shown strictly as honest metadata badges).
// - Keyed DOM updates via `dom.js` to preserve scroll/focus/disclosures.

import { createCritterPeekSvg, getSeatAvatar } from "./avatars.js";
import {
  canShowSeatConversation,
  describeReplyBlocked,
  formatRejectedReason,
  getTurnEndedForSeat,
  hasArrivedReplyToMessage,
  isDroppedByPersonRecord,
  rememberSeatDeviceName,
  TURN_ENDED_NO_ANSWER_MESSAGE,
} from "./capabilities.js";
import { keyedList } from "./dom.js";
import {
  normalizeAlsoTo,
  normalizePartsCount,
  renderMessageExtras,
  summarizeMessageContent,
} from "./drawer-compose.js";
import {
  clip,
  formatSeatAddressFirst,
  formatSeatHeading,
  hostCapabilities,
  isSeat,
  seatDisplayInfo,
  seatQuestion,
  stateClass,
  topology,
} from "./graph.js";
import { iconEl } from "./icons.js";
import { quoted, renderPlainText, textElement, visible } from "./text.js";
import {
  agoText,
  clock,
  descendants,
  deviceCoverage,
  effectiveKind,
  filterThreads,
  formatAlsoToNote,
  isStaleQuiet,
  KIND_TEXT,
  recipient,
  relations,
  STATUS_TEXT,
  seatActivity,
  seatAttentionKey,
  senderName,
  threadAlsoTo,
  threadOrder,
  threadPrimarySeat,
} from "./threads.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {unknown} text
 * @param {{ multiline?: boolean, className?: string }} [o]
 * @returns {HTMLElementTagNameMap[K]}
 */
const t = (tag, text, o) =>
  /** @type {HTMLElementTagNameMap[K]} */ (textElement(document, tag, text, o));

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @returns {HTMLElementTagNameMap[K]}
 */
function h(tag, className) {
  const e = document.createElement(tag);
  if (className !== undefined) e.className = className;
  return e;
}

/** @param {string} tag @param {Record<string, string | number>} [attrs] @param {unknown} [text] */
function s(tag, attrs = {}, text) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = visible(text);
  return n;
}

/** Delivery stage labels from local run log records. */
const DELIVERY_TEXT = {
  accepted: "accepted",
  queued: "queued",
  hold: "hold",
  handed: "handed",
  confirmed: "confirmed",
  unconfirmed: "unconfirmed",
  expired: "expired",
  failed: "failed",
};

/**
 * @typedef {import("./threads.js").Thread} Thread
 * @typedef {import("./threads.js").Envelope} Envelope
 * @typedef {{
 *   threads: Map<string, Thread>,
 *   line?: string | null,
 *   states: Map<string, Record<string, unknown>>,
 *   adapters?: readonly unknown[],
 *   deliveries: Map<string, string>,
 *   rules: Record<string, unknown> | null,
 *   localDevice: string,
 *   me: string,
 *   selected: string | null,
 *   now: number,
 *   onEnterSeat?: (seat: string, btn: HTMLButtonElement) => void,
 *   searchQuery?: string,
 *   statusFilter?: "all" | "needs_you" | "active" | "done",
 *   archivedAlerts?: Set<string>,
 *   rejectedMessages?: Map<string, { reason: string, type: string, seat: string | null }>,
 *   turnEndedMessages?: ReadonlyMap<string, ReadonlyMap<string, import("./capabilities.js").TurnEndedLogRecord>>,
 *   allMessages?: ReadonlyMap<string, Envelope>,
 *   knownDeviceNames?: Map<string, string>,
 *   onSelect: (id: string | null) => void,
 *   onClear: (seat: string) => void,
 *   onToggleClose: (id: string) => void,
 *   onFocusReply: (seat: string) => void,
 *   onOpenTranscript?: (seat: string) => void,
 *   onCopy?: (text: string, btn?: HTMLButtonElement | null) => void,
 *   onChooseOption?: (seat: string, o: Record<string, unknown>, opt: import("./graph.js").DecisionOption, btn?: HTMLButtonElement | null) => void,
 *   onOpenDecision?: (seat: string, o: Record<string, unknown>) => void,
 *   onCustomizeAvatar?: (seat: string, triggerEl: Element) => void,
 * }} View
 */

/** Human-readable seat display label (always keeps `@seat` beside any seat title per 0057). @param {View} v @param {string} name */
function seatLabel(v, name) {
  if (name === v.me || name === "You" || name === "batolin") return name;
  const o = v.states.get(name);
  if (o === undefined) return name;
  return formatSeatHeading(o, name, v.localDevice);
}

/**
 * A member's avatar: GrokBot-style peeking flat shape critter for AI seats, tinted porcelain
 * monogram for people, sources, and system notices.
 * @param {string} name
 * @param {string} kind
 * @param {string} [label]
 * @param {{
 *   line?: string | null,
 *   state?: string,
 *   isHub?: boolean,
 *   size?: number,
 *   onCustomize?: (seat: string, triggerEl: Element) => void,
 * }} [opts]
 */
export function avatar(name, kind, label, opts) {
  const shown = label && label !== "" ? label : name;
  const isAiSeat = kind !== "person" && kind !== "source" && kind !== "system";
  if (isAiSeat) {
    const cfg = getSeatAvatar(name, {
      line: opts?.line ?? null,
      title: label ?? null,
      isHub: opts?.isHub === true,
    });
    const interactive = opts?.onCustomize !== undefined;
    const a = h("span", `av av-critter av-${kind}${interactive ? " is-interactive" : ""}`);
    a.append(
      createCritterPeekSvg(document, cfg, { size: opts?.size ?? 26, state: opts?.state ?? "idle" }),
    );
    a.title = visible(
      label && label !== name
        ? `${label} (@${name})${interactive ? " · click to customize" : ""}`
        : `${name}${interactive ? " · click to customize" : ""}`,
    );
    if (interactive) {
      a.addEventListener("click", (ev) => {
        ev.stopPropagation();
        opts.onCustomize?.(name, a);
      });
    }
    return a;
  }
  const a = h("span", `av av-${kind}`);
  a.textContent = visible(
    shown
      .replace(/^[^A-Za-z0-9\u4e00-\u9fff]+/, "")
      .slice(0, 1)
      .toUpperCase() || "?",
  );
  a.title = visible(label && label !== name ? `${label} (@${name})` : name);
  return a;
}

/** Helper building seat avatar options from a collab View. @param {View} v @param {string} name @param {number} [size] @param {boolean} [allowEdit] */
function seatAvOpts(v, name, size = 26, allowEdit = true) {
  const o = v.states.get(name);
  return {
    line: v.line ?? null,
    state: o !== undefined ? stateClass(o["state"]) : "idle",
    isHub: name === hubOf(v),
    size,
    ...(allowEdit && v.onCustomizeAvatar !== undefined ? { onCustomize: v.onCustomizeAvatar } : {}),
  };
}

/** The kind of avatar for a name. @param {View} v @param {string} name */
export function kindOf(v, name) {
  if (name === v.me) return "person";
  const o = v.states.get(name);
  if (o === undefined) return name === "batolin" ? "system" : "person";
  if (!isSeat(o)) return "source";
  const host = String(o["host"] ?? "");
  if (host === "claude-code") return "claude";
  if (host === "antigravity") return "agy";
  if (host === "codex") return "codex";
  if (host === "dsh") return "dsh";
  return "seat";
}

function hubOf(/** @type {View} */ v) {
  const star = /** @type {{ hub?: unknown } | undefined} */ (v.rules?.["star"]);
  return typeof star?.hub === "string" ? star.hub : null;
}

/** @param {string} status */
function chip(status) {
  return t("span", STATUS_TEXT[/** @type {keyof typeof STATUS_TEXT} */ (status)] ?? status, {
    className: `chip st-${status}`,
  });
}

// --- Thread list (honest 4 states + 24h quiet fold + coverage banner) --------------------------

/**
 * @param {HTMLElement} target
 * @param {HTMLElement} coverageBanner
 * @param {View} v
 */
export function renderTasks(target, coverageBanner, v) {
  const cov = deviceCoverage(v.states.values(), v.localDevice);
  coverageBanner.hidden = !cov.partial;
  if (cov.partial) {
    coverageBanner.textContent = visible(
      `${cov.visibleDevices}/${cov.totalDevices} devices visible (local relay only)`,
    );
  }

  const all = [...v.threads.values()];
  const allRoots = all
    .filter((x) => x.parent === null || !v.threads.has(x.parent))
    .sort(threadOrder);

  if (allRoots.length === 0) {
    target.replaceChildren(t("li", "No threads yet.", { className: "empty" }));
    return;
  }

  const query = (v.searchQuery ?? "").trim();
  const stFilter = v.statusFilter ?? "all";
  const filtering = query !== "" || stFilter !== "all";
  const roots = filtering ? filterThreads(allRoots, query, stFilter, v.threads) : allRoots;

  if (roots.length === 0) {
    target.replaceChildren(
      t("li", query !== "" ? `No threads matching "${query}".` : "No threads in this filter.", {
        className: "empty",
      }),
    );
    return;
  }

  /** @type {{ key: string, kind: "root" | "group", thread?: Thread, label?: string, items?: Thread[] }[]} */
  let entries;
  if (filtering) {
    entries = roots.map((r) => ({ key: `t:${r.id}`, kind: "root", thread: r }));
  } else {
    const activeRoots = roots.filter((r) => r.status !== "done" && !isStaleQuiet(r, v.now));
    const staleQuiet = roots.filter((r) => isStaleQuiet(r, v.now));
    const doneRoots = roots.filter((r) => r.status === "done");
    entries = activeRoots.map((r) => ({ key: `t:${r.id}`, kind: "root", thread: r }));
    if (staleQuiet.length > 0) {
      entries.push({
        key: "group:stale",
        kind: "group",
        label: `Older quiet (${staleQuiet.length})`,
        items: staleQuiet,
      });
    }
    if (doneRoots.length > 0) {
      entries.push({
        key: "group:done",
        kind: "group",
        label: `Done (${doneRoots.length})`,
        items: doneRoots,
      });
    }
  }

  keyedList(
    target,
    entries,
    (e) => e.key,
    (e) => {
      if (e.kind === "group") {
        const li = h("li", "task-group");
        const det = h("details", "fold");
        const sum = h("summary", "fold-sum");
        const ul = h("ul", "tasks fold-list");
        det.append(sum, ul);
        li.append(det);
        return li;
      }
      return h("li", "task-item");
    },
    (node, e) => {
      if (e.kind === "group") {
        const sum = /** @type {HTMLElement} */ (node.querySelector(".fold-sum"));
        const ul = /** @type {HTMLElement} */ (node.querySelector(".fold-list"));
        sum.textContent = visible(e.label ?? "");
        renderThreadSubtreeList(ul, e.items ?? [], 0, v);
        return;
      }
      if (e.thread !== undefined) fillThreadListItem(node, e.thread, 0, v);
    },
  );
}

/**
 * @param {Element} ul
 * @param {Thread[]} list
 * @param {number} depth
 * @param {View} v
 */
function renderThreadSubtreeList(ul, list, depth, v) {
  keyedList(
    ul,
    list,
    (x) => x.id,
    () => h("li", "task-item"),
    (node, x) => fillThreadListItem(node, x, depth, v),
  );
}

/**
 * @param {Element} li
 * @param {Thread} x
 * @param {number} depth
 * @param {View} v
 */
function fillThreadListItem(li, x, depth, v) {
  let b = /** @type {HTMLButtonElement | null} */ (li.querySelector(":scope > button.task"));
  if (b === null) {
    b = /** @type {HTMLButtonElement} */ (h("button", "task"));
    b.type = "button";
    const top = h("span", "task-top");
    top.append(h("span", "task-title"));
    const meta = h("span", "task-meta");
    const alsoSpan = h("span", "task-also");
    alsoSpan.hidden = true;
    meta.append(h("span", "task-chip"), h("span", "faces"), alsoSpan, h("time", "task-time"));
    b.append(top, meta);
    li.prepend(b);
  }
  b.className = `task${x.id === v.selected ? " selected" : ""}${depth > 0 ? " child" : ""}`;
  b.onclick = () => v.onSelect(x.id);
  const titleEl = /** @type {HTMLElement} */ (b.querySelector(".task-title"));
  const chipWrap = /** @type {HTMLElement} */ (b.querySelector(".task-chip"));
  const faces = /** @type {HTMLElement} */ (b.querySelector(".faces"));
  const alsoEl = /** @type {HTMLElement | null} */ (b.querySelector(".task-also"));
  const timeEl = /** @type {HTMLElement} */ (b.querySelector(".task-time"));
  titleEl.textContent = visible(x.title);
  chipWrap.replaceChildren(chip(x.status));
  faces.replaceChildren(
    ...x.participants
      .slice(0, 4)
      .map((p) => avatar(p, kindOf(v, p), seatLabel(v, p), seatAvOpts(v, p, 19, false))),
  );
  if (alsoEl !== null) {
    const alsoNote = formatAlsoToNote(threadAlsoTo(x));
    if (alsoNote !== null) {
      const targetSeat = threadPrimarySeat(x);
      const shortText = targetSeat !== null ? `@${targetSeat} · ${alsoNote.short}` : alsoNote.short;
      const fullText = targetSeat !== null ? `@${targetSeat} · ${alsoNote.full}` : alsoNote.full;
      alsoEl.hidden = false;
      alsoEl.textContent = visible(shortText);
      alsoEl.title = visible(fullText);
      alsoEl.setAttribute("data-also-to", alsoNote.seats.join(","));
    } else {
      alsoEl.hidden = true;
      alsoEl.textContent = "";
      alsoEl.removeAttribute("title");
      alsoEl.removeAttribute("data-also-to");
    }
  }
  timeEl.textContent = visible(clock(x.updated));

  const kids = x.children
    .map((c) => v.threads.get(c))
    .filter((c) => c !== undefined)
    .sort((a, b2) => {
      const ta = String(a.messages[0]?.ts ?? "");
      const tb = String(b2.messages[0]?.ts ?? "");
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
  let sub = /** @type {HTMLElement | null} */ (li.querySelector(":scope > ul.subtasks"));
  if (kids.length > 0) {
    if (sub === null) {
      sub = h("ul", "subtasks");
      li.append(sub);
    }
    renderThreadSubtreeList(sub, kids, depth + 1, v);
  } else if (sub !== null) {
    sub.remove();
  }
}

// --- Hard-state member roster (NO guessed currentWork!) ----------------------------------------

/** @param {HTMLElement} target @param {View} v */
export function renderRoster(target, v) {
  const topo = topology(v.states.values(), v.rules, v.localDevice);
  const nodes = [];
  /** @param {Record<string, unknown>} o @param {boolean} hub */
  const member = (o, hub) => {
    const name = String(o["seat"]);
    const info = seatDisplayInfo(o, name, v.localDevice);
    const addrFirst = formatSeatAddressFirst(o, name, v.localDevice);
    const avatarSeed = info.title ?? info.sessionName ?? name;
    const st = stateClass(o["state"]);
    const b = h("button", `member st-${st}${hub ? " hub" : ""}`);
    b.type = "button";
    const act = seatActivity(o);
    const what =
      o["state"] === "blocked"
        ? String(o["waiting_for"] ?? "Needs your input")
        : act !== null
          ? act
          : stateWord(o);
    const text = h("span", "member-text");
    const primaryLine =
      info.kind === "title" && info.title !== null ? `@${name} ${quoted(info.title)}` : `@${name}`;
    const sub =
      info.kind === "session" && info.sessionName !== null
        ? `session ${quoted(clip(info.sessionName, 14))} · ${clip(what, 18)}`
        : clip(what, 32);
    text.append(t("b", primaryLine), t("small", sub));
    b.append(
      avatar(name, kindOf(v, name), avatarSeed, seatAvOpts(v, name, 26, true)),
      text,
      h("i", "presence"),
    );
    if (hub) b.append(t("span", "Hub", { className: "tag" }));
    const rb = describeReplyBlocked(o["reply_blocked"]);
    if (rb !== null) {
      const rbTag = t("span", rb.badge, { className: "tag is-warn" });
      rbTag.title = rb.fullText;
      b.append(rbTag);
    }
    // Jump to latest open thread involving this seat, or focus composer to message this seat directly!
    const latest = [...v.threads.values()]
      .filter(
        (th) =>
          th.status !== "done" && (th.assignees.includes(name) || th.participants.includes(name)),
      )
      .sort((a, b2) => (b2.updated < a.updated ? -1 : b2.updated > a.updated ? 1 : 0))[0];
    const aboutTail = info.about ? ` — ${clip(info.about, 80)}` : "";
    b.title = visible(
      latest !== undefined
        ? `Open latest thread for ${addrFirst}${aboutTail}`
        : `Send to ${addrFirst}${aboutTail}`,
    );
    b.addEventListener("click", () => {
      if (latest !== undefined) v.onSelect(latest.id);
      v.onFocusReply(name);
    });
    return b;
  };
  if (topo.hub?.obj) nodes.push(member(topo.hub.obj, true));
  for (const p of topo.people) {
    const group = h("div", "group");
    if (topo.team) group.append(t("p", p.user ?? "", { className: "group-person" }));
    for (const d of p.devices) {
      const dev = h("div", "device");
      dev.append(t("p", `${d.name}${d.local ? " · local" : ""}`, { className: "group-device" }));
      for (const o of d.seats) dev.append(member(o, false));
      if (d.seats.length > 0) group.append(dev);
    }
    nodes.push(group);
  }
  for (const src of topo.sources) {
    const row = h("div", "member source");
    const text = h("span", "member-text");
    text.append(t("b", String(src["seat"])), t("small", `source · ${String(src["state"])}`));
    row.append(avatar(String(src["seat"]), "source"), text);
    nodes.push(row);
  }
  target.replaceChildren(
    ...(nodes.length > 0 ? nodes : [t("p", "No live seats yet.", { className: "empty" })]),
  );
}

/** @param {Record<string, unknown>} o */
function stateWord(o) {
  switch (o["state"]) {
    case "idle":
      return "idle";
    case "working":
    case "running":
      return "working";
    case "starting":
      return "starting";
    case "stopped":
      return "stopped";
    case "failed":
      return "failed";
    case "start_failed":
      return "start failed";
    case "unknown":
      return String(o["remote_reason"] ?? "unknown");
    default:
      return String(o["state"] ?? "");
  }
}

// --- Thread conversation + pure causal split tree ----------------------------------------------

/**
 * @typedef {{
 *   key?: string,
 *   el: HTMLElement,
 *   time: string,
 *   preview: string,
 *   isAsk?: boolean,
 * }} MessageRailAnchor
 */

const RAIL_MAX_DOTS = 40;

/** @type {WeakMap<HTMLElement, () => void>} */
const railCleanupByScroll = new WeakMap();
/** @type {WeakMap<Element, { scrollEl: HTMLElement, el: HTMLElement, key: string }>} */
const railBtnTarget = new WeakMap();
/** @type {WeakMap<HTMLElement, string>} */
const focusedKeyByRail = new WeakMap();
/** @type {WeakSet<HTMLElement>} */
const wiredKeydownRails = new WeakSet();

/**
 * Downsamples long message lists (`> 40`) while keeping every message that asks for an answer,
 * the first and last messages, and one in every `step` of the remaining messages.
 * @param {readonly MessageRailAnchor[]} anchors
 * @param {number} [maxDots]
 */
export function sampleRailAnchors(anchors, maxDots = RAIL_MAX_DOTS) {
  const entries = anchors.map((anc, origIdx) => ({
    ...anc,
    origIdx,
    key: typeof anc.key === "string" && anc.key !== "" ? anc.key : `idx:${origIdx}`,
  }));
  if (entries.length <= maxDots) return entries;
  const askCount = entries.filter((a) => a.isAsk === true).length;
  const budget = Math.max(8, maxDots - askCount);
  const step = Math.max(2, Math.ceil(entries.length / budget));
  return entries.filter(
    (a, i) => i === 0 || i === entries.length - 1 || a.isAsk === true || i % step === 0,
  );
}

/**
 * Scrolls `scrollEl` smoothly to `targetEl` and flashes the message row briefly.
 * @param {HTMLElement} scrollEl
 * @param {HTMLElement} targetEl
 */
function jumpToRailAnchor(scrollEl, targetEl) {
  const topTarget = Math.max(0, (targetEl.offsetTop ?? 0) - 10);
  if (typeof scrollEl.scrollTo === "function") {
    scrollEl.scrollTo({ top: topTarget, behavior: "smooth" });
  } else {
    scrollEl.scrollTop = topTarget;
  }
  targetEl.classList?.remove("is-rail-flash");
  void targetEl.offsetWidth;
  targetEl.classList?.add("is-rail-flash");
  setTimeout(() => targetEl.classList?.remove("is-rail-flash"), 1050);
}

/**
 * Mounts and live-syncs the right-edge dotted drafting jump rail (`.tx-jump-rail`) alongside a
 * message scroll container (`#thread-body`).
 *
 * - Hides automatically when fewer than 2 message anchors exist OR when the container needs no
 *   vertical scrolling (`scrollHeight <= clientHeight + 4`).
 * - Preserves `.tx-rail-dot` button DOM instances across live redraws via `keyedList` so hover
 *   previews never flicker and keyboard focus is never dropped.
 * - Samples lists above 40 messages (keeping every question/ask message + spaced checkpoints) and
 *   exposes the rail as a single `Tab` stop (`roving tabindex`) navigable with arrow/Home/End keys.
 * - Uses plain-text `visible()` escaping for all hover tooltips and `aria-label` attributes.
 *
 * @param {Document} doc
 * @param {HTMLElement} scrollEl
 * @param {HTMLElement | null | undefined} railEl
 * @param {MessageRailAnchor[]} anchors
 */
export function syncMessageJumpRail(doc, scrollEl, railEl, anchors) {
  const prevCleanup = railCleanupByScroll.get(scrollEl);
  if (prevCleanup !== undefined) {
    prevCleanup();
    railCleanupByScroll.delete(scrollEl);
  }
  if (railEl === null || railEl === undefined) return;

  let dotsHost =
    /** @type {HTMLElement | undefined} */ (
      [...railEl.children].find(
        (ch) => ch.className === "tx-rail-dots" || ch.classList?.contains("tx-rail-dots"),
      )
    ) ?? null;
  if (anchors.length < 2) {
    railEl.hidden = true;
    dotsHost?.replaceChildren();
    return;
  }

  if (dotsHost === null) {
    railEl.replaceChildren();
    const axis = doc.createElement("span");
    axis.className = "tx-rail-axis";
    axis.setAttribute("aria-hidden", "true");
    dotsHost = doc.createElement("div");
    dotsHost.className = "tx-rail-dots";
    railEl.append(axis, dotsHost);
  }

  if (!wiredKeydownRails.has(railEl)) {
    wiredKeydownRails.add(railEl);
    railEl.addEventListener("keydown", (ev) => {
      if (
        ev.key !== "ArrowDown" &&
        ev.key !== "ArrowRight" &&
        ev.key !== "ArrowUp" &&
        ev.key !== "ArrowLeft" &&
        ev.key !== "Home" &&
        ev.key !== "End"
      ) {
        return;
      }
      const host = [...railEl.children].find(
        (c) => c.className === "tx-rail-dots" || c.classList?.contains("tx-rail-dots"),
      );
      const btns = /** @type {HTMLButtonElement[]} */ (
        host
          ? [...host.children].filter(
              (c) =>
                String(c.className ?? "").includes("tx-rail-dot") ||
                c.classList?.contains("tx-rail-dot"),
            )
          : []
      );
      if (btns.length === 0) return;
      ev.preventDefault();
      let curIdx = btns.indexOf(/** @type {HTMLButtonElement} */ (doc.activeElement));
      if (curIdx < 0) curIdx = btns.findIndex((b) => b.tabIndex === 0);
      if (curIdx < 0) curIdx = 0;
      const nextIdx =
        ev.key === "Home"
          ? 0
          : ev.key === "End"
            ? btns.length - 1
            : ev.key === "ArrowDown" || ev.key === "ArrowRight"
              ? Math.min(btns.length - 1, curIdx + 1)
              : Math.max(0, curIdx - 1);
      for (let j = 0; j < btns.length; j++) {
        const b = btns[j];
        if (b !== undefined) b.tabIndex = j === nextIdx ? 0 : -1;
      }
      const nextBtn = btns[nextIdx];
      if (nextBtn !== undefined) {
        const st = railBtnTarget.get(nextBtn);
        if (st !== undefined) {
          focusedKeyByRail.set(railEl, st.key);
          jumpToRailAnchor(st.scrollEl, st.el);
        }
        nextBtn.focus?.();
      }
    });
  }

  const sampled = sampleRailAnchors(anchors);

  keyedList(
    dotsHost,
    sampled,
    (item) => item.key,
    () => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "tx-rail-dot";
      const pip = doc.createElement("i");
      pip.className = "tx-rail-pip";
      const tip = doc.createElement("span");
      tip.className = "tx-rail-tip";
      btn.append(pip, tip);
      btn.addEventListener("focus", () => {
        const st = railBtnTarget.get(btn);
        if (st !== undefined) focusedKeyByRail.set(railEl, st.key);
      });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const st = railBtnTarget.get(btn);
        if (st !== undefined) {
          focusedKeyByRail.set(railEl, st.key);
          jumpToRailAnchor(st.scrollEl, st.el);
        }
      });
      return btn;
    },
    (node, item) => {
      const btn = /** @type {HTMLButtonElement} */ (node);
      railBtnTarget.set(btn, { scrollEl, el: item.el, key: item.key });
      const cleanSnip = clip(item.preview.replace(/\s+/g, " ").trim(), 36);
      const tipLabel = `${item.time ? `${item.time} · ` : ""}${cleanSnip || `Message ${item.origIdx + 1}`}`;
      const safeTip = visible(tipLabel);
      const aria = visible(`Jump to message ${item.origIdx + 1}: ${tipLabel}`);
      const wasActive = btn.className.includes("is-active");
      const nextCls = `tx-rail-dot${item.isAsk ? " is-ask" : ""}${wasActive ? " is-active" : ""}`;
      if (btn.className !== nextCls) btn.className = nextCls;
      if (btn.getAttribute("data-rail-idx") !== String(item.origIdx)) {
        btn.setAttribute("data-rail-idx", String(item.origIdx));
      }
      if (btn.getAttribute("aria-label") !== aria) {
        btn.setAttribute("aria-label", aria);
      }
      const tipEl = btn.children[1];
      if (tipEl !== undefined && tipEl.textContent !== safeTip) {
        tipEl.textContent = safeTip;
      }
    },
  );

  const dotBtns = /** @type {HTMLButtonElement[]} */ ([...dotsHost.children]);

  let rafId = 0;
  const reqFrame =
    doc.defaultView?.requestAnimationFrame?.bind(doc.defaultView) ??
    (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
  const cancelFrame =
    doc.defaultView?.cancelAnimationFrame?.bind(doc.defaultView) ??
    (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null);

  const layoutAndSync = () => {
    rafId = 0;
    const rawSh = scrollEl.scrollHeight || 0;
    const rawCh = scrollEl.clientHeight || 0;
    if (rawCh <= 0 || rawSh <= rawCh + 4) {
      railEl.hidden = true;
      return;
    }
    railEl.hidden = false;
    const sh = Math.max(1, rawSh);
    const ch = Math.max(1, rawCh);
    const st = scrollEl.scrollTop || 0;
    const railH = Math.max(48, railEl.clientHeight || ch - 16);
    const padY = 6;
    const usableH = Math.max(20, railH - padY * 2);
    const minGap = sampled.length > 1 ? Math.min(12, usableH / sampled.length) : 12;

    /** @type {number[]} */
    const ys = sampled.map((anc) => {
      const rawRatio = Math.max(0, Math.min(1, (anc.el.offsetTop || 0) / Math.max(1, sh - 24)));
      return padY + rawRatio * usableH;
    });
    for (let i = 1; i < ys.length; i++) {
      const prev = ys[i - 1] ?? 0;
      const cur = ys[i] ?? 0;
      if (cur < prev + minGap) ys[i] = prev + minGap;
    }
    const maxBottom = padY + usableH;
    if ((ys[ys.length - 1] ?? 0) > maxBottom) {
      ys[ys.length - 1] = maxBottom;
      for (let i = ys.length - 2; i >= 0; i--) {
        const next = ys[i + 1] ?? maxBottom;
        const cur = ys[i] ?? 0;
        if (cur > next - minGap) ys[i] = Math.max(padY, next - minGap);
      }
    }

    const focusY = st + ch * 0.28;
    let activeIdx = 0;
    for (let i = 0; i < sampled.length; i++) {
      const anc = sampled[i];
      if (anc !== undefined && (anc.el.offsetTop || 0) <= focusY + 24) {
        activeIdx = i;
      }
    }
    if (st >= sh - ch - 12) {
      activeIdx = sampled.length - 1;
    }

    let rovingIdx = dotBtns.indexOf(/** @type {HTMLButtonElement} */ (doc.activeElement));
    if (rovingIdx < 0) {
      const savedKey = focusedKeyByRail.get(railEl);
      if (savedKey !== undefined) {
        rovingIdx = sampled.findIndex((s) => s.key === savedKey);
      }
    }
    if (rovingIdx < 0) rovingIdx = activeIdx;

    for (let i = 0; i < dotBtns.length; i++) {
      const btn = dotBtns[i];
      if (btn === undefined) continue;
      const nextTop = `${(ys[i] ?? padY).toFixed(1)}px`;
      if (btn.style.top !== nextTop) btn.style.top = nextTop;
      const nextCls = `tx-rail-dot${btn.className.includes("is-ask") ? " is-ask" : ""}${i === activeIdx ? " is-active" : ""}`;
      if (btn.className !== nextCls) btn.className = nextCls;
      const wantTab = i === rovingIdx ? 0 : -1;
      if (btn.tabIndex !== wantTab) btn.tabIndex = wantTab;
    }
  };

  const scheduleSync = () => {
    if (reqFrame === null) {
      layoutAndSync();
      return;
    }
    if (rafId === 0) rafId = reqFrame(layoutAndSync);
  };

  scrollEl.addEventListener("scroll", scheduleSync, { passive: true });
  /** @type {ResizeObserver | null} */
  let ro = null;
  if (typeof ResizeObserver === "function") {
    ro = new ResizeObserver(scheduleSync);
    ro.observe(scrollEl);
  }
  railCleanupByScroll.set(scrollEl, () => {
    if (typeof scrollEl.removeEventListener === "function") {
      scrollEl.removeEventListener("scroll", scheduleSync);
    }
    ro?.disconnect();
    if (rafId !== 0 && cancelFrame !== null) cancelFrame(rafId);
  });

  layoutAndSync();
}

/**
 * @param {{ head: HTMLElement, body: HTMLElement, rail?: HTMLElement | null }} target
 * @param {View} v
 */
export function renderThread(target, v) {
  const th = v.selected === null ? undefined : v.threads.get(v.selected);
  if (th === undefined) {
    const hub = hubOf(v);
    target.head.replaceChildren(
      t("p", "New thread", { className: "eyebrow" }),
      t("h2", hub === null ? "Message a seat" : `Message hub ${hub}`),
      t(
        "p",
        hub === null
          ? "This line has no hub configured; messages go directly to the selected seat."
          : "Messages default to the hub for routing; choosing another seat warns before bypassing it and supports passive CC.",
        { className: "hint" },
      ),
    );
    target.body.replaceChildren();
    syncMessageJumpRail(document, target.body, target.rail, []);
    return;
  }

  const head = h("div", "thread-head");
  const headTop = h("div", "thread-head-top");
  const crumbs = h("p", "eyebrow crumbs");
  if (th.parent !== null && v.threads.has(th.parent)) {
    const p = /** @type {Thread} */ (v.threads.get(th.parent));
    const a = t("button", `↖ From: ${clip(p.title, 42)}`, { className: "link" });
    a.addEventListener("click", () => v.onSelect(p.id));
    crumbs.append(a);
  } else {
    crumbs.append(t("span", "Threads"));
  }

  const closeBtn = t(
    "button",
    th.closedManually ? "Reopen" : th.status === "done" ? "Done" : "Close",
    { className: "btn-line sm" },
  );
  if (th.status === "done" && !th.closedManually) closeBtn.disabled = true;
  else closeBtn.addEventListener("click", () => v.onToggleClose(th.id));
  headTop.append(crumbs, closeBtn);

  const meta = h("div", "thread-meta");
  const faces = h("span", "faces");
  for (const p of th.participants) {
    faces.append(avatar(p, kindOf(v, p), seatLabel(v, p), seatAvOpts(v, p, 19, true)));
  }
  const rootAlsoNote = formatAlsoToNote(threadAlsoTo(th));
  const headAlsoNodes = [];
  if (rootAlsoNote !== null) {
    const headAlso = t("span", rootAlsoNote.short, { className: "muted" });
    headAlso.title = visible(rootAlsoNote.full);
    headAlso.setAttribute("data-thread-also-to", rootAlsoNote.seats.join(","));
    headAlsoNodes.push(headAlso);
  }
  meta.append(
    chip(th.status),
    ...(th.needsReason !== null ? [t("span", th.needsReason, { className: "tag ask" })] : []),
    t("span", `Opened by ${seatLabel(v, th.opener)}`),
    t("span", `${th.assignees.length} seats`),
    ...headAlsoNodes,
    ...(th.children.length > 0 ? [t("span", `${th.children.length} sub-threads`)] : []),
    t("span", `Updated ${agoText(th.updated, v.now)}`, { className: "muted" }),
    faces,
  );
  head.append(headTop, t("h2", th.title), meta);
  if (th.children.length > 0) head.append(causalSplitStrip(th, v));
  target.head.replaceChildren(head);

  // Causal timeline: messages (`reply_to`) + spawned children (`refs`) + inline hard blockers.
  /** @type {{ key: string, ts: string, kind: "msg" | "spawn" | "gate", m?: Envelope, child?: Thread, seat?: string, obj?: Record<string, unknown> }[]} */
  const items = th.messages.map((m) => ({ key: `m:${m.id}`, ts: m.ts, kind: "msg", m }));
  for (const c of th.children) {
    const k = v.threads.get(c);
    if (k === undefined) continue;
    items.push({ key: `sp:${k.id}`, ts: k.messages[0]?.ts ?? "", kind: "spawn", child: k });
  }
  items.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  // Hard blockers on this thread (never guessed from text!).
  for (const seat of th.assignees) {
    const o = v.states.get(seat);
    if (o === undefined) continue;
    if (o["state"] === "blocked" || o["state"] === "failed" || o["state"] === "start_failed") {
      if (o["state"] === "blocked" && v.archivedAlerts?.has(seatAttentionKey(seat, o))) {
        continue;
      }
      items.push({
        key: `gate:${seat}:${String(o["state"])}:${String(o["waiting_for"] ?? "")}`,
        ts: "9999",
        kind: "gate",
        seat,
        obj: o,
      });
    }
  }

  const allLineIds = [...v.threads.values()].flatMap((tItem) =>
    tItem.messages.map((mItem) => mItem.id),
  );

  keyedList(
    target.body,
    items,
    (it) => it.key,
    (it) => {
      if (it.kind === "msg" && it.m !== undefined) return message(it.m, v, allLineIds);
      if (it.kind === "spawn" && it.child !== undefined) return spawnCard(it.child, v);
      return decision(it.seat ?? "", it.obj ?? {}, v);
    },
    (node, it) => {
      // Refresh dynamic delivery badge or spawn status in place without rebuilding bubbles.
      if (it.kind === "msg" && it.m !== undefined) {
        const stageEl = /** @type {HTMLElement | null} */ (node.querySelector(".msg-stage"));
        const stage = v.deliveries.get(it.m.id) ?? it.m.delivery;
        if (stageEl !== null && stage !== undefined) {
          stageEl.textContent = visible(
            DELIVERY_TEXT[/** @type {keyof typeof DELIVERY_TEXT} */ (stage)] ?? stage,
          );
          stageEl.className = `msg-stage st-${stage}`;
          stageEl.hidden = false;
        }
        const bubbleEl = /** @type {HTMLElement | null} */ (node.querySelector(".bubble"));
        if (bubbleEl !== null) syncBubbleTurnEnded(bubbleEl, it.m, v);
      } else if (it.kind === "spawn" && it.child !== undefined) {
        const chipHost = /** @type {HTMLElement | null} */ (node.querySelector(".spawn-chip"));
        if (chipHost !== null) chipHost.replaceChildren(chip(it.child.status));
      }
    },
  );

  /** @type {MessageRailAnchor[]} */
  const anchors = [];
  const children = [...target.body.children];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const rowEl = /** @type {HTMLElement | undefined} */ (children[i]);
    if (it?.kind !== "msg" || it.m === undefined || rowEl === undefined) continue;
    const kind = effectiveKind(it.m);
    const to = recipient(it.m.subject);
    const mine = it.m.from?.kind === "person" || senderName(it.m) === v.me;
    const isAsk =
      kind === "question" ||
      kind === "review" ||
      (to?.kind === "person" && !mine && kind !== "done");
    anchors.push({
      key: it.m.id,
      el: rowEl,
      time: clock(it.m.ts),
      preview: `${seatLabel(v, senderName(it.m))}: ${summarizeMessageContent(it.m, allLineIds)}`,
      isAsk,
    });
  }
  syncMessageJumpRail(document, target.body, target.rail, anchors);
}

/** @param {Thread} k @param {View} v */
function spawnCard(k, v) {
  const li = h("li", "spawn");
  const b = h("button", "spawn-card");
  b.type = "button";
  const chipHost = h("span", "spawn-chip");
  chipHost.append(chip(k.status));
  b.append(
    iconEl(document, "threads", { size: 12 }),
    t("span", "spawned ref", { className: "spawn-eyebrow" }),
    t("b", k.title),
    chipHost,
  );
  b.title = "Open sub-thread";
  b.addEventListener("click", () => v.onSelect(k.id));
  li.append(b);
  return li;
}

/** @param {Envelope} m @param {View} v @param {readonly string[]} [allLineIds] */
function message(m, v, allLineIds = []) {
  const from = senderName(m);
  const fromLabel = seatLabel(v, from);
  const to = recipient(m.subject);
  const mine = m.from?.kind === "person" || from === v.me;
  const kind = effectiveKind(m);
  const needsReply =
    kind === "question" || kind === "review" || (to?.kind === "person" && !mine && kind !== "done");
  const li = h("li", `msg${mine ? " mine" : ""}${needsReply ? " asks" : ""}`);
  const bubble = h("div", "bubble");
  const top = h("p", "msg-top");
  top.append(t("b", mine && fromLabel !== "You" ? `${fromLabel} (you)` : fromLabel));
  if (to !== null) {
    const toLabel = to.kind === "person" || to.name === v.me ? "You" : seatLabel(v, to.name);
    top.append(t("span", `→ ${toLabel}`, { className: "to" }));
  }
  if (kind !== null) {
    top.append(t("span", KIND_TEXT[kind], { className: `kind-pill k-${kind}` }));
  } else if (m.origin === "external" || m.from?.kind === "source") {
    top.append(t("span", "external", { className: "kind-pill k-external" }));
  }
  const stage = v.deliveries.get(m.id) ?? m.delivery;
  const stageEl = t(
    "span",
    stage === undefined
      ? ""
      : (DELIVERY_TEXT[/** @type {keyof typeof DELIVERY_TEXT} */ (stage)] ?? stage),
    { className: `msg-stage${stage !== undefined ? ` st-${stage}` : ""}` },
  );
  stageEl.hidden = stage === undefined;
  top.append(stageEl, t("time", clock(m.ts)));
  bubble.append(top);
  const extras = renderMessageExtras(document, m, { allLineIds });
  if (m.body.trim() !== "" || extras === null) {
    bubble.append(
      renderPlainText(document, m.body, {
        className: "msg-body",
      }),
    );
  }
  if (extras !== null) {
    bubble.append(extras);
  }
  const rej = v.rejectedMessages?.get(m.id) ?? null;
  if (rej !== null) {
    const seatKey = to?.kind === "seat" ? to.name : (rej.seat ?? "");
    const targetSeat = seatKey !== "" ? v.states.get(seatKey) : undefined;
    const deviceName =
      seatKey !== "" ? rememberSeatDeviceName(v, v.line, seatKey, targetSeat) : null;
    const rejSeat =
      rej.seat !== null && (to?.kind !== "seat" || to.name !== rej.seat) ? rej.seat : null;
    const hasParts = normalizePartsCount(m) > 0;
    const reasonText = formatRejectedReason(rej.reason, {
      deviceName,
      type: rej.type,
      seat: rejSeat,
      hasParts,
    });
    const fullText = isDroppedByPersonRecord(rej)
      ? reasonText
      : `${/hub_unsupported/i.test(rej.reason) ? "Not sent" : "Not delivered"}: ${reasonText}`;
    bubble.append(
      t("p", fullText, {
        className: "msg-rejected",
      }),
    );
  }
  syncBubbleTurnEnded(bubble, m, v);
  li.append(avatar(from, kindOf(v, from), fromLabel, seatAvOpts(v, from, 26, true)), bubble);
  return li;
}

/**
 * Synchronizes the quiet `turn_ended` action line(s) under a person's message bubble in place,
 * hiding it immediately once any non-rejected `reply_to === m.id` message arrives (#780).
 * @param {HTMLElement} bubble
 * @param {Envelope} m
 * @param {View} v
 */
function syncBubbleTurnEnded(bubble, m, v) {
  const existing = /** @type {HTMLElement | null} */ (bubble.querySelector(".msg-turn-ended-list"));
  if (m.from?.kind !== "person" || !v.turnEndedMessages?.has(m.id)) {
    existing?.remove();
    return;
  }
  const to = recipient(m.subject);
  const alsoTo = normalizeAlsoTo(m.also_to);
  const candidateSeats = [
    ...(to?.kind === "seat" ? [to.name] : []),
    ...alsoTo.filter((sName) => sName !== to?.name),
  ];
  if (candidateSeats.length === 0) {
    existing?.remove();
    return;
  }
  const rej = v.rejectedMessages?.get(m.id) ?? null;
  const turnEndedSeats = candidateSeats.filter((seatName) => {
    if (rej !== null && (rej.seat === null || rej.seat === seatName)) return false;
    if (getTurnEndedForSeat(v.turnEndedMessages, m.id, seatName, v.line) === null) return false;
    const seatObj = v.states.get(seatName);
    return canShowSeatConversation(seatObj, {
      localDevice: v.localDevice,
      me: v.me,
      adapters: v.adapters,
      knownDeviceNames: v.knownDeviceNames,
      line: v.line,
      seat: seatName,
    });
  });
  if (turnEndedSeats.length === 0) {
    existing?.remove();
    return;
  }
  const lineMessages =
    v.allMessages !== undefined
      ? [...v.allMessages.values()]
      : [...v.threads.values()].flatMap((tItem) => tItem.messages);
  const isMulti = candidateSeats.length > 1;
  const eligibleSeats = turnEndedSeats.filter(
    (seatName) =>
      !hasArrivedReplyToMessage(m.id, lineMessages, {
        seat: seatName,
        isMultiRecipient: isMulti,
        rejectedMessages: v.rejectedMessages,
      }),
  );

  if (eligibleSeats.length === 0) {
    existing?.remove();
    return;
  }

  const nextSig = eligibleSeats.join(",");
  if (existing !== null && existing.getAttribute("data-seats") === nextSig) {
    return;
  }

  const buttons = eligibleSeats.map((seatName) => {
    const btn = h("button", "msg-turn-ended");
    btn.type = "button";
    btn.setAttribute("data-turn-ended-for", m.id);
    btn.setAttribute("data-turn-ended-seat", seatName);
    const label = isMulti
      ? `@${seatName}: ${TURN_ENDED_NO_ANSWER_MESSAGE}`
      : TURN_ENDED_NO_ANSWER_MESSAGE;
    btn.append(iconEl(document, "transcript", { size: 11 }), t("span", label));
    btn.addEventListener("click", () => {
      if (v.onOpenTranscript !== undefined) v.onOpenTranscript(seatName);
      else v.onFocusReply(seatName);
    });
    return btn;
  });
  if (existing !== null) {
    existing.setAttribute("data-seats", nextSig);
    existing.replaceChildren(...buttons);
  } else {
    const wrap = h("div", "msg-turn-ended-list");
    wrap.setAttribute("data-seats", nextSig);
    wrap.append(...buttons);
    bubble.append(wrap);
  }
}

/** @param {string} seat @param {Record<string, unknown>} o @param {View} v */
function decision(seat, o, v) {
  const li = h("li", "decision");
  const card = h("div", "decision-card");
  const st = String(o["state"]);
  const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
  const isFailed = st === "failed" || st === "start_failed";
  const isQuestion = !isFailed && attention?.kind === "question";
  const where = typeof o["device_name"] === "string" ? o["device_name"] : v.localDevice;

  card.append(
    t(
      "span",
      isFailed
        ? `${seat} stopped with error (${st})`
        : isQuestion
          ? `${seat} is waiting for your answer`
          : `${seat} is waiting for approval`,
      { className: "eyebrow bad" },
    ),
    t(
      "p",
      String(
        o["waiting_for"] ??
          (isFailed ? "Seat failed repeatedly; restart or clear state." : "Needs human attention."),
      ),
      {
        className: "decision-what",
      },
    ),
  );

  const sq = !isFailed ? seatQuestion(o) : null;
  const hasOpts = sq !== null && sq.optionItems.length > 0 && v.onChooseOption !== undefined;
  if (hasOpts && sq !== null) {
    const optBox = h("div", "decision-opts");
    sq.optionItems.forEach((opt, idx) => {
      const optBtn = h("button", `drawer-q-opt${opt.recommended ? " is-rec" : ""}`);
      /** @type {HTMLButtonElement} */ (optBtn).type = "button";
      optBtn.title = visible(`Run option ${idx + 1}${opt.desc ? `\n${opt.desc}` : ""}`);
      const goWrap = h("span", "drawer-q-opt-go");
      goWrap.append(iconEl(document, "chevron-right", { size: 11 }));
      const bodyWrap = h("div", "drawer-q-opt-body");
      const topWrap = h("div", "drawer-q-opt-top");
      if (opt.recommended) {
        topWrap.append(iconEl(document, "star-solid", { size: 9, className: "t-primary-star" }));
      }
      topWrap.append(t("span", opt.label, { className: "drawer-q-opt-lbl" }));
      bodyWrap.append(topWrap);
      if (opt.desc.trim() !== "") {
        bodyWrap.append(t("span", opt.desc, { className: "drawer-q-opt-desc" }));
      }
      optBtn.append(t("span", String(idx + 1), { className: "dec-opt-key" }), bodyWrap, goWrap);
      optBtn.addEventListener("click", () =>
        v.onChooseOption?.(seat, o, opt, /** @type {HTMLButtonElement} */ (optBtn)),
      );
      optBox.append(optBtn);
    });
    card.append(optBox);
  }

  const canAttach = hostCapabilities(o, v.adapters).canAttach;
  const row = h("div", "decision-actions");
  if (hasOpts) {
    row.append(t("span", "Click an option above to run it.", { className: "hint" }));
    if (v.onOpenDecision !== undefined) {
      const detBtn = t("button", "Full context", { className: "btn-line sm" });
      detBtn.addEventListener("click", () => v.onOpenDecision?.(seat, o));
      row.append(detBtn);
    }
  } else if (isQuestion) {
    row.append(
      t(
        "span",
        canAttach
          ? "This seat has an open question. Click Enter to reply in the host terminal."
          : "This seat has an open question. Open its details to inspect or write.",
        {
          className: "hint",
        },
      ),
    );
    if (canAttach && v.onEnterSeat !== undefined) {
      const enter = t("button", `Enter ${seat}`, { className: "btn-ink sm" });
      enter.addEventListener("click", () => v.onEnterSeat?.(seat, enter));
      row.append(enter);
    }
  } else if (isFailed) {
    row.append(
      t("span", `Check host logs on ${where} and restart, or clear the error state.`, {
        className: "hint",
      }),
    );
  } else {
    row.append(
      t(
        "span",
        `Boundary: approvals happen in the host (${where}); the UI never approves on your behalf.`,
        {
          className: "hint",
        },
      ),
    );
    if (canAttach && v.onEnterSeat !== undefined) {
      const enter = t("button", `Enter ${seat}`, { className: "btn-ink sm" });
      enter.addEventListener("click", () => v.onEnterSeat?.(seat, enter));
      row.append(enter);
    }
  }

  const done = t("button", isFailed ? "Clear failure (seat.clear)" : "Clear state (seat.clear)", {
    className: "btn-line sm",
  });
  done.addEventListener("click", () => v.onClear(seat));
  row.append(done);
  card.append(row);
  li.append(card);
  return li;
}

/**
 * Compact pure causal split timeline inside the thread header (when a thread has `refs` children).
 * Zero fake shared-seat curves: strictly `refs` parent -> child edges and message time spans.
 * @param {Thread} root
 * @param {View} v
 */
function causalSplitStrip(root, v) {
  const parts = descendants(v.threads, root.id);
  const rows = [{ thread: root, depth: 0 }, ...parts];
  const W = 760;
  const RH = 34;
  const TREE = 340;
  const top = 20;
  const H = top + rows.length * RH + 6;
  const starts = rows.map((x) => Date.parse(x.thread.messages[0]?.ts ?? ""));
  const t0 = Math.min(...starts.filter((n) => !Number.isNaN(n)));
  const t1 = Math.max(v.now, t0 + 60_000);
  const tx = (/** @type {number} */ ms) => TREE + 14 + ((ms - t0) / (t1 - t0)) * (W - TREE - 28);

  const det = h("details", "causal-details");
  det.append(t("summary", `Sub-thread tree (${parts.length})`, { className: "causal-sum" }));

  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "tmap" });
  /** @type {Map<string, number>} */
  const yOf = new Map();
  rows.forEach((x, i) => {
    yOf.set(x.thread.id, top + i * RH + RH / 2);
  });

  const edges = s("g", { class: "tedges" });
  for (const x of rows) {
    if (x.depth === 0) continue;
    const py = yOf.get(x.thread.parent ?? "");
    const y = yOf.get(x.thread.id);
    if (py === undefined || y === undefined) continue;
    const px = 12 + (x.depth - 1) * 18 + 5;
    const cx = 12 + x.depth * 18;
    edges.append(s("path", { d: `M${px} ${py + 6} V${y} H${cx}`, class: "tedge" }));
  }
  svg.append(edges);

  rows.forEach((x, i) => {
    const th = x.thread;
    const y = top + i * RH;
    const cy = y + RH / 2;
    const ix = 12 + x.depth * 18;
    const g = s("g", {
      class: `trow st-${th.status}${x.depth === 0 ? " root" : ""}`,
      tabindex: 0,
      role: "button",
    });
    const seat = th.assignees[th.assignees.length - 1] ?? th.opener;
    g.append(
      s("rect", { x: 0, y: y + 2, width: W, height: RH - 4, rx: 6, class: "tband" }),
      s("circle", { cx: ix + 5, cy, r: 4, class: "tdot" }),
      s("text", { x: ix + 15, y: cy + 4, class: "ttitle" }, clip(`${th.title} (${seat})`, 28)),
    );
    const a = Date.parse(th.messages[0]?.ts ?? "");
    const b = th.status === "done" ? Date.parse(th.updated) : v.now;
    if (!Number.isNaN(a)) {
      const x0 = tx(a);
      const x1 = Math.max(x0 + 6, tx(b));
      g.append(s("rect", { x: x0, y: cy - 5, width: x1 - x0, height: 10, rx: 5, class: "tspan" }));
    }
    g.addEventListener("click", () => v.onSelect(th.id));
    svg.append(g);
  });

  const wrap = h("div", "tmap-wrap");
  wrap.append(svg);
  det.append(wrap);
  return det;
}

// --- Right context rail: Pure causal parent/children map + honest shared-seat badges -----------

/**
 * Pure causal relation map: parent (`refs`) above, selected thread in middle, spawned children
 * (`refs`) below. NEVER draws fake dependency curves for shared seats; shared seats appear only
 * as explicit badge metadata in the concurrent list below.
 *
 * @param {{ map: HTMLElement, list: HTMLElement, people: HTMLElement }} target
 * @param {View} v
 */
export function renderRelations(target, v) {
  const th = v.selected === null ? undefined : v.threads.get(v.selected);
  const open = [...v.threads.values()].filter((x) => x.status !== "done" && x.id !== v.selected);
  if (th === undefined) {
    target.map.replaceChildren(
      t("p", "Select a thread to view its causal refs and concurrent seat activity.", {
        className: "hint",
      }),
    );
    target.list.replaceChildren(...openList(open, v, null));
    target.people.replaceChildren(t("li", "No participants yet.", { className: "empty" }));
    return;
  }

  const rel = relations(v.threads, th.id, v.states);
  const W = 264;
  const NW = 212;
  const NH = 46;
  const kids = rel.children.slice(0, 4);
  const top = rel.parent === null ? 10 : 10 + NH + 34;
  const H = top + NH + (kids.length > 0 ? 34 + NH : 0) + 12;
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "relmap" });
  const cx = W / 2;

  /** @param {Thread} x @param {number} x0 @param {number} y0 @param {string} cls */
  const node = (x, x0, y0, cls) => {
    const g = s("g", { class: `rn ${cls} st-${x.status}`, tabindex: 0, role: "button" });
    g.append(
      s("rect", { x: x0, y: y0, width: NW, height: NH, rx: 10, class: "rbox" }),
      s("circle", { cx: x0 + 14, cy: y0 + 16, r: 3.5, class: "rdot" }),
      s("text", { x: x0 + 24, y: y0 + 20, class: "rtitle" }, clip(x.title, 20)),
      s("text", { x: x0 + 24, y: y0 + 36, class: "rmeta" }, STATUS_TEXT[x.status]),
    );
    if (cls !== "me") g.addEventListener("click", () => v.onSelect(x.id));
    return g;
  };

  const lines = s("g");
  const nodes = s("g");
  const meX = cx - NW / 2;
  if (rel.parent !== null) {
    lines.append(s("path", { d: `M${cx} ${10 + NH} V${top}`, class: "rl" }));
    lines.append(s("text", { x: cx + 7, y: 10 + NH + 21, class: "rlabel" }, "ref"));
    nodes.append(node(rel.parent, meX, 10, "parent"));
  }
  kids.forEach((k, i) => {
    const n = kids.length;
    const kw = n === 1 ? NW : Math.min(126, Math.floor((W - 10 - (n - 1) * 6) / n));
    const kx = Math.round(W / 2 - (n * kw + (n - 1) * 6) / 2 + i * (kw + 6));
    const ky = top + NH + 34;
    const tx = kx + kw / 2;
    const my = Math.round((top + NH + ky) / 2);
    lines.append(
      s("path", { d: `M${cx} ${top + NH} C${cx} ${my} ${tx} ${my} ${tx} ${ky}`, class: "rl" }),
    );
    const g = s("g", { class: `rn kid st-${k.status}`, tabindex: 0, role: "button" });
    g.append(
      s("rect", { x: kx, y: ky, width: kw, height: NH, rx: 10, class: "rbox" }),
      s("circle", { cx: kx + 13, cy: ky + 16, r: 3.5, class: "rdot" }),
      s(
        "text",
        { x: kx + 22, y: ky + 20, class: "rtitle" },
        clip(k.title, Math.max(5, Math.floor((kw - 28) / 10))),
      ),
      s("text", { x: kx + 22, y: ky + 36, class: "rmeta" }, STATUS_TEXT[k.status]),
    );
    g.addEventListener("click", () => v.onSelect(k.id));
    nodes.append(g);
  });
  nodes.append(node(th, meX, top, "me"));
  svg.append(lines, nodes);

  /** @type {Element[]} */
  const mapNodes = [svg];
  if (rel.parent === null && kids.length === 0) {
    mapNodes.push(t("p", "Standalone thread with no parent or child refs.", { className: "hint" }));
  }
  // Honest shared-seat badges (explicitly NOT drawn as causal arrows).
  if (rel.shared.length > 0) {
    const sharedBox = h("div", "shared-badges");
    sharedBox.append(t("p", "Same-seat overlap", { className: "eyebrow" }));
    for (const sItem of rel.shared.slice(0, 4)) {
      const b = h("button", "shared-row");
      b.type = "button";
      const seatNames = sItem.seats.map((st) => seatLabel(v, st)).join(", ");
      b.append(
        t("span", seatNames, { className: "crew-tag" }),
        t("span", clip(sItem.thread.title, 22), { className: "shared-title" }),
      );
      b.title = visible(`Active alongside ${seatNames}: ${sItem.thread.title}`);
      b.addEventListener("click", () => v.onSelect(sItem.thread.id));
      sharedBox.append(b);
    }
    mapNodes.push(sharedBox);
  }
  target.map.replaceChildren(...mapNodes);

  target.list.replaceChildren(...openList(open, v, th));

  const rows = th.participants.map((p) => {
    const li = h("li", "who");
    const o = v.states.get(p);
    const label = seatLabel(v, p);
    const text = h("span", "member-text");
    text.append(
      t("b", p === v.me ? `${label} (you)` : label),
      t("small", o === undefined ? "person / external" : stateWord(o)),
    );
    li.append(avatar(p, kindOf(v, p), label, seatAvOpts(v, p, 26, true)), text);
    return li;
  });
  target.people.replaceChildren(...rows);
}

/** @param {Thread[]} open @param {View} v @param {Thread | null} th */
function openList(open, v, th) {
  if (open.length === 0) return [t("li", "No other open threads.", { className: "empty" })];
  return open
    .sort(threadOrder)
    .slice(0, 8)
    .map((x) => {
      const li = h("li");
      const b = h("button", "open-row");
      b.type = "button";
      const shared = th === null ? [] : x.assignees.filter((a) => th.assignees.includes(a));
      const note =
        th !== null && x.parent === th.id
          ? "child ref"
          : th !== null && th.parent === x.id
            ? "parent ref"
            : shared.length > 0
              ? seatLabel(v, shared[0] ?? "")
              : x.assignees.length > 0
                ? seatLabel(v, x.assignees[0] ?? "")
                : seatLabel(v, x.opener);
      b.append(
        h("i", `open-dot st-${x.status}`),
        t("span", x.title, { className: "open-title" }),
        t("small", clip(note, 12)),
      );
      b.title = visible(`${STATUS_TEXT[x.status]} · ${x.title}`);
      b.addEventListener("click", () => v.onSelect(x.id));
      li.append(b);
      return li;
    });
}
