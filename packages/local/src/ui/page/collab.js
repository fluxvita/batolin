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
import { keyedList } from "./dom.js";
import { clip, isSeat, seatQuestion, seatTitle, stateClass, topology } from "./graph.js";
import { iconEl } from "./icons.js";
import { renderMarkdown, textElement, visible } from "./text.js";
import {
  agoText,
  clock,
  descendants,
  deviceCoverage,
  effectiveKind,
  filterThreads,
  isStaleQuiet,
  KIND_TEXT,
  recipient,
  relations,
  STATUS_TEXT,
  seatActivity,
  seatAttentionKey,
  senderName,
  threadOrder,
} from "./threads.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** @param {string} tag @param {unknown} text @param {{ multiline?: boolean, className?: string }} [o] */
const t = (tag, text, o) => textElement(document, tag, text, o);

/** @param {string} tag @param {string} [className] */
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
  accepted: "已受理",
  queued: "排队中",
  hold: "暂存",
  handed: "已交出",
  confirmed: "已确认",
  unconfirmed: "未确认",
  expired: "已过期",
  failed: "投递失败",
};

/**
 * @typedef {import("./threads.js").Thread} Thread
 * @typedef {import("./threads.js").Envelope} Envelope
 * @typedef {{
 *   threads: Map<string, Thread>,
 *   line?: string | null,
 *   states: Map<string, Record<string, unknown>>,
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
 *   onSelect: (id: string | null) => void,
 *   onClear: (seat: string) => void,
 *   onToggleClose: (id: string) => void,
 *   onFocusReply: (seat: string) => void,
 *   onCopy?: (text: string, btn?: HTMLButtonElement | null) => void,
 *   onChooseOption?: (seat: string, o: Record<string, unknown>, opt: import("./graph.js").SeatQuestionOption, btn?: HTMLButtonElement | null) => void,
 *   onOpenDecision?: (seat: string, o: Record<string, unknown>) => void,
 *   onCustomizeAvatar?: (seat: string, triggerEl: Element) => void,
 * }} View
 */

/** Human-readable seat display label (falls back to raw id). @param {View} v @param {string} name */
function seatLabel(v, name) {
  if (name === v.me) return name;
  const o = v.states.get(name);
  const title = seatTitle(o, name);
  if (title !== null && title !== "") return title;
  return name;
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
        ? `${label} (@${name})${interactive ? " · 点击换装" : ""}`
        : `${name}${interactive ? " · 点击换装" : ""}`,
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
      `${cov.visibleDevices}/${cov.totalDevices} 台设备可见（仅含本机经手）`,
    );
  }

  const all = [...v.threads.values()];
  const allRoots = all
    .filter((x) => x.parent === null || !v.threads.has(x.parent))
    .sort(threadOrder);

  if (allRoots.length === 0) {
    target.replaceChildren(
      t("li", "还没有消息线程。在右侧发第一条消息吧。", { className: "empty" }),
    );
    return;
  }

  const query = (v.searchQuery ?? "").trim();
  const stFilter = v.statusFilter ?? "all";
  const filtering = query !== "" || stFilter !== "all";
  const roots = filtering ? filterThreads(allRoots, query, stFilter, v.threads) : allRoots;

  if (roots.length === 0) {
    target.replaceChildren(
      t("li", query !== "" ? `没有匹配「${query}」的线程。` : "当前状态下暂无线程。", {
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
        label: `较早静默 (${staleQuiet.length})`,
        items: staleQuiet,
      });
    }
    if (doneRoots.length > 0) {
      entries.push({
        key: "group:done",
        kind: "group",
        label: `已结束 (${doneRoots.length})`,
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
    meta.append(h("span", "task-chip"), h("span", "faces"), h("time", "task-time"));
    b.append(top, meta);
    li.prepend(b);
  }
  b.className = `task${x.id === v.selected ? " selected" : ""}${depth > 0 ? " child" : ""}`;
  b.onclick = () => v.onSelect(x.id);
  const titleEl = /** @type {HTMLElement} */ (b.querySelector(".task-title"));
  const chipWrap = /** @type {HTMLElement} */ (b.querySelector(".task-chip"));
  const faces = /** @type {HTMLElement} */ (b.querySelector(".faces"));
  const timeEl = /** @type {HTMLElement} */ (b.querySelector(".task-time"));
  titleEl.textContent = visible(x.title);
  chipWrap.replaceChildren(chip(x.status));
  faces.replaceChildren(
    ...x.participants
      .slice(0, 4)
      .map((p) => avatar(p, kindOf(v, p), seatLabel(v, p), seatAvOpts(v, p, 19, false))),
  );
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
    const label = seatLabel(v, name);
    const st = stateClass(o["state"]);
    const b = h("button", `member st-${st}${hub ? " hub" : ""}`);
    b.type = "button";
    const act = seatActivity(o);
    const what =
      o["state"] === "blocked"
        ? String(o["waiting_for"] ?? "等你处理")
        : act !== null
          ? act
          : stateWord(o);
    const text = h("span", "member-text");
    const sub = label !== name ? `@${name} · ${clip(what, 24)}` : clip(what, 32);
    text.append(t("b", label), t("small", sub));
    b.append(
      avatar(name, kindOf(v, name), label, seatAvOpts(v, name, 26, true)),
      text,
      h("i", "presence"),
    );
    if (hub) b.append(t("span", "总控", { className: "tag" }));
    // Jump to latest open thread involving this seat, or focus composer to message this seat directly!
    const latest = [...v.threads.values()]
      .filter(
        (th) =>
          th.status !== "done" && (th.assignees.includes(name) || th.participants.includes(name)),
      )
      .sort((a, b2) => (b2.updated < a.updated ? -1 : b2.updated > a.updated ? 1 : 0))[0];
    b.title =
      latest !== undefined
        ? `查看「${label}」最近线程并定位回复`
        : `直接向「${label}」(@${name}) 发消息`;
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
      dev.append(t("p", `${d.name}${d.local ? " · 本机" : ""}`, { className: "group-device" }));
      for (const o of d.seats) dev.append(member(o, false));
      if (d.seats.length > 0) group.append(dev);
    }
    nodes.push(group);
  }
  for (const src of topo.sources) {
    const row = h("div", "member source");
    const text = h("span", "member-text");
    text.append(t("b", String(src["seat"])), t("small", `来源 · ${String(src["state"])}`));
    row.append(avatar(String(src["seat"]), "source"), text);
    nodes.push(row);
  }
  target.replaceChildren(
    ...(nodes.length > 0
      ? nodes
      : [t("p", "暂无在线席位 · 发消息将自动新建", { className: "empty" })]),
  );
}

/** @param {Record<string, unknown>} o */
function stateWord(o) {
  switch (o["state"]) {
    case "idle":
      return "空闲";
    case "working":
    case "running":
      return "工作中";
    case "starting":
      return "启动中";
    case "stopped":
      return "未运行";
    case "failed":
      return "反复失败，已停";
    case "start_failed":
      return "启动失败";
    case "unknown":
      return String(o["remote_reason"] ?? "状态未知");
    default:
      return String(o["state"] ?? "");
  }
}

// --- Thread conversation + pure causal split tree ----------------------------------------------

/**
 * @param {{ head: HTMLElement, body: HTMLElement }} target
 * @param {View} v
 */
export function renderThread(target, v) {
  const th = v.selected === null ? undefined : v.threads.get(v.selected);
  if (th === undefined) {
    const hub = hubOf(v);
    target.head.replaceChildren(
      t("p", "新消息线程", { className: "eyebrow" }),
      t("h2", hub === null ? "直接发给一个席位" : `发给总控 ${hub}`),
      t(
        "p",
        hub === null
          ? "当前 line 没有配置总控，消息会直接发给你选中的席位。"
          : "默认发给总控由它拆分调度；切换到非主控席位会提示防分脑并支持 passive 抄送。",
        { className: "hint" },
      ),
    );
    target.body.replaceChildren();
    return;
  }

  const head = h("div", "thread-head");
  const headTop = h("div", "thread-head-top");
  const crumbs = h("p", "eyebrow crumbs");
  if (th.parent !== null && v.threads.has(th.parent)) {
    const p = /** @type {Thread} */ (v.threads.get(th.parent));
    const a = t("button", `↖ 拆自：${clip(p.title, 42)}`, { className: "link" });
    a.addEventListener("click", () => v.onSelect(p.id));
    crumbs.append(a);
  } else {
    crumbs.append(t("span", "消息线程"));
  }

  const closeBtn = t(
    "button",
    th.closedManually ? "重开" : th.status === "done" ? "已结束" : "结束",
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
  meta.append(
    chip(th.status),
    ...(th.needsReason !== null ? [t("span", th.needsReason, { className: "tag ask" })] : []),
    t("span", `由 ${seatLabel(v, th.opener)} 发起`),
    t("span", `${th.assignees.length} 个席位参与`),
    ...(th.children.length > 0 ? [t("span", `拆出 ${th.children.length} 条子线程`)] : []),
    t("span", `更新于 ${agoText(th.updated, v.now)}`, { className: "muted" }),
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

  keyedList(
    target.body,
    items,
    (it) => it.key,
    (it) => {
      if (it.kind === "msg" && it.m !== undefined) return message(it.m, v);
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
      } else if (it.kind === "spawn" && it.child !== undefined) {
        const chipHost = /** @type {HTMLElement | null} */ (node.querySelector(".spawn-chip"));
        if (chipHost !== null) chipHost.replaceChildren(chip(it.child.status));
      }
    },
  );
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
    t("span", "refs 拆出", { className: "spawn-eyebrow" }),
    t("b", k.title),
    chipHost,
  );
  b.title = "点击进入子线程";
  b.addEventListener("click", () => v.onSelect(k.id));
  li.append(b);
  return li;
}

/** @param {Envelope} m @param {View} v */
function message(m, v) {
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
  top.append(t("b", mine ? `${fromLabel}（你）` : fromLabel));
  if (to !== null) {
    const toLabel = to.name === v.me ? "你" : seatLabel(v, to.name);
    top.append(t("span", `→ ${toLabel}`, { className: "to" }));
  }
  if (kind !== null) {
    top.append(t("span", KIND_TEXT[kind], { className: `kind-pill k-${kind}` }));
  } else if (m.origin === "external" || m.from?.kind === "source") {
    top.append(t("span", "外部来源", { className: "kind-pill k-external" }));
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
  bubble.append(
    top,
    renderMarkdown(document, m.body, {
      className: "msg-body",
      onCopy: v.onCopy,
    }),
  );
  li.append(avatar(from, kindOf(v, from), fromLabel, seatAvOpts(v, from, 26, true)), bubble);
  return li;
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
        ? `${seat} 异常停止（${st}）`
        : isQuestion
          ? `${seat} 正在等你回答`
          : `${seat} 正在等你批准命令`,
      { className: "eyebrow bad" },
    ),
    t(
      "p",
      String(o["waiting_for"] ?? (isFailed ? "实例反复失败，需重启或清除状态" : "需要人处理")),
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
      optBtn.title = `点击立即执行方案 ${idx + 1}（4s 内可 ⌘Z 撤销）${opt.desc ? `\n${opt.desc}` : ""}`;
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

  const row = h("div", "decision-actions");
  if (hasOpts) {
    row.append(t("span", "点击上方方案立即执行（4s 内可 ⌘Z 撤销）。", { className: "hint" }));
    if (v.onOpenDecision !== undefined) {
      const detBtn = t("button", "完整上下文", { className: "btn-line sm" });
      detBtn.addEventListener("click", () => v.onOpenDecision?.(seat, o));
      row.append(detBtn);
    }
  } else if (isQuestion) {
    row.append(
      t("span", "该席位有待回答的问题：请点击「进入」在宿主终端中回复。", { className: "hint" }),
    );
    if (v.onEnterSeat !== undefined) {
      const enter = t("button", `进入 ${seat}`, { className: "btn-ink sm" });
      enter.addEventListener("click", () => v.onEnterSeat?.(seat, enter));
      row.append(enter);
    }
  } else if (isFailed) {
    row.append(
      t("span", `请在 ${where} 上检查宿主日志并重启，或清除故障状态。`, { className: "hint" }),
    );
  } else {
    row.append(
      t(
        "span",
        `安全边界：批准必须在宿主完成（${where}），请点击「进入」打开宿主终端，界面不代批。`,
        {
          className: "hint",
        },
      ),
    );
    if (v.onEnterSeat !== undefined) {
      const enter = t("button", `进入 ${seat}`, { className: "btn-ink sm" });
      enter.addEventListener("click", () => v.onEnterSeat?.(seat, enter));
      row.append(enter);
    }
  }

  const done = t("button", isFailed ? "清除故障状态 (seat.clear)" : "清除状态 (seat.clear)", {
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
  det.append(t("summary", `拆分树 (${parts.length})`, { className: "causal-sum" }));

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
      t("p", "选中一条线程，查看它的因果拆分关系（refs）与同席位并发提示。", { className: "hint" }),
    );
    target.list.replaceChildren(...openList(open, v, null));
    target.people.replaceChildren(t("li", "暂无参与者。", { className: "empty" }));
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
    lines.append(s("text", { x: cx + 7, y: 10 + NH + 21, class: "rlabel" }, "refs 拆出"));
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

  const mapNodes = [svg];
  if (rel.parent === null && kids.length === 0) {
    mapNodes.push(t("p", "独立线程，无 refs 上下级拆分。", { className: "hint" }));
  }
  // Honest shared-seat badges (explicitly NOT drawn as causal arrows).
  if (rel.shared.length > 0) {
    const sharedBox = h("div", "shared-badges");
    sharedBox.append(t("p", "同席位并发", { className: "eyebrow" }));
    for (const sItem of rel.shared.slice(0, 4)) {
      const b = h("button", "shared-row");
      b.type = "button";
      const seatNames = sItem.seats.map((st) => seatLabel(v, st)).join("、");
      b.append(
        t("span", seatNames, { className: "crew-tag" }),
        t("span", clip(sItem.thread.title, 22), { className: "shared-title" }),
      );
      b.title = `与「${seatNames}」并行进行中：${sItem.thread.title}`;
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
      t("b", p === v.me ? `${label}（你）` : label),
      t("small", o === undefined ? "人 / 外部" : stateWord(o)),
    );
    li.append(avatar(p, kindOf(v, p), label, seatAvOpts(v, p, 26, true)), text);
    return li;
  });
  target.people.replaceChildren(...rows);
}

/** @param {Thread[]} open @param {View} v @param {Thread | null} th */
function openList(open, v, th) {
  if (open.length === 0) return [t("li", "没有其他未结束线程。", { className: "empty" })];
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
          ? "refs 子线程"
          : th !== null && th.parent === x.id
            ? "refs 上级"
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
      b.title = `${STATUS_TEXT[x.status]} · ${x.title}`;
      b.addEventListener("click", () => v.onSelect(x.id));
      li.append(b);
      return li;
    });
}
