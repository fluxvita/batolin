// batolin ui's page: the collaboration room's views (threads.js's data, drawn). The task list
// (spawned threads nested under the thread they came from), the members by person and device,
// a thread's conversation with the inline decisions, the composer, and the thread's relations:
// what it came from, what it split into, and what else is running on the same agents. Every
// string goes in as text (text.js).

import { clip, topology } from "./graph.js";
import { textElement, visible } from "./text.js";
import { clock, recipient, relations, STATUS_TEXT, senderName, threadOrder } from "./threads.js";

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

/**
 * @typedef {import("./threads.js").Thread} Thread
 * @typedef {{
 *   threads: Map<string, Thread>,
 *   states: Map<string, Record<string, unknown>>,
 *   rules: Record<string, unknown> | null,
 *   localDevice: string,
 *   me: string,
 *   selected: string | null,
 *   demo: boolean,
 *   onSelect: (id: string | null) => void,
 *   onClear: (seat: string) => void,
 * }} View
 */

/** A member's avatar: the first letter, coloured by host (people amber). @param {string} name @param {string} kind */
export function avatar(name, kind) {
  const a = h("span", `av av-${kind}`);
  a.textContent = visible(
    name
      .replace(/^[^A-Za-z0-9\u4e00-\u9fff]+/, "")
      .slice(0, 1)
      .toUpperCase() || "?",
  );
  a.title = visible(name);
  return a;
}

/** The kind of avatar for a name. @param {View} v @param {string} name */
export function kindOf(v, name) {
  if (name === v.me) return "person";
  const o = v.states.get(name);
  if (o === undefined) return name === "batolin" ? "system" : "person";
  if (!("instance" in o)) return "source";
  const host = String(o["host"] ?? "");
  if (host === "claude-code") return "claude";
  if (host === "antigravity") return "agy";
  if (host === "codex") return "codex";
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

// --- the task list -----------------------------------------------------------------------------

/** @param {HTMLElement} target @param {View} v */
export function renderTasks(target, v) {
  const all = [...v.threads.values()];
  const roots = all.filter((x) => x.parent === null || !v.threads.has(x.parent)).sort(threadOrder);
  /** @param {Thread} x @param {number} depth */
  const item = (x, depth) => {
    const li = h("li");
    const b = h(
      "button",
      `task${x.id === v.selected ? " selected" : ""}${depth > 0 ? " child" : ""}`,
    );
    b.type = "button";
    const top = h("span", "task-top");
    top.append(t("span", x.title, { className: "task-title" }));
    const meta = h("span", "task-meta");
    const faces = h("span", "faces");
    for (const p of x.participants.slice(0, 4)) faces.append(avatar(p, kindOf(v, p)));
    meta.append(chip(x.status), faces, t("time", clock(x.updated)));
    b.append(top, meta);
    b.addEventListener("click", () => v.onSelect(x.id));
    li.append(b);
    const kids = x.children.map((c) => v.threads.get(c)).filter((c) => c !== undefined);
    if (kids.length > 0) {
      const ul = h("ul", "subtasks");
      // Parts in the order they were handed out, as in the thread.
      const byStart = (/** @type {Thread} */ a, /** @type {Thread} */ b) =>
        String(a.messages[0]?.ts).localeCompare(String(b.messages[0]?.ts));
      for (const k of kids.sort(byStart)) ul.append(item(k, depth + 1));
      li.append(ul);
    }
    return li;
  };
  if (roots.length === 0) {
    target.replaceChildren(t("li", "还没有任务。给总控派第一件事吧。", { className: "empty" }));
    return;
  }
  target.replaceChildren(...roots.map((r) => item(r, 0)));
}

// --- the members -------------------------------------------------------------------------------

/** @param {HTMLElement} target @param {View} v @param {Map<string, string>} current seat -> thread */
export function renderRoster(target, v, current) {
  const topo = topology(v.states.values(), v.rules, v.localDevice);
  const nodes = [];
  /** @param {Record<string, unknown>} o @param {boolean} hub */
  const member = (o, hub) => {
    const name = String(o["seat"]);
    const b = h("button", `member st-${String(o["state"])}${hub ? " hub" : ""}`);
    b.type = "button";
    const th = current.get(name);
    const doing = th === undefined ? null : v.threads.get(th);
    const what =
      o["state"] === "blocked"
        ? String(o["waiting_for"] ?? "等你处理")
        : doing !== null && doing !== undefined && o["state"] === "working"
          ? doing.title
          : stateWord(o);
    const text = h("span", "member-text");
    text.append(t("b", name), t("small", clip(what, 34)));
    b.append(avatar(name, kindOf(v, name)), text, h("i", "presence"));
    if (hub) b.append(t("span", "总控", { className: "tag" }));
    if (doing !== undefined && doing !== null)
      b.addEventListener("click", () => v.onSelect(doing.id));
    else b.disabled = true;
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
  target.replaceChildren(...nodes);
}

/** @param {Record<string, unknown>} o */
function stateWord(o) {
  switch (o["state"]) {
    case "idle":
      return "空闲";
    case "working":
      return "工作中";
    case "starting":
      return "启动中";
    case "stopped":
      return "未运行";
    case "failed":
      return "反复失败，已停";
    case "unknown":
      return String(o["remote_reason"] ?? "状态未知");
    default:
      return String(o["state"] ?? "");
  }
}

// --- a thread ----------------------------------------------------------------------------------

/**
 * @param {{ head: HTMLElement, body: HTMLElement }} target
 * @param {View} v
 */
export function renderThread(target, v) {
  const th = v.selected === null ? undefined : v.threads.get(v.selected);
  if (th === undefined) {
    const hub = hubOf(v);
    target.head.replaceChildren(
      t("p", "新任务", { className: "eyebrow" }),
      t("h2", hub === null ? "直接派给一个 Agent" : `派给总控 ${hub}`),
      t(
        "p",
        hub === null
          ? "这条 line 还没有总控：消息会直接发给你选的 Agent。"
          : "写下要做的事，总控会拆分、分派给合适的 Agent，做完回到这里。",
        { className: "hint" },
      ),
    );
    target.body.replaceChildren();
    return;
  }
  const head = h("div", "thread-head");
  const crumbs = h("p", "eyebrow crumbs");
  if (th.parent !== null && v.threads.has(th.parent)) {
    const p = /** @type {Thread} */ (v.threads.get(th.parent));
    const a = t("button", `↖ 属于：${clip(p.title, 40)}`, { className: "link" });
    a.addEventListener("click", () => v.onSelect(p.id));
    crumbs.append(a);
  } else crumbs.append(t("span", "任务"));
  const meta = h("div", "thread-meta");
  const faces = h("span", "faces");
  for (const p of th.participants) faces.append(avatar(p, kindOf(v, p)));
  meta.append(
    chip(th.status),
    t("span", `由 ${th.opener} 发起`),
    t("span", `${th.assignees.length} 个 Agent 参与`),
    ...(th.children.length > 0 ? [t("span", `拆成 ${th.children.length} 件`)] : []),
    faces,
  );
  head.append(crumbs, t("h2", th.title), meta);
  target.head.replaceChildren(head);

  // The conversation, with each part it split into shown where it was handed out.
  /** @type {{ ts: string, node: HTMLElement }[]} */
  const timed = th.messages.map((m) => ({ ts: m.ts, node: message(m, v) }));
  for (const c of th.children) {
    const k = v.threads.get(c);
    if (k === undefined) continue;
    const li = h("li", "spawn");
    const b = h("button", "spawn-card");
    b.type = "button";
    b.append(t("span", "拆出的子任务", { className: "eyebrow" }), t("b", k.title), chip(k.status));
    b.addEventListener("click", () => v.onSelect(k.id));
    li.append(b);
    timed.push({ ts: k.messages[0]?.ts ?? "", node: li });
  }
  timed.sort((a, b) => a.ts.localeCompare(b.ts));
  const items = timed.map((x) => x.node);
  // What is holding this thread up, with what a person can do about it, last.
  for (const seat of th.assignees) {
    const o = v.states.get(seat);
    if (o?.["state"] !== "blocked") continue;
    items.push(decision(seat, o, v));
  }
  target.body.replaceChildren(...items);
}

/** @param {import("./threads.js").Envelope} m @param {View} v */
function message(m, v) {
  const from = senderName(m);
  const to = recipient(m.subject);
  const mine = from === v.me;
  const asks = to?.kind === "person" && /[？?]\s*$/.test(m.body.trim());
  const li = h("li", `msg${mine ? " mine" : ""}${asks ? " asks" : ""}`);
  const bubble = h("div", "bubble");
  const top = h("p", "msg-top");
  top.append(t("b", mine ? "你" : from));
  if (to !== null)
    top.append(t("span", `→ ${to.name === v.me ? "你" : to.name}`, { className: "to" }));
  if (asks) top.append(t("span", "问你", { className: "tag ask" }));
  top.append(t("time", clock(m.ts)));
  bubble.append(top, t("p", m.body, { multiline: true, className: "msg-body" }));
  li.append(avatar(from, kindOf(v, from)), bubble);
  return li;
}

/** @param {string} seat @param {Record<string, unknown>} o @param {View} v */
function decision(seat, o, v) {
  const li = h("li", "decision");
  const card = h("div", "decision-card");
  const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
  const kind = attention?.kind === "question" ? "question" : "permission";
  const where = typeof o["device_name"] === "string" ? o["device_name"] : v.localDevice;
  card.append(
    t("span", kind === "question" ? `${seat} 在等你回答` : `${seat} 在等你批准`, {
      className: "eyebrow bad",
    }),
    t("p", String(o["waiting_for"] ?? "需要人处理"), { className: "decision-what" }),
  );
  const row = h("div", "decision-actions");
  if (kind === "question") {
    row.append(t("span", "在下面直接回复它，消息会送进它的会话。", { className: "hint" }));
  } else {
    row.append(
      t("span", `批准要在宿主里做：在 ${where} 上进入 ${seat} 的会话（batolin attach ${seat}）。`, {
        className: "hint",
      }),
    );
  }
  const done = t("button", v.demo ? "我已处理（演示）" : "我已处理，清掉提醒", {
    className: "btn-line",
  });
  done.addEventListener("click", () => v.onClear(seat));
  row.append(done);
  card.append(row);
  li.append(card);
  return li;
}

// --- relations ---------------------------------------------------------------------------------

/**
 * The relation map: this thread in the middle, its parent above, its parts below, and the open
 * threads sharing an agent with it on both sides.
 * @param {{ map: HTMLElement, list: HTMLElement, people: HTMLElement }} target
 * @param {View} v
 */
export function renderRelations(target, v) {
  const th = v.selected === null ? undefined : v.threads.get(v.selected);
  const open = [...v.threads.values()].filter((x) => x.status !== "done" && x.id !== v.selected);
  if (th === undefined) {
    target.map.replaceChildren(
      t("p", "选中一个任务，看它从哪来、拆成了什么、和谁共用 Agent。", { className: "hint" }),
    );
    target.list.replaceChildren(...openList(open, v, null));
    target.people.replaceChildren();
    return;
  }
  const rel = relations(v.threads, th.id, v.states);
  const W = 320;
  const NW = 136;
  const NH = 46;
  const sides = rel.shared.slice(0, 4);
  const kids = rel.children.slice(0, 4);
  const top = rel.parent === null ? 18 : 18 + NH + 40;
  const H =
    top +
    NH +
    (kids.length > 0 ? 40 + NH : 0) +
    22 +
    Math.max(0, Math.ceil(sides.length / 2) - 1) * (NH + 12);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "relmap" });
  const cx = W / 2;
  /** @param {Thread} x @param {number} x0 @param {number} y0 @param {string} cls */
  const node = (x, x0, y0, cls) => {
    const g = s("g", { class: `rn ${cls} st-${x.status}`, tabindex: 0, role: "button" });
    g.append(
      s("rect", { x: x0, y: y0, width: NW, height: NH, rx: 10, class: "rbox" }),
      s("circle", { cx: x0 + 12, cy: y0 + 15, r: 3.5, class: "rdot" }),
      s("text", { x: x0 + 22, y: y0 + 19, class: "rtitle" }, clip(x.title, 14)),
      s("text", { x: x0 + 12, y: y0 + 36, class: "rmeta" }, STATUS_TEXT[x.status]),
    );
    if (cls !== "me") g.addEventListener("click", () => v.onSelect(x.id));
    return g;
  };
  const lines = s("g");
  const nodes = s("g");
  const meX = cx - NW / 2;
  if (rel.parent !== null) {
    lines.append(s("path", { d: `M${cx} ${18 + NH} V${top}`, class: "rl" }));
    lines.append(s("text", { x: cx + 6, y: 18 + NH + 24, class: "rlabel" }, "拆出"));
    nodes.append(node(rel.parent, meX, 18, "parent"));
  }
  kids.forEach((k, i) => {
    const n = kids.length;
    const kw = Math.min(96, Math.floor((W - 8 - (n - 1) * 6) / n));
    const kx = Math.round(W / 2 - (n * kw + (n - 1) * 6) / 2 + i * (kw + 6));
    const ky = top + NH + 40;
    lines.append(
      s("path", { d: `M${cx} ${top + NH} V${ky - 18} H${kx + kw / 2} V${ky}`, class: "rl" }),
    );
    const g = s("g", { class: `rn kid st-${k.status}`, tabindex: 0, role: "button" });
    g.append(
      s("rect", { x: kx, y: ky, width: kw, height: NH, rx: 10, class: "rbox" }),
      s("circle", { cx: kx + 11, cy: ky + 15, r: 3.5, class: "rdot" }),
      s(
        "text",
        { x: kx + 20, y: ky + 19, class: "rtitle" },
        clip(k.title, Math.max(4, Math.floor((kw - 24) / 11))),
      ),
      s("text", { x: kx + 11, y: ky + 36, class: "rmeta" }, STATUS_TEXT[k.status]),
    );
    g.addEventListener("click", () => v.onSelect(k.id));
    nodes.append(g);
  });
  sides.forEach((x, i) => {
    const left = i % 2 === 0;
    const sx = left ? 4 : W - 4 - 92;
    const sy = top + Math.floor(i / 2) * (NH + 12);
    const y = sy + NH / 2;
    lines.append(
      s("path", {
        d: left ? `M${sx + 92} ${y} H${meX}` : `M${meX + NW} ${y} H${sx}`,
        class: "rl shared",
      }),
    );
    const g = s("g", { class: `rn side st-${x.thread.status}`, tabindex: 0, role: "button" });
    g.append(
      s("rect", { x: sx, y: sy, width: 92, height: NH, rx: 10, class: "rbox" }),
      s("text", { x: sx + 10, y: sy + 19, class: "rtitle" }, clip(x.thread.title, 8)),
      s(
        "text",
        { x: sx + 10, y: sy + 36, class: "rmeta amber" },
        `共用 ${clip(x.seats.join("、"), 7)}`,
      ),
    );
    g.addEventListener("click", () => v.onSelect(x.thread.id));
    nodes.append(g);
  });
  // With sides, the middle node narrows so both sides fit.
  if (sides.length > 0) {
    const g = s("g", { class: `rn me st-${th.status}` });
    g.append(
      s("rect", { x: cx - 52, y: top, width: 104, height: NH, rx: 10, class: "rbox" }),
      s("circle", { cx: cx - 40, cy: top + 15, r: 3.5, class: "rdot" }),
      s("text", { x: cx - 31, y: top + 19, class: "rtitle" }, clip(th.title, 8)),
      s("text", { x: cx - 40, y: top + 36, class: "rmeta" }, "当前任务"),
    );
    // Shorten the side lines to the narrower box.
    for (const p of lines.querySelectorAll("path.shared")) {
      const d = p.getAttribute("d") ?? "";
      p.setAttribute(
        "d",
        d.replace(`H${meX}`, `H${cx - 52}`).replace(`M${meX + NW}`, `M${cx + 52}`),
      );
    }
    nodes.append(g);
  } else nodes.append(node(th, meX, top, "me"));
  svg.append(lines, nodes);
  target.map.replaceChildren(svg);
  if (rel.parent === null && kids.length === 0 && sides.length === 0) {
    target.map.append(t("p", "这件事和别的任务没有交叉。", { className: "hint" }));
  }

  target.list.replaceChildren(...openList(open, v, th));

  const rows = th.participants.map((p) => {
    const li = h("li", "who");
    const o = v.states.get(p);
    const text = h("span", "member-text");
    text.append(
      t("b", p === v.me ? `${p}（你）` : p),
      t("small", o === undefined ? "人" : stateWord(o)),
    );
    li.append(avatar(p, kindOf(v, p)), text);
    return li;
  });
  target.people.replaceChildren(...rows);
}

/** The other open threads, and what each shares with the one shown. @param {Thread[]} open @param {View} v @param {Thread | null} th */
function openList(open, v, th) {
  if (open.length === 0) return [t("li", "没有别的任务在进行。", { className: "empty" })];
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
          ? "它的子任务"
          : th !== null && th.parent === x.id
            ? "它的上级任务"
            : shared.length > 0
              ? `共用 ${shared.join("、")}`
              : x.assignees.join("、") || x.opener;
      b.append(chip(x.status), t("span", x.title, { className: "open-title" }), t("small", note));
      b.addEventListener("click", () => v.onSelect(x.id));
      li.append(b);
      return li;
    });
}
