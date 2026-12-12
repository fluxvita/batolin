// batolin ui's page (4.13 `batolin ui`, "看到什么"): the lines and the current line; a line's
// seats and sources, live (status.follow); the run log, live and filtered (log.follow), with a
// message's body on demand; a seat's queue (queue.list, fetched again on the run log's events and
// every 30 seconds); the accounts and hooks; doctor's checks by level; the rules in effect with
// their defaults marked. Every string from batolin's data goes in as text (text.js), never as
// HTML; the shapes are model.js's.

import { call, PROBLEM_TEXT, startSession } from "./boot.js";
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
import { textElement, visible } from "./text.js";

/** The run log rows kept on the page. */
const MAX_LOG_ROWS = 500;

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
  /** The line shown. */
  /** @type {string | null} */
  line: null,
  status: statusView(),
  /** @type {number | null} */
  statusId: null,
  /** The run log as filtered, for its view. */
  /** @type {number | null} */
  logId: null,
  /** The run log unfiltered, for the queue and the lines (a filter would hide their events). */
  /** @type {number | null} */
  watchId: null,
  filters: { seat: "", subject: "" },
  /** The seat whose queue is shown. */
  /** @type {string | null} */
  queueSeat: null,
  /** @type {ReturnType<typeof refresher> | null} */
  queueRefresh: null,
  queueTickets: latestOnly(),
};

/** @param {string} text */
function say(text) {
  el("status").textContent = visible(text);
}

/** @param {string} text */
function end(text) {
  page.over = true;
  page.ws?.close();
  say(text);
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
      const b = t("button", row.text, { className: row.line === page.line ? "selected" : "" });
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
  page.queueSeat = null;
  el("line-name").textContent = visible(line);
  renderSeats();
  el("queue").replaceChildren();
  el("queue-name").textContent = "";
  el("message").replaceChildren();
  follow();
  void loadLines();
  void loadRules();
}

// --- live: status.follow and log.follow --------------------------------------------------------

/**
 * (Re)opens the streams of the line shown: its state objects, its run log as filtered, and its
 * run log unfiltered (the queue's and the lines' events must not depend on the filter).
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
  renderSeats();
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
    if (applyStatus(page.status, event)) renderSeats();
    return;
  }
  if (m["type"] === "event" && m["id"] === page.watchId) {
    if (queueStale(event, page.queueSeat)) page.queueRefresh?.soon();
    const record = /** @type {Record<string, unknown> | undefined} */ (event["record"]);
    if (record === undefined) return;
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
    );
  }
}

function renderSeats() {
  const body = el("seats");
  const rows = [...page.status.objects.values()]
    .map(seatRow)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (rows.length === 0) {
    body.replaceChildren(t("p", "No seats or sources on this line yet."));
    return;
  }
  body.replaceChildren(
    ...rows.map((row) => {
      const card = document.createElement("article");
      const head = t("button", `${row.kind} ${row.name}`);
      if (row.kind === "seat") head.addEventListener("click", () => showQueue(row.name));
      const dl = document.createElement("dl");
      for (const [k, v] of row.cells) dl.append(t("dt", k), t("dd", v));
      card.append(head, dl);
      return card;
    }),
  );
}

/** @param {Record<string, unknown>} record */
function addLogRow(record) {
  const row = logRow(record);
  const li = document.createElement("li");
  li.append(t("time", row.ts), document.createTextNode(" "));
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

// --- the queue ---------------------------------------------------------------------------------

/** @param {string} seat */
function showQueue(seat) {
  page.queueSeat = seat;
  el("queue-name").textContent = visible(seat);
  void loadQueue();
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
    target.replaceChildren(t("li", "Nothing queued."));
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
  target.replaceChildren(t("p", "Checking…"));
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
  say(STATE_TEXT[/** @type {keyof typeof STATE_TEXT} */ (state)] ?? state);
  const was = page.connected;
  page.connected = state === "connected";
  if (!page.connected || was) return;
  const local = await ask("local.status");
  if (local.ok)
    page.current = /** @type {{ current_line: string | null }} */ (local.result).current_line;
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
    say("Disconnected from batolin ui; reconnecting…");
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
  connect(1000);
}

void main();
