// The page on which a person answers an invitation (5.11 "一段话加入"). It shows what it is given, as
// text, and sends back which button was clicked; what may be answered is not decided here.

import { startSession } from "./boot.js";

/**
 * @typedef {{ answer?: string, yes?: boolean, label: string, needsSure?: true }} Button
 * @typedef {{ language: string, title: string, first: string[],
 *   sections: { heading: string, items: string[] }[], session: string | null,
 *   sure: string | null, code: string | null, after: string[], buttons: Button[],
 *   steps: { label: string, at: string }[],
 *   aside: { heading: string, text: string } | null, calm: boolean, oneMore: boolean, live: boolean,
 *   shown: string }} Page
 */

/** How often a page that may change by itself is looked at again. */
const LOOK_MS = 3000;
/** Being looked at keeps the page's server there. */
const STAY_MS = 60_000;
const SVG_NS = "http://www.w3.org/2000/svg";

const root = /** @type {HTMLElement} */ (document.querySelector("main"));
const gone = /** @type {HTMLElement} */ (document.querySelector("#gone"));
let credential = "";
let shown = "";
let lastStage = "";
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

/**
 * Builds a small crisp vector icon with `aria-hidden="true"` and zero external assets.
 * @param {"check" | "one-more" | "settled" | "ended"} kind
 */
function emblemOf(kind) {
  const wrap = el("div", "", `join-emblem is-${kind}`);
  wrap.setAttribute("aria-hidden", "true");
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  if (kind === "check") {
    path.setAttribute("d", "M6.5 12.5l3.8 3.8L17.8 8.8");
  } else if (kind === "one-more") {
    path.setAttribute("d", "M6.5 12h11M13 7.5L17.5 12 13 16.5");
  } else if (kind === "settled") {
    path.setAttribute("d", "M8 12h8");
  } else {
    path.setAttribute("d", "M12 8v4.5M12 16h.01");
  }
  svg.append(path);
  wrap.append(svg);
  return wrap;
}

/**
 * Classifies the visual layout stage strictly from the given page shape without altering any text
 * or decision logic.
 * @param {Page} page
 * @returns {"asking" | "waiting" | "admitted" | "one-more" | "calm-end" | "ended"}
 */
function stageOf(page) {
  if (page.oneMore) return "one-more";
  if (page.calm && page.steps.length > 0 && page.steps.every((s) => s.at === "done")) {
    return "admitted";
  }
  if (page.code !== null && page.live) return "waiting";
  if (page.buttons.length > 0) return "asking";
  if (page.calm) return "calm-end";
  return "ended";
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

/**
 * Renders the 4-stage horizontal progress track (`join` -> `read code` -> `wait` -> `in`).
 * Keeps each `<li>`'s `textContent` strictly equal to its `label`.
 * @param {Page["steps"]} steps
 * @param {ReturnType<typeof stageOf>} stage
 */
function stepsOf(steps, stage) {
  const cls =
    stage === "admitted"
      ? "join-steps is-complete"
      : stage === "one-more"
        ? "join-steps is-one-more"
        : "join-steps";
  const list = el("ol", "", cls);
  for (let i = 0; i < steps.length; i++) {
    const { label = "", at = "next" } = steps[i] ?? {};
    const coupled = at === "now" && steps[i + 1]?.at === "now" ? " join-step-coupled" : "";
    const item = el("li", "", `join-step join-step-${at}${coupled}`);
    if (at === "now" || (stage === "one-more" && i === steps.length - 1)) {
      item.setAttribute("aria-current", "step");
    }
    const track = el("span", "", "join-step-track");
    track.setAttribute("aria-hidden", "true");
    track.append(el("span", "", "join-step-node"));
    item.append(track, el("span", label, "join-step-label"));
    list.append(item);
  }
  return list;
}

/**
 * Renders the check code in two large, high-legibility groups for reading aloud over the phone
 * while keeping `.join-code`'s exact `textContent` intact.
 * @param {string} raw
 */
function codeOf(raw) {
  const match = /^(.*[:：]\s*)([A-Za-z0-9]{3,12})-([A-Za-z0-9]{3,12})$/.exec(raw);
  if (match === null) return el("p", raw, "join-code");
  const [, prefix = "", left = "", right = ""] = match;
  const box = el("div", "", "join-code");
  const pair = el("div", "", "join-code-pair");
  pair.append(
    el("span", left, "join-code-group"),
    el("span", "-", "join-code-sep"),
    el("span", right, "join-code-group"),
  );
  box.append(el("div", prefix, "join-code-caption"), pair);
  return box;
}

/**
 * Drawn anew each minute while it waits: left open as the person had it.
 * @param {{ heading: string, text: string }} aside
 */
function asideOf({ heading, text }) {
  const more = document.createElement("details");
  more.className = "join-aside";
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
  const stage = stageOf(page);
  const stageChanged = stage !== lastStage;
  lastStage = stage;

  document.documentElement.lang = page.language === "zh" ? "zh-CN" : "en";
  document.title = page.title;
  root.dataset["stage"] = stage;
  root.classList.remove("is-stage-enter");
  if (stageChanged) {
    void root.offsetWidth;
    root.classList.add("is-stage-enter");
  }

  /** @type {HTMLElement[]} */
  const parts = [];
  if (page.steps.length > 0) {
    parts.push(stepsOf(page.steps, stage));
  }

  const head = el("div", "", "join-head");
  if (stage === "admitted") head.append(emblemOf("check"));
  else if (stage === "one-more") head.append(emblemOf("one-more"));
  else if (stage === "calm-end") head.append(emblemOf("settled"));
  else if (stage === "ended") head.append(emblemOf("ended"));
  head.append(el("h1", page.title));
  parts.push(head);

  if (page.first.length > 0) {
    const lead = el("div", "", "join-lead");
    for (let i = 0; i < page.first.length; i++) {
      const t = page.first[i] ?? "";
      if (stage === "one-more" && i === page.first.length - 1) {
        const card = el("div", "", "join-one-more-card");
        const beacon = el("span", "", "join-one-more-beacon");
        beacon.setAttribute("aria-hidden", "true");
        beacon.append(el("span", "", "join-one-more-ring"), el("span", "", "join-one-more-dot"));
        card.append(beacon, el("p", t, "join-one-more-text"));
        lead.append(card);
      } else {
        lead.append(
          el(
            "p",
            t,
            stage === "admitted"
              ? "join-said is-in"
              : stage === "one-more" || page.calm
                ? "join-said"
                : "join-first",
          ),
        );
      }
    }
    parts.push(lead);
  }

  if (page.code !== null) parts.push(codeOf(page.code));

  if (page.sections.length > 0) {
    const grid = el("div", "", "join-sections");
    for (const s of page.sections) {
      const sec = el("section", "", "join-section");
      const list = document.createElement("ul");
      list.append(...s.items.map((t) => el("li", t)));
      sec.append(el("h2", s.heading), list);
      grid.append(sec);
    }
    parts.push(grid);
  }

  /** @type {HTMLInputElement | null} */
  let sure = null;
  if (page.session !== null || page.sure !== null) {
    const gate = el("div", "", "join-gate");
    if (page.session !== null) gate.append(el("p", page.session, "join-session"));
    if (page.sure !== null) {
      sure = document.createElement("input");
      sure.type = "checkbox";
      // A browser puts a tick back when a page is loaded again: this one is given each time.
      sure.autocomplete = "off";
      sure.addEventListener("keydown", (e) => {
        if (e.key === "Enter") e.preventDefault();
      });
      const label = el("label", "", "join-sure");
      label.append(sure, el("span", page.sure));
      gate.append(label);
    }
    parts.push(gate);
  }

  if (page.after.length > 0) {
    if (stage === "waiting" && page.after.length >= 3) {
      parts.push(el("p", page.after[0] ?? "", "join-read-note"));
      const liveCard = el("div", "", "join-live-card");
      const beacon = el("span", "", "join-live-beacon");
      beacon.setAttribute("aria-hidden", "true");
      beacon.append(el("span", "", "join-live-ring"), el("span", "", "join-live-dot"));
      const liveCopy = el("div", "", "join-live-copy");
      liveCopy.append(
        el("p", page.after[1] ?? "", "join-live-calm"),
        el("p", page.after[2] ?? "", "join-live-clock"),
      );
      liveCard.append(beacon, liveCopy);
      parts.push(liveCard);
      for (const extra of page.after.slice(3)) {
        parts.push(el("p", extra, "join-after-note"));
      }
    } else {
      for (const t of page.after) {
        parts.push(el("p", t, "join-after-note"));
      }
    }
  }

  if (page.aside !== null) parts.push(asideOf(page.aside));

  if (page.buttons.length > 0) {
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
