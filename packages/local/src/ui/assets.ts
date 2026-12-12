// batolin ui's page and its files (4.13): served under the random prefix without a credential,
// and holding none of batolin's data. The scripts are plain JavaScript files next to this one
// (page/, copied into dist by the build); the shell, the style and the icon are here. Nothing is
// read by the request's path: the server looks names up in this map.

import { readFileSync } from "node:fs";
import type { Asset } from "./server.ts";

const SCRIPTS = ["app.js", "boot.js", "text.js"] as const;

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
<header><h1>batolin</h1><p id="status">Opening a session…</p></header>
<main><h2>Lines</h2><ul id="lines"></ul></main>
</body>
</html>
`;

const STYLE = `:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0 auto; max-width: 60rem; padding: 1rem; }
h1 { font-size: 1.25rem; margin: 0; }
#status { margin: 0.25rem 0 1rem; }
ul { padding-left: 1.25rem; }
li { white-space: pre-wrap; overflow-wrap: anywhere; }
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
