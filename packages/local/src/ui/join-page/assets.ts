// The assets of the page on which an invitation is answered: a map of its own, holding none of
// batolin ui's scripts but the one that opens a session.

import { readFileSync } from "node:fs";
import { ICON } from "../assets.ts";
import type { Asset } from "../page-host.ts";

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>batolin</title>
<link rel="stylesheet" href="app.css">
<link rel="stylesheet" href="join.css">
<link rel="icon" href="icon.svg">
<script type="module" src="join.js"></script>
</head>
<body class="join">
<div class="join-shell">
<header class="join-brand"><img src="icon.svg" alt="" width="20" height="20"><span>batolin</span></header>
<main></main>
<div id="gone" hidden><p>This page is closed. Go back to that session, and have it run the command again.</p><p lang="zh-CN">这一页已经关了。回到那个会话，让它把命令再执行一次。</p></div>
</div>
</body>
</html>
`;

const file = (path: string, type: string): Asset => ({
  type: `${type}; charset=utf-8`,
  body: readFileSync(new URL(path, import.meta.url)),
});

export function joinAssets(): ReadonlyMap<string, Asset> {
  return new Map([
    ["", { type: "text/html; charset=utf-8", body: Buffer.from(SHELL) }],
    ["app.css", file("../page/app.css", "text/css")],
    ["icon.svg", { type: "image/svg+xml", body: Buffer.from(ICON) }],
    ["join.css", file("./join.css", "text/css")],
    ["join.js", file("./join.js", "text/javascript")],
    ["boot.js", file("../page/boot.js", "text/javascript")],
  ]);
}
