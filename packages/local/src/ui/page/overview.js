// batolin ui's page: the overview, the line's work at a glance (the level above one task).
// Where dsh-go's hive draws one cell per agent, this draws the work: every big task as a lane
// with its parts as a segmented bar, who is on it and what it waits for; a lane opens into its
// task map (the split tree on the left, each part's span on a shared time axis on the right, so
// sequence, parallel work and stalls show); and the agents as a small hive per device, each cell
// coloured by the big task it is working on, so load and work link up. Strings go in as text.

import { clip, topology } from "./graph.js";
import { textElement, visible } from "./text.js";
import { campaigns, clock, minutesSince, recipient, rootOf, STATUS_TEXT } from "./threads.js";

const SVG_NS = "http://www.w3.org/2000/svg";
/** One colour per big task, in the order they are listed. */
export const LANE_COLORS = ["#f2b33d", "#4b7be5", "#2fa58c", "#8f6ad8", "#e0735b", "#4aa3c8"];
/** An open task this long without a message is called stalled (minutes). */
const STALL_MIN = 10;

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
 *   current: Map<string, string>,
 *   expanded: string | null,
 *   now: number,
 *   onOpen: (id: string) => void,
 *   onExpand: (id: string | null) => void,
 * }} Overview
 */

/** The lane colour of each big task, and of each thread through its tree. @param {Overview} v */
export function laneColors(v) {
  const rows = campaigns(v.threads, v.current);
  /** @type {Map<string, string>} */
  const byRoot = new Map();
  rows.forEach((r, i) => {
    byRoot.set(r.thread.id, LANE_COLORS[i % LANE_COLORS.length] ?? "#999");
  });
  return { rows, byRoot };
}

/** A hex cell's label: the part after the last `-` (so `julian-core` and `julian-review` differ), 3 letters. @param {string} name */
export function cellLabel(name) {
  const tail = name.includes("-") ? (name.split("-").pop() ?? name) : name;
  return tail.slice(0, 3);
}

/** @param {string} status */
function chip(status) {
  return t("span", STATUS_TEXT[/** @type {keyof typeof STATUS_TEXT} */ (status)] ?? status, {
    className: `chip st-${status}`,
  });
}

/** @param {string} seat @param {Overview} v */
function where(seat, v) {
  const o = v.states.get(seat);
  return typeof o?.["device_name"] === "string" ? o["device_name"] : v.localDevice;
}

/**
 * @param {{ head: HTMLElement, lanes: HTMLElement, needs: HTMLElement, hive: HTMLElement,
 *   legend: HTMLElement }} target
 * @param {Overview} v
 */
export function renderOverview(target, v) {
  const { rows, byRoot } = laneColors(v);
  const seats = [...v.states.values()].filter((o) => "instance" in o);
  const busy = seats.filter((o) => o["state"] === "working" || o["state"] === "blocked").length;
  const open = rows.filter((r) => r.thread.status !== "done");
  const needs = [...v.threads.values()].filter((x) => x.status === "needs_you");
  const devices = new Set(
    seats.map((o) => (typeof o["device_name"] === "string" ? o["device_name"] : v.localDevice)),
  );
  target.head.replaceChildren(
    t("span", `${open.length} 件大事在进行`, { className: "stat" }),
    t("span", `${needs.length} 件等你`, { className: `stat${needs.length > 0 ? " hot" : ""}` }),
    t("span", `${busy} / ${seats.length} 个 Agent 在忙`, { className: "stat" }),
    t("span", `${devices.size} 台设备`, { className: "stat" }),
  );

  // The lanes.
  if (rows.length === 0) {
    target.lanes.replaceChildren(t("li", "这条 line 上还没有任务。", { className: "empty" }));
  } else {
    target.lanes.replaceChildren(...rows.map((r) => lane(r, byRoot.get(r.thread.id) ?? "#999", v)));
  }

  // What waits for you, across every task.
  if (needs.length === 0)
    target.needs.replaceChildren(t("li", "没有等你的事。", { className: "empty" }));
  else {
    target.needs.replaceChildren(
      ...needs.map((x) => {
        const li = h("li");
        const b = h("button", "need-row");
        b.type = "button";
        const q = [...x.messages].reverse().find((m) => recipient(m.subject)?.kind === "person");
        const blocked = x.assignees.find((a) => v.states.get(a)?.["state"] === "blocked");
        const who = q !== undefined ? String(q.from?.name) : (blocked ?? x.opener);
        const what =
          q !== undefined
            ? (q.body.split("\n")[0] ?? "")
            : String(v.states.get(blocked ?? "")?.["waiting_for"] ?? "需要你处理");
        const root = rootOf(v.threads, x.id);
        const stripe = h("i", "stripe");
        stripe.style.background = byRoot.get(root) ?? "#999";
        b.append(
          stripe,
          t("b", `${who} · ${where(who, v)}`),
          t("span", what),
          t("small", `属于「${clip(v.threads.get(root)?.title ?? x.title, 22)}」`),
        );
        b.addEventListener("click", () => v.onOpen(x.id));
        li.append(b);
        return li;
      }),
    );
  }

  renderHive(target.hive, target.legend, v, rows, byRoot);
}

/**
 * One big task: colour stripe, title, a bar with a segment per part, who is on it, what it
 * waits for; opened, its task map.
 * @param {ReturnType<typeof campaigns>[number]} r @param {string} color @param {Overview} v
 */
function lane(r, color, v) {
  const th = r.thread;
  const li = h("li", `lane${v.expanded === th.id ? " open" : ""}`);
  li.style.setProperty("--lane", color);
  const head = h("div", "lane-head");
  const title = h("button", "lane-title");
  title.type = "button";
  title.append(t("span", th.title));
  title.addEventListener("click", () => v.onExpand(v.expanded === th.id ? null : th.id));
  const mins = minutesSince(r.updated, v.now);
  const stalled = th.status !== "done" && th.status !== "needs_you" && mins >= STALL_MIN;
  const right = h("div", "lane-right");
  right.append(
    chip(th.status),
    t("span", stalled ? `${mins} 分钟没动静` : mins < 1 ? "刚刚" : `${mins} 分钟前`, {
      className: stalled ? "stall" : "ago",
    }),
  );
  head.append(title, right);

  const bar = h("div", "lane-bar");
  const parts = r.parts.length > 0 ? r.parts.map((p) => p.thread) : [th];
  for (const p of parts) {
    const seg = h("button", `seg st-${p.status}`);
    seg.type = "button";
    seg.title = visible(`${p.title} · ${STATUS_TEXT[p.status]}`);
    seg.addEventListener("click", () => v.onOpen(p.id));
    bar.append(seg);
  }

  const meta = h("div", "lane-meta");
  const c = r.count;
  const bits = r.parts.length === 0 ? ["没有拆分"] : [`${r.parts.length} 件`];
  if (c.done > 0) bits.push(`${c.done} 完成`);
  if (c.active > 0) bits.push(`${c.active} 进行中`);
  if (c.waiting > 0) bits.push(`${c.waiting} 等待`);
  if (c.needs_you > 0) bits.push(`${c.needs_you} 等你`);
  meta.append(t("span", `${bits.join(" · ")} · 由 ${th.opener} 发起`));
  const crew = h("span", "crew");
  for (const seat of r.seats.slice(0, 8)) {
    const tag = t("span", `${seat}`, {
      className: `crew-tag${r.busy.includes(seat) && ["working", "blocked"].includes(String(v.states.get(seat)?.["state"])) ? " busy" : ""}`,
    });
    tag.title = visible(`${seat} · ${where(seat, v)}`);
    crew.append(tag);
  }
  meta.append(crew);

  li.append(head, bar, meta);
  for (const w of r.waitingOn.slice(0, 2)) {
    const q = [...w.messages].reverse().find((m) => recipient(m.subject)?.kind === "person");
    const blocked = w.assignees.find((a) => v.states.get(a)?.["state"] === "blocked");
    const text =
      q !== undefined
        ? `${String(q.from?.name)} 问你：${q.body.split("\n")[0] ?? ""}`
        : `${blocked ?? w.opener} 在等你：${String(v.states.get(blocked ?? "")?.["waiting_for"] ?? "")}`;
    const call = h("button", "lane-call");
    call.type = "button";
    call.append(t("span", clip(text, 80)), t("b", "去处理 →"));
    call.addEventListener("click", () => v.onOpen(w.id));
    li.append(call);
  }
  if (v.expanded === th.id) li.append(taskMap(r, color, v));
  const more = h("div", "lane-foot");
  const toggle = t("button", v.expanded === th.id ? "收起任务图" : "展开任务图", {
    className: "btn-line",
  });
  toggle.addEventListener("click", () => v.onExpand(v.expanded === th.id ? null : th.id));
  const open = t("button", "打开对话", { className: "btn-line" });
  open.addEventListener("click", () => v.onOpen(th.id));
  more.append(...(r.parts.length > 0 ? [toggle] : []), open);
  li.append(more);
  return li;
}

/**
 * The task map: the split tree on the left (each part a row, indented by depth, its agent and
 * device), each part's span on a shared time axis on the right. Two open parts on the same
 * agent are tied with a dashed amber line; an agent also busy elsewhere is marked.
 * @param {ReturnType<typeof campaigns>[number]} r @param {string} color @param {Overview} v
 */
function taskMap(r, color, v) {
  const rows = [{ thread: r.thread, depth: 0 }, ...r.parts];
  const W = 1000;
  const RH = 46;
  const TREE = 430;
  const top = 26;
  const H = top + rows.length * RH + 8;
  const starts = rows.map((x) => Date.parse(x.thread.messages[0]?.ts ?? ""));
  const t0 = Math.min(...starts.filter((n) => !Number.isNaN(n)));
  const t1 = Math.max(v.now, t0 + 60_000);
  const tx = (/** @type {number} */ ms) => TREE + 20 + ((ms - t0) / (t1 - t0)) * (W - TREE - 40);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "tmap" });

  // The time axis.
  const axis = s("g", { class: "axis" });
  const span = t1 - t0;
  const step =
    [5, 10, 15, 30, 60, 120, 240].map((m) => m * 60_000).find((m) => span / m <= 6) ?? 480 * 60_000;
  for (let m = Math.ceil(t0 / step) * step; m <= t1; m += step) {
    const x = tx(m);
    axis.append(
      s("line", { x1: x, y1: top - 6, x2: x, y2: H - 4, class: "tick" }),
      s(
        "text",
        { x, y: top - 10, "text-anchor": "middle", class: "tlabel" },
        clock(new Date(m).toISOString()),
      ),
    );
  }
  axis.append(s("line", { x1: tx(v.now), y1: top - 6, x2: tx(v.now), y2: H - 4, class: "now" }));
  svg.append(axis);

  /** @type {Map<string, number>} */
  const yOf = new Map();
  rows.forEach((x, i) => {
    yOf.set(x.thread.id, top + i * RH + RH / 2);
  });

  // Tree edges.
  const edges = s("g", { class: "tedges" });
  for (const x of rows) {
    if (x.depth === 0) continue;
    const py = yOf.get(x.thread.parent ?? "");
    const y = yOf.get(x.thread.id);
    if (py === undefined || y === undefined) continue;
    const px = 14 + (x.depth - 1) * 22 + 6;
    const cx = 14 + x.depth * 22;
    edges.append(s("path", { d: `M${px} ${py + 8} V${y} H${cx}`, class: "tedge" }));
  }
  // Open parts sharing an agent.
  const openRows = rows.filter((x) => x.thread.status !== "done");
  for (let i = 0; i < openRows.length; i++) {
    for (let j = i + 1; j < openRows.length; j++) {
      const a = openRows[i];
      const b = openRows[j];
      if (a === undefined || b === undefined) continue;
      const shared = a.thread.assignees.filter((x) => b.thread.assignees.includes(x));
      if (shared.length === 0 || a.depth === 0 || b.depth === 0) continue;
      const ya = yOf.get(a.thread.id) ?? 0;
      const yb = yOf.get(b.thread.id) ?? 0;
      const x = TREE - 8;
      edges.append(
        s("path", {
          d: `M${x - 10} ${ya} C${x + 10} ${ya}, ${x + 10} ${yb}, ${x - 10} ${yb}`,
          class: "tshare",
        }),
      );
    }
  }
  svg.append(edges);

  // Rows: the part on the left, its span on the right.
  rows.forEach((x, i) => {
    const th = x.thread;
    const y = top + i * RH;
    const cy = y + RH / 2;
    const g = s("g", {
      class: `trow st-${th.status}${x.depth === 0 ? " root" : ""}`,
      tabindex: 0,
      role: "button",
    });
    const ix = 14 + x.depth * 22;
    const seat = th.assignees[th.assignees.length - 1] ?? th.opener;
    const elsewhere =
      th.status !== "done"
        ? th.assignees.filter(
            (a) =>
              v.current.get(a) !== undefined &&
              rootOf(v.threads, v.current.get(a) ?? "") !== r.thread.id,
          )
        : [];
    g.append(
      s("rect", { x: 0, y: y + 2, width: W, height: RH - 4, rx: 8, class: "tband" }),
      s("circle", { cx: ix + 6, cy, r: 4.5, class: "tdot" }),
      s(
        "text",
        { x: ix + 18, y: cy - 3, class: "ttitle" },
        clip(th.title, Math.max(10, (elsewhere.length > 0 ? 22 : 30) - x.depth * 3)),
      ),
      s(
        "text",
        { x: ix + 18, y: cy + 13, class: "tsub" },
        clip(`${seat} · ${where(seat, v)} · ${STATUS_TEXT[th.status]}`, 40),
      ),
    );
    if (elsewhere.length > 0) {
      g.append(
        s(
          "text",
          { x: TREE - 14, y: cy + 4, "text-anchor": "end", class: "telse" },
          `${elsewhere[0]} 也在做别的`,
        ),
      );
    }
    const a = Date.parse(th.messages[0]?.ts ?? "");
    const b = th.status === "done" ? Date.parse(th.updated) : v.now;
    if (!Number.isNaN(a)) {
      const x0 = tx(a);
      const x1 = Math.max(x0 + 6, tx(b));
      g.append(s("rect", { x: x0, y: cy - 7, width: x1 - x0, height: 14, rx: 7, class: "tspan" }));
      if (th.status !== "done") g.append(s("circle", { cx: x1, cy, r: 3, class: "thead" }));
    }
    g.addEventListener("click", () => v.onOpen(th.id));
    svg.append(g);
  });
  const wrap = h("div", "tmap-wrap");
  wrap.style.setProperty("--lane", color);
  wrap.append(svg);
  return wrap;
}

/**
 * The agents as a small hive per device: a cell per agent, filled with the colour of the big
 * task it is on (white when idle), red ring and `?` when it waits for a person.
 * @param {HTMLElement} target @param {HTMLElement} legend @param {Overview} v
 * @param {ReturnType<typeof campaigns>} rows @param {Map<string, string>} byRoot
 */
function renderHive(target, legend, v, rows, byRoot) {
  const topo = topology(v.states.values(), v.rules, v.localDevice);
  /** @type {{ name: string, seats: Record<string, unknown>[] }[]} */
  const groups = [];
  const add = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ o) => {
    let g = groups.find((x) => x.name === name);
    if (g === undefined) {
      g = { name, seats: [] };
      groups.push(g);
    }
    g.seats.push(o);
  };
  if (topo.hub?.obj) add(topo.hub.device ?? v.localDevice, topo.hub.obj);
  for (const p of topo.people)
    for (const d of p.devices)
      for (const o of d.seats) add(topo.team && p.user ? `${p.user} · ${d.name}` : d.name, o);
  const R = 17;
  const HW = Math.sqrt(3) * R;
  const PER = 4;
  const W = 300;
  const blocks = [];
  let y = 8;
  for (const g of groups) {
    const rowsN = Math.ceil(g.seats.length / PER);
    blocks.push({ g, y });
    y += 24 + rowsN * R * 1.55 + 18;
  }
  const svg = s("svg", { viewBox: `0 0 ${W} ${Math.max(y, 60)}`, class: "hive" });
  const hub = topo.hub?.name ?? null;
  for (const { g, y: gy } of blocks) {
    svg.append(
      s(
        "text",
        { x: 4, y: gy + 12, class: "hlabel" },
        `${clip(g.name, 26)} · ${g.seats.filter((o) => o["state"] === "working" || o["state"] === "blocked").length} 在忙`,
      ),
    );
    g.seats.forEach((o, i) => {
      const row = Math.floor(i / PER);
      const col = i % PER;
      const cx = 4 + HW / 2 + col * (HW + 4) + (row % 2) * (HW / 2 + 2);
      const cy = gy + 24 + R + row * R * 1.55;
      const name = String(o["seat"]);
      const th = v.current.get(name);
      const state = String(o["state"]);
      const color =
        th !== undefined && (state === "working" || state === "blocked")
          ? byRoot.get(rootOf(v.threads, th))
          : undefined;
      const pts = [0, 1, 2, 3, 4, 5]
        .map((k) => {
          const a = (Math.PI / 3) * k - Math.PI / 2;
          return `${(cx + R * Math.cos(a)).toFixed(1)},${(cy + R * Math.sin(a)).toFixed(1)}`;
        })
        .join(" ");
      const cell = s("g", {
        class: `hcell st-${state}${name === hub ? " hub" : ""}`,
        tabindex: 0,
        role: "button",
      });
      const poly = s("polygon", { points: pts, class: "hpoly" });
      if (color !== undefined) poly.style.fill = color;
      cell.append(
        s(
          "title",
          {},
          `${name} · ${state}${th !== undefined ? ` · ${v.threads.get(th)?.title ?? ""}` : ""}`,
        ),
        poly,
      );
      cell.append(
        s("text", { x: cx, y: cy + 4, "text-anchor": "middle", class: "hname" }, cellLabel(name)),
      );
      if (state === "blocked")
        cell.append(
          s("circle", { cx: cx + R * 0.72, cy: cy - R * 0.62, r: 6, class: "hq" }),
          s(
            "text",
            { x: cx + R * 0.72, y: cy - R * 0.62 + 3.5, "text-anchor": "middle", class: "hqt" },
            "?",
          ),
        );
      if (th !== undefined) cell.addEventListener("click", () => v.onOpen(th));
      svg.append(cell);
    });
  }
  target.replaceChildren(svg);
  legend.replaceChildren(
    ...rows
      .filter((r) => r.thread.status !== "done")
      .slice(0, 6)
      .map((r) => {
        const li = h("li");
        const dot = h("i", "ldot");
        dot.style.background = byRoot.get(r.thread.id) ?? "#999";
        li.append(dot, t("span", clip(r.thread.title, 40)));
        return li;
      }),
  );
}
