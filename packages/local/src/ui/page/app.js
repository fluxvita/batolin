// batolin ui's page (4.13 `batolin ui`): opens the session, keeps the WebSocket to batolin ui
// (the credential in its first frame), says when batolin is disconnected or disabled, and lists
// the lines. Every string from batolin's data goes in as text (text.js), never as HTML.

import { call, PROBLEM_TEXT, startSession } from "./boot.js";
import { textElement, visible } from "./text.js";

const statusEl = /** @type {HTMLElement} */ (document.getElementById("status"));
const linesEl = /** @type {HTMLElement} */ (document.getElementById("lines"));

/** @param {string} text */
function say(text) {
  statusEl.textContent = visible(text);
}

/** The session ended for good: no more requests, no reconnecting. */
let over = false;

/** @param {string} text */
function end(text) {
  over = true;
  say(text);
}

const STATE_TEXT = {
  connected: "Connected to batolin.",
  disconnected: "Disconnected from batolin's local process; reconnecting…",
  disabled: "batolin is disabled (batolin uninstall). batolin start enables it again.",
};

/** @param {string} state */
function showState(state) {
  say(STATE_TEXT[/** @type {keyof typeof STATE_TEXT} */ (state)] ?? state);
}

/** @param {string} credential */
async function showLines(credential) {
  const r = await call((u, o) => fetch(u, o), credential, "line.list");
  if (!r.ok) {
    if (r.status === 403) end(PROBLEM_TEXT.forbidden);
    return;
  }
  const list = /** @type {{ line: string, seats: number, sources: number }[]} */ (r.result);
  linesEl.replaceChildren(
    ...list.map((l) =>
      textElement(document, "li", `${l.line}: ${l.seats} seats, ${l.sources} sources`),
    ),
  );
}

/**
 * The WebSocket to batolin ui, opened again with a growing delay when it closes.
 * @param {string} credential
 * @param {number} delay
 */
function connect(credential, delay) {
  if (over) return;
  const url = new URL("ws", location.href);
  url.protocol = "ws:";
  const ws = new WebSocket(url.href);
  ws.addEventListener("open", () => {
    ws.send(JSON.stringify({ auth: credential }));
  });
  ws.addEventListener("message", (e) => {
    let m;
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (m.type === "ready" || m.type === "state") {
      delay = 1000;
      showState(m.state);
      if (m.state === "connected") void showLines(credential);
    } else if (m.type === "revoked") {
      end(PROBLEM_TEXT.forbidden);
    } else if (m.type === "event" && m.event?.record?.type === "line") {
      void showLines(credential);
    }
  });
  ws.addEventListener("close", () => {
    if (over) return;
    say("Disconnected from batolin ui; reconnecting…");
    setTimeout(() => connect(credential, Math.min(delay * 2, 30_000)), delay);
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
  // A 403 from the first request: the credential kept by this tab is from another run.
  const first = await call((u, o) => fetch(u, o), started.credential, "local.status");
  if (!first.ok && first.status === 403) return end(PROBLEM_TEXT.forbidden);
  connect(started.credential, 1000);
}

void main();
