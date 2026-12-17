// batolin ui's page (4.13 `batolin ui`, "看到什么"; 0.2.1 "界面是人的控制台"): the lines and the
// current line; a line drawn as a graph (graph.js): the orchestrator (the rules' `star` hub) on
// top, the people and devices below it, the seats in their devices, live (status.follow), with
// the messages of the run log lighting up the bus between them; the decisions waiting for a
// person; a seat's details and queue (queue.list, fetched again on the run log's events and
// every 30 seconds); the run log, live and filtered (log.follow), with a message's body on
// demand; the accounts and hooks; doctor's checks by level; the rules in effect with their
// defaults marked. Every string from batolin's data goes in as text (text.js), never as HTML,
// SVG text included; the shapes are model.js's and graph.js's.

import { call, PROBLEM_TEXT, startSession } from "./boot.js";
import { renderRelations, renderRoster, renderTasks, renderThread } from "./collab.js";
import {
  clip,
  context,
  HUB_H,
  HUB_W,
  inbox,
  isSeat,
  layout,
  seatLines,
  stateClass,
  topology,
} from "./graph.js";
import {
  accountGroups,
  applyStatus,
  doctorGroups,
  latestOnly,
  lineChange,
  lineRows,
  logParams,
  logRow,
  queueRows,
  queueStale,
  refresher,
  rulesView,
  seatRow,
  statusView,
} from "./model.js";
import { renderOverview } from "./overview.js";
import { textElement, visible } from "./text.js";
import { buildThreads, campaigns, currentWork, recipient } from "./threads.js";

/** The run log rows kept on the page. */
const MAX_LOG_ROWS = 500;
/** How long a message lights up the bus (ms). */
const HOT_MS = 1800;
const SVG_NS = "http://www.w3.org/2000/svg";

/** @param {string} id */
function el(id) {
  return /** @type {HTMLElement} */ (document.getElementById(id));
}

/** @param {string} tag @param {unknown} text @param {{ multiline?: boolean, className?: string }} [o] */
const t = (tag, text, o) => textElement(document, tag, text, o);

const page = {
  credential: "",
  /** The session ended for good: no more requests, no reconnecting. */
  over: false,
  connected: false,
  /** @type {WebSocket | null} */
  ws: null,
  nextId: 1,
  /** The device's current line (local.status, then `line` events). */
  /** @type {string | null} */
  current: null,
  /** What this device is called in the graph (local.status's device name when it has one). */
  localDevice: "this device",
  /** The line shown. */
  /** @type {string | null} */
  line: null,
  status: statusView(),
  /** The rules in effect on the line shown (rules.show), for the orchestrator. */
  /** @type {Record<string, unknown> | null} */
  rules: null,
  /** @type {number | null} */
  statusId: null,
  /** The run log as filtered, for its view. */
  /** @type {number | null} */
  logId: null,
  /** The run log unfiltered, for the queue, the lines and the graph's traffic. */
  /** @type {number | null} */
  watchId: null,
  filters: { seat: "", subject: "" },
  /** The seat whose details and queue are shown. */
  /** @type {string | null} */
  queueSeat: null,
  /** @type {ReturnType<typeof refresher> | null} */
  queueRefresh: null,
  queueTickets: latestOnly(),
  /** Until when a device's trunk or a seat is lit, by key (`t:<device key>`, `s:<seat>`). */
  /** @type {Map<string, number>} */
  hot: new Map(),
  drawPending: false,
  /** The collaboration room: every message seen on the line (msg.get, unread kept unread). */
  /** @type {Map<string, import("./threads.js").Envelope>} */
  messages: new Map(),
  /** @type {Set<string>} */
  fetching: new Set(),
  /** @type {Map<string, import("./threads.js").Thread>} */
  threads: new Map(),
  /** The thread shown (null: a new task). */
  /** @type {string | null} */
  thread: null,
  /** Whether the person picked a thread (else the first one needing them is shown). */
  picked: false,
  view: "overview",
  /** The big task opened into its task map in the overview. */
  /** @type {string | null} */
  expanded: null,
  expandPicked: false,
  /** The person at this page (local.status's user; `you` when it has none). */
  me: "you",
  demo: false,
};

/** @param {string} text @param {"on" | "off" | ""} [tone] */
function say(text, tone = "") {
  const s = el("status");
  s.textContent = visible(text);
  s.className = `conn ${tone}`;
}

/** @param {string} text */
function end(text) {
  page.over = true;
  page.ws?.close();
  say(text, "off");
}

/**
 * A request of the read-only list; a 403 ends the session (run batolin ui again).
 * @param {string} op @param {Record<string, unknown>} [params] @param {string | null} [line]
 */
async function ask(op, params = {}, line = null) {
  const r = await call((u, o) => fetch(u, o), page.credential, op, params, line);
  if (!r.ok && r.status === 403) end(PROBLEM_TEXT.forbidden);
  return r;
}

/** @param {HTMLElement} target @param {{ ok: false, error: { code: string, message?: string } }} r */
function showError(target, r) {
  target.replaceChildren(
    t("p", `${r.error.code}${r.error.message ? `: ${r.error.message}` : ""}`, {
      className: "error",
    }),
  );
}

// --- lines --------------------------------------------------------------------------------------

async function loadLines() {
  const r = await ask("line.list");
  const target = el("lines");
  if (!r.ok) {
    showError(target, r);
    // The line shown is followed all the same; the list is asked again a little later.
    if (page.line === null && !page.over) selectLine(page.current ?? "default");
    if (r.status !== 403) setTimeout(() => page.connected && void loadLines(), 5000);
    return;
  }
  const rows = lineRows(/** @type {never} */ (r.result), page.current);
  target.replaceChildren(
    ...rows.map((row) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = row.line === page.line ? "selected" : "";
      b.title = visible(row.text);
      const meta = row.text
        .slice(row.line.length)
        .replace(/^ \(current\)/, "")
        .replace(/^: /, "");
      b.append(t("b", row.line), t("small", `${row.current ? "current · " : ""}${meta}`));
      b.addEventListener("click", () => selectLine(row.line));
      li.append(b);
      return li;
    }),
  );
  if (page.line === null) selectLine(page.current ?? "default");
}

/** @param {string} line */
function selectLine(line) {
  page.line = line;
  page.status = statusView();
  page.rules = null;
  page.queueSeat = null;
  page.hot.clear();
  page.messages = new Map();
  page.fetching = new Set();
  page.threads = new Map();
  page.thread = null;
  page.picked = false;
  page.expanded = null;
  page.expandPicked = false;
  el("line-name").textContent = visible(line);
  el("queue").replaceChildren();
  el("queue-name").textContent = "";
  el("seat-detail").replaceChildren();
  el("seat-hint").hidden = false;
  el("message").replaceChildren();
  draw();
  follow();
  void loadLines();
  void loadRules();
}

// --- live: status.follow and log.follow --------------------------------------------------------

/**
 * (Re)opens the streams of the line shown: its state objects, its run log as filtered, and its
 * run log unfiltered (the queue's, the lines' and the graph's events must not depend on the
 * filter).
 */
function follow() {
  const ws = page.ws;
  if (ws === null || !page.connected || page.line === null) return;
  for (const id of [page.statusId, page.watchId]) {
    if (id !== null) ws.send(JSON.stringify({ unfollow: id }));
  }
  page.statusId = page.nextId++;
  page.watchId = page.nextId++;
  page.status = statusView();
  draw();
  ws.send(
    JSON.stringify({ follow: "status.follow", id: page.statusId, line: page.line, params: {} }),
  );
  ws.send(JSON.stringify({ follow: "log.follow", id: page.watchId, line: page.line, params: {} }));
  followLog();
}

/** (Re)opens the run log as filtered. */
function followLog() {
  const ws = page.ws;
  if (ws === null || !page.connected || page.line === null) return;
  if (page.logId !== null) ws.send(JSON.stringify({ unfollow: page.logId }));
  page.logId = page.nextId++;
  el("log").replaceChildren();
  ws.send(
    JSON.stringify({
      follow: "log.follow",
      id: page.logId,
      line: page.line,
      params: logParams(page.filters),
    }),
  );
}

/** @param {Record<string, unknown>} m */
function onPush(m) {
  const event = /** @type {Record<string, unknown>} */ (m["event"] ?? {});
  if (m["type"] === "event" && m["id"] === page.statusId) {
    if (applyStatus(page.status, event)) {
      draw();
      if (page.queueSeat !== null) renderDetail();
    }
    return;
  }
  if (m["type"] === "event" && m["id"] === page.watchId) {
    if (queueStale(event, page.queueSeat)) page.queueRefresh?.soon();
    const record = /** @type {Record<string, unknown> | undefined} */ (event["record"]);
    if (record === undefined) return;
    traffic(record);
    if (typeof record["message_id"] === "string") void fetchMessage(record["message_id"]);
    const change = lineChange(record);
    if (change.current !== undefined) page.current = change.current;
    if (change.refetch) void loadLines();
    return;
  }
  if (m["type"] === "event" && m["id"] === page.logId) {
    const record = /** @type {Record<string, unknown> | undefined} */ (event["record"]);
    if (record !== undefined) addLogRow(record);
    return;
  }
  const ours = [page.statusId, page.logId, page.watchId];
  if (m["type"] === "ended" && ours.includes(/** @type {number} */ (m["id"]))) {
    const error = /** @type {{ code?: string } | undefined} */ (m["error"]);
    say(
      `A live view ended (${error?.code ?? String(m["reason"])}); choose the line again to restart it.`,
      "off",
    );
  }
}

// --- the graph ---------------------------------------------------------------------------------

/** A message between seats lights up both ends and the trunks of their devices. @param {Record<string, unknown>} r */
function traffic(r) {
  if (r["type"] !== "accepted" && r["type"] !== "handed") return;
  const from = /** @type {{ name?: unknown } | undefined} */ (r["from"]);
  const names = [from?.name, r["seat"]].filter((n) => typeof n === "string");
  if (names.length === 0) return;
  const until = Date.now() + HOT_MS;
  const topo = currentTopology();
  for (const name of names) {
    page.hot.set(`s:${name}`, until);
    for (const p of topo.people) {
      for (const d of p.devices) {
        if (d.seats.some((s) => s["seat"] === name)) {
          page.hot.set(`t:${d.key}`, until);
          page.hot.set(`t:band:${d.user ?? ""}`, until);
        }
      }
    }
  }
  draw();
  setTimeout(draw, HOT_MS + 50);
}

function currentTopology() {
  return topology(page.status.objects.values(), page.rules, page.localDevice);
}

/** @param {string} key */
function isHot(key) {
  const until = page.hot.get(key);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  page.hot.delete(key);
  return false;
}

/** Draws once per frame, however many changes come meanwhile. */
function draw() {
  if (page.drawPending) return;
  page.drawPending = true;
  requestAnimationFrame(() => {
    page.drawPending = false;
    if (page.view === "topo") renderGraph();
    renderInbox();
    renderCollab();
  });
}

// --- the collaboration room --------------------------------------------------------------------

/** One message, fetched once, without marking it read (4.12 `mark_read`). @param {string} id */
async function fetchMessage(id) {
  if (page.messages.has(id) || page.fetching.has(id)) return;
  page.fetching.add(id);
  const line = page.line;
  const r = await ask("msg.get", { message_id: id, mark_read: false }, line);
  page.fetching.delete(id);
  if (!r.ok || page.line !== line) return;
  const m = /** @type {Record<string, unknown>} */ (r.result);
  page.messages.set(id, {
    id,
    ts: String(m["ts"] ?? ""),
    subject: String(m["subject"] ?? ""),
    from: /** @type {{ kind?: string, name?: string }} */ (m["from"] ?? {}),
    reply_to: typeof m["reply_to"] === "string" ? m["reply_to"] : null,
    refs: Array.isArray(m["refs"]) ? m["refs"].filter((x) => typeof x === "string") : [],
    body: typeof m["body"] === "string" ? m["body"] : "",
  });
  draw();
}

function collabView() {
  return {
    threads: page.threads,
    states: page.status.objects,
    rules: page.rules,
    localDevice: page.localDevice,
    me: page.me,
    selected: page.thread,
    demo: page.demo,
    onSelect: (/** @type {string | null} */ id) => selectThread(id, true),
    onClear: (/** @type {string} */ seat) => void clearSeat(seat),
  };
}

function renderCollab() {
  page.threads = buildThreads(page.messages.values(), page.status.objects);
  // Until the person picks one, show what needs them, else what moved last.
  if (!page.picked) {
    const all = [...page.threads.values()];
    const pick =
      all.find((x) => x.status === "needs_you") ??
      all
        .filter((x) => x.status === "active")
        .sort((a, b) => b.updated.localeCompare(a.updated))[0];
    page.thread = pick?.id ?? null;
  }
  const v = collabView();
  const sorted = [...page.messages.values()].sort((a, b) => a.ts.localeCompare(b.ts));
  const threadOf = new Map();
  for (const th of page.threads.values()) for (const m of th.messages) threadOf.set(m.id, th.id);
  renderTasks(el("tasks"), v);
  const current = currentWork(sorted, threadOf);
  renderRoster(el("roster"), v, current);
  if (page.view === "overview") {
    renderOverview(
      {
        head: el("ov-stats"),
        lanes: el("ov-lanes"),
        needs: el("ov-needs"),
        hive: el("ov-hive"),
        legend: el("ov-legend"),
      },
      {
        threads: page.threads,
        states: page.status.objects,
        rules: page.rules,
        localDevice: page.localDevice,
        current,
        expanded: page.expandPicked
          ? page.expanded
          : (campaigns(page.threads, current).find((r) => r.parts.length > 0)?.thread.id ?? null),
        now: Date.now(),
        onOpen: (id) => {
          showView("collab");
          selectThread(id, true);
        },
        onExpand: (id) => {
          page.expanded = id;
          page.expandPicked = true;
          draw();
        },
      },
    );
  }
  const body = el("thread-body");
  const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  const keep = body.scrollTop;
  const changed = body.dataset["thread"] !== String(page.thread);
  renderThread({ head: el("thread-head"), body }, v);
  body.dataset["thread"] = String(page.thread);
  body.scrollTop = atBottom || changed ? body.scrollHeight : keep;
  renderRelations({ map: el("rel-map"), list: el("rel-list"), people: el("participants") }, v);
  renderComposer();
  const needs = [...page.threads.values()].filter((x) => x.status === "needs_you");
  const pill = el("needs-pill");
  pill.hidden = needs.length === 0;
  pill.textContent = `${needs.length} 件事等你处理`;
  document.title = needs.length > 0 ? `(${needs.length}) batolin` : "batolin";
}

/** @param {string | null} id @param {boolean} picked */
function selectThread(id, picked) {
  page.thread = id;
  page.picked = picked;
  el("composer-note").textContent = "";
  el("composer-note").className = "hint";
  lastTarget = "";
  draw();
}

let lastTarget = "";

/** Who the composer sends to: the thread's members, the orchestrator first; who asked last by default. */
function renderComposer() {
  const select = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const hub = topologyHub();
  const th = page.thread === null ? undefined : page.threads.get(page.thread);
  const seats = [...page.status.objects.values()]
    .filter((o) => isSeat(o))
    .map((o) => String(o["seat"]));
  /** @type {string[]} */
  let options = [];
  let preferred = hub ?? seats[0] ?? "";
  if (th === undefined) options = hub === null ? seats : [hub, ...seats.filter((x) => x !== hub)];
  else {
    const inThread = th.participants.filter((p) => seats.includes(p));
    options = [...new Set([...inThread, ...(hub === null ? [] : [hub]), ...seats])];
    // Answer whoever asked you last; else whoever worked on it last.
    const asked = [...th.messages].reverse().find((m) => recipient(m.subject)?.kind === "person");
    const lastSeat = [...th.messages]
      .reverse()
      .map((m) => recipient(m.subject))
      .find((r) => r?.kind === "seat");
    preferred = asked !== undefined ? String(asked.from?.name) : (lastSeat?.name ?? preferred);
  }
  const key = JSON.stringify([page.thread, options]);
  if (key !== lastTarget) {
    lastTarget = key;
    select.replaceChildren(
      ...options.map((name) => {
        const o = document.createElement("option");
        o.value = name;
        o.textContent = visible(name === hub ? `${name}（总控）` : name);
        return o;
      }),
    );
    if (options.includes(preferred)) select.value = preferred;
  }
  el("composer-mode").textContent = th === undefined ? "· 新任务" : "· 回复到这个任务";
}

async function sendFromComposer() {
  const select = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const text = /** @type {HTMLTextAreaElement} */ (el("composer-text"));
  const note = el("composer-note");
  const body = text.value.trim();
  if (body === "" || select.value === "") return;
  const th = page.thread === null ? undefined : page.threads.get(page.thread);
  // Into the thread: reply to its latest message that the target took part in, else its latest.
  let replyTo = null;
  if (th !== undefined) {
    const rev = [...th.messages].reverse();
    const theirs = rev.find(
      (m) => m.from?.name === select.value || recipient(m.subject)?.name === select.value,
    );
    replyTo = (theirs ?? rev[0])?.id ?? null;
  }
  note.textContent = "发送中…";
  note.className = "hint";
  const r = await ask(
    "msg.publish",
    { subject: `seat.${select.value}`, body, reply_to: replyTo, refs: [] },
    page.line,
  );
  if (!r.ok) {
    note.className = "hint error";
    note.textContent =
      r.error.code === "not_allowed"
        ? "这个 batolin 还不接受人发的消息（需要协议新增「人」发件方，见 docs/zh-CN/process/decisions/0033-collab-room.md）。"
        : `没发出去：${r.error.code}${r.error.message ? ` · ${r.error.message}` : ""}`;
    return;
  }
  text.value = "";
  note.textContent = `已发给 ${select.value}`;
  const id = /** @type {{ id?: unknown }} */ (r.result).id;
  if (th === undefined && typeof id === "string") selectThread(id, true);
}

/** @param {string} seat */
async function clearSeat(seat) {
  const r = await ask("seat.clear", { seat }, page.line);
  if (!r.ok) {
    const note = el("composer-note");
    note.className = "hint error";
    note.textContent = `没清掉：${r.error.code}`;
  }
}

/** @param {string} view */
function showView(view) {
  page.view = view;
  for (const b of document.querySelectorAll(".views button")) {
    b.classList.toggle("selected", /** @type {HTMLElement} */ (b).dataset["view"] === view);
  }
  el("view-overview").hidden = view !== "overview";
  el("view-collab").hidden = view !== "collab";
  el("view-topo").hidden = view !== "topo";
  el("view-dev").hidden = view !== "dev";
  draw();
}

/**
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 * @param {unknown} [text]
 */
function s(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = visible(text);
  return node;
}

/** A `+` tick at (x, y). @param {number} x @param {number} y */
function tick(x, y) {
  const g = s("g");
  g.append(
    s("line", { x1: x - 4, y1: y, x2: x + 4, y2: y, class: "g-tick" }),
    s("line", { x1: x, y1: y - 4, x2: x, y2: y + 4, class: "g-tick" }),
  );
  return g;
}

/** A small pill with `text`, its right edge at x. @param {number} xr @param {number} y @param {string} text */
function pill(xr, y, text) {
  const w = Math.max(30, text.length * 6.6 + 14);
  const g = s("g");
  g.append(
    s("rect", { x: xr - w, y: y - 11, width: w, height: 18, rx: 9, class: "pill-bg" }),
    s("text", { x: xr - w / 2, y: y + 2, "text-anchor": "middle", class: "pill" }, text),
  );
  return g;
}

function renderGraph() {
  const target = el("graph");
  const topo = currentTopology();
  const width = Math.max(target.clientWidth, 760);
  const L = layout(topo, width);
  const svg = s("svg", {
    viewBox: `0 0 ${L.width} ${L.height}`,
    role: "img",
    "aria-label": `Line ${page.line ?? ""}`,
  });
  svg.append(glows());

  // The bus: the trunk down from the orchestrator to every device frame.
  const bus = s("g");
  const dashed = topo.hub === null || topo.hub.obj === null;
  for (const tr of L.trunks) {
    const cls = `g-bus${dashed ? " dashed" : ""}${isHot(`t:${tr.key}`) ? " hot" : ""}`;
    bus.append(s("path", { d: tr.d, class: cls }));
  }
  for (const f of L.feeds) bus.append(s("path", { d: f.d, class: "g-feed" }));
  if (L.trunks.length > 0) {
    bus.append(s("circle", { cx: L.hub.x + L.hub.w / 2, cy: L.busY, r: 3.5, class: "g-joint" }));
  }
  svg.append(bus);

  // People (a team line) and their devices.
  for (const b of L.bands) {
    const g = s("g");
    g.append(
      s("rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx: 20, class: "g-band" }),
      s("text", { x: b.x + 16, y: b.y + 24, class: "g-band-label" }, "PERSON"),
      s("text", { x: b.x + 76, y: b.y + 25, class: "g-band-user" }, b.user),
    );
    svg.append(g);
  }
  for (const f of L.frames) {
    const g = s("g");
    g.append(
      s("rect", {
        x: f.x,
        y: f.y,
        width: f.w,
        height: f.h,
        rx: 16,
        class: `g-frame${f.local ? " local" : ""}`,
      }),
      s("line", {
        x1: f.x + 12,
        y1: f.y + 30,
        x2: f.x + f.w - 12,
        y2: f.y + 30,
        class: "g-hairline",
      }),
      s("text", { x: f.x + 16, y: f.y + 20, class: "g-frame-label" }, "DEVICE"),
      s("text", { x: f.x + 70, y: f.y + 20.5, class: "g-frame-name" }, clip(f.name, 26)),
      tick(f.x, f.y),
      tick(f.x + f.w, f.y),
      tick(f.x, f.y + f.h),
      tick(f.x + f.w, f.y + f.h),
    );
    if (f.local) {
      const w = 88;
      g.append(
        s("rect", {
          x: f.x + f.w - w - 12,
          y: f.y + 9,
          width: w,
          height: 16,
          rx: 8,
          class: "g-tag-bg",
        }),
        s(
          "text",
          { x: f.x + f.w - 12 - w / 2, y: f.y + 20.5, "text-anchor": "middle", class: "g-tag" },
          "THIS DEVICE",
        ),
      );
    }
    if (f.seats.length === 0) {
      const hubHere = topo.hub?.device === f.name;
      g.append(
        s(
          "text",
          { x: f.x + 18, y: f.y + 70, class: "g-frame-label" },
          hubHere ? "RUNS THE ORCHESTRATOR" : "NO SEATS",
        ),
      );
    }
    for (const seat of f.seats) g.append(seatNode(seat, topo.managers.has(seat.name)));
    svg.append(g);
  }

  // Sources and the orchestrator, last: on top of the bus.
  for (const src of L.sources) {
    const g = s("g", { class: `g-source ${stateClass(src.obj["state"])}` });
    g.append(
      s("rect", { x: src.x, y: src.y, width: src.w, height: src.h, rx: 10, class: "box" }),
      s("circle", { cx: src.x + 14, cy: src.y + src.h / 2, r: 3.5, class: "dotc" }),
      s("text", { x: src.x + 26, y: src.y + 15, class: "k" }, "SOURCE"),
      s("text", { x: src.x + 26, y: src.y + 29, class: "name" }, clip(src.name, 20)),
    );
    svg.append(g);
  }
  svg.append(hubNode(L.hub, topo));

  if (topo.seats === 0 && L.sources.length === 0) {
    svg.append(
      s(
        "text",
        { x: L.width / 2, y: L.busY + 70, "text-anchor": "middle", class: "g-empty" },
        "No seats or sources on this line yet.",
      ),
    );
  }
  target.replaceChildren(svg);

  // The line's one-line summary.
  const devices = topo.people.reduce((a, p) => a + p.devices.length, 0);
  const people = topo.team ? `${topo.people.length} people · ` : "";
  const orch =
    topo.hub === null
      ? "no orchestrator"
      : `orchestrated by ${topo.hub.name}${topo.hub.obj === null ? " (not seen yet)" : ""}`;
  el("line-meta").textContent = visible(
    `${people}${devices} device${devices === 1 ? "" : "s"} · ${topo.seats} seat${topo.seats === 1 ? "" : "s"} · ${topo.sources.length} source${topo.sources.length === 1 ? "" : "s"} · ${orch}`,
  );
}

/** @param {import("./graph.js").SeatBox} b @param {boolean} manager */
function seatNode(b, manager) {
  const o = b.obj;
  const st = stateClass(o["state"]);
  const sel = page.queueSeat === b.name ? " selected" : "";
  const ping = isHot(`s:${b.name}`) ? " ping" : "";
  const g = s("g", { class: `g-node ${st}${sel}${ping}`, tabindex: 0, role: "button" });
  const { sub, meta } = seatLines(o);
  g.append(
    s("rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx: 12, class: "box" }),
    s("rect", { x: b.x, y: b.y + 12, width: 3, height: b.h - 24, rx: 1.5, class: "bar" }),
    s("circle", { cx: b.x + 18, cy: b.y + 21, r: 3, class: "pulse" }),
    s("circle", { cx: b.x + 18, cy: b.y + 21, r: 3.2, class: "bar" }),
    s("text", { x: b.x + 28, y: b.y + 25, class: "name" }, clip(b.name, 15)),
    s("text", { x: b.x + 14, y: b.y + 44, class: "sub" }, clip(sub, 32)),
    s("text", { x: b.x + 14, y: b.y + 61, class: "meta" }, clip(meta, 27)),
    pill(b.x + b.w - 10, b.y + 20, String(o["state"] ?? "unknown")),
  );
  const ctx = context(o);
  if (ctx !== null) {
    const w = b.w - 28;
    g.append(
      s("rect", { x: b.x + 14, y: b.y + b.h - 7, width: w, height: 2.5, rx: 1.25, class: "track" }),
      s("rect", {
        x: b.x + 14,
        y: b.y + b.h - 7,
        width: Math.max(2, w * ctx),
        height: 2.5,
        rx: 1.25,
        class: "fill",
      }),
    );
  }
  if (manager)
    g.append(
      s("text", { x: b.x + b.w - 10, y: b.y + 44, "text-anchor": "end", class: "mgr" }, "MANAGER"),
    );
  if (st === "blocked") {
    g.append(
      s("rect", { x: b.x + 12, y: b.y - 8, width: 70, height: 16, rx: 8, class: "g-flag" }),
      s(
        "text",
        { x: b.x + 47, y: b.y + 3.5, "text-anchor": "middle", class: "g-flag-text" },
        "NEEDS YOU",
      ),
    );
  }
  const open = () => showQueue(b.name);
  g.addEventListener("click", open);
  g.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") open();
  });
  return g;
}

/** The orchestrator card's two washes: amber from the top right, blue from the top left. */
function glows() {
  const defs = s("defs");
  /** @param {string} id @param {string} cx @param {string} color @param {string} end */
  const radial = (id, cx, color, end) => {
    const g = s("radialGradient", { id, cx, cy: "0%", r: "95%", fx: cx, fy: "0%" });
    g.append(
      s("stop", { offset: "0%", "stop-color": color, "stop-opacity": "0.30" }),
      s("stop", { offset: "70%", "stop-color": end, "stop-opacity": "1" }),
    );
    return g;
  };
  const blue = s("radialGradient", { id: "hubBlue", cx: "14%", cy: "0%", r: "70%" });
  blue.append(
    s("stop", { offset: "0%", "stop-color": "#7cc4f8", "stop-opacity": "0.22" }),
    s("stop", { offset: "100%", "stop-color": "#7cc4f8", "stop-opacity": "0" }),
  );
  defs.append(radial("hubGlow", "78%", "#f6c85f", "#ffffff"), blue);
  return defs;
}

/**
 * The orchestrator's node: a dark console when the rules name a hub, an empty dashed slot when
 * they do not.
 * @param {import("./graph.js").Layout["hub"]} h @param {import("./graph.js").Topology} topo
 */
function hubNode(h, topo) {
  if (topo.hub === null) {
    const g = s("g", { class: "g-hub-empty" });
    g.append(
      s("rect", { x: h.x, y: h.y, width: HUB_W, height: HUB_H, rx: 16, class: "box" }),
      s("text", { x: h.x + 18, y: h.y + 24, class: "k" }, "ORCHESTRATOR"),
      s("text", { x: h.x + 18, y: h.y + 50, class: "name" }, "No orchestrator on this line"),
      s("text", { x: h.x + 18, y: h.y + 72, class: "sub" }, 'rules: "star": { "hub": "<seat>" }'),
      tick(h.x, h.y),
      tick(h.x + HUB_W, h.y),
      tick(h.x, h.y + HUB_H),
      tick(h.x + HUB_W, h.y + HUB_H),
    );
    return g;
  }
  const o = h.obj;
  const st = o === null ? "unknown" : stateClass(o["state"]);
  const sel = page.queueSeat === topo.hub.name ? " selected" : "";
  const ping = isHot(`s:${topo.hub.name}`) ? " ping" : "";
  const g = s("g", { class: `g-hub ${st}${sel}${ping}`, tabindex: 0, role: "button" });
  const where = o === null ? "not seen yet" : `on ${topo.hub.device ?? "this device"}`;
  const host = o === null ? "" : `${String(o["host"] ?? "-")} · `;
  g.append(
    s("rect", {
      x: h.x - 4,
      y: h.y - 4,
      width: HUB_W + 8,
      height: HUB_H + 8,
      rx: 20,
      class: "halo",
    }),
    s("rect", { x: h.x, y: h.y, width: HUB_W, height: HUB_H, rx: 16, class: "box" }),
    s("rect", {
      x: h.x + 1,
      y: h.y + 1,
      width: HUB_W - 2,
      height: HUB_H - 2,
      rx: 15,
      fill: "url(#hubBlue)",
      "pointer-events": "none",
    }),
    s("text", { x: h.x + 18, y: h.y + 24, class: "k" }, "ORCHESTRATOR · STAR HUB"),
    s("text", { x: h.x + 18, y: h.y + 54, class: "name" }, clip(topo.hub.name, 18)),
    s("text", { x: h.x + 18, y: h.y + 76, class: "sub" }, clip(`${host}${where}`, 38)),
    pill(h.x + HUB_W - 14, h.y + 22, o === null ? "unknown" : String(o["state"] ?? "unknown")),
  );
  const open = () => showQueue(/** @type {string} */ (topo.hub?.name));
  g.addEventListener("click", open);
  g.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") open();
  });
  return g;
}

function renderInbox() {
  const rows = inbox(page.status.objects.values());
  const count = el("inbox-count");
  count.textContent = String(rows.length);
  count.className = `count${rows.length > 0 ? " hot" : ""}`;
  document.title = rows.length > 0 ? `(${rows.length}) batolin` : "batolin";
  const target = el("inbox");
  if (rows.length === 0) {
    target.replaceChildren(t("li", "Nothing is waiting for you.", { className: "empty" }));
    return;
  }
  target.replaceChildren(
    ...rows.map((row) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.append(
        t("span", row.kind, { className: "kind" }),
        t("b", row.seat),
        t("span", row.what),
        t("small", `on ${row.where}`),
      );
      b.addEventListener("click", () => showQueue(row.seat));
      li.append(b);
      return li;
    }),
  );
}

// --- the run log -------------------------------------------------------------------------------

/** @param {Record<string, unknown>} record */
function addLogRow(record) {
  const row = logRow(record);
  const li = document.createElement("li");
  li.append(t("time", row.ts.replace(/^.*T/, "").replace(/\..*$/, "")));
  if (row.messageId !== null) {
    const b = t("button", row.text);
    const id = row.messageId;
    b.addEventListener("click", () => void showMessage(id));
    li.append(b);
  } else li.append(t("span", row.text));
  const log = el("log");
  log.prepend(li);
  while (log.childElementCount > MAX_LOG_ROWS) log.lastElementChild?.remove();
}

/** @param {string} id */
async function showMessage(id) {
  const target = el("message");
  const r = await ask("msg.get", { message_id: id }, page.line);
  if (!r.ok) return showError(target, r);
  const m = /** @type {Record<string, unknown>} */ (r.result);
  target.replaceChildren(
    t("h3", `message ${id}`),
    t("pre", JSON.stringify({ ...m, body: undefined }, null, 2), { multiline: true }),
    t("pre", m["body"] ?? "", { multiline: true, className: "body" }),
  );
}

// --- a seat: details and queue -----------------------------------------------------------------

/** @param {string} seat */
function showQueue(seat) {
  page.queueSeat = seat;
  el("queue-name").textContent = visible(seat);
  el("seat-hint").hidden = true;
  renderDetail();
  draw();
  void loadQueue();
}

function renderDetail() {
  const target = el("seat-detail");
  const seat = page.queueSeat;
  const o = seat === null ? undefined : page.status.objects.get(seat);
  if (o === undefined) {
    target.replaceChildren(t("dt", "state"), t("dd", "not seen on this line"));
    return;
  }
  const row = seatRow(o);
  const cells = row.cells.filter(([, v]) => v !== "-");
  const device = typeof o["device_name"] === "string" ? o["device_name"] : page.localDevice;
  cells.splice(1, 0, ["device", device]);
  if (typeof o["user"] === "string") cells.splice(2, 0, ["person", o["user"]]);
  const ctx = isSeat(o) ? context(o) : null;
  if (ctx !== null) cells.push(["context", `${Math.round(ctx * 100)}% used`]);
  if (page.rules !== null && topologyHub() === seat)
    cells.unshift(["role", "orchestrator (star hub)"]);
  target.replaceChildren(...cells.flatMap(([k, v]) => [t("dt", k), t("dd", v)]));
}

function topologyHub() {
  const star = /** @type {{ hub?: unknown } | undefined} */ (page.rules?.["star"]);
  return typeof star?.hub === "string" ? star.hub : null;
}

/** The queue shown: its line and seat, as one key. */
function queueKey() {
  return JSON.stringify([page.line, page.queueSeat]);
}

async function loadQueue() {
  const seat = page.queueSeat;
  if (seat === null || !page.connected) return;
  const target = el("queue");
  // Only the latest answer, for the line and seat still shown, is drawn.
  const ticket = page.queueTickets.begin(queueKey());
  const r = await ask("queue.list", { seat }, page.line);
  if (!page.queueTickets.current(ticket, queueKey())) return;
  if (!r.ok) return showError(target, r);
  const rows = queueRows(/** @type {never} */ (r.result));
  if (rows.length === 0) {
    target.replaceChildren(t("li", "Nothing queued.", { className: "empty" }));
    return;
  }
  target.replaceChildren(
    ...rows.map((row) => {
      const li = document.createElement("li");
      const b = t("button", row.text);
      const id = row.messageId;
      if (id !== null) b.addEventListener("click", () => void showMessage(id));
      li.append(b);
      return li;
    }),
  );
}

// --- accounts, doctor, rules -------------------------------------------------------------------

async function loadAccounts() {
  const target = el("accounts");
  const r = await ask("account.list");
  if (!r.ok) return showError(target, r);
  const nodes = [];
  for (const [host, rows] of accountGroups(/** @type {never} */ (r.result))) {
    const ul = document.createElement("ul");
    for (const row of rows) ul.append(t("li", row));
    nodes.push(t("h3", host), ul);
  }
  target.replaceChildren(...(nodes.length > 0 ? nodes : [t("p", "No accounts.")]));
}

async function loadDoctor() {
  const target = el("doctor");
  target.replaceChildren(t("p", "Checking…", { className: "hint" }));
  const r = await ask("doctor");
  if (!r.ok) return showError(target, r);
  const groups = doctorGroups(/** @type {never} */ (r.result));
  const nodes = [];
  for (const level of /** @type {const} */ (["error", "warning", "info"])) {
    nodes.push(t("h3", `${level} (${groups[level].length})`, { className: level }));
    const ul = document.createElement("ul");
    for (const c of groups[level]) ul.append(t("li", `${c.code}: ${c.message}`));
    nodes.push(ul);
  }
  target.replaceChildren(...nodes);
}

async function loadRules() {
  const target = el("rules");
  const line = page.line;
  if (line === null) return;
  const r = await ask("rules.show", { line });
  if (page.line !== line) return;
  if (!r.ok) return showError(target, r);
  const shown = /** @type {{ rules: Record<string, unknown> | null }} */ (r.result);
  page.rules = shown.rules;
  draw();
  if (page.queueSeat !== null) renderDetail();
  const v = rulesView(/** @type {never} */ (r.result));
  const ul = document.createElement("ul");
  for (const u of v.unwritten) ul.append(t("li", u));
  target.replaceChildren(t("h3", v.heading), t("pre", v.json, { multiline: true }), ul);
}

// --- the connection ----------------------------------------------------------------------------

const STATE_TEXT = {
  connected: "Connected to batolin.",
  disconnected: "Disconnected from batolin's local process; reconnecting…",
  disabled: "batolin is disabled (batolin uninstall). batolin start enables it again.",
};

/** @param {string} state */
async function onState(state) {
  say(
    STATE_TEXT[/** @type {keyof typeof STATE_TEXT} */ (state)] ?? state,
    state === "connected" ? "on" : "off",
  );
  const was = page.connected;
  page.connected = state === "connected";
  if (!page.connected || was) return;
  const local = await ask("local.status");
  if (local.ok) {
    const result =
      /** @type {{ current_line: string | null, device_name?: unknown, user?: unknown, version?: unknown }} */ (
        local.result
      );
    page.current = result.current_line;
    if (typeof result.user === "string" && result.user !== "") page.me = result.user;
    page.demo = typeof result.version === "string" && result.version.includes("demo");
    if (typeof result.device_name === "string" && result.device_name !== "") {
      page.localDevice = result.device_name;
    }
  }
  await loadLines();
  follow();
  void loadQueue();
  void loadAccounts();
  void loadDoctor();
}

/** The WebSocket to batolin ui, opened again with a growing delay when it closes. @param {number} delay */
function connect(delay) {
  if (page.over) return;
  const url = new URL("ws", location.href);
  url.protocol = "ws:";
  const ws = new WebSocket(url.href);
  page.ws = ws;
  ws.addEventListener("open", () => ws.send(JSON.stringify({ auth: page.credential })));
  ws.addEventListener("message", (e) => {
    /** @type {Record<string, unknown>} */
    let m;
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (m["type"] === "ready" || m["type"] === "state") {
      delay = 1000;
      void onState(String(m["state"]));
    } else if (m["type"] === "revoked") end(PROBLEM_TEXT.forbidden);
    else onPush(m);
  });
  ws.addEventListener("close", () => {
    page.ws = null;
    page.connected = false;
    page.statusId = null;
    page.logId = null;
    page.watchId = null;
    if (page.over) return;
    say("Disconnected from batolin ui; reconnecting…", "off");
    setTimeout(() => connect(Math.min(delay * 2, 30_000)), delay);
  });
}

function wire() {
  const form = /** @type {HTMLFormElement} */ (el("log-filter"));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(form);
    page.filters = {
      seat: String(data.get("seat") ?? ""),
      subject: String(data.get("subject") ?? ""),
    };
    followLog();
  });
  el("doctor-again").addEventListener("click", () => void loadDoctor());
  el("accounts-again").addEventListener("click", () => void loadAccounts());
  page.queueRefresh = refresher(
    {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(/** @type {number} */ (h)),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (h) => clearInterval(/** @type {number} */ (h)),
    },
    () => void loadQueue(),
  );
  let resize = 0;
  // Ages and stalls in the overview move with the clock.
  setInterval(() => page.view === "overview" && draw(), 30_000);
  window.addEventListener("resize", () => {
    clearTimeout(resize);
    resize = window.setTimeout(draw, 120);
  });
  for (const b of document.querySelectorAll(".views button")) {
    b.addEventListener("click", () =>
      showView(String(/** @type {HTMLElement} */ (b).dataset["view"])),
    );
  }
  el("new-task").addEventListener("click", () => {
    selectThread(null, true);
    el("composer-text").focus();
  });
  el("needs-pill").addEventListener("click", () => {
    const first = [...page.threads.values()].find((x) => x.status === "needs_you");
    showView("collab");
    if (first !== undefined) selectThread(first.id, true);
  });
  const composer = /** @type {HTMLFormElement} */ (el("composer"));
  composer.addEventListener("submit", (e) => {
    e.preventDefault();
    void sendFromComposer();
  });
  el("composer-text").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void sendFromComposer();
    }
  });
}

async function main() {
  const started = await startSession({
    location,
    history,
    sessionStorage,
    navigator,
    fetch: (u, o) => fetch(u, o),
  });
  if ("problem" in started) return end(PROBLEM_TEXT[started.problem]);
  page.credential = started.credential;
  // A 403 from the first request: the credential kept by this tab is from another run.
  const first = await ask("local.status");
  if (!first.ok && first.status === 403) return;
  wire();
  draw();
  connect(1000);
}

void main();
