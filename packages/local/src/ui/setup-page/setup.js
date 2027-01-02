// The page on which a person decides what is left to them after setup (4.13 "装好以后的一页"). It shows
// what it is given, as text, and sends back what was ticked; what may be answered is not decided here.

import { startSession } from "./boot.js";

/**
 * @typedef {{ language: string, title: string, note: string | null, first: string[],
 *   item: { label: string, items: string[] } | null, after: string[],
 *   buttons: { answer: boolean, label: string }[], shown: string }} Page
 */

/** It is looked at again this often: answered in a terminal, or too late, it says so. */
const LOOK_MS = 5000;
/** Shown anew, its buttons do nothing for a moment: a click may have been meant for what was there. */
const EARLY_MS = 1000;

const root = /** @type {HTMLElement} */ (document.querySelector("main"));
const gone = /** @type {HTMLElement} */ (document.querySelector("#gone"));
let credential = "";
/** What is shown now; null: nothing yet.
 * @type {Page | null} */
let current = null;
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
  if (text !== "") e.textContent = text;
  if (cls !== undefined) e.className = cls;
  return e;
}

function over() {
  clearTimeout(timer);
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

/**
 * `anew`: after an answer, its buttons to be had again.
 * @param {Page} page
 */
function show(page, anew = false) {
  const before = current;
  const asks = before !== null && before.buttons.length > 0 && page.buttons.length > 0;
  // What was said of an answer, or of a change, stays as long as they are asked; so does the box as
  // they left it.
  const note = page.note ?? (asks ? before.note : null);
  const ticked = asks ? root.querySelector("input")?.checked !== false : true;
  if (asks && before.shown === page.shown && before.note === note && !anew) return;
  current = { ...page, note };
  document.documentElement.lang = page.language === "zh" ? "zh-CN" : "en";
  document.title = page.title;
  const head = el("div", "", "join-head");
  head.append(el("h1", page.title));
  const lead = el("div", "", "join-lead");
  if (note !== null) {
    const said = el("p", note, "join-first setup-note");
    said.setAttribute("role", "status");
    lead.append(said);
  }
  lead.append(...page.first.map((t) => el("p", t, "join-said")));
  /** @type {HTMLElement[]} */
  const parts = [head, lead];

  /** @type {HTMLInputElement | null} */
  let box = null;
  if (page.item !== null) {
    box = document.createElement("input");
    box.type = "checkbox";
    box.checked = ticked;
    // A browser puts back what it was when a page is loaded again.
    box.autocomplete = "off";
    const label = el("label", "", "join-sure");
    label.append(box, el("span", page.item.label));
    const list = document.createElement("ul");
    list.append(...page.item.items.map((t) => el("li", t)));
    const sec = el("section", "", "join-section");
    sec.append(label, list);
    parts.push(sec);
  }
  parts.push(...page.after.map((t) => el("p", t, "join-after-note")));

  if (page.buttons.length > 0) {
    const row = el("div", "", "join-buttons");
    for (const b of page.buttons) {
      const button = /** @type {HTMLButtonElement} */ (el("button", b.label));
      button.type = "button";
      button.disabled = true;
      setTimeout(() => {
        if (!busy) button.disabled = false;
      }, EARLY_MS);
      button.addEventListener("click", () => {
        void send(
          { op: "answer", answer: b.answer && box?.checked === true, shown: page.shown },
          row,
        );
      });
      row.append(button);
    }
    parts.push(row);
  }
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
    busy = false;
    show(page, true);
    next(page);
  } catch {
    over();
  } finally {
    busy = false;
  }
}

async function look() {
  if (busy) return;
  try {
    const page = await ask({ op: "look", ...(current === null ? {} : { shown: current.shown }) });
    // Answered meanwhile: what was looked at is from before.
    if (busy) return;
    show(page);
    next(page);
  } catch {
    over();
  }
}

/** @param {Page} page */
function next(page) {
  clearTimeout(timer);
  // Nothing changes any more once it was answered.
  if (page.buttons.length > 0) timer = setTimeout(look, LOOK_MS);
}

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
