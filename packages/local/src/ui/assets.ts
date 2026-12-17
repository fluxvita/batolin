// batolin ui's page and its files (4.13): served under the random prefix without a credential,
// and holding none of batolin's data. The scripts are plain JavaScript files next to this one
// (page/, copied into dist by the build); the shell, the style and the icon are here. Nothing is
// read by the request's path: the server looks names up in this map.
//
// The look follows FluxVita's shared system (the one saveslot.ai uses): warm paper, one amber
// accent, slate-blue drafting lines (grid, hairlines, `+` ticks), soft amber/blue washes, and
// dark "screen" panels for the run log and the rules. No web fonts (the CSP allows none): the
// stacks fall back to what the system has.

import { readFileSync } from "node:fs";
import type { Asset } from "./server.ts";

const SCRIPTS = [
  "app.js",
  "boot.js",
  "collab.js",
  "graph.js",
  "model.js",
  "overview.js",
  "text.js",
  "threads.js",
] as const;

const SHELL = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>batolin</title>
<link rel="stylesheet" href="app.css">
<link rel="icon" href="icon.svg">
<script type="module" src="app.js"></script>
</head>
<body>
<header class="top">
<div class="brand"><img src="icon.svg" alt="" width="26" height="26"><div><h1>batolin</h1><p class="kicker">work room</p></div></div>
<nav aria-label="Lines" class="lines"><ul id="lines"></ul></nav>
<nav aria-label="Views" class="views"><button type="button" data-view="overview" class="selected">总览</button><button type="button" data-view="collab">协作</button><button type="button" data-view="topo">拓扑</button><button type="button" data-view="dev">开发者</button></nav>
<button type="button" id="needs-pill" class="needs" hidden></button>
<p id="status" role="status" class="conn">Opening a session…</p>
</header>
<main>
<div id="view-overview" class="overview">
<section class="ov-main">
<div class="ov-head"><div><p class="eyebrow">总览</p><h2>这条 line 上的工作</h2></div><div id="ov-stats" class="ov-stats"></div></div>
<ul id="ov-lanes" class="lanes"></ul>
</section>
<aside class="ov-side">
<section class="card"><h2>等你处理</h2><ul id="ov-needs" class="needs-list"></ul></section>
<section class="card"><h2>Agent 在忙什么</h2><p class="hint">一格一个 Agent，按设备分组；颜色是它正在做的那件大事。</p><div id="ov-hive" class="hive-wrap"></div><ul id="ov-legend" class="legend-list"></ul></section>
</aside>
</div>
<div id="view-collab" class="collab" hidden>
<aside class="rail">
<section class="rail-sec"><div class="rail-head"><h3>任务</h3><button type="button" id="new-task" class="btn-ink sm">＋ 新任务</button></div><ul id="tasks" class="tasks"></ul></section>
<section class="rail-sec"><div class="rail-head"><h3>成员</h3></div><div id="roster" class="roster"></div></section>
</aside>
<section class="thread">
<div id="thread-head" class="thread-headwrap"></div>
<ol id="thread-body" class="timeline"></ol>
<form id="composer" class="composer">
<div class="composer-to"><label for="composer-to">发给</label><select id="composer-to"></select><span id="composer-mode" class="hint"></span></div>
<textarea id="composer-text" rows="3" placeholder="写下要做的事，或者回复 Agent…（Ctrl+Enter 发送）"></textarea>
<div class="composer-foot"><p id="composer-note" class="hint"></p><button type="submit" class="btn-main">发送</button></div>
</form>
</section>
<aside class="context">
<section class="card"><h2>关联</h2><div id="rel-map" class="rel-map"></div></section>
<section class="card"><h2>同时在进行</h2><ul id="rel-list" class="open-list"></ul></section>
<section class="card"><h2>参与者</h2><ul id="participants" class="people"></ul></section>
</aside>
</div>
<div id="view-topo" class="room topo" hidden>
<section class="stage" aria-labelledby="stage-title">
<i class="tk tl"></i><i class="tk tr"></i><i class="tk bl"></i><i class="tk br"></i>
<div class="stage-head">
<div><p class="eyebrow">Line</p><h2 id="stage-title"><span id="line-name"></span></h2><p id="line-meta" class="hint"></p></div>
<ul class="legend" aria-label="States"><li><b class="dot working"></b>working</li><li><b class="dot idle"></b>idle</li><li><b class="dot blocked"></b>needs you</li><li><b class="dot starting"></b>starting</li><li><b class="dot stopped"></b>stopped</li><li><b class="dot unknown"></b>unknown</li></ul>
</div>
<div id="graph" class="graph" aria-label="The line as a graph"></div>
</section>
<aside class="side">
<section class="card inbox-card"><h2>Blocked seats <span id="inbox-count" class="count"></span></h2><ul id="inbox" class="inbox"></ul></section>
<section class="card"><h2>Seat <span id="queue-name" class="mono"></span></h2><p class="hint" id="seat-hint">Choose a seat in the graph.</p><dl id="seat-detail" class="detail"></dl><h3>Queue</h3><ul id="queue" class="queue"></ul></section>
</aside>
</div>
<div id="view-dev" class="room dev" hidden>
<section class="screen log-panel"><div class="screen-head"><h2>Run log</h2>
<form id="log-filter"><label>seat <input name="seat" autocomplete="off" placeholder="any seat"></label><label>subject <input name="subject" autocomplete="off" placeholder="any subject"></label><button type="submit">Filter</button></form></div>
<ul id="log" class="log"></ul><div id="message" class="message"></div></section>
<section class="screen rules-panel"><div class="screen-head"><h2>Rules in effect</h2></div><div id="rules"></div></section>
<section class="card"><div class="card-head"><h2>Accounts and hooks</h2><button id="accounts-again" type="button" class="btn-line">Refresh</button></div><div id="accounts"></div></section>
<section class="card"><div class="card-head"><h2>doctor</h2><button id="doctor-again" type="button" class="btn-line">Check again</button></div><div id="doctor"></div></section>
</div>
</main>
</body>
</html>
`;

const STYLE = `:root {
  color-scheme: light;
  --display: "Newsreader", "Noto Serif SC", Georgia, "Songti SC", "SimSun", serif;
  --sans: "DM Sans", "HarmonyOS Sans SC", "Segoe UI", system-ui, -apple-system, "Microsoft YaHei", sans-serif;
  --mono: ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace;
  --bg: #fafaf8; --bg-2: #f3f2ef; --surface: #f6f5f2; --card: #ffffff;
  --ink: #161a2b; --ink-2: #525563; --ink-3: #6e717e;
  --line-1: rgba(22, 26, 43, .075); --line-2: rgba(22, 26, 43, .11); --line-3: rgba(22, 26, 43, .18);
  --amber: #f2b33d; --amber-on: #e3a429; --amber-soft: #fbe3a6; --amber-ink: #8a5a08;
  --eng-1: rgba(96, 126, 162, .40); --eng-2: rgba(96, 126, 162, .22); --eng-3: rgba(96, 126, 162, .12);
  --eng-tk: rgba(82, 114, 152, .64); --eng-wash: rgba(96, 126, 162, .055);
  --ok: #146c39; --ok-bg: #dcf3e4; --inf: #6a3fc0; --inf-bg: #ece3fb;
  --unk: #1f55b8; --unk-bg: #dde8fb; --bad: #b3281d; --bad-bg: #fbe0dd;
  --scr: #0f1220; --scr-row: #181c2e; --scr-line: #23283d; --scr-gold: #ffd36b; --scr-cyan: #8de0ff;
  --scr-text: #c9cee3; --scr-mute: #7d84a3;
  --r-panel: 20px; --r-card: 16px; --r-small: 10px; --r-tiny: 6px;
}
* { box-sizing: border-box; }
html { background: var(--bg); }
body { margin: 0; color: var(--ink); font: 14px/1.5 var(--sans); -webkit-font-smoothing: antialiased; }
h1, h2, h3 { margin: 0; font-weight: 500; }
h2 { font-family: var(--display); font-size: 19px; letter-spacing: -.01em; }
h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--ink-3); margin: 14px 0 6px; font-weight: 600; }
ul { margin: 0; padding: 0; list-style: none; }
li, dd, pre, p, span, time { overflow-wrap: anywhere; }
button { font: inherit; color: inherit; cursor: pointer; }
input { font: inherit; }
.mono { font-family: var(--mono); font-size: .9em; }
.hint { margin: 2px 0 0; color: var(--ink-3); font-size: 13px; }
.error { color: var(--bad); }

/* header */
.top { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 20px; padding: 12px 28px;
  background: rgba(255, 255, 255, .82); backdrop-filter: blur(16px); border-bottom: 1px solid var(--line-1); }
.brand { display: flex; align-items: center; gap: 10px; }
.brand h1 { font-family: var(--display); font-size: 22px; letter-spacing: -.02em; line-height: 1; }
.kicker { margin: 2px 0 0; font: 600 10px/1 var(--mono); letter-spacing: .16em; text-transform: uppercase; color: var(--amber-ink); }
.lines { flex: 1; overflow-x: auto; }
.lines ul { display: inline-flex; gap: 4px; padding: 4px; background: var(--bg-2); border-radius: var(--r-small); box-shadow: inset 0 0 0 1px var(--line-1); }
.lines button { display: grid; text-align: left; gap: 0; padding: 6px 12px; border: 0; border-radius: var(--r-tiny); background: none; white-space: nowrap; }
.lines button b { font-weight: 600; font-size: 13px; }
.lines button small { color: var(--ink-3); font-size: 11px; }
.lines button:hover { background: rgba(255, 255, 255, .6); }
.lines button.selected { background: var(--card); box-shadow: 0 0 0 1px var(--line-2), 0 1px 2px rgba(22, 26, 43, .06); }
.lines button.selected b::after { content: ""; display: inline-block; width: 6px; height: 6px; margin-left: 6px; border-radius: 50%; background: var(--amber); vertical-align: middle; }
.conn { margin: 0; padding: 4px 10px 4px 22px; border-radius: 999px; font-size: 12px; color: var(--ink-2); background: var(--bg-2); position: relative; white-space: nowrap; max-width: 34rem; overflow: hidden; text-overflow: ellipsis; }
.conn::before { content: ""; position: absolute; left: 9px; top: 50%; width: 7px; height: 7px; margin-top: -3.5px; border-radius: 50%; background: var(--ink-3); }
.conn.on { color: var(--ok); background: var(--ok-bg); }
.conn.on::before { background: #2fb36a; box-shadow: 0 0 0 3px rgba(47, 179, 106, .18); }
.conn.off { color: var(--bad); background: var(--bad-bg); }
.conn.off::before { background: var(--bad); }

/* layout */
.room { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 18px; padding: 20px 28px 48px; max-width: 1680px; margin: 0 auto; }
[hidden] { display: none !important; }
.room > section, .room > aside { scroll-margin-top: 84px; }
.room .stage { grid-column: 1; grid-row: 1; }
.room .side { grid-column: 2; grid-row: 1; display: grid; gap: 18px; align-content: start; }
.room.dev { grid-template-columns: 1fr 1fr; }
.room.dev .log-panel, .room.dev .rules-panel { grid-column: 1 / -1; }
@media (max-width: 1100px) { .room, .room.dev { grid-template-columns: 1fr; } .room .side, .room .stage { grid-column: 1; grid-row: auto; } }

/* the stage: paper with the amber/blue wash and the drafting grid */
.stage { position: relative; border-radius: var(--r-panel); padding: 20px 22px 14px; overflow: hidden;
  border: 1px solid rgba(96, 126, 162, .20);
  background:
    radial-gradient(circle at 88% 10%, rgba(246, 200, 95, .22), transparent 44%),
    radial-gradient(circle at 8% 92%, rgba(124, 196, 248, .18), transparent 48%),
    linear-gradient(155deg, #f8f6f1 0%, #f1f3f7 100%); }
.stage::before { content: ""; position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(var(--eng-wash) 1px, transparent 1px) center / 40px 40px, linear-gradient(90deg, var(--eng-wash) 1px, transparent 1px) center / 40px 40px;
  -webkit-mask: radial-gradient(closest-side, #000 55%, transparent); mask: radial-gradient(closest-side, #000 55%, transparent); }
.stage > * { position: relative; }
.tk { position: absolute; width: 9px; height: 9px; pointer-events: none; }
.tk::before, .tk::after { content: ""; position: absolute; background: var(--eng-tk); }
.tk::before { left: 4px; top: 0; width: 1px; height: 9px; }
.tk::after { top: 4px; left: 0; height: 1px; width: 9px; }
.tk.tl { left: 10px; top: 10px; } .tk.tr { right: 10px; top: 10px; } .tk.bl { left: 10px; bottom: 10px; } .tk.br { right: 10px; bottom: 10px; }
.stage-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; }
.eyebrow { margin: 0; font: 600 10px/1 var(--mono); letter-spacing: .18em; text-transform: uppercase; color: var(--ink-3); }
.stage-head h2 { font-size: 30px; letter-spacing: -.03em; line-height: 1.15; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--ink-2); }
.legend li { display: flex; align-items: center; gap: 6px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--ink-3); }
.dot.working { background: var(--amber); } .dot.idle { background: #3b82d6; } .dot.blocked { background: #e0473b; }
.dot.starting { background: #8f6ad8; } .dot.stopped { background: #b8bac2; } .dot.unknown { background: transparent; box-shadow: inset 0 0 0 1.5px #9599a8; }
.graph { margin-top: 10px; min-height: 360px; }
.graph svg { display: block; width: 100%; height: auto; overflow: visible; }

/* the graph (SVG) */
.g-bus { fill: none; stroke: var(--eng-1); stroke-width: 1.1; stroke-linejoin: round; }
.g-bus.dashed { stroke-dasharray: 4 5; stroke: var(--eng-2); }
.g-bus.hot { stroke: var(--amber); stroke-width: 1.8; stroke-dasharray: 7 9; animation: flow .9s linear infinite; filter: drop-shadow(0 0 3px rgba(242, 179, 61, .65)); }
@keyframes flow { to { stroke-dashoffset: -32; } }
.g-feed { fill: none; stroke: var(--eng-2); stroke-width: 1.1; stroke-dasharray: 2 4; }
.g-joint { fill: var(--bg); stroke: var(--eng-1); stroke-width: 1.1; }
.g-band { fill: rgba(255, 255, 255, .28); stroke: var(--eng-2); stroke-dasharray: 5 5; }
.g-band-label { font: 600 10px var(--mono); letter-spacing: .16em; fill: var(--ink-3); }
.g-band-user { font: 500 15px var(--display); fill: var(--ink); }
.g-frame { fill: #ffffff; stroke: var(--line-2); stroke-width: 1; }
.g-frame.local { stroke: rgba(242, 179, 61, .75); fill: #fffdf7; }
.g-frame-label { font: 600 9.5px var(--mono); letter-spacing: .16em; fill: var(--ink-3); }
.g-frame-name { font: 600 13px var(--sans); fill: var(--ink); }
.g-tag { font: 600 9.5px var(--mono); letter-spacing: .1em; fill: var(--amber-ink); }
.g-tag-bg { fill: var(--amber-soft); }
.g-tick { stroke: var(--eng-tk); stroke-width: 1; }
.g-hairline { stroke: var(--eng-3); stroke-width: 1; }
.g-node { cursor: pointer; }
.g-node .box { fill: var(--surface); stroke: var(--line-1); stroke-width: 1; transition: stroke .2s; }
.g-node:hover .box { stroke: var(--line-3); }
.g-node.selected .box { stroke: var(--ink); stroke-width: 1.5; }
.g-node .bar { fill: var(--ink-3); }
.g-node .name { font: 600 13.5px var(--sans); fill: var(--ink); }
.g-node .sub { font: 11.5px var(--sans); fill: var(--ink-3); }
.g-node .meta { font: 11px var(--mono); fill: var(--ink-2); }
.g-node .pill-bg { fill: var(--bg-2); }
.g-node .pill { font: 600 10px var(--mono); letter-spacing: .04em; fill: var(--ink-2); }
.g-node .track { fill: var(--bg-2); }
.g-node .fill { fill: var(--amber); }
.g-node .mgr { font: 600 9px var(--mono); letter-spacing: .08em; fill: var(--inf); }
.g-node.working .bar, .g-node.running .bar { fill: var(--amber); }
.g-node.working .pill-bg { fill: var(--amber-soft); } .g-node.working .pill { fill: var(--amber-ink); }
.g-node.idle .bar { fill: #3b82d6; } .g-node.idle .pill-bg { fill: var(--unk-bg); } .g-node.idle .pill { fill: var(--unk); }
.g-node.blocked .box { stroke: #e0473b; stroke-width: 1.5; } .g-node.blocked .bar { fill: #e0473b; }
.g-node.blocked .pill-bg { fill: var(--bad-bg); } .g-node.blocked .pill { fill: var(--bad); } .g-node.blocked .meta { fill: var(--bad); }
.g-node.failed .bar { fill: var(--bad); } .g-node.failed .pill-bg { fill: var(--bad-bg); } .g-node.failed .pill { fill: var(--bad); }
.g-node.starting .bar { fill: #8f6ad8; } .g-node.starting .pill-bg { fill: var(--inf-bg); } .g-node.starting .pill { fill: var(--inf); }
.g-node.stopped .bar { fill: #b8bac2; } .g-node.stopped .name { fill: var(--ink-2); }
.g-node.unknown .box { stroke-dasharray: 4 3; fill: rgba(255, 255, 255, .6); } .g-node.unknown .bar { fill: #9599a8; }
.g-node.ping .box { stroke: var(--amber); stroke-width: 2; filter: drop-shadow(0 0 6px rgba(242, 179, 61, .55)); }
.g-node .pulse { fill: var(--amber); opacity: 0; }
.g-node.working .pulse { animation: pulse 1.6s ease-out infinite; }
@keyframes pulse { 0% { opacity: .55; r: 3; } 100% { opacity: 0; r: 11; } }
.g-flag { fill: #e0473b; } .g-flag-text { font: 700 9px var(--mono); letter-spacing: .12em; fill: #fff; }

/* the orchestrator: SaveSlot's recommended-plan card (white, amber ring, amber/blue glow) */
.g-hub { cursor: pointer; }
.g-hub .box { fill: url(#hubGlow); stroke: var(--amber); stroke-width: 2; }
.g-hub.selected .box { stroke: var(--ink); }
.g-hub .halo { fill: none; stroke: rgba(242, 179, 61, .22); stroke-width: 8; }
.g-hub .k { font: 600 9.5px var(--mono); letter-spacing: .18em; fill: var(--amber-ink); }
.g-hub .name { font: 500 24px var(--display); fill: var(--ink); letter-spacing: -.02em; }
.g-hub .sub { font: 12px var(--sans); fill: var(--ink-2); }
.g-hub .pill-bg { fill: var(--amber-soft); } .g-hub .pill { font: 600 10px var(--mono); fill: var(--amber-ink); }
.g-hub.blocked .pill-bg { fill: var(--bad-bg); } .g-hub.blocked .pill { fill: var(--bad); }
.g-hub.idle .pill-bg { fill: var(--unk-bg); } .g-hub.idle .pill { fill: var(--unk); }
.g-hub.ping .box { filter: drop-shadow(0 0 10px rgba(242, 179, 61, .55)); }
.g-hub-empty .box { fill: rgba(255, 255, 255, .5); stroke: var(--eng-1); stroke-dasharray: 5 5; }
.g-hub-empty .k { font: 600 9.5px var(--mono); letter-spacing: .18em; fill: var(--ink-3); }
.g-hub-empty .name { font: 500 17px var(--display); fill: var(--ink-2); }
.g-hub-empty .sub { font: 11px var(--mono); fill: var(--ink-3); }
.g-source .box { fill: var(--card); stroke: var(--eng-2); stroke-dasharray: 3 3; }
.g-source .name { font: 600 12px var(--sans); fill: var(--ink); }
.g-source .k { font: 600 9px var(--mono); letter-spacing: .14em; fill: var(--ink-3); }
.g-source.connected .dotc { fill: #2fb36a; } .g-source.disconnected .dotc { fill: #b8bac2; }
.g-empty { font: 500 16px var(--display); fill: var(--ink-3); }

/* cards */
.card { position: relative; background: var(--card); border-radius: var(--r-card); padding: 16px 18px; box-shadow: 0 0 0 1px var(--line-2); }
.card-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.btn-line { min-height: 30px; padding: 3px 12px; border-radius: var(--r-small); background: var(--card); border: 1px solid var(--line-3); font-size: 12.5px; font-weight: 600; }
.btn-line:hover { border-color: var(--ink-2); }
.count { display: inline-block; min-width: 22px; padding: 0 7px; border-radius: 999px; font: 600 12px/20px var(--sans); text-align: center; background: var(--bg-2); color: var(--ink-3); vertical-align: 3px; }
.count.hot { background: var(--bad-bg); color: var(--bad); }
.inbox-card { background: radial-gradient(120% 70% at 100% 0%, rgba(246, 200, 95, .18), transparent 60%), radial-gradient(90% 60% at 0% 0%, rgba(124, 196, 248, .12), transparent 70%), #fff; }
.inbox { display: grid; gap: 8px; margin-top: 10px; }
.inbox li button { width: 100%; display: grid; gap: 2px; text-align: left; padding: 9px 12px; border-radius: var(--r-small); border: 1px solid var(--line-2); background: #fff; }
.inbox li button:hover { border-color: var(--line-3); }
.inbox b { font-weight: 600; } .inbox small { color: var(--ink-3); font-size: 12px; }
.inbox .kind { justify-self: start; padding: 0 8px; border-radius: 999px; font: 600 10.5px/18px var(--mono); background: var(--bad-bg); color: var(--bad); }
.inbox .empty { color: var(--ink-3); font-size: 13px; padding: 4px 0; }
.detail { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 10px 0 0; font-size: 13px; }
.detail dt { color: var(--ink-3); }
.detail dd { margin: 0; font-family: var(--mono); font-size: 12px; }
.queue { display: grid; gap: 6px; }
.queue li { font-size: 12.5px; }
.queue button { width: 100%; text-align: left; padding: 6px 10px; border-radius: var(--r-tiny); border: 1px solid var(--line-2); background: var(--surface); font-family: var(--mono); font-size: 12px; }
.queue .empty { color: var(--ink-3); }
#accounts h3:first-child, #doctor h3:first-child { margin-top: 8px; }
#accounts li, #doctor li { font-size: 13px; padding: 3px 0; border-bottom: 1px solid var(--line-1); }
#doctor h3.error { color: var(--bad); } #doctor h3.warning { color: var(--amber-ink); }

/* screens: dark panels */
.screen { border-radius: var(--r-card); background: #161a2b; color: var(--scr-text); padding: 14px 16px; box-shadow: 0 0 0 1px var(--line-2); }
.screen h2 { color: #fafaf8; font-size: 17px; }
.screen-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; }
#log-filter { display: flex; gap: 8px; align-items: center; font: 11px var(--mono); color: #b4bad3; }
#log-filter input { width: 9rem; padding: 4px 8px; border-radius: var(--r-tiny); border: 1px solid #3a4160; background: #1d2236; color: #e6e9f5; }
#log-filter input::placeholder { color: #8a91b0; }
#log-filter input:focus { outline: none; border-color: var(--amber); }
#log-filter button { padding: 4px 10px; border-radius: var(--r-tiny); border: 1px solid var(--amber); background: var(--amber); color: var(--ink); font-weight: 600; font-size: 12px; }
.log { max-height: 20rem; overflow: auto; font: 12px/1.65 var(--mono);
  background-image: repeating-linear-gradient(0deg, rgba(255, 255, 255, .018) 0 1px, transparent 1px 3px); }
.log li { display: flex; gap: 10px; padding: 1px 4px; border-radius: 4px; }
.log li:hover { background: var(--scr-row); }
.log time { color: var(--scr-mute); flex: none; }
.log button, .log span { background: none; border: 0; padding: 0; text-align: left; color: var(--scr-text); font: inherit; }
.log button { color: var(--scr-cyan); }
.log button:hover { text-decoration: underline; }
.message h3 { color: var(--scr-gold); }
.screen pre { margin: 6px 0 0; padding: 10px 12px; border-radius: var(--r-small); background: var(--scr-row); color: var(--scr-text); font: 12px/1.55 var(--mono); white-space: pre-wrap; max-height: 22rem; overflow: auto; }
.screen h3 { color: #b4bad3; }
.room.topo .stage { grid-column: 1 / -1; grid-row: 1; }
.room.topo .side { grid-column: 1 / -1; grid-row: 2; grid-template-columns: 1fr 1fr; }
@media (max-width: 900px) { .room.topo .side { grid-template-columns: 1fr; } }
.screen ul li { font: 12px var(--mono); color: var(--scr-mute); }
.rules-panel { grid-column: 1 / -1; }

/* header additions: views and the needs-you pill */
.views { display: inline-flex; gap: 2px; padding: 3px; border-radius: var(--r-small); background: var(--bg-2); box-shadow: inset 0 0 0 1px var(--line-1); }
.views button { border: 0; background: none; padding: 6px 14px; border-radius: var(--r-tiny); font-weight: 600; font-size: 13px; color: var(--ink-2); }
.views button.selected { background: var(--card); color: var(--ink); box-shadow: 0 0 0 1px var(--line-2); }
.needs { border: 0; padding: 6px 12px; border-radius: 999px; background: var(--bad-bg); color: var(--bad); font-weight: 600; font-size: 12.5px; white-space: nowrap; }
.needs:hover { box-shadow: 0 0 0 1px rgba(179, 40, 29, .3); }
.btn-ink { border: 0; border-radius: var(--r-small); background: var(--ink); color: #fff; font-weight: 600; padding: 7px 14px; }
.btn-ink:hover { background: #2a2f45; }
.btn-ink.sm { padding: 4px 10px; font-size: 12px; }
.btn-main { position: relative; overflow: hidden; min-height: 40px; padding: 0 20px; border-radius: var(--r-small); border: 1px solid var(--amber); background: var(--amber); color: var(--ink); font-weight: 600; }
.btn-main:hover { background: var(--amber-on); }
.btn-main:disabled { opacity: .55; cursor: not-allowed; }

/* the collaboration room: tasks and members | the thread | its relations */
.collab { display: grid; grid-template-columns: 300px minmax(0, 1fr) 340px; gap: 18px; padding: 18px 28px 28px; max-width: 1680px; margin: 0 auto; height: calc(100vh - 62px); }
@media (max-width: 1200px) { .collab { grid-template-columns: 260px minmax(0, 1fr); height: auto; } .context { grid-column: 1 / -1; } }
.rail { display: grid; grid-template-rows: minmax(0, 1.3fr) minmax(0, 1fr); gap: 14px; min-height: 0; }
.rail-sec { background: var(--card); border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--line-2); padding: 12px 10px 10px; overflow: auto; min-height: 0; }
.rail-head { display: flex; justify-content: space-between; align-items: center; padding: 0 6px 8px; }
.rail-head h3 { margin: 0; }
.tasks, .subtasks { display: grid; gap: 4px; }
.subtasks { margin: 4px 0 2px 14px; padding-left: 10px; border-left: 1px solid var(--eng-2); }
.task { width: 100%; display: grid; gap: 6px; text-align: left; padding: 9px 10px; border-radius: var(--r-small); border: 1px solid transparent; background: none; }
.task:hover { background: var(--surface); }
.task.selected { background: #fffaf0; border-color: rgba(242, 179, 61, .7); }
.task-title { font-weight: 600; font-size: 13.5px; line-height: 1.35; }
.task.child .task-title { font-weight: 500; font-size: 13px; }
.task-meta { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--ink-3); }
.task-meta time { margin-left: auto; font-family: var(--mono); }
.tasks .empty { color: var(--ink-3); font-size: 13px; padding: 8px; }
.chip { display: inline-block; padding: 0 8px; border-radius: 999px; font: 600 11px/19px var(--sans); white-space: nowrap; }
.st-needs_you.chip { background: var(--bad-bg); color: var(--bad); }
.st-active.chip { background: var(--amber-soft); color: var(--amber-ink); }
.st-waiting.chip { background: var(--unk-bg); color: var(--unk); }
.st-done.chip { background: var(--ok-bg); color: var(--ok); }
.faces { display: inline-flex; }
.faces .av { width: 18px; height: 18px; font-size: 9.5px; margin-left: -5px; box-shadow: 0 0 0 2px var(--card); }
.faces .av:first-child { margin-left: 0; }
.av { flex: none; display: inline-grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; font: 700 12.5px var(--sans); color: #fff; background: #8b90a0; }
.av-person { background: var(--amber); color: var(--ink); }
.av-claude { background: #d97757; } .av-agy { background: #4b7be5; } .av-codex { background: var(--ink); }
.av-source { background: var(--bg-2); color: var(--ink-2); box-shadow: inset 0 0 0 1px var(--line-3); } .av-system { background: var(--bg-2); color: var(--ink-3); }
.roster { display: grid; gap: 8px; }
.group-person { margin: 6px 6px 2px; font: 500 15px var(--display); }
.group-device { margin: 6px 6px 4px; font: 600 10px var(--mono); letter-spacing: .12em; text-transform: uppercase; color: var(--ink-3); }
.member { position: relative; width: 100%; display: flex; align-items: center; gap: 10px; text-align: left; padding: 6px 8px; border-radius: var(--r-small); border: 0; background: none; }
.member:not(:disabled):hover { background: var(--surface); }
.member:disabled { cursor: default; }
.member .av { width: 28px; height: 28px; }
.member-text { display: grid; min-width: 0; }
.member-text b { font-size: 13px; font-weight: 600; }
.member-text small { font-size: 11.5px; color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.member .presence { position: absolute; left: 29px; top: 26px; width: 9px; height: 9px; border-radius: 50%; background: #b8bac2; box-shadow: 0 0 0 2px var(--card); }
.member.st-working .presence { background: var(--amber); } .member.st-idle .presence { background: #2fb36a; }
.member.st-blocked .presence { background: #e0473b; } .member.st-blocked small { color: var(--bad); }
.member.st-unknown .presence { background: transparent; box-shadow: 0 0 0 2px var(--card), inset 0 0 0 1.5px #9599a8; }
.member.hub { background: radial-gradient(120% 90% at 90% 0%, rgba(246, 200, 95, .22), transparent 65%), radial-gradient(90% 80% at 0% 0%, rgba(124, 196, 248, .14), transparent 70%), #fff; box-shadow: 0 0 0 1.5px rgba(242, 179, 61, .8); margin-bottom: 4px; }
.tag { margin-left: auto; flex: none; white-space: nowrap; padding: 0 7px; border-radius: 999px; font: 600 10.5px/18px var(--sans); background: var(--amber-soft); color: var(--amber-ink); }
.tag.ask { margin-left: 0; background: var(--bad-bg); color: var(--bad); }

.thread { position: relative; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; min-height: 0; border-radius: var(--r-panel); overflow: hidden; border: 1px solid rgba(96, 126, 162, .20);
  background: radial-gradient(circle at 92% 0%, rgba(246, 200, 95, .16), transparent 40%), radial-gradient(circle at 0% 100%, rgba(124, 196, 248, .12), transparent 45%), linear-gradient(155deg, #fcfbf8 0%, #f3f5f8 100%); }
.thread-headwrap { padding: 18px 24px 14px; border-bottom: 1px solid var(--line-1); background: rgba(255, 255, 255, .55); }
.thread-headwrap h2 { font-size: 26px; letter-spacing: -.025em; line-height: 1.2; margin: 4px 0 8px; }
.crumbs .link { border: 0; background: none; padding: 0; color: var(--amber-ink); font: inherit; letter-spacing: inherit; text-transform: none; font-size: 12px; }
.thread-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; font-size: 12.5px; color: var(--ink-2); }
.timeline { margin: 0; padding: 18px 24px; list-style: none; overflow: auto; display: grid; gap: 14px; align-content: start; }
.msg { display: flex; gap: 10px; align-items: flex-start; max-width: 760px; }
.msg.mine { flex-direction: row-reverse; margin-left: auto; }
.bubble { background: var(--card); border-radius: 14px; padding: 10px 14px; box-shadow: 0 0 0 1px var(--line-2); min-width: 0; }
.msg.mine .bubble { background: #fff6df; box-shadow: 0 0 0 1px rgba(242, 179, 61, .45); }
.msg.asks .bubble { box-shadow: 0 0 0 1.5px rgba(224, 71, 59, .55); }
.msg-top { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; font-size: 12.5px; }
.msg-top b { font-weight: 600; }
.msg-top .to { color: var(--ink-3); }
.msg-top time { margin-left: auto; padding-left: 10px; color: var(--ink-3); font: 11px var(--mono); }
.msg-body { margin: 0; white-space: pre-wrap; font-size: 14px; line-height: 1.55; }
.decision-card { border-radius: 14px; padding: 12px 16px; background: #fff; box-shadow: 0 0 0 1.5px rgba(224, 71, 59, .6); display: grid; gap: 6px; max-width: 760px; }
.eyebrow.bad { color: var(--bad); }
.decision-what { margin: 0; font: 13px var(--mono); }
.decision-actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; justify-content: space-between; }
.spawn-card { display: flex; align-items: center; gap: 10px; width: 100%; max-width: 760px; text-align: left; padding: 10px 14px; border-radius: 12px; border: 1px dashed var(--eng-1); background: rgba(255, 255, 255, .7); }
.spawn-card b { font-weight: 600; flex: 1; }
.spawn-card:hover { border-style: solid; }
.composer { margin: 0 16px 16px; padding: 10px 12px; border-radius: 14px; background: #fff; box-shadow: 0 0 0 1px var(--line-2), 0 6px 18px rgba(60, 40, 20, .06); display: grid; gap: 6px; }
.composer-to { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--ink-3); }
.composer-to select { font: 600 13px var(--sans); padding: 3px 8px; border-radius: var(--r-tiny); border: 1px solid var(--line-3); background: var(--surface); color: var(--ink); }
.composer textarea { width: 100%; resize: vertical; border: 0; outline: none; font: 14px/1.5 var(--sans); color: var(--ink); background: none; }
.composer-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.composer-foot .hint { font-size: 12px; }
.composer-foot .hint.error { color: var(--bad); }

.context { display: grid; gap: 14px; align-content: start; overflow: auto; min-height: 0; }
.context .card { padding: 14px 16px; }
.context h2 { font-size: 17px; margin-bottom: 8px; }
.rel-map svg { display: block; width: 100%; height: auto; }
.relmap .rl { fill: none; stroke: var(--eng-1); stroke-width: 1.1; }
.relmap .rl.shared { stroke: rgba(242, 179, 61, .9); stroke-dasharray: 4 4; }
.relmap .rlabel { font: 600 9px var(--mono); letter-spacing: .1em; fill: var(--ink-3); }
.relmap .rn { cursor: pointer; }
.relmap .rbox { fill: var(--surface); stroke: var(--line-2); }
.relmap .rn:hover .rbox { stroke: var(--line-3); }
.relmap .me .rbox { fill: #fff; stroke: var(--amber); stroke-width: 2; }
.relmap .me { cursor: default; }
.relmap .rtitle { font: 600 11.5px var(--sans); fill: var(--ink); }
.relmap .rmeta { font: 10.5px var(--sans); fill: var(--ink-3); }
.relmap .rmeta.amber { fill: var(--amber-ink); font-weight: 600; }
.relmap .rdot { fill: #b8bac2; }
.relmap .st-active .rdot { fill: var(--amber); } .relmap .st-needs_you .rdot { fill: #e0473b; } .relmap .st-done .rdot { fill: #2fb36a; } .relmap .st-waiting .rdot { fill: #3b82d6; }
.open-list { display: grid; gap: 4px; }
.open-row { width: 100%; display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; align-items: center; text-align: left; padding: 7px 8px; border-radius: var(--r-small); border: 0; background: none; }
.open-row:hover { background: var(--surface); }
.open-title { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.open-row small { grid-column: 2; font-size: 11.5px; color: var(--ink-3); }
.open-list .empty, .people .empty { color: var(--ink-3); font-size: 13px; }
.people { display: grid; gap: 8px; }
.who { display: flex; align-items: center; gap: 10px; }
.who .av { width: 26px; height: 26px; font-size: 11px; }

/* the overview: big tasks as lanes | what waits for you, the agents' hive */
.overview { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 18px; padding: 18px 28px 40px; max-width: 1680px; margin: 0 auto; align-items: start; }
@media (max-width: 1150px) { .overview { grid-template-columns: 1fr; } }
.ov-main { position: relative; border-radius: var(--r-panel); padding: 20px 22px 22px; border: 1px solid rgba(96, 126, 162, .20);
  background: radial-gradient(circle at 92% 0%, rgba(246, 200, 95, .18), transparent 42%), radial-gradient(circle at 0% 100%, rgba(124, 196, 248, .14), transparent 48%), linear-gradient(155deg, #fcfbf8 0%, #f3f5f8 100%); }
.ov-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.ov-head h2 { font-size: 28px; letter-spacing: -.03em; }
.ov-stats { display: flex; gap: 8px; flex-wrap: wrap; }
.stat { padding: 4px 12px; border-radius: 999px; background: rgba(255, 255, 255, .8); box-shadow: 0 0 0 1px var(--line-2); font-size: 12.5px; font-weight: 600; color: var(--ink-2); }
.stat.hot { background: var(--bad-bg); color: var(--bad); box-shadow: none; }
.lanes { display: grid; gap: 12px; }
.lanes .empty { color: var(--ink-3); padding: 20px 4px; }
.lane { position: relative; background: #fff; border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--line-2); padding: 14px 16px 12px 20px; overflow: hidden; }
.lane::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 5px; background: var(--lane); }
.lane.open { box-shadow: 0 0 0 1.5px var(--lane), 0 8px 24px rgba(60, 40, 20, .07); }
.lane-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.lane-title { border: 0; background: none; padding: 0; text-align: left; font: 500 19px/1.3 var(--display); letter-spacing: -.01em; color: var(--ink); }
.lane-title:hover { text-decoration: underline; text-decoration-color: var(--lane); text-underline-offset: 4px; }
.lane-right { display: flex; align-items: center; gap: 10px; flex: none; }
.ago { font: 11.5px var(--mono); color: var(--ink-3); }
.stall { font-size: 11.5px; font-weight: 600; color: var(--amber-ink); background: var(--amber-soft); padding: 0 8px; border-radius: 999px; line-height: 19px; }
.lane-bar { display: flex; gap: 3px; margin: 12px 0 8px; height: 10px; }
.seg { flex: 1; min-width: 14px; border: 0; padding: 0; border-radius: 3px; background: var(--bg-2); box-shadow: inset 0 0 0 1px var(--line-2); }
.seg.st-done { background: var(--lane); box-shadow: none; opacity: .9; }
.seg.st-active { background: repeating-linear-gradient(135deg, var(--lane) 0 6px, rgba(255, 255, 255, .55) 6px 10px); box-shadow: none; background-size: 200% 100%; animation: sweep 1.6s linear infinite; }
@keyframes sweep { to { background-position: -28px 0; } }
.seg.st-needs_you { background: #e0473b; box-shadow: none; }
.seg.st-waiting { background: #fff; box-shadow: inset 0 0 0 1.5px var(--lane); }
.seg:hover { transform: scaleY(1.4); }
.lane-meta { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12.5px; color: var(--ink-2); }
.crew { display: flex; flex-wrap: wrap; gap: 4px; }
.crew-tag { padding: 0 8px; border-radius: 999px; font: 600 11px/20px var(--mono); background: var(--surface); color: var(--ink-3); box-shadow: inset 0 0 0 1px var(--line-1); }
.crew-tag.busy { color: var(--ink); background: #fff; box-shadow: inset 0 0 0 1.5px var(--lane); }
.lane-call { display: flex; justify-content: space-between; align-items: center; gap: 12px; width: 100%; margin-top: 10px; padding: 8px 12px; border-radius: var(--r-small); border: 0; background: var(--bad-bg); color: var(--bad); text-align: left; font-size: 13px; }
.lane-call b { flex: none; font-weight: 600; }
.lane-call:hover { box-shadow: 0 0 0 1px rgba(179, 40, 29, .35); }
.lane-foot { display: flex; gap: 8px; margin-top: 10px; }
.tmap-wrap { margin-top: 12px; padding: 8px 8px 4px; border-radius: 12px; background: linear-gradient(var(--eng-wash) 1px, transparent 1px) 0 0 / 24px 24px, linear-gradient(90deg, var(--eng-wash) 1px, transparent 1px) 0 0 / 24px 24px, var(--surface); box-shadow: inset 0 0 0 1px var(--line-1); }
.tmap { display: block; width: 100%; height: auto; }
.tmap .tick { stroke: var(--eng-3); stroke-width: 1; }
.tmap .now { stroke: var(--amber); stroke-width: 1.2; stroke-dasharray: 3 3; }
.tmap .tlabel { font: 10px var(--mono); fill: var(--ink-3); }
.tmap .tedge { fill: none; stroke: var(--eng-1); stroke-width: 1.1; }
.tmap .tshare { fill: none; stroke: rgba(242, 179, 61, .95); stroke-width: 1.3; stroke-dasharray: 4 3; }
.tmap .trow { cursor: pointer; }
.tmap .tband { fill: transparent; }
.tmap .trow:hover .tband { fill: rgba(255, 255, 255, .85); }
.tmap .tdot { fill: #b8bac2; }
.tmap .st-active .tdot { fill: var(--lane); } .tmap .st-needs_you .tdot { fill: #e0473b; } .tmap .st-done .tdot { fill: #2fb36a; } .tmap .st-waiting .tdot { fill: #fff; stroke: var(--lane); stroke-width: 1.5; }
.tmap .ttitle { font: 600 13px var(--sans); fill: var(--ink); }
.tmap .root .ttitle { font: 500 15px var(--display); }
.tmap .st-done .ttitle { fill: var(--ink-3); font-weight: 500; }
.tmap .tsub { font: 11px var(--sans); fill: var(--ink-3); }
.tmap .telse { font: 600 10.5px var(--sans); fill: var(--amber-ink); }
.tmap .tspan { fill: var(--lane); opacity: .35; }
.tmap .st-active .tspan { opacity: .85; } .tmap .st-needs_you .tspan { fill: #e0473b; opacity: .8; } .tmap .st-waiting .tspan { fill: #fff; stroke: var(--lane); stroke-width: 1.5; opacity: 1; }
.tmap .thead { fill: #fff; stroke: var(--ink); stroke-width: 1.2; }
.ov-side { display: grid; gap: 14px; }
.ov-side h2 { font-size: 17px; margin-bottom: 6px; }
.needs-list { display: grid; gap: 6px; margin-top: 6px; }
.needs-list .empty { color: var(--ink-3); font-size: 13px; }
.need-row { position: relative; width: 100%; display: grid; gap: 2px; text-align: left; padding: 9px 12px 9px 16px; border-radius: var(--r-small); border: 1px solid var(--line-2); background: #fff; overflow: hidden; }
.need-row:hover { border-color: var(--line-3); }
.need-row .stripe { position: absolute; left: 0; top: 0; bottom: 0; width: 4px; }
.need-row b { font-size: 12.5px; font-weight: 600; color: var(--bad); }
.need-row span { font-size: 13.5px; }
.need-row small { font-size: 11.5px; color: var(--ink-3); }
.hive-wrap svg { display: block; width: 100%; height: auto; margin-top: 8px; }
.hive .hlabel { font: 600 10px var(--mono); letter-spacing: .1em; fill: var(--ink-3); text-transform: uppercase; }
.hive .hcell { cursor: pointer; }
.hive .hpoly { fill: #fff; stroke: var(--line-3); stroke-width: 1; transition: transform .2s; }
.hive .st-working .hpoly { stroke: rgba(22, 26, 43, .25); }
.hive .st-blocked .hpoly { stroke: #e0473b; stroke-width: 2; }
.hive .st-stopped .hpoly, .hive .st-starting .hpoly { fill: var(--bg-2); }
.hive .st-unknown .hpoly { stroke-dasharray: 3 3; fill: var(--surface); }
.hive .hub .hpoly { stroke: var(--amber); stroke-width: 2; }
.hive .hname { font: 700 10.5px var(--sans); fill: var(--ink); pointer-events: none; }
.hive .st-stopped .hname, .hive .st-unknown .hname { fill: var(--ink-3); }
.hive .hq { fill: #e0473b; } .hive .hqt { font: 700 9px var(--sans); fill: #fff; pointer-events: none; }
.legend-list { display: grid; gap: 4px; margin-top: 8px; font-size: 12px; color: var(--ink-2); }
.legend-list li { display: flex; align-items: center; gap: 8px; }
.ldot { width: 10px; height: 10px; border-radius: 3px; flex: none; }

`;

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6c85f"/><stop offset="1" stop-color="#7cc4f8"/></linearGradient></defs><rect x="1" y="1" width="30" height="30" rx="8" fill="#161a2b"/><path d="M8 22 L16 10 L24 22" fill="none" stroke="url(#g)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16" cy="10" r="3" fill="#f2b33d"/><circle cx="8" cy="22" r="2.2" fill="#7cc4f8"/><circle cx="24" cy="22" r="2.2" fill="#7cc4f8"/></svg>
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
