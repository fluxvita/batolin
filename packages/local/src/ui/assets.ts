// batolin ui's page and its files (4.13): served under the random prefix without a credential,
// and holding none of batolin's data. The scripts are plain JavaScript files next to this one
// (page/, copied into dist by the build); the shell, the style and the icon are here. Nothing is
// read by the request's path: the server looks names up in this map.

import { readFileSync } from "node:fs";
import type { Asset } from "./server.ts";

const SCRIPTS = ["app.js", "boot.js", "model.js", "text.js"] as const;

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>batolin</title>
<link rel="stylesheet" href="app.css">
<link rel="icon" href="icon.svg">
<script type="module" src="app.js"></script>
</head>
<body>
<header><h1>batolin</h1><p id="status" role="status">Opening a session…</p></header>
<nav aria-label="Lines"><h2>Lines</h2><ul id="lines"></ul></nav>
<main>
<section><h2>Line <span id="line-name"></span></h2><div id="seats" class="cards"></div></section>
<section><h2>Queue <span id="queue-name"></span></h2><p class="hint">Choose a seat above.</p><ul id="queue"></ul></section>
<section><h2>Run log</h2>
<form id="log-filter"><label>Seat <input name="seat" autocomplete="off"></label> <label>Subject <input name="subject" autocomplete="off"></label> <button type="submit">Filter</button></form>
<ul id="log" class="log"></ul><div id="message"></div></section>
<section><h2>Rules in effect</h2><div id="rules"></div></section>
<section><h2>Accounts and hooks</h2><button id="accounts-again" type="button">Refresh</button><div id="accounts"></div></section>
<section><h2>doctor</h2><button id="doctor-again" type="button">Check again</button><div id="doctor"></div></section>
</main>
</body>
</html>
`;

const STYLE = `:root { color-scheme: light dark; font-family: system-ui, sans-serif; --line: #8884; }
body { margin: 0 auto; max-width: 72rem; padding: 1rem; display: grid; gap: 1rem; grid-template-columns: 14rem 1fr; }
header { grid-column: 1 / -1; }
@media (max-width: 40rem) { body { grid-template-columns: 1fr; } }
h1 { font-size: 1.25rem; margin: 0; }
h2 { font-size: 1.05rem; margin: 1rem 0 0.5rem; }
h3 { font-size: 0.95rem; margin: 0.75rem 0 0.25rem; }
#status { margin: 0.25rem 0 0; }
ul { padding-left: 1.25rem; margin: 0.25rem 0; }
li, dd, pre, p, span, time { white-space: pre-wrap; overflow-wrap: anywhere; }
nav ul { list-style: none; padding: 0; }
button { font: inherit; text-align: left; background: none; border: 1px solid var(--line); border-radius: 4px; padding: 0.15rem 0.4rem; cursor: pointer; }
button.selected { font-weight: 600; }
.cards { display: grid; gap: 0.5rem; grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr)); }
article { border: 1px solid var(--line); border-radius: 6px; padding: 0.5rem; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 0.1rem 0.6rem; margin: 0.4rem 0 0; }
dt { opacity: 0.7; }
dd { margin: 0; }
.log { list-style: none; padding: 0; max-height: 24rem; overflow: auto; font-family: ui-monospace, monospace; font-size: 0.85rem; }
pre { background: #8881; padding: 0.5rem; border-radius: 4px; }
.error { color: #c33; }
.hint { opacity: 0.7; margin: 0; }
`;

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#4a6fa5"/></svg>
`;

/** The files by name under the prefix; "" is the shell. */
export function uiAssets(): Map<string, Asset> {
  const assets = new Map<string, Asset>([
    ["", { type: "text/html; charset=utf-8", body: Buffer.from(SHELL) }],
    ["app.css", { type: "text/css; charset=utf-8", body: Buffer.from(STYLE) }],
    ["icon.svg", { type: "image/svg+xml", body: Buffer.from(ICON) }],
  ]);
  for (const name of SCRIPTS) {
    assets.set(name, {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL(`./page/${name}`, import.meta.url)),
    });
  }
  return assets;
}
