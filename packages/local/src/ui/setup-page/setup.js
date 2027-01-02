// The page on which a person decides what is left to them after setup (4.13 "装好以后的一页"). It shows
// what it is given, as text, and sends back what was ticked; what may be answered is not decided here.

import { startSession } from "./boot.js";

/**
 * @typedef {{ item: string, label: string, ticked: boolean, items: string[] }} Item
 * @typedef {{ language: string, title: string, note: string | null, first: string[], items: Item[],
 *   after: string[], buttons: { answer: boolean, label: string }[],
 *   touch: { none: string, failed: string, both: string } | null, shown: string }} Page
 * @typedef {{ challenge: string, id: string | null }} Touch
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
  const value = /** @type {{ page?: Page, touch?: Touch }} */ (await res.json());
  if (value.page === undefined && value.touch === undefined) throw new Error("no page");
  return value;
}

/** @param {Record<string, unknown>} body */
async function pageFor(body) {
  const { page } = await ask(body);
  if (page === undefined) throw new Error("no page");
  return page;
}

/** @param {ArrayBuffer} b */
const text = (b) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
/** @param {string} t */
const bytes = (t) =>
  Uint8Array.from(atob(t.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/**
 * The person's touch for `touch`: a passkey made where none is registered, else that one's signature.
 * What counts is decided by batolin, not here.
 * @param {Touch} touch
 */
async function touched({ challenge, id }) {
  const common = { challenge: bytes(challenge), timeout: 120_000 };
  if (id === null) {
    const made = /** @type {PublicKeyCredential} */ (
      await navigator.credentials.create({
        publicKey: {
          ...common,
          rp: { id: "localhost", name: "batolin" },
          user: {
            id: crypto.getRandomValues(new Uint8Array(16)),
            name: "batolin",
            displayName: "batolin",
          },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
          authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
          attestation: "none",
        },
      })
    );
    const got = /** @type {AuthenticatorAttestationResponse} */ (made.response);
    return {
      id: text(made.rawId),
      client_data: text(got.clientDataJSON),
      auth_data: text(got.getAuthenticatorData()),
    };
  }
  const signed = /** @type {PublicKeyCredential} */ (
    await navigator.credentials.get({
      publicKey: {
        ...common,
        rpId: "localhost",
        userVerification: "required",
        allowCredentials: [{ type: "public-key", id: bytes(id) }],
      },
    })
  );
  const got = /** @type {AuthenticatorAssertionResponse} */ (signed.response);
  return {
    id: text(signed.rawId),
    client_data: text(got.clientDataJSON),
    auth_data: text(got.authenticatorData),
    signature: text(got.signature),
  };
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
  /** @type {Map<string, boolean>} */
  const left = new Map();
  if (asks) for (const b of root.querySelectorAll("input")) left.set(b.name, b.checked);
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

  /** @type {HTMLInputElement[]} */
  const boxes = [];
  const sections = el("div", "", "join-sections");
  for (const { item, label: name, ticked, items } of page.items) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.name = item;
    box.checked = left.get(item) ?? ticked;
    // A browser puts back what it was when a page is loaded again.
    box.autocomplete = "off";
    boxes.push(box);
    const label = el("label", "", "join-sure");
    label.append(box, el("span", name));
    const list = document.createElement("ul");
    list.append(...items.map((t) => el("li", t)));
    const sec = el("section", "", "join-section");
    sec.append(label, list);
    sections.append(sec);
  }
  if (boxes.length > 0) parts.push(sections);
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
        const on = b.answer ? boxes.filter((x) => x.checked).map((x) => x.name) : [];
        void send(page, on, row);
      });
      row.append(button);
    }
    parts.push(row);
  }
  root.replaceChildren(...parts);
  // Said at the top, and they clicked at the bottom.
  if (anew && note !== null) scrollTo(0, 0);
}

/**
 * @param {Page} page
 * @param {string[]} ticked
 * @param {HTMLElement} row
 */
async function send(page, ticked, row) {
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  for (const b of row.querySelectorAll("button")) b.disabled = true;
  try {
    const next_ = await answered(page, ticked);
    busy = false;
    show(next_, true);
    next(next_);
  } catch {
    over();
  } finally {
    busy = false;
  }
}

/**
 * The answer, with the touch first where the permission is ticked. Without it nothing is sent.
 * @param {Page} page
 * @param {string[]} ticked
 * @returns {Promise<Page>}
 */
async function answered(page, ticked) {
  const answer = { ticked, shown: page.shown };
  if (!ticked.includes("allow") || page.touch === null) return pageFor({ op: "answer", ...answer });
  if (typeof PublicKeyCredential === "undefined") return { ...page, note: page.touch.none };
  const { page: other, touch } = await ask({ op: "touch", ...answer });
  // Something changed meanwhile: shown first.
  if (touch === undefined) return /** @type {Page} */ (other);
  /** @type {Awaited<ReturnType<typeof touched>>} */
  let passkey;
  try {
    passkey = await touched(touch);
  } catch {
    // Cancelled, too late, or not that one's.
    return { ...page, note: ticked.includes("helper") ? page.touch.both : page.touch.failed };
  }
  return pageFor({ op: "answer", ...answer, passkey });
}

async function look() {
  if (busy) return;
  try {
    const page = await pageFor({
      op: "look",
      ...(current === null ? {} : { shown: current.shown }),
    });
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
