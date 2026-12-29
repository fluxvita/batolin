// The page on which a person answers an invitation (5.11 "一段话加入"). It shows what it is given, as
// text, and sends back which button was clicked; what may be answered is not decided here.

import { startSession } from "./boot.js";

/**
 * @typedef {{ answer?: string, yes?: boolean, label: string, needsSure?: true }} Button
 * @typedef {{ language: string, title: string, first: string[],
 *   sections: { heading: string, items: string[] }[], session: string | null,
 *   sure: string | null, code: string | null, after: string[], buttons: Button[],
 *   steps: { label: string, at: string }[],
 *   aside: { heading: string, text: string } | null, calm: boolean, live: boolean,
 *   shown: string }} Page
 */

/** How often a page that may change by itself is looked at again. */
const LOOK_MS = 3000;
/** Being looked at keeps the page's server there. */
const STAY_MS = 60_000;

const root = /** @type {HTMLElement} */ (document.querySelector("main"));
const gone = /** @type {HTMLElement} */ (document.querySelector("#gone"));
let credential = "";
let shown = "";
let busy = false;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;

/**
 * @param {string} tag
 * @param {string} text
 * @param {string} [cls]
 */
function el(tag, text, cls) {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls !== undefined) e.className = cls;
  return e;
}

function over() {
  root.hidden = true;
  gone.hidden = false;
}

/** @param {Record<string, unknown>} body */
async function ask(body) {
  const res = await fetch("api", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
    body: JSON.stringify(body),
    credentials: "omit",
    cache: "no-store",
  });
  const value = /** @type {{ page?: Page }} */ (await res.json());
  if (value.page === undefined) throw new Error("no page");
  return value.page;
}

/** @param {Page["steps"]} steps */
function stepsOf(steps) {
  const list = el("ol", "", "join-steps");
  for (const { label, at } of steps) {
    const item = el("li", label, `join-step-${at}`);
    if (at === "now") item.setAttribute("aria-current", "step");
    list.append(item);
  }
  return list;
}

/**
 * Drawn anew each minute while it waits: left open as the person had it.
 * @param {{ heading: string, text: string }} aside
 */
function asideOf({ heading, text }) {
  const more = document.createElement("details");
  more.open = root.querySelector("details")?.open === true;
  more.append(el("summary", heading), el("p", text));
  return more;
}

/** @param {Page} page */
function show(page) {
  const now = JSON.stringify(page);
  // Not drawn anew when nothing changed: a tick or the focus would be lost.
  if (now === shown) return;
  shown = now;
  document.documentElement.lang = page.language === "zh" ? "zh-CN" : "en";
  document.title = page.title;
  const parts = [
    ...(page.steps.length === 0 ? [] : [stepsOf(page.steps)]),
    el("h1", page.title),
    ...page.first.map((t) => el("p", t, page.calm ? "join-said" : "join-first")),
  ];
  if (page.code !== null) parts.push(el("p", page.code, "join-code"));
  for (const s of page.sections) {
    const list = document.createElement("ul");
    list.append(...s.items.map((t) => el("li", t)));
    parts.push(el("h2", s.heading), list);
  }
  if (page.session !== null) parts.push(el("p", page.session, "join-session"));
  /** @type {HTMLInputElement | null} */
  let sure = null;
  if (page.sure !== null) {
    sure = document.createElement("input");
    sure.type = "checkbox";
    // A browser puts a tick back when a page is loaded again: this one is given each time.
    sure.autocomplete = "off";
    const label = el("label", "", "join-sure");
    label.append(sure, el("span", page.sure));
    parts.push(label);
  }
  parts.push(...page.after.map((t) => el("p", t)));
  if (page.aside !== null) parts.push(asideOf(page.aside));
  const row = el("div", "", "join-buttons");
  for (const b of page.buttons) {
    const button = /** @type {HTMLButtonElement} */ (el("button", b.label));
    button.type = "button";
    const { needsSure, label: _label, ...answer } = b;
    if (needsSure === true && sure !== null) {
      const box = sure;
      button.disabled = true;
      box.addEventListener("change", () => {
        button.disabled = !box.checked;
      });
    }
    button.addEventListener("click", () => {
      const op = "yes" in answer ? "again" : "answer";
      void send(
        { op, ...answer, shown: page.shown, ...(sure === null ? {} : { sure: sure.checked }) },
        row,
      );
    });
    row.append(button);
  }
  if (page.buttons.length > 0) parts.push(row);
  root.replaceChildren(...parts);
}

/**
 * @param {Record<string, unknown>} body
 * @param {HTMLElement} row
 */
async function send(body, row) {
  if (busy) return;
  busy = true;
  for (const b of row.querySelectorAll("button")) b.disabled = true;
  try {
    const page = await ask(body);
    shown = "";
    show(page);
    // Now it may change by itself, which it did not before.
    next(page.live);
  } catch {
    over();
  } finally {
    busy = false;
  }
}

async function look() {
  if (busy) return next(true);
  try {
    const page = await ask({ op: "look" });
    // Answered meanwhile: what was looked at is from before.
    if (!busy) show(page);
    next(page.live);
  } catch {
    over();
  }
}

/** @param {boolean} live */
function next(live) {
  clearTimeout(timer);
  timer = setTimeout(look, live ? LOOK_MS : STAY_MS);
}

// Closed, or loaded again: said, so that it can be opened again at once when it is asked for.
addEventListener("pagehide", () => {
  if (credential === "") return;
  void fetch("api", {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
    body: JSON.stringify({ op: "closed" }),
    credentials: "omit",
  }).catch(() => {});
});

const started = await startSession({
  location,
  history,
  sessionStorage,
  navigator,
  fetch: (url, init) => fetch(url, init),
});
if ("problem" in started) over();
else {
  credential = started.credential;
  void look();
}
