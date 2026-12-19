// batolin ui's page assets (4.13 & decision 0034 — Fluxvita × Linear Interactive Spatial Canvas):
//   - Official Fluxvita warm alabaster + amber gold (#f2b33d) & sky/steel blue (#2f6fe0) wash
//     over a live dot-matrix & ASCII drafting canvas.
//   - Harmonized tactile micro-curves (6-10px), translucent frosted glass floating chrome,
//     delicate multi-layer Linear elevation, zero harsh boxy edges.
//   - Interactive pan/zoom canvas, draggable nodes, port drag-to-connect, trackpad pinch semantic
//     zoom into Multi-Line Constellation + Parallel Multi-Timelines, Floating Multi-Decision
//     Triage Deck, and Global ⌘K Cross-Line Floating Command Palette.

import { readFileSync } from "node:fs";
import type { Asset } from "./server.ts";

const SCRIPTS = [
  "app.js",
  "boot.js",
  "collab.js",
  "dom.js",
  "graph.js",
  "icons.js",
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
<div class="top-left">
<div class="brand"><img src="icon.svg" alt="" width="20" height="20"><h1>batolin</h1></div>
<span class="top-sep">/</span>
<select id="line-select" class="line-select" aria-label="切换 Line"></select>
<div id="line-badges" class="line-badges" aria-label="Line 摘要"></div>
</div>
<nav aria-label="Views" class="views">
<span id="nav-slider" class="nav-slider" aria-hidden="true"></span>
<button type="button" data-view="now" class="selected" title="空间领地画布与时间轴"><span class="nav-ic" data-icon="canvas"></span><span>画布</span></button>
<button type="button" data-view="collab" title="消息线程与完整对话"><span class="nav-ic" data-icon="threads"></span><span>线程</span></button>
<button type="button" data-view="dev" title="运行日志、规则与诊断"><span class="nav-ic" data-icon="ops"></span><span>运维</span></button>
</nav>
<div class="top-right">
<button type="button" id="needs-pill" class="needs-btn" hidden></button>
<button type="button" id="desk-toggle-btn" class="hdr-btn" title="在极简指令台与空间画布间切换 (⌘.)"><span class="btn-ic" data-icon="canvas"></span><span id="desk-toggle-label">进入画布</span></button>
<button type="button" id="overview-toggle-btn" class="hdr-btn" title="双指捏合缩小或按 G 切换全线星图"><span class="btn-ic" data-icon="overview"></span><span id="overview-toggle-label">全线</span></button>
<button type="button" id="quick-dispatch-btn" class="hdr-btn is-gold-soft" title="全局跨 Line 派发指令 (⌘K / /)"><span class="btn-ic" data-icon="command"></span><span>派发</span><kbd>⌘K</kbd></button>
<span id="status" role="status" class="conn" title="本机连接状态">连接中</span>
</div>
</header>

<main>
<div id="view-now" class="workspace-shell">
<section id="canvas-stage" class="canvas-stage" aria-label="可拖拽缩放的四维领地画布">
<canvas id="canvas-ambient" class="canvas-ambient" aria-hidden="true"></canvas>

<!-- Minimal Entry Command Desk (default serene first-open surface!) -->
<section id="entry-desk" class="entry-desk" aria-label="极简指令台" hidden>
<div class="ed-inner">
<div id="entry-presence" class="ed-presence"></div>
<form id="entry-form" class="ed-card">
<input type="file" id="entry-file-input" multiple hidden>
<div class="ed-input-wrap">
<textarea id="entry-text" rows="3" placeholder="想让席位做什么…  @ 指定席位  / 切模式  拖入文件或粘贴截图"></textarea>
<div id="entry-popover" class="cmd-popover" hidden></div>
</div>
<div id="entry-tray" class="cmd-tray" hidden></div>
<div id="entry-note" class="cmd-note-row" hidden></div>
<div class="ed-foot">
<div class="ed-foot-left">
<button type="button" id="entry-target-btn" class="chip-btn target-btn" title="切换目标席位 (@)"></button>
<button type="button" id="entry-mode-btn" class="chip-btn mode-btn" title="切换送达级别 (turn / now)">turn</button>
<button type="button" id="entry-attach-btn" class="tool-pill" title="附加文件或粘贴截图"><span class="btn-ic" data-icon="paperclip"></span></button>
</div>
<button type="submit" id="entry-send-btn" class="btn-gold" title="发送指令 (⌘↵)"><span class="btn-ic" data-icon="send"></span><span>发送</span><kbd>⌘↵</kbd></button>
</div>
</form>
<div id="entry-zero-bar" class="ed-zero-bar" hidden></div>
<div id="entry-doorways" class="ed-doorways"></div>
</div>
</section>

<!-- Floating Top-Left: Multi-Decision Triage Deck + Permission Governance Dry-Run Inspector -->
<div id="triage-dock" class="triage-dock" hidden></div>
<div id="perm-inspector" class="perm-inspector" hidden></div>

<!-- Floating Top-Right: Lens Switch (Flow | Permission X-Ray) + Compact Canvas Controls -->
<div class="canvas-float-tr">
<div id="lens-switch" class="lens-switch" role="tablist" aria-label="画布透镜切换">
<span id="lens-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="lens-flow-btn" class="lens-btn is-on" title="运行流转视角"><span class="btn-ic" data-icon="pulse"></span><span>流转</span></button>
<button type="button" id="lens-perm-btn" class="lens-btn" title="权限与隔离透镜 (P)"><span class="btn-ic" data-icon="shield"></span><span>权限</span></button>
</div>
<div class="canvas-meta" id="canvas-meta"></div>
<div class="canvas-controls">
<button type="button" id="ctrl-rules" class="ctrl-btn is-on" title="静态规则骨架 (L)"><span class="btn-ic" data-icon="layers"></span></button>
<button type="button" id="ctrl-active-only" class="ctrl-btn" title="仅高亮活跃与异常节点"><span class="btn-ic" data-icon="filter"></span></button>
<button type="button" id="ctrl-reset-pos" class="ctrl-btn" title="恢复节点默认排布" hidden><span class="btn-ic" data-icon="reset-pos"></span></button>
<button type="button" id="ctrl-clear-focus" class="ctrl-btn is-accent" title="清除联动筛选 (Esc)" hidden><span class="btn-ic" data-icon="close"></span><span>重置</span></button>
</div>
</div>

<!-- Single-Line Interactive Pan/Zoom/Drag Spatial Viewport -->
<div id="territory-viewport" class="territory-viewport" aria-label="无限画布视口：拖拽平移或框选，双指捏合缩放，拖拽任意节点/设备整组排布，右侧 + 端口拉线">
<div id="territory-world" class="territory-world">
<div class="territory-stage-stack">
<div id="territory-graph" class="territory-graph"></div>
<svg id="canvas-fx-layer" class="canvas-fx-layer" aria-hidden="true"></svg>
</div>
</div>
<div id="marquee-box" class="marquee-box" hidden></div>
<div id="canvas-tooltip" class="canvas-tooltip" hidden></div>
</div>

<!-- Multi-Line Spatial Orbital Cosmos (Unified Infinite Canvas with Shared Resource Spine!) -->
<div id="constellation-view" class="constellation-view" hidden>
<div class="const-head">
<div class="const-title"><span class="btn-ic" data-icon="spark"></span><h2>全线星环宇宙</h2><span class="const-sub">悬停底座设备/额度透视跨线争抢 · 拖拽星环自由排布 · 点击任意星环潜入画布</span></div>
<button type="button" id="const-exit-btn" class="btn-glass sm"><span class="btn-ic" data-icon="zoom-in"></span><span>潜入当前 Line</span></button>
</div>
<div id="cosmos-viewport" class="cosmos-viewport" aria-label="全线空间星环画布">
<div id="cosmos-stage" class="cosmos-stage"></div>
<div id="cosmos-tooltip" class="canvas-tooltip" hidden></div>
</div>
</div>

<!-- Floating Bottom-Left: Canvas Interaction Mode Pill (Hand Pan H / Marquee Select V) -->
<div id="canvas-tools" class="canvas-tools" aria-label="画布交互工具">
<span id="tool-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="tool-pan-btn" class="zh-btn is-on" title="平移模式 (H / 按住 Space 临时抓手)"><span class="btn-ic" data-icon="hand"></span></button>
<button type="button" id="tool-select-btn" class="zh-btn" title="框选多选模式 (V / Shift+拖拽)"><span class="btn-ic" data-icon="cursor"></span></button>
<button type="button" id="sel-count-badge" class="sel-badge" title="点击取消多选 (Esc)" hidden></button>
</div>

<!-- Floating Bottom-Center: Skydive-style Command Trigger Pill (always 1 click away) -->
<button type="button" id="skydive-pill" class="skydive-pill" title="脱离画布直接跨 Line 派发指令 (⌘K)">
<span class="sk-dot"></span>
<span class="sk-label">向任意 Line / 席位派发指令…</span>
<kbd class="sk-kbd">⌘K</kbd>
</button>

<!-- Floating Bottom-Right: Live Interactive MiniMap + Zoom & Semantic Overview HUD -->
<div id="canvas-minimap" class="canvas-minimap" aria-label="画布缩略导航图（点击或拖拽跳转视口）"></div>
<div id="zoom-hud" class="zoom-hud" aria-label="画布缩放控制">
<button type="button" id="zoom-out-btn" class="zh-btn" title="缩小 (捏合缩小至 <62% 进入全线星图)"><span class="btn-ic" data-icon="zoom-out"></span></button>
<button type="button" id="zoom-pct-btn" class="zh-pct" title="点击复位 100% 并居中">100%</button>
<button type="button" id="zoom-in-btn" class="zh-btn" title="放大"><span class="btn-ic" data-icon="zoom-in"></span></button>
<span class="zh-sep"></span>
<button type="button" id="zoom-fit-btn" class="zh-btn" title="适配画布 (F)"><span class="btn-ic" data-icon="fit"></span></button>
<button type="button" id="zoom-map-btn" class="zh-btn is-on" title="切换右下角缩略图 (M)"><span class="btn-ic" data-icon="map"></span></button>
<button type="button" id="zoom-const-btn" class="zh-btn" title="全线星图总览 (G)"><span class="btn-ic" data-icon="overview"></span></button>
</div>

<!-- Docked Shared Account Quota Rail -->
<div id="account-rail" class="account-rail" aria-label="共享账号额度池" hidden></div>
</section>

<!-- Bottom Interactive Task Timeline (Single-Line OR Multi-Line Parallel mode) -->
<section id="timeline-dock" class="timeline-dock" aria-label="任务因果时间轴">
<div class="tl-head">
<div class="tl-head-left">
<span class="tl-title-ic" data-icon="timeline"></span>
<div id="tl-filters" class="tl-filters" role="tablist" aria-label="时间轴筛选"></div>
<span id="tl-coverage" class="tl-cov" hidden></span>
</div>
<div class="tl-head-right">
<span id="tl-hint" class="tl-hint"></span>
<button type="button" id="tl-toggle-size" class="ic-btn sm" title="展开/收起时间轴"><span class="btn-ic" data-icon="chevron-up"></span></button>
</div>
</div>
<div id="tl-cascade-bar" class="tl-cascade-bar" hidden></div>
<div id="tl-body" class="tl-body"></div>
</section>
</div>

<div id="view-collab" class="collab" hidden>
<aside class="rail">
<section class="rail-sec"><div class="rail-head"><h3>线程</h3><button type="button" id="new-task" class="btn-subtle sm">＋ 新建</button></div><p id="tasks-coverage" class="cov-banner" hidden></p><ul id="tasks" class="tasks"></ul></section>
<section class="rail-sec"><div class="rail-head"><h3>席位</h3></div><div id="roster" class="roster"></div></section>
</aside>
<section class="thread">
<div id="thread-head" class="thread-headwrap"></div>
<ol id="thread-body" class="timeline"></ol>
<form id="composer" class="composer">
<div class="composer-to"><select id="composer-to" aria-label="收件席位"></select><span id="composer-mode" class="hint"></span><label id="composer-cc-wrap" class="check-inline cc" hidden><input type="checkbox" id="composer-cc" checked><span>CC 总控</span></label><label class="check-inline"><input type="checkbox" id="composer-now-mode"><span>now</span></label><div id="composer-risks" class="cmd-risks" hidden></div></div>
<p id="composer-guard" class="cmd-guard" hidden></p>
<textarea id="composer-text" rows="2" placeholder="输入内容或回复提问… (⌘↵ 发送)"></textarea>
<div class="composer-foot"><p id="composer-note" class="hint"></p><button type="submit" id="composer-send" class="btn-gold sm">发送</button></div>
</form>
</section>
<aside class="context">
<section class="panel side-sec"><h3>因果 (refs)</h3><div id="rel-map" class="rel-map"></div></section>
<section class="panel side-sec"><h3>其他未结束</h3><ul id="rel-list" class="open-list"></ul></section>
<section class="panel side-sec"><h3>参与者</h3><ul id="participants" class="people"></ul></section>
</aside>
</div>

<div id="view-dev" class="room dev" hidden>
<section class="panel dev-prefs"><div><h3>会话偏好</h3><p class="hint">仅存当前标签页会话，不影响本机配置与规则。</p></div><button type="button" id="default-view-btn" class="btn-subtle sm">默认视图：画布</button></section>
<section class="screen log-panel"><div class="screen-head"><h2>Run log</h2>
<form id="log-filter"><label>seat <input name="seat" autocomplete="off" placeholder="any"></label><label>subject <input name="subject" autocomplete="off" placeholder="any"></label><button type="submit">Filter</button></form></div>
<ul id="log" class="log"></ul><div id="message" class="message"></div></section>
<section class="screen rules-panel"><div class="screen-head"><h2>Rules</h2></div><div id="rules"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>Accounts</h3><button id="accounts-again" type="button" class="btn-subtle sm">刷新</button></div><div id="accounts"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>doctor</h3><button id="doctor-again" type="button" class="btn-subtle sm">复查</button></div><div id="doctor"></div></section>
</div>
</main>

<!-- Global Cross-Line ⌘K Floating Command Palette (works above ANY view & ANY line!) -->
<div id="palette-backdrop" class="palette-backdrop" hidden></div>
<section id="cmd-palette" class="cmd-palette" role="dialog" aria-label="全局跨 Line 派发指令台" hidden>
<form id="now-composer" class="pal-form">
<input type="file" id="now-file-input" multiple hidden>
<div class="pal-top">
<div class="pal-top-left">
<select id="pal-line-select" class="pal-line-sel" aria-label="选择目标 Line"></select>
<span class="pal-slash">/</span>
<button type="button" id="now-target-btn" class="chip-btn target-btn" title="切换目标席位 (@)"></button>
<button type="button" id="now-mode-chip" class="chip-btn mode-btn" title="切换送达级别 (turn / now)">turn</button>
<button type="button" id="now-wait-btn" class="chip-btn wait-btn" title="添加前置条件依赖（满足后自动投递）"><span class="btn-ic" data-icon="hourglass"></span><span id="now-wait-label">直接</span></button>
</div>
<button type="button" id="pal-close-btn" class="ic-btn" title="关闭 (Esc)"><span class="btn-ic" data-icon="close"></span></button>
</div>
<div class="cmd-input-wrap">
<textarea id="now-text" rows="3" placeholder="向任意 Line 的任意席位派发任务…  @ 指定席位或线程  / 切模式  拖入文件或粘贴截图"></textarea>
<div id="now-popover" class="cmd-popover" hidden></div>
</div>
<div id="now-wait-picker" class="wait-picker" hidden></div>
<div id="now-tray" class="cmd-tray" hidden></div>
<div id="now-guard-row" class="cmd-guard-row" hidden>
<div class="cmd-guard-left"><span class="btn-ic" data-icon="alert"></span><span id="now-guard" class="cmd-guard"></span><div id="now-risks" class="cmd-risks" hidden></div></div>
<label id="now-cc-wrap" class="check-inline cc" hidden><input type="checkbox" id="now-cc" checked><span>CC 总控</span></label>
</div>
<div id="now-note-row" class="cmd-note-row" hidden><span id="now-note" class="cmd-note"></span></div>
<div class="pal-foot">
<div class="pal-tools">
<button type="button" id="now-attach-btn" class="tool-pill" title="添加文件或图片"><span class="btn-ic" data-icon="paperclip"></span><span>附件</span></button>
<button type="button" id="now-at-btn" class="tool-pill" title="提及席位或线程 (@)"><span class="btn-ic" data-icon="at"></span><span>席位</span></button>
<button type="button" id="now-slash-btn" class="tool-pill" title="快捷指令 (/)"><span class="btn-ic" data-icon="slash"></span><span>模式</span></button>
</div>
<div class="pal-submit-wrap">
<span class="pal-hint">支持跨 Line 直派，不打断当前视角</span>
<button type="submit" id="now-send" class="btn-gold" title="发送 (⌘↵)"><span class="btn-ic" data-icon="send"></span><span>派发</span><kbd>⌘↵</kbd></button>
</div>
</div>
</form>
</section>

<!-- Floating Post-Send Receipt Toast -->
<div id="now-receipt" class="toast-receipt" hidden></div>

<!-- Slide-Over Seat Inspector Drawer -->
<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="seat-drawer" class="seat-drawer" aria-label="席位检查器" hidden>
<div class="drawer-head">
<div class="drawer-head-info">
<div class="drawer-title-row"><span id="drawer-host-ic" class="drawer-host-ic"></span><h2 id="drawer-seat-name"></h2><span id="drawer-seat-state" class="state-pill"></span></div>
<p id="drawer-seat-sub" class="hint mono"></p>
</div>
<button type="button" id="drawer-close" class="ic-btn" title="关闭 (Esc)"><span class="btn-ic" data-icon="close"></span></button>
</div>
<div id="drawer-actions" class="drawer-actions"></div>
<div id="drawer-tabs" class="drawer-tabs" role="tablist" aria-label="席位详情标签">
<span id="drawer-tab-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="drawer-tab-overview" class="drawer-tab is-on" role="tab" aria-selected="true">概览与队列</button>
<button type="button" id="drawer-tab-transcript" class="drawer-tab" role="tab" aria-selected="false"><span>实时会话</span><span id="drawer-tx-badge" class="drawer-tab-cnt" hidden>0</span></button>
</div>
<div id="drawer-overview-pane" class="drawer-pane">
<section id="drawer-question-sec" class="drawer-sec is-gold-sec" hidden></section>
<section id="drawer-steps-sec" class="drawer-sec" hidden>
<div class="drawer-sec-head"><span class="drawer-subhead">内部进度</span><span class="badge-muted">只读投影</span></div>
<div id="drawer-steps" class="drawer-steps"></div>
</section>
<dl id="drawer-detail" class="detail"></dl>
<div class="drawer-sec-head"><span class="drawer-subhead">待投递队列</span><span id="drawer-queue-cnt" class="badge-muted mono">0</span></div>
<ul id="drawer-queue" class="queue"></ul>
</div>
<div id="drawer-transcript-pane" class="drawer-pane" hidden>
<div class="tx-toolbar">
<div id="drawer-tx-filters" class="tx-filters">
<button type="button" class="tx-filter is-on" data-tx-filter="all">全部</button>
<button type="button" class="tx-filter" data-tx-filter="chat">对话</button>
<button type="button" class="tx-filter" data-tx-filter="tools">工具</button>
</div>
<span id="drawer-tx-scope" class="badge-muted">只读 · 本机 0036</span>
</div>
<div id="drawer-tx-notice" class="tx-notice" hidden></div>
<ul id="drawer-tx-list" class="tx-list"></ul>
</div>
</aside>
<!-- 0034 / #383 Decision Inbox Confirmation Sheet (Proof of Presence) -->
<div id="proposal-backdrop" class="drawer-backdrop" hidden></div>
<section id="proposal-sheet" class="proposal-sheet" aria-label="治理提案确认" hidden></section>
<section id="overlay-shell" class="overlay-shell" aria-label="Batolin 桌面悬浮浮层" hidden></section>
<div id="morph-layer" class="morph-layer" aria-hidden="true"></div>
</body>
</html>
`;

const STYLE = `:root {
  color-scheme: light;
  --sans: "Inter", "DM Sans", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;

  /* Flat-Floating Airy System: Cerulean Sky-Blue <-> Warm Sunlit Gold Dynamic Shift */
  --bg: #f6fbff;
  --bg-2: #edf5fc;
  --surface: #ffffff;
  --glass: rgba(255, 255, 255, .90);
  --glass-strong: rgba(255, 255, 255, .96);
  --ink: #0f172a;
  --ink-2: #475569;
  --ink-3: #8a99ad;

  --gold: #f5b82e;
  --gold-on: #d98a0b;
  --gold-soft: rgba(245, 184, 46, .14);
  --gold-wash: rgba(251, 191, 36, .18);
  --gold-ink: #9a6004;

  --blue: #0ea5e9;
  --blue-bright: #38bdf8;
  --blue-sky: #7dd3fc;
  --blue-soft: rgba(14, 165, 233, .10);
  --blue-wash: rgba(56, 189, 248, .18);
  --indigo: #0284c7;
  --indigo-soft: rgba(14, 165, 233, .10);
  --morph-grad: linear-gradient(120deg, #38bdf8 0%, #0ea5e9 46%, #f5b82e 100%);

  --hair: rgba(14, 116, 168, .055);
  --hair-mid: rgba(14, 116, 168, .10);
  --hair-strong: rgba(14, 116, 168, .16);
  --eng-line: rgba(56, 145, 196, .15);
  --eng-mid: rgba(56, 145, 196, .25);
  --eng-tick: rgba(56, 145, 196, .54);

  --ok: #059669;
  --ok-dot: #10b981;
  --ok-bg: rgba(16, 185, 129, .10);
  --bad: #ef4444;
  --bad-bg: rgba(239, 68, 68, .09);

  --scr: #131826;
  --scr-row: #1c2235;
  --scr-text: #d6dcf0;

  /* Crisp architectural micro-radii & liquid spring deceleration (zero bloated 999px/22px bubbles!) */
  --r-xs: 4px;
  --r: 6px;
  --r-md: 8px;
  --r-lg: 10px;
  --ease: cubic-bezier(.22, 1, .36, 1);

  /* Pure flat-floating elevation (zero inset glass rims, pure soft atmospheric lift) */
  --el-1: 0 2px 6px rgba(14, 116, 168, .05), 0 8px 20px -6px rgba(14, 116, 168, .09);
  --el-2: 0 4px 12px rgba(14, 116, 168, .07), 0 14px 32px -8px rgba(14, 116, 168, .13);
  --el-3: 0 10px 24px rgba(14, 116, 168, .08), 0 26px 56px -14px rgba(14, 116, 168, .18);
}

* { box-sizing: border-box; }
html, body { height: 100%; background: var(--bg); }
body {
  margin: 0;
  color: var(--ink);
  font: 13px/1.45 var(--sans);
  -webkit-font-smoothing: antialiased;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
h1, h2, h3 { margin: 0; font-weight: 600; letter-spacing: -.015em; }
ul, ol { margin: 0; padding: 0; list-style: none; }
li, dd, pre, p, span, time { overflow-wrap: anywhere; }
button { font: inherit; color: inherit; cursor: pointer; transition: transform .11s var(--ease), background .15s var(--ease), color .15s var(--ease), box-shadow .16s var(--ease), opacity .15s var(--ease); }
button:not(:disabled):active { transform: scale(.965); }
input, select, textarea { font: inherit; color: inherit; }
.mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.hint { margin: 0; color: var(--ink-3); font-size: 11.5px; }
.error { color: var(--bad); }
[hidden] { display: none !important; }
.ic { display: inline-block; vertical-align: middle; flex: none; }
.btn-ic, .nav-ic, .tl-title-ic { display: inline-flex; align-items: center; justify-content: center; flex: none; }

/* =====================================================================
   HEADER — Linear-grade weightless frosted chrome (48px)
   ===================================================================== */
.top {
  position: relative;
  z-index: 25;
  flex: none;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 10px;
  height: 50px;
  padding: 0 18px;
  background: rgba(248, 251, 255, .64);
  backdrop-filter: blur(22px) saturate(160%);
  border-bottom: 1px solid rgba(15, 23, 42, .035);
}
.top-left { display: flex; align-items: center; gap: 7px; min-width: 0; }
.brand { display: flex; align-items: center; gap: 7px; flex: none; }
.brand h1 { font-size: 14px; font-weight: 700; letter-spacing: -.025em; }
.top-sep { color: var(--hair-strong); font-family: var(--mono); }
.line-select {
  border: 1px solid transparent;
  background: transparent;
  padding: 4px 8px;
  border-radius: var(--r);
  font: 600 13px var(--mono);
  color: var(--ink);
  cursor: pointer;
  max-width: 190px;
  transition: background .15s var(--ease), border-color .15s var(--ease);
}
.line-select:hover, .line-select:focus {
  background: var(--glass-strong);
  border-color: var(--hair-mid);
  outline: none;
}
.line-badges { display: inline-flex; align-items: center; gap: 5px; }
.lb-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: var(--r-xs);
  background: rgba(255, 255, 255, .74);
  box-shadow: var(--el-1);
  font: 600 11px var(--mono);
  color: var(--ink-2);
}
.lb-chip.is-star { color: var(--gold-ink); background: rgba(242, 179, 61, .13); }
.lb-chip.is-mesh { color: var(--blue); background: var(--blue-soft); }

/* Soft segmented pill nav (Linear style — continuous sliding paper pill) */
.views {
  position: relative;
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: rgba(23, 26, 38, .05);
  justify-self: center;
}
.nav-slider {
  position: absolute;
  top: 3px;
  left: 0;
  height: calc(100% - 6px);
  border-radius: var(--r);
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, .08), 0 0 0 1px rgba(15, 23, 42, .05);
  transition: transform .24s var(--ease), width .24s var(--ease), opacity .16s;
  pointer-events: none;
  z-index: 0;
}
.views button {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 0;
  background: transparent;
  padding: 4px 12px;
  border-radius: var(--r);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink-2);
  transition: color .16s var(--ease);
}
.views button:hover { color: var(--ink); }
.views button.selected {
  color: var(--ink);
  font-weight: 600;
}

.top-right { display: flex; align-items: center; justify-content: flex-end; gap: 7px; }
.needs-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 248, 232, .94);
  color: var(--gold-ink);
  font: 700 11.5px var(--mono);
  box-shadow: 0 3px 12px -3px rgba(245, 184, 46, .28);
}
.needs-btn:hover { background: #fff4d6; transform: translateY(-1px); }

.hdr-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--r);
  background: var(--glass);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 500;
  transition: transform .18s var(--ease), background .24s var(--ease), color .2s var(--ease), box-shadow .2s var(--ease);
}
.hdr-btn:hover { color: var(--ink); background: #ffffff; box-shadow: var(--el-2); transform: translateY(-2px); }
.hdr-btn.is-on {
  background: var(--morph-grad);
  background-size: 200% 100%;
  background-position: 82% 50%;
  color: #ffffff;
  font-weight: 600;
  box-shadow: 0 6px 18px -4px rgba(245, 184, 46, .42);
}
.hdr-btn.is-active { background: var(--blue); color: #fff; box-shadow: 0 6px 18px -4px rgba(14, 165, 233, .40); }
.hdr-btn.is-gold-soft {
  background: linear-gradient(120deg, rgba(14, 165, 233, .13) 0%, rgba(245, 184, 46, .16) 100%);
  color: var(--blue);
  font-weight: 600;
  box-shadow: var(--el-1);
}
.hdr-btn.is-gold-soft:hover {
  background: var(--morph-grad);
  background-size: 200% 100%;
  background-position: 35% 50%;
  color: #ffffff;
  box-shadow: 0 8px 22px -5px rgba(14, 165, 233, .42);
}
.hdr-btn kbd {
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(15, 23, 42, .06);
  font: 600 10px var(--mono);
  color: inherit;
}

.conn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--r);
  background: var(--glass);
  box-shadow: var(--el-1);
  font: 600 11px var(--mono);
  color: var(--ink-3);
}
.conn::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--ink-3); }
.conn.on { color: var(--ok); }
.conn.on::before { background: var(--ok-dot); box-shadow: 0 0 0 3px rgba(16, 185, 129, .20); }
.conn.off { color: var(--bad); }
.conn.off::before { background: var(--bad); }

/* =====================================================================
   SHARED FLAT-FLOATING CHROMATIC MORPH BUTTONS (Cerulean <-> Sunlit Gold)
   ===================================================================== */
.btn-gold {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: var(--r);
  background: var(--morph-grad);
  background-size: 220% 100%;
  background-position: 0% 50%;
  color: #ffffff;
  font-weight: 600;
  padding: 6px 14px;
  font-size: 12px;
  white-space: nowrap;
  box-shadow: 0 4px 12px -2px rgba(14, 165, 233, .28), 0 10px 24px -8px rgba(14, 165, 233, .34);
  transition: background-position .36s var(--ease), transform .18s var(--ease), box-shadow .22s var(--ease), padding .24s var(--ease), color .2s var(--ease), background .24s var(--ease);
}
.btn-gold:hover:not(:disabled) {
  background-position: 36% 50%;
  box-shadow: 0 6px 16px -2px rgba(14, 165, 233, .34), 0 14px 28px -8px rgba(245, 184, 46, .34);
  transform: translateY(-2px);
}
.btn-gold.is-idle-empty {
  background: rgba(14, 165, 233, .11);
  background-size: 100% 100%;
  color: var(--indigo);
  box-shadow: none;
}
.btn-gold.is-idle-empty:hover:not(:disabled) {
  background: rgba(14, 165, 233, .18);
  box-shadow: var(--el-1);
  transform: translateY(-1px);
}
.btn-gold.is-morphed-gold,
.hdr-btn.is-morphed-gold,
.btn-subtle.is-morphed-gold,
.ed-cli-btn.is-morphed-gold,
.tl-release-btn.is-morphed-gold {
  background: var(--morph-grad) !important;
  background-size: 220% 100% !important;
  background-position: 100% 50% !important;
  color: #ffffff !important;
  box-shadow: 0 6px 18px -4px rgba(245, 184, 46, .48) !important;
}
.btn-gold:disabled { opacity: .38; cursor: default; box-shadow: none; }
.btn-gold kbd { font: 600 10px var(--mono); opacity: .82; }
.btn-gold.sm { padding: 4px 12px; font-size: 11.5px; }

.btn-glass, .btn-subtle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: var(--r);
  background: var(--glass);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.btn-glass:hover:not(:disabled), .btn-subtle:hover:not(:disabled) {
  color: var(--ink);
  background: rgba(255, 255, 255, .94);
  box-shadow: var(--el-2);
  transform: translateY(-1px);
}
.btn-glass.sm, .btn-subtle.sm { padding: 3px 10px; font-size: 11.5px; }
.btn-subtle.danger { color: var(--bad); background: rgba(239, 68, 68, .08); box-shadow: none; }
.btn-subtle.danger:hover { background: rgba(239, 68, 68, .15); color: var(--bad); }

.ic-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  color: var(--ink-2);
  transition: background .14s, color .14s;
}
.ic-btn:hover { background: rgba(23, 26, 38, .07); color: var(--ink); }
.ic-btn.sm { width: 22px; height: 22px; border-radius: var(--r-xs); }
.ic-btn.danger:hover { background: var(--bad-bg); color: var(--bad); }

.chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 27px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r);
  background: rgba(23, 26, 38, .05);
  color: var(--ink);
  font: 600 11.5px var(--mono);
  white-space: nowrap;
  transition: background .14s, color .14s;
}
.chip-btn:hover { background: rgba(23, 26, 38, .09); }
.chip-btn.is-now { background: var(--bad-bg); color: var(--bad); }
.chip-btn.is-wait { background: var(--indigo-soft); color: var(--indigo); }

/* =====================================================================
   MAIN SHELL & FLUXVITA YELLOW-BLUE CANVAS STAGE
   ===================================================================== */
main { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }

.workspace-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background:
    radial-gradient(64% 56% at 86% 6%, rgba(246, 200, 95, .24) 0%, rgba(246, 200, 95, .05) 54%, transparent 78%),
    radial-gradient(58% 58% at 10% 90%, rgba(124, 196, 248, .22) 0%, rgba(96, 165, 250, .05) 54%, transparent 78%),
    linear-gradient(148deg, #faf8f2 0%, #f4f7fc 100%);
}

.canvas-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 260px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.canvas-ambient {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 0;
}

/* =====================================================================
   FLOATING MULTI-DECISION TRIAGE DECK (Top-Left, handles 1..N blockers!)
   ===================================================================== */
.triage-dock {
  position: absolute;
  top: 12px;
  left: 14px;
  z-index: 14;
  max-width: min(510px, calc(100vw - 260px));
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.triage-pill {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px 5px 8px;
  border: 0;
  border-radius: var(--r-md);
  background: var(--glass-strong);
  backdrop-filter: blur(16px);
  box-shadow: var(--el-2), inset 3px 0 0 var(--gold);
  color: var(--ink);
  font-size: 12px;
  transition: box-shadow .16s var(--ease), transform .16s var(--ease);
}
.triage-pill:hover { box-shadow: var(--el-3), inset 3px 0 0 var(--gold-on); }
.triage-pill.has-bad { box-shadow: var(--el-2), inset 3px 0 0 var(--bad); }
.tr-cnt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: var(--r-xs);
  background: rgba(255, 244, 214, .95);
  color: var(--gold-ink);
  font: 700 11px var(--mono);
}
.triage-pill.has-bad .tr-cnt { background: rgba(254, 226, 226, .95); color: var(--bad); }
.tr-chips { display: inline-flex; align-items: center; gap: 4px; overflow: hidden; }
.tr-mini {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: rgba(23, 26, 38, .055);
  font: 600 11px var(--mono);
  color: var(--ink-2);
  white-space: nowrap;
}
.tr-mini.is-other-line { background: var(--blue-soft); color: var(--blue); }

.triage-stack {
  width: min(490px, calc(100vw - 28px));
  max-height: min(360px, 54vh);
  overflow: auto;
  padding: 8px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .94);
  backdrop-filter: blur(20px);
  box-shadow: var(--el-3);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tr-stack-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px 4px;
  font: 600 11.5px var(--mono);
  color: var(--ink-3);
}
.tr-card {
  padding: 9px 10px;
  border-radius: var(--r-md);
  background: var(--bg);
  box-shadow: var(--el-1);
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition: background .14s;
}
.tr-card.is-active {
  background: #fff;
  box-shadow: 0 0 0 1.5px var(--gold), 0 4px 12px -4px rgba(242, 179, 61, .28);
}
.tr-card.is-bad.is-active {
  box-shadow: 0 0 0 1.5px var(--bad), 0 4px 12px -4px rgba(217, 56, 41, .22);
}
.tr-card-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
.tr-seat-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--r-xs);
  background: var(--gold-soft);
  color: var(--gold-ink);
  font: 700 11px var(--mono);
  flex: none;
}
.tr-seat-tag.is-bad { background: var(--bad-bg); color: var(--bad); }
.tr-card-msg { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 500; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tr-card-age { font: 500 10.5px var(--mono); color: var(--ink-3); flex: none; }
.tr-reply-row { display: flex; align-items: center; gap: 6px; }
.tr-reply-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--hair-mid);
  border-radius: var(--r);
  background: #fff;
  font-size: 12px;
}
.tr-reply-input:focus { outline: none; border-color: var(--blue); box-shadow: 0 0 0 2.5px var(--blue-soft); }
.tr-cmd-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.dec-cmd-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: var(--r);
  background: var(--scr);
  color: #edf2ff;
  font: 500 11px var(--mono);
}
.tr-other-sec {
  margin-top: 2px;
  padding-top: 6px;
  border-top: 1px solid var(--hair);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tr-other-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  text-align: left;
  font-size: 12px;
  color: var(--ink-2);
}
.tr-other-row:hover { background: var(--blue-soft); color: var(--ink); }

/* =====================================================================
   FLOATING TOP-RIGHT CONTROLS + ZOOM HUD + SKYDIVE COMMAND PILL
   ===================================================================== */
.canvas-float-tr {
  position: absolute;
  top: 12px;
  right: 14px;
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.canvas-meta, .canvas-controls { display: inline-flex; align-items: center; gap: 5px; }
.cm-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--r);
  background: var(--glass);
  backdrop-filter: blur(12px);
  box-shadow: var(--el-1);
  font: 600 11px var(--mono);
  color: var(--ink-2);
}
.cm-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.cm-dot.working { background: var(--blue); }
.cm-dot.idle { background: var(--ok-dot); }
.cm-dot.blocked { background: var(--gold); }
.cm-dot.failed { background: var(--bad); }
.cm-dot.wait { background: var(--indigo); }

.ctrl-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r);
  background: var(--glass-strong);
  backdrop-filter: blur(12px);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
  transition: background .14s, color .14s, box-shadow .14s;
}
.ctrl-btn:hover { color: var(--ink); background: #fff; box-shadow: var(--el-2); }
.ctrl-btn.is-on { color: var(--blue); background: rgba(47, 111, 224, .11); box-shadow: 0 0 0 1px rgba(47, 111, 224, .28); }
.ctrl-btn.is-accent { color: var(--gold-ink); background: var(--gold-soft); }

/* Sliding flat floating pill indicator shared by segmented controls (micro-radius!) */
.seg-slider {
  position: absolute;
  top: 3px;
  left: 0;
  height: calc(100% - 6px);
  border-radius: var(--r);
  background: #ffffff;
  box-shadow: 0 2px 8px rgba(14, 116, 168, .12);
  transition: transform .28s var(--ease), width .28s var(--ease), background .24s var(--ease), box-shadow .24s var(--ease);
  pointer-events: none;
  z-index: 0;
}
.seg-slider.is-gold {
  background: var(--morph-grad);
  background-size: 200% 100%;
  background-position: 92% 50%;
  box-shadow: 0 4px 14px -3px rgba(245, 184, 46, .46);
}
.seg-slider.is-cerulean {
  background: var(--blue-soft);
  box-shadow: none;
}

.skydive-pill {
  position: absolute;
  left: 50%;
  bottom: 44px;
  transform: translateX(-50%);
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  height: 36px;
  padding: 0 11px 0 14px;
  border: 0;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .95);
  box-shadow: var(--el-2);
  color: var(--ink-2);
  font-size: 12.5px;
  transition: transform .2s var(--ease), box-shadow .2s var(--ease), background .2s var(--ease), color .2s var(--ease);
}
.skydive-pill:hover {
  transform: translateX(-50%) translateY(-2px);
  background: #ffffff;
  color: var(--ink);
  box-shadow: var(--el-3), 0 8px 24px -8px rgba(14, 165, 233, .22);
}
.skydive-pill:active { transform: translateX(-50%) scale(.965); }
.sk-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--morph-grad); flex: none; }
.sk-label { white-space: nowrap; }
.sk-kbd {
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: rgba(14, 165, 233, .09);
  font: 600 10.5px var(--mono);
  color: var(--blue);
}

/* Contextual Receding Secondary Chrome (flat micro-radius capsules!) */
.canvas-tools {
  position: absolute;
  left: 14px;
  bottom: 44px;
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: var(--glass);
  box-shadow: var(--el-1);
  opacity: .72;
  transition: opacity .18s var(--ease), box-shadow .18s var(--ease), transform .18s var(--ease);
}
.canvas-tools:hover { opacity: 1; box-shadow: var(--el-2); transform: translateY(-1px); }
.canvas-tools .zh-btn { position: relative; z-index: 1; border-radius: var(--r); }
.canvas-tools .zh-btn.is-on { background: transparent; color: var(--blue); }
.sel-badge {
  height: 24px;
  margin-left: 3px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r);
  background: var(--blue-soft);
  color: var(--blue);
  font: 600 11px var(--mono);
}
.sel-badge:hover { background: rgba(37, 99, 235, .16); }

/* Floating Bottom-Right Interactive MiniMap (recedes quietly until hovered) */
.canvas-minimap {
  position: absolute;
  right: 14px;
  bottom: 84px;
  z-index: 12;
  width: 158px;
  height: 94px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .64);
  backdrop-filter: blur(18px) saturate(160%);
  box-shadow: var(--el-1);
  overflow: hidden;
  cursor: crosshair;
  opacity: .66;
  transition: opacity .18s var(--ease), box-shadow .18s var(--ease);
  -webkit-user-select: none;
  user-select: none;
}
.canvas-minimap:hover { opacity: 1; box-shadow: var(--el-2); }
.canvas-minimap svg { width: 100%; height: 100%; display: block; }
.mm-vp { fill: rgba(37, 99, 235, .10); stroke: var(--blue-bright); stroke-width: 1.25; }

/* Floating Bottom-Right Zoom & Semantic Overview HUD */
.zoom-hud {
  position: absolute;
  right: 14px;
  bottom: 44px;
  z-index: 12;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: var(--glass);
  box-shadow: var(--el-1);
  opacity: .72;
  transition: opacity .18s var(--ease), box-shadow .18s var(--ease), transform .18s var(--ease);
}
.zoom-hud:hover { opacity: 1; box-shadow: var(--el-2); }
.zh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--ink-2);
  transition: background .12s, color .12s;
}
.zh-btn:hover { background: rgba(23, 26, 38, .07); color: var(--ink); }
.zh-btn.is-on { background: var(--blue-soft); color: var(--blue); }
.zh-pct {
  min-width: 44px;
  height: 26px;
  padding: 0 5px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  font: 600 11px var(--mono);
  color: var(--ink-2);
}
.zh-pct:hover { background: rgba(23, 26, 38, .06); color: var(--ink); }
.zh-sep { width: 1px; height: 15px; background: var(--hair-mid); margin: 0 2px; }

/* =====================================================================
   INTERACTIVE PAN / ZOOM / DRAG SPATIAL VIEWPORT
   ===================================================================== */
.territory-viewport {
  position: relative;
  z-index: 3;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}
.territory-viewport.is-select-mode { cursor: default; }
.territory-viewport.is-panning,
.territory-viewport.is-dragging-node,
.territory-viewport.is-dragging-node * { cursor: grabbing !important; }
.territory-world {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transform-origin: 50% 50%;
  will-change: transform;
}
.territory-stage-stack { position: relative; display: inline-flex; align-items: center; justify-content: center; }
.territory-graph { display: inline-flex; align-items: center; justify-content: center; }
.territory-graph svg { display: block; overflow: visible; -webkit-user-select: none; user-select: none; }
.canvas-fx-layer { position: absolute; inset: 0; pointer-events: none; overflow: visible; z-index: 6; }
.marquee-box {
  position: absolute;
  z-index: 20;
  pointer-events: none;
  border: 1.5px solid var(--blue);
  background: rgba(47, 111, 224, .10);
  border-radius: 4px;
}
.t-snap-guide { stroke: var(--gold-on); stroke-width: 1.1; stroke-dasharray: 4 3; pointer-events: none; opacity: .9; }

/* SVG Territory Visual Grammar — Borderless Airy Clouds + Floating Porcelain Tiles */
.t-zone-own { fill: rgba(255, 255, 255, .36); stroke: none; filter: drop-shadow(0 8px 28px rgba(30, 58, 110, .04)); }
.t-zone-foreign { fill: rgba(226, 236, 250, .44); stroke: rgba(148, 163, 184, .24); stroke-width: 1; stroke-dasharray: 4 4; }
.t-zone-foreign.is-transparent { fill: rgba(235, 245, 255, .44); stroke: rgba(59, 130, 246, .22); stroke-dasharray: 6 4; }
.t-zone-label { font: 700 10.5px var(--mono); fill: var(--ink-3); letter-spacing: .05em; text-transform: uppercase; }

.t-vis-btn { cursor: pointer; }
.t-vis-btn rect { fill: rgba(255, 255, 255, .86); stroke: none; filter: drop-shadow(0 2px 6px rgba(15, 23, 42, .06)); transition: fill .14s; }
.t-vis-btn:hover rect { fill: #ffffff; }
.t-vis-btn.is-on rect { fill: var(--blue); }
.t-vis-btn text { font: 600 10px var(--mono); fill: var(--ink-2); }
.t-vis-btn .svg-ic { color: var(--ink-2); }
.t-vis-btn.is-on text, .t-vis-btn.is-on .svg-ic { fill: #fff; color: #fff; }

.t-divider { stroke: rgba(100, 130, 175, .32); stroke-width: 1.2; stroke-dasharray: 4 5; }
.t-divider-lbl { font: 700 9px var(--mono); fill: var(--ink-3); letter-spacing: .12em; }
.t-gate { cursor: pointer; }
.t-gate rect { fill: rgba(255, 255, 255, .94); stroke: none; filter: drop-shadow(0 4px 14px rgba(245, 158, 11, .22)); }
.t-gate:hover rect { fill: #fffdf6; }
.t-gate text { font: 700 10px var(--mono); fill: var(--gold-ink); }
.t-gate .svg-ic { color: var(--gold-ink); }

/* Hardware Enclosures — Borderless translucent sky/cloud zones (ZERO heavy box outlines!) */
.t-encl-group { cursor: grab; }
.t-encl-group:hover .t-encl { fill: rgba(235, 244, 255, .58); }
.t-encl { fill: rgba(238, 244, 252, .48); stroke: none; transition: fill .18s var(--ease); }
.t-encl.is-local { fill: rgba(232, 242, 255, .52); }
.t-encl.is-asleep { fill: rgba(236, 240, 246, .42); stroke: rgba(148, 163, 184, .28); stroke-width: 1; stroke-dasharray: 4 4; }
.t-encl-bar, .t-encl-tick { display: none; }
.t-encl-name { font: 600 11px var(--mono); fill: var(--ink-2); }
.t-encl-tag { font: 600 9px var(--mono); fill: var(--blue-bright); letter-spacing: .04em; }
.t-encl-tag.remote { fill: var(--ink-3); }
.t-encl-ic { color: var(--ink-3); }

/* Edges: Whisper-clean silky guides vs vivid live focal streams */
.t-bus { fill: none; stroke: rgba(100, 130, 175, .15); stroke-width: 1; stroke-linecap: round; }
.t-rule { fill: none; stroke: rgba(100, 130, 175, .20); stroke-width: 1; }
.t-rule.is-deny { stroke: rgba(239, 68, 68, .38); stroke-dasharray: 3 4; }
.t-rule.is-manage { stroke: rgba(245, 158, 11, .42); stroke-dasharray: 4 4; }
.t-rule.is-unused { stroke-dasharray: 2 5; opacity: .45; }
.t-rules-hidden .t-bus, .t-rules-hidden .t-rule { opacity: .05; }

@keyframes flow-march { to { stroke-dashoffset: -24; } }
.t-flow { fill: none; stroke: rgba(59, 130, 246, .34); stroke-width: 1.4; stroke-linecap: round; opacity: .82; transition: opacity .18s, stroke-width .18s, stroke .18s; }
.t-flow.is-cross-dev { stroke: rgba(59, 130, 246, .44); }
.t-flow.is-cross-user { stroke: rgba(245, 158, 11, .72); stroke-dasharray: 5 4; animation: flow-march 1.4s linear infinite; }
.t-flow.is-live { stroke: var(--blue-bright); stroke-width: 1.9; stroke-dasharray: 6 4; animation: flow-march 1.1s linear infinite; opacity: .96; }
.t-flow.is-cond { stroke: var(--indigo); stroke-width: 1.6; stroke-dasharray: 3 4; opacity: .85; }
.t-flow.is-hi { stroke: var(--blue); stroke-width: 2.5; opacity: 1; }
.t-flow.is-dim { opacity: .07; animation: none; }
.t-draft-wire { fill: none; stroke: var(--blue-bright); stroke-width: 2.1; stroke-dasharray: 6 4; pointer-events: none; }

.t-cond-pill { cursor: pointer; }
.t-cond-pill rect { fill: rgba(255, 255, 255, .94); stroke: none; filter: drop-shadow(0 3px 10px rgba(99, 102, 241, .20)); transition: fill .14s; }
.t-cond-pill:hover rect { fill: #eef2ff; }
.t-cond-pill text { font: 700 9.5px var(--mono); fill: var(--indigo); }
.t-cond-pill .svg-ic { color: var(--indigo); }

/* Seat Modules — Borderless Floating Porcelain Cards (shadow-separated, ZERO thick box strokes!) */
.t-node { cursor: grab; transition: opacity .18s var(--ease); }
.t-node.is-dragging { cursor: grabbing; }
.t-node.is-dim { opacity: .18; }
.t-node-box {
  fill: #ffffff;
  stroke: none;
  filter: drop-shadow(0 2px 6px rgba(14, 116, 168, .05)) drop-shadow(0 10px 22px rgba(14, 116, 168, .09));
  transition: fill .16s var(--ease), filter .18s var(--ease), stroke .16s var(--ease);
}
.t-node:hover .t-node-box {
  fill: #ffffff;
  filter: drop-shadow(0 6px 14px rgba(14, 165, 233, .13)) drop-shadow(0 14px 28px rgba(14, 116, 168, .12));
}
.t-node.is-selected .t-node-box { fill: #ffffff; stroke: rgba(14, 165, 233, .60); stroke-width: 1.5; filter: drop-shadow(0 8px 24px rgba(14, 165, 233, .22)); }
.t-node.is-multi-sel .t-node-box { stroke: var(--blue); stroke-width: 1.8; fill: #f3fbff; }
.t-node.is-hi .t-node-box { stroke: rgba(245, 184, 46, .75); stroke-width: 1.5; filter: drop-shadow(0 8px 22px rgba(245, 184, 46, .20)); }
.t-node.is-drop-target .t-node-box { stroke: var(--blue-bright); stroke-width: 2; fill: #effaff; }
.t-node.st-working .t-node-box { fill: #ffffff; filter: drop-shadow(0 5px 16px rgba(14, 165, 233, .16)) drop-shadow(0 2px 5px rgba(14, 116, 168, .04)); }
.t-node.st-blocked .t-node-box { fill: #fffdf7; stroke: rgba(245, 184, 46, .62); stroke-width: 1.3; filter: drop-shadow(0 6px 18px rgba(245, 184, 46, .22)); }
.t-node.st-failed .t-node-box { fill: #fff8f8; stroke: rgba(239, 68, 68, .50); stroke-width: 1.3; filter: drop-shadow(0 6px 18px rgba(239, 68, 68, .16)); }
.t-node.st-unknown .t-node-box { fill: rgba(248, 250, 253, .72); stroke: rgba(148, 163, 184, .32); stroke-width: 1; stroke-dasharray: 3 3; filter: none; }
.t-node.is-blackbox .t-node-box { fill: rgba(255, 255, 255, .82); stroke: none; filter: drop-shadow(0 3px 10px rgba(30, 58, 110, .06)); }

/* Right-edge Port Handle (hover to drag-connect conditional dependency to another seat!) */
.t-port { cursor: crosshair; opacity: 0; transition: opacity .15s var(--ease); }
.t-node:hover .t-port, .t-port:hover { opacity: 1; }
.t-port circle { fill: #ffffff; stroke: var(--blue-bright); stroke-width: 1.5; filter: drop-shadow(0 2px 6px rgba(37, 99, 235, .22)); }
.t-port:hover circle { fill: var(--blue); }
.t-port path { stroke: var(--blue); stroke-width: 1.4; }
.t-port:hover path { stroke: #ffffff; }

.t-stripe-claude, .t-stripe-codex, .t-stripe-antigravity { display: none; }
.t-stripe-hub { fill: url(#bat-hub-grad); }

.t-node-name { font: 600 12px var(--mono); fill: var(--ink); }
.t-node.is-hub .t-node-name { fill: var(--ink); font-size: 13.5px; font-weight: 700; }
.t-node-sub { font: 500 10px var(--mono); fill: var(--ink-3); }
.t-node.is-hub .t-node-sub { fill: var(--ink-2); }
.t-node-ic { color: var(--ink-3); }
.t-node.is-hub .t-node-ic { color: var(--blue); }

.t-dot-working { fill: var(--blue-bright); }
.t-dot-idle { fill: var(--ok-dot); }
.t-dot-blocked { fill: var(--gold); }
.t-dot-failed { fill: var(--bad); }
.t-dot-starting { fill: var(--blue-sky); }
.t-dot-stopped { fill: none; stroke: #94a3b8; stroke-width: 1.5; }
.t-dot-unknown { fill: none; stroke: #94a3b8; stroke-width: 1.4; stroke-dasharray: 2 1.5; }

@keyframes pulse-ring { 0% { opacity: .75; transform: scale(1); } 100% { opacity: 0; transform: scale(2.2); } }
.t-beacon { transform-box: fill-box; transform-origin: center; animation: pulse-ring 2s ease-out infinite; fill: none; stroke-width: 1.4; }
.t-beacon.working { stroke: var(--blue-bright); }
.t-beacon.blocked { stroke: var(--gold); }
.t-beacon.failed { stroke: var(--bad); }

.t-ctx-track { fill: rgba(15, 23, 42, .06); }
.t-node.is-hub .t-ctx-track { fill: rgba(37, 99, 235, .10); }
.t-ctx-fill { fill: var(--blue-bright); }
.t-ctx-fill.is-high { fill: var(--gold); }
.t-ctx-fill.is-crit { fill: var(--bad); }
.t-step-pill rect { fill: var(--blue-soft); stroke: none; }
.t-step-pill text { font: 600 9.5px var(--mono); fill: var(--blue); }
.t-alert-pill rect { fill: rgba(255, 243, 209, .95); }
.t-alert-pill.is-bad rect { fill: rgba(254, 226, 226, .95); }
.t-alert-pill .svg-ic { color: var(--gold-ink); }
.t-alert-pill.is-bad .svg-ic { color: var(--bad); }

.t-pool { cursor: grab; transition: opacity .16s; }
.t-pool.is-multi-sel .t-pool-box { stroke: var(--blue); stroke-width: 1.8; }
.t-pool.is-dim { opacity: .20; }
.t-pool-back { fill: rgba(242, 246, 254, .88); stroke: none; }
.t-pool-box { fill: rgba(255, 255, 255, .92); stroke: none; filter: drop-shadow(0 4px 14px rgba(30, 58, 110, .07)); }
.t-pool:hover .t-pool-box { fill: #ffffff; filter: drop-shadow(0 6px 18px rgba(37, 99, 235, .12)); }
.t-pool-title { font: 600 11.5px var(--mono); fill: var(--ink); }
.t-pool-cnt { font: 600 10px var(--mono); fill: var(--ink-3); }

.t-src { cursor: grab; transition: opacity .16s; }
.t-src.is-multi-sel .t-src-shape { stroke: var(--blue); stroke-width: 1.6; }
.t-src.is-dim { opacity: .20; }
.t-src-shape { fill: rgba(255, 255, 255, .86); stroke: none; filter: drop-shadow(0 3px 10px rgba(30, 58, 110, .06)); transition: fill .14s, filter .14s; }
.t-src.is-off .t-src-shape { fill: rgba(244, 247, 252, .62); stroke: rgba(148, 163, 184, .28); stroke-width: 1; stroke-dasharray: 3 3; filter: none; }
.t-src:hover .t-src-shape { fill: #ffffff; filter: drop-shadow(0 5px 14px rgba(37, 99, 235, .12)); }
.t-src text { font: 600 10.5px var(--mono); fill: var(--ink); }
.t-src.is-off text { fill: var(--ink-3); }

/* Human Operator Medallion (YOU) — borderless luminous sunlit amber orb */
.t-operator { cursor: grab; transition: opacity .16s; }
.t-op-halo { fill: rgba(245, 158, 11, .08); stroke: rgba(245, 158, 11, .28); stroke-width: 1; stroke-dasharray: 3 4; }
.t-op-core { fill: #ffffff; stroke: none; filter: drop-shadow(0 6px 18px rgba(245, 158, 11, .26)); transition: filter .16s var(--ease); }
.t-operator:hover .t-op-core { filter: drop-shadow(0 8px 22px rgba(37, 99, 235, .24)); }
.t-operator.perm-actor .t-op-core { stroke: var(--blue); stroke-width: 2; fill: #f5f9ff; }
.t-op-label { font: 700 9.5px var(--mono); fill: var(--gold-ink); letter-spacing: .04em; }
.t-op-link { fill: none; stroke: rgba(245, 158, 11, .38); stroke-width: 1.3; stroke-dasharray: 3 4; }

/* Luminous Flat-Floating Crystal Hub Core (Cerulean <-> Sunlit Gold Rim) */
.t-hub-halo { fill: none; stroke: rgba(56, 189, 248, .22); stroke-width: 1; stroke-dasharray: 4 5; }
.t-hub-core { fill: #ffffff; stroke: url(#bat-hub-grad); stroke-width: 1.8; filter: drop-shadow(0 10px 28px rgba(14, 165, 233, .16)) drop-shadow(0 3px 8px rgba(245, 184, 46, .08)); transition: filter .16s var(--ease), stroke-width .16s; }
.t-node.is-hub:hover .t-hub-core { stroke-width: 2.2; filter: drop-shadow(0 14px 32px rgba(14, 165, 233, .22)) drop-shadow(0 4px 12px rgba(245, 184, 46, .14)); }
.t-node.is-hub.is-selected .t-hub-core { stroke: var(--blue); stroke-width: 2.2; }
.t-node.is-hub.perm-actor .t-hub-core { fill: #ffffff; stroke: var(--blue); stroke-width: 2.2; filter: drop-shadow(0 0 22px rgba(14, 165, 233, .30)); }

/* Radial Swarm Pool Cluster (borderless circular constellation) */
.t-pool-ring { fill: rgba(255, 255, 255, .94); stroke: rgba(59, 130, 246, .22); stroke-width: 1.1; filter: drop-shadow(0 3px 10px rgba(37, 99, 235, .08)); }
.t-pool-ring-outer { fill: none; stroke: rgba(96, 165, 250, .18); stroke-width: 1; stroke-dasharray: 3 4; }
.t-pool:hover .t-pool-ring { stroke: var(--blue-bright); stroke-width: 1.5; }

/* Curved Translucent Cross-User Security Membrane + Airlock Valve */
.t-membrane-band { fill: none; stroke: rgba(96, 165, 250, .10); stroke-width: 16; stroke-linecap: round; }
.t-membrane-line { fill: none; stroke: rgba(96, 126, 162, .42); stroke-width: 1.25; stroke-dasharray: 5 5; }
.t-airlock { cursor: pointer; }
.t-airlock-body { fill: rgba(255, 255, 255, .95); stroke: none; filter: drop-shadow(0 4px 14px rgba(245, 158, 11, .22)); transition: fill .14s, filter .14s; }
.t-airlock.is-turn .t-airlock-body { filter: drop-shadow(0 4px 14px rgba(37, 99, 235, .20)); }
.t-airlock:hover .t-airlock-body { fill: #ffffff; }
.t-airlock-tier { font: 700 9.5px var(--mono); fill: var(--gold-ink); }
.t-airlock.is-turn .t-airlock-tier { fill: var(--blue); }

/* =====================================================================
   PERMISSION LENS (Flat Floating Cerulean Flow <-> Sunlit Gold X-Ray)
   ===================================================================== */
.lens-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .92);
  box-shadow: var(--el-1);
}
.lens-btn {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 25px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
  transition: color .2s var(--ease);
}
.lens-btn:hover { color: var(--ink); }
.lens-btn.is-on { background: transparent; color: var(--blue); font-weight: 600; box-shadow: none; }
.lens-btn.is-perm-on { background: transparent; color: #ffffff; font-weight: 600; box-shadow: none; }

.perm-inspector {
  position: absolute;
  top: 12px;
  left: 14px;
  z-index: 15;
  width: min(274px, calc(100vw - 32px));
  padding: 11px 13px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .96);
  box-shadow: var(--el-3), inset 3px 0 0 var(--gold);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.pi-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.pi-actor { display: inline-flex; align-items: center; gap: 6px; font: 700 12.5px var(--mono); color: var(--ink); }
.pi-sub { font-size: 11px; color: var(--ink-3); }
.pi-stats { display: flex; flex-wrap: wrap; gap: 5px; }
.pi-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: var(--r-xs); font: 600 10.5px var(--mono); }
.pi-pill.is-allow { background: var(--ok-bg); color: var(--ok); }
.pi-pill.is-manage { background: var(--gold-soft); color: var(--gold-ink); }
.pi-pill.is-deny { background: var(--bad-bg); color: var(--bad); }
.pi-pill.is-iso { background: var(--bg-2); color: var(--ink-3); }
.pi-dry {
  padding-top: 7px;
  border-top: 1px solid var(--hair);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pi-dry-row { display: flex; align-items: center; gap: 5px; }
.pi-dry-sel {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--hair-mid);
  border-radius: var(--r-xs);
  background: #fff;
  font: 600 11.5px var(--mono);
}
.pi-tier-group { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--r-xs); background: var(--bg-2); }
.pi-tier-btn {
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font: 600 10.5px var(--mono);
  color: var(--ink-2);
}
.pi-tier-btn.is-on { background: #fff; color: var(--indigo); box-shadow: var(--el-1); }
.pi-verdict {
  padding: 7px 9px;
  border-radius: var(--r);
  font-size: 11.5px;
  line-height: 1.4;
}
.pi-verdict.is-allow { background: var(--ok-bg); color: var(--ok); }
.pi-verdict.is-warn { background: var(--gold-wash); color: var(--gold-ink); }
.pi-verdict.is-deny { background: var(--bad-bg); color: var(--bad); }
.pi-verdict b { display: block; font-family: var(--mono); font-size: 11px; margin-bottom: 2px; }

/* Permission Lens SVG overlays (Scheme A bright crystal Hub + crisp channel colors) */
.t-node.perm-actor .t-node-box { stroke: var(--blue); stroke-width: 2; fill: #f5f9ff; filter: drop-shadow(0 6px 20px rgba(37, 99, 235, .24)); }
.t-node.perm-allow .t-node-box { stroke: rgba(16, 185, 129, .65); stroke-width: 1.5; }
.t-node.perm-manage .t-node-box { stroke: rgba(245, 158, 11, .72); stroke-width: 1.6; }
.t-node.perm-deny .t-node-box { stroke: rgba(239, 68, 68, .72); stroke-width: 1.7; fill: #fff7f7; }
.t-node.perm-isolated { opacity: .20; }
.t-node.is-hub.perm-actor .t-hub-core { fill: #ffffff; stroke: var(--blue); stroke-width: 2.2; filter: drop-shadow(0 0 22px rgba(37, 99, 235, .28)); }
.t-node.is-hub.perm-allow .t-hub-core { fill: #ffffff; stroke: var(--ok-dot); stroke-width: 2; }
.t-node.is-hub.perm-manage .t-hub-core { fill: #ffffff; stroke: var(--gold); stroke-width: 2; }
.t-node.is-hub.perm-deny .t-hub-core { fill: #fff7f7; stroke: var(--bad); stroke-width: 2; }
.t-perm-manage-ring { fill: none; stroke: var(--gold); stroke-width: 1.3; stroke-dasharray: 4 4; }

.t-perm-edge { fill: none; stroke-width: 1.85; stroke-linecap: round; }
.t-perm-edge.is-now { stroke: var(--blue-bright); }
.t-perm-edge.is-turn { stroke: var(--ok-dot); }
.t-perm-edge.is-passive { stroke: var(--gold); stroke-dasharray: 5 4; }
.t-perm-edge.is-deny { stroke: var(--bad); stroke-dasharray: 4 3; stroke-width: 2; }
.t-perm-edge.is-manage { stroke: var(--gold); stroke-width: 1.5; stroke-dasharray: 2 3; }

.t-perm-badge rect { fill: rgba(255, 255, 255, .95); stroke: none; filter: drop-shadow(0 2px 8px rgba(15, 23, 42, .10)); }
.t-perm-badge text { font: 700 9px var(--mono); fill: var(--ink-2); }
.t-perm-badge.is-now text { fill: var(--blue); }
.t-perm-badge.is-turn text { fill: var(--ok); }
.t-perm-badge.is-passive text { fill: var(--gold-ink); }
.t-perm-badge.is-deny rect { fill: #fff5f5; }
.t-perm-badge.is-deny text { fill: var(--bad); }

.canvas-tooltip {
  position: absolute;
  z-index: 30;
  pointer-events: none;
  max-width: 280px;
  padding: 9px 12px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .97);
  color: var(--ink);
  font-size: 11.5px;
  line-height: 1.48;
  box-shadow: var(--el-3), inset 3px 0 0 var(--blue);
}
.tt-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-family: var(--mono); font-weight: 700; color: var(--ink); margin-bottom: 3px; }
.tt-sub { color: var(--ink-2); font-size: 11px; }

/* =====================================================================
   MULTI-LINE SPATIAL ORBITAL COSMOS (Unified Infinite Canvas + Resource Spine)
   ===================================================================== */
.constellation-view {
  position: relative;
  z-index: 6;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.const-head {
  position: relative;
  z-index: 10;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px 4px;
}
.const-title { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.const-title h2 { font-size: 14.5px; font-weight: 700; color: var(--ink); }
.const-sub { font-size: 11.5px; color: var(--ink-3); }

.cosmos-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  -webkit-user-select: none;
  user-select: none;
}
.cosmos-stage { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 100%; }
.cosmos-stage svg { display: block; width: 100%; height: 100%; max-width: 1340px; max-height: 500px; overflow: visible; }

.c-tether { fill: none; stroke: rgba(96, 126, 162, .22); stroke-width: 1.3; transition: opacity .16s, stroke .16s, stroke-width .16s; }
.c-tether.is-quota { stroke: rgba(242, 179, 61, .28); stroke-dasharray: 4 3; }
.c-tether.is-hot { stroke: var(--gold-on); stroke-width: 2; opacity: .92; }
.c-tether.is-crit { stroke: var(--bad); stroke-width: 2.2; opacity: .95; }
.c-tether.is-hi { stroke: var(--blue); stroke-width: 2.4; opacity: 1; }
.c-tether.is-quota.is-hi { stroke: var(--gold-on); }
.c-tether.is-dim { opacity: .06; }

.c-island { cursor: pointer; transition: opacity .18s var(--ease); }
.c-island.is-dim { opacity: .18; }
.c-isl-aura { fill: rgba(255, 255, 255, .82); stroke: none; filter: drop-shadow(0 10px 26px rgba(30, 58, 110, .09)); transition: fill .16s, filter .18s; }
.c-island:hover .c-isl-aura { fill: #ffffff; filter: drop-shadow(0 14px 32px rgba(14, 165, 233, .18)); }
.c-island.is-current .c-isl-aura { fill: #ffffff; stroke: rgba(14, 165, 233, .48); stroke-width: 1.5; }
.c-island.has-needs .c-isl-aura { stroke: rgba(245, 184, 46, .52); stroke-width: 1.4; }
.c-isl-track { fill: none; stroke: rgba(56, 145, 196, .12); stroke-width: 3; }
.c-isl-prog { fill: none; stroke: var(--blue-bright); stroke-width: 3; stroke-linecap: round; }
.c-island.has-needs .c-isl-prog { stroke: var(--gold); }
.c-isl-name { font: 700 12px var(--mono); fill: var(--ink); }
.c-isl-meta { font: 600 9.5px var(--mono); fill: var(--ink-3); }
.c-isl-badge rect { fill: rgba(255, 245, 214, .98); filter: drop-shadow(0 3px 8px rgba(245, 184, 46, .24)); }
.c-isl-badge.is-bad rect { fill: rgba(254, 226, 226, .98); filter: drop-shadow(0 3px 8px rgba(239, 68, 68, .20)); }
.c-isl-badge text { font: 700 9.5px var(--mono); fill: var(--gold-ink); }
.c-isl-badge.is-bad text { fill: var(--bad); }
.c-isl-quick { cursor: pointer; }
.c-isl-quick rect { fill: #ffffff; stroke: none; filter: drop-shadow(0 3px 8px rgba(14, 116, 168, .10)); transition: fill .16s var(--ease), filter .16s var(--ease); }
.c-isl-quick:hover rect { fill: var(--blue); filter: drop-shadow(0 5px 14px rgba(14, 165, 233, .30)); }
.c-isl-quick text { font: 700 9.5px var(--mono); fill: var(--blue); transition: fill .14s; }
.c-isl-quick:hover text { fill: #ffffff; }

.c-spine-lbl { font: 700 9px var(--mono); fill: var(--ink-3); letter-spacing: .09em; text-transform: uppercase; }
.c-res { cursor: pointer; transition: opacity .16s; }
.c-res.is-dim { opacity: .20; }
.c-res-box { fill: #ffffff; stroke: none; filter: drop-shadow(0 4px 14px rgba(14, 116, 168, .08)); transition: fill .16s, filter .18s, stroke .16s; }
.c-res:hover .c-res-box, .c-res.is-hi .c-res-box { fill: #ffffff; stroke: rgba(14, 165, 233, .48); stroke-width: 1.4; filter: drop-shadow(0 8px 24px rgba(14, 165, 233, .18)); }
.c-res.is-near .c-res-box { fill: #fffdf7; stroke: rgba(245, 158, 11, .45); stroke-width: 1.2; }
.c-res.is-at .c-res-box { fill: #fff7f7; stroke: rgba(239, 68, 68, .50); stroke-width: 1.3; }
.c-res-name { font: 700 10.5px var(--mono); fill: var(--ink); }
.c-res-sub { font: 600 9.5px var(--mono); fill: var(--ink-3); }
.c-res.is-near .c-res-sub { fill: var(--gold-ink); }
.c-res.is-at .c-res-sub { fill: var(--bad); }

/* Floating Airy Shared Account Quota Strip */
.account-rail {
  position: relative;
  z-index: 6;
  flex: none;
  display: flex;
  align-items: center;
  gap: 7px;
  overflow-x: auto;
  padding: 5px 18px 8px;
  background: transparent;
}
.ar-label { display: inline-flex; align-items: center; gap: 4px; font: 700 10px var(--mono); color: var(--ink-3); text-transform: uppercase; flex: none; }
.ar-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .86);
  box-shadow: var(--el-1);
  font: 600 11px var(--mono);
  color: var(--ink-2);
  flex: none;
}
.ar-chip:hover, .ar-chip.is-active { color: var(--ink); background: #fff; box-shadow: var(--el-2), inset 2px 0 0 var(--blue); }
.ar-chip.is-near { background: rgba(255, 248, 232, .94); color: var(--gold-ink); }
.ar-chip.is-at { background: rgba(254, 236, 236, .95); color: var(--bad); }
.ar-meter { width: 34px; height: 3.5px; border-radius: 3px; background: rgba(14, 116, 168, .10); overflow: hidden; }
.ar-meter i { display: block; height: 100%; background: var(--ok-dot); border-radius: 3px; }
.ar-chip.is-near .ar-meter i { background: var(--gold); }
.ar-chip.is-at .ar-meter i { background: var(--bad); }
.ar-cnt { color: var(--ink-3); font-size: 10.5px; }

/* =====================================================================
   FLOATING BORDERLESS BOTTOM TIMELINE DOCK (Micro-Radius Flat Floating)
   ===================================================================== */
.timeline-dock {
  position: relative;
  z-index: 10;
  flex: 0 0 194px;
  min-height: 112px;
  max-height: 46vh;
  margin: 0 14px 12px;
  border-radius: var(--r-lg);
  display: flex;
  flex-direction: column;
  background: rgba(255, 255, 255, .90);
  box-shadow: var(--el-2);
  overflow: hidden;
  transition: flex-basis .22s var(--ease), background .18s var(--ease);
}
.timeline-dock:hover { background: rgba(255, 255, 255, .96); }
.timeline-dock.is-expanded { flex-basis: 332px; }
.timeline-dock.is-compact { flex-basis: 112px; }

.tl-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px 5px;
  border-bottom: 0;
}
.tl-head-left, .tl-head-right { display: flex; align-items: center; gap: 8px; min-width: 0; }
.tl-title-ic { color: var(--blue); }
.tl-filters { display: inline-flex; gap: 3px; }
.tl-fbtn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ink-2);
  transition: background .12s, color .12s;
}
.tl-fbtn:hover { background: rgba(23, 26, 38, .06); color: var(--ink); }
.tl-fbtn.is-on { background: rgba(47, 111, 224, .11); color: var(--blue); box-shadow: inset 0 0 0 1px rgba(47, 111, 224, .24); font-weight: 600; }
.tl-fbtn .tl-fcnt { font: 700 10.5px var(--mono); opacity: .78; }
.tl-cov { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: var(--r-xs); background: var(--gold-wash); color: var(--gold-ink); font: 600 10.5px var(--mono); }
.tl-hint { font: 500 11px var(--mono); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.tl-cascade-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 16px;
  background: #fff5f5;
  border-bottom: 1px solid rgba(217, 56, 41, .22);
  font-size: 12px;
  color: var(--bad);
}
.tl-cascade-info { display: inline-flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.tl-cascade-actions { display: inline-flex; align-items: center; gap: 6px; flex: none; }

.tl-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 7px 16px 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.tl-empty { padding: 18px 0; text-align: center; font: 500 12px var(--mono); color: var(--ink-3); }

.tl-row {
  display: grid;
  grid-template-columns: 312px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  padding: 6px 10px;
  border-radius: var(--r);
  background: rgba(250, 250, 248, .75);
  box-shadow: var(--el-1), inset 3px 0 0 rgba(96, 126, 162, .30);
  cursor: pointer;
  transition: background .14s, box-shadow .14s;
}
.tl-row:hover { background: #fff; box-shadow: var(--el-2), inset 3px 0 0 var(--blue); }
.tl-row.is-hi { background: rgba(47, 111, 224, .05); box-shadow: 0 0 0 1.2px var(--blue), inset 3px 0 0 var(--blue); }
.tl-row.st-needs_you { box-shadow: var(--el-1), inset 3px 0 0 var(--gold); }
.tl-row.st-active { box-shadow: var(--el-1), inset 3px 0 0 var(--blue); }
.tl-row.st-done { box-shadow: var(--el-1), inset 3px 0 0 var(--ok-dot); opacity: .76; }

.tl-row-meta { display: flex; align-items: center; gap: 6px; min-width: 0; }
.tl-line-pill {
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: rgba(47, 111, 224, .10);
  color: var(--blue);
  font: 700 10px var(--mono);
  flex: none;
}
.tl-st-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #94a3b8; }
.tl-row.st-needs_you .tl-st-dot { background: var(--gold); }
.tl-row.st-active .tl-st-dot { background: var(--blue); }
.tl-row.st-done .tl-st-dot { background: var(--ok-dot); }
.tl-anchor-ic { color: var(--ink-3); flex: none; display: inline-flex; }
.tl-title { font-size: 12.5px; font-weight: 600; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0; }
.tl-rollup { display: inline-flex; align-items: center; gap: 3px; padding: 1px 6px; border-radius: var(--r-xs); background: var(--bg-2); font: 700 10.5px var(--mono); color: var(--ink-2); flex: none; }
.tl-rollup.has-block { background: var(--gold-soft); color: var(--gold-ink); }
.tl-rollup.has-wait { background: var(--indigo-soft); color: var(--indigo); }
.tl-row-acts { display: inline-flex; align-items: center; gap: 2px; flex: none; }

.tl-track { display: flex; align-items: center; gap: 0; overflow-x: auto; padding: 2px 0; }
.tl-connector { width: 16px; height: 1px; background: rgba(96, 126, 162, .34); flex: none; }
.tl-connector.is-cond { border-top: 1.5px dashed var(--indigo); background: transparent; height: 0; }
.tl-node {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--r-xs);
  background: #fff;
  box-shadow: var(--el-1);
  font: 600 11px var(--mono);
  color: var(--ink-2);
  white-space: nowrap;
  flex: none;
  transition: box-shadow .12s, color .12s;
}
.tl-node:hover { box-shadow: 0 0 0 1.2px var(--blue); color: var(--ink); }
.tl-node.is-done { background: var(--ok-bg); color: var(--ok); box-shadow: none; }
.tl-node.is-blocked { background: rgba(242, 179, 61, .16); color: var(--gold-ink); box-shadow: 0 0 0 1px rgba(242, 179, 61, .45); }
.tl-node.is-working { background: var(--blue-soft); color: var(--blue); box-shadow: none; }
.tl-node.is-cond { background: var(--indigo-soft); color: var(--indigo); box-shadow: 0 0 0 1px rgba(91, 92, 230, .35); }
.tl-node.is-cancelled { text-decoration: line-through; opacity: .5; }
.tl-release-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: 4px;
  padding: 2px 7px;
  border: 0;
  border-radius: var(--r-xs);
  background: var(--morph-grad);
  background-size: 220% 100%;
  background-position: 0% 50%;
  color: #fff;
  font: 700 10px var(--mono);
  transition: background-position .32s var(--ease), transform .16s var(--ease), box-shadow .18s var(--ease);
}
.tl-release-btn:hover { background-position: 65% 50%; transform: translateY(-1px); box-shadow: 0 4px 12px -3px rgba(245, 184, 46, .45); }
.tl-time { margin-left: auto; padding-left: 8px; font: 500 10.5px var(--mono); color: var(--ink-3); flex: none; }

/* =====================================================================
   GLOBAL ⌘K FLOATING COMMAND PALETTE (Crisp Micro-Radius Flat Floating)
   ===================================================================== */
.palette-backdrop {
  position: fixed;
  inset: 0;
  z-index: 44;
  background: rgba(14, 74, 118, .10);
  backdrop-filter: blur(4px);
}
.cmd-palette {
  position: fixed;
  top: 13vh;
  left: 50%;
  transform: translateX(-50%);
  width: min(640px, calc(100vw - 28px));
  z-index: 45;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .98);
  box-shadow: var(--el-3);
  padding: 15px 17px;
}
.pal-form { display: flex; flex-direction: column; gap: 9px; }
.pal-form.drag-over { box-shadow: 0 0 0 2px var(--gold); border-radius: var(--r-md); }
.pal-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.pal-top-left { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.pal-line-sel {
  height: 27px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r);
  background: var(--blue-soft);
  color: var(--blue);
  font: 700 11.5px var(--mono);
  cursor: pointer;
}
.pal-slash { color: var(--hair-strong); font-family: var(--mono); }
.cmd-input-wrap { position: relative; }
.pal-form textarea {
  display: block;
  width: 100%;
  border: 0;
  border-radius: var(--r-md);
  padding: 10px 12px;
  background: var(--bg);
  resize: none;
  font-size: 14px;
  line-height: 1.55;
  min-height: 76px;
  max-height: 180px;
  outline: none;
  transition: border-color .14s, background .14s;
}
.pal-form textarea:focus { border-color: var(--blue); background: #fff; box-shadow: 0 0 0 3px var(--blue-soft); }
.pal-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding-top: 2px; }
.pal-tools { display: inline-flex; align-items: center; gap: 5px; }
.tool-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r);
  background: rgba(23, 26, 38, .05);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
}
.tool-pill:hover { background: rgba(23, 26, 38, .09); color: var(--ink); }
.pal-submit-wrap { display: inline-flex; align-items: center; gap: 10px; }
.pal-hint { font-size: 11px; color: var(--ink-3); }

.cmd-popover {
  position: absolute;
  left: 0;
  top: calc(100% + 6px);
  z-index: 50;
  min-width: 260px;
  max-width: 420px;
  max-height: 220px;
  overflow: auto;
  padding: 4px;
  border-radius: var(--r-md);
  background: #fff;
  box-shadow: var(--el-3);
}
.pop-item { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 9px; border: 0; border-radius: var(--r); background: transparent; text-align: left; font-size: 12px; }
.pop-item:hover, .pop-item.sel { background: var(--blue-soft); }
.pop-item .pop-k { font-family: var(--mono); font-weight: 600; color: var(--ink); }
.pop-item .pop-sub { color: var(--ink-3); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 180px; }

.wait-picker {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 7px 9px;
  border-radius: var(--r);
  background: var(--indigo-soft);
  font-size: 11.5px;
}
.wp-label { font-weight: 600; color: var(--indigo); display: inline-flex; align-items: center; gap: 4px; }
.wp-opt { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border: 0; border-radius: var(--r-xs); background: #fff; box-shadow: var(--el-1); font-size: 11.5px; color: var(--ink-2); }
.wp-opt:hover { color: var(--ink); box-shadow: 0 0 0 1px var(--indigo); }
.wp-opt.is-picked { background: var(--indigo); color: #fff; box-shadow: none; }

.cmd-tray { display: flex; flex-wrap: wrap; gap: 5px; }
.tray-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border-radius: var(--r-xs); background: var(--bg-2); font-size: 11.5px; max-width: 260px; }
.tray-chip.is-link { background: var(--blue-soft); }
.tray-chip.is-ref { background: var(--gold-wash); }
.tray-thumb { width: 22px; height: 22px; border-radius: 3px; object-fit: cover; flex: none; }
.tray-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: var(--mono); font-size: 11px; }
.tray-meta { font-size: 10.5px; color: var(--ink-3); flex: none; }
.tray-warn { font-size: 10.5px; color: var(--gold-ink); font-weight: 600; flex: none; }
.tray-rm { border: 0; background: transparent; padding: 0 2px; color: var(--ink-3); font-size: 13px; line-height: 1; }
.tray-rm:hover { color: var(--bad); }

.cmd-guard-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 9px;
  border-radius: var(--r);
  background: rgba(242, 179, 61, .14);
  font-size: 11.5px;
  color: var(--gold-ink);
}
.cmd-guard-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.cmd-guard { margin: 0; }
.cmd-risks { display: inline-flex; gap: 4px; flex-wrap: wrap; }
.risk-tag { padding: 1px 6px; border-radius: var(--r-xs); font: 600 10.5px var(--mono); background: var(--gold-soft); color: var(--gold-ink); }
.risk-tag.bad { background: var(--bad-bg); color: var(--bad); }
.check-inline { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--ink-2); cursor: pointer; white-space: nowrap; }
.check-inline input { margin: 0; accent-color: var(--ink); }
.cmd-note-row { font-size: 11.5px; color: var(--bad); }

.toast-receipt {
  position: fixed;
  top: 58px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 46;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .96);
  backdrop-filter: blur(16px);
  box-shadow: var(--el-3), inset 3px 0 0 var(--ok-dot);
  font-size: 12px;
}
.receipt-left { display: inline-flex; align-items: center; gap: 6px; color: var(--ok); font-weight: 600; }
.dec-actions { display: inline-flex; align-items: center; gap: 5px; }

/* =====================================================================
   FLOATING SEAT INSPECTOR DRAWER (Aligned Micro-Radius + Zero Hairlines)
   ===================================================================== */
.drawer-backdrop { position: fixed; inset: 0; z-index: 30; background: rgba(14, 74, 118, .10); backdrop-filter: blur(3px); }
.seat-drawer {
  position: fixed;
  top: 60px;
  right: 14px;
  bottom: 14px;
  width: min(392px, calc(100vw - 28px));
  z-index: 31;
  background: rgba(255, 255, 255, .98);
  border-radius: var(--r-lg);
  box-shadow: var(--el-3), inset 0 2px 0 var(--blue);
  padding: 16px 18px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.drawer-head-info { min-width: 0; }
.drawer-title-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.drawer-title-row h2 { font: 700 15px var(--mono); color: var(--ink); }
.drawer-host-ic { display: inline-flex; color: var(--blue); }
.drawer-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.drawer-sec { padding: 10px 12px; border-radius: var(--r-md); background: #f6fbff; display: flex; flex-direction: column; gap: 7px; }
.drawer-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.drawer-subhead { font: 700 11px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .04em; }
.badge-muted { padding: 2px 6px; border-radius: var(--r-xs); background: var(--blue-soft); font: 600 10px var(--mono); color: var(--blue); }
.drawer-steps { display: flex; flex-direction: column; gap: 5px; }
.step-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-2); }
.step-row.is-done { color: var(--ok); }
.step-row.is-now { color: var(--blue); font-weight: 600; }

.state-pill { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: var(--r-xs); font: 600 10.5px var(--mono); background: var(--bg-2); color: var(--ink-2); }
.state-pill.st-working { background: var(--blue-soft); color: var(--blue); }
.state-pill.st-idle { background: var(--ok-bg); color: var(--ok); }
.state-pill.st-blocked { background: var(--gold-soft); color: var(--gold-ink); }
.state-pill.st-failed { background: var(--bad-bg); color: var(--bad); }

.detail { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; padding: 10px 12px; border-radius: var(--r-md); background: #f6fbff; font-size: 12px; }
.detail dt { color: var(--ink-3); font-family: var(--mono); font-size: 11px; }
.detail dd { margin: 0; color: var(--ink); font-family: var(--mono); font-size: 11.5px; }
.queue { display: flex; flex-direction: column; gap: 6px; }
.queue li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border-radius: var(--r-md); background: #f6fbff; box-shadow: var(--el-1); font-size: 11.5px; }
.queue .q-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.queue .stage { font: 700 10.5px var(--mono); color: var(--blue); }
.queue .stage.is-cond { color: var(--gold-ink); }

.drawer-tabs {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 3px;
  border-radius: var(--r-md);
  background: #f2f8fe;
}
.drawer-tab {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 500;
  transition: color .16s var(--ease);
}
.drawer-tab:hover { color: var(--ink); }
.drawer-tab.is-on { color: var(--blue); font-weight: 600; }
.drawer-tab-cnt {
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: rgba(14, 165, 233, .14);
  color: var(--blue);
  font: 700 10px var(--mono);
}
.drawer-tab.is-on .drawer-tab-cnt { background: var(--blue-soft); color: var(--blue); }
.drawer-pane { display: flex; flex-direction: column; gap: 11px; flex: 1; min-height: 0; }
.drawer-sec.is-gold-sec {
  background: rgba(255, 250, 234, .95);
  box-shadow: var(--el-1), inset 3px 0 0 var(--gold);
}
.drawer-q-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font: 700 11px var(--mono); color: var(--gold-ink); }
.drawer-q-text { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--ink); }
.drawer-q-opts { display: flex; flex-wrap: wrap; gap: 5px; }
.drawer-q-opt { padding: 2px 7px; border-radius: var(--r-xs); background: #ffffff; box-shadow: var(--el-1); font: 600 11px var(--mono); color: var(--ink-2); }

/* 0036 Read-Only Live Session Transcript inside Seat Drawer */
.tx-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.tx-filters { display: inline-flex; align-items: center; gap: 4px; }
.tx-filter {
  border: 0;
  border-radius: var(--r-xs);
  padding: 3px 8px;
  background: #f2f8fe;
  color: var(--ink-2);
  font: 600 11px var(--mono);
  transition: background .14s var(--ease), color .14s var(--ease);
}
.tx-filter:hover { background: var(--blue-soft); color: var(--blue); }
.tx-filter.is-on { background: var(--blue); color: #ffffff; }
.tx-notice {
  padding: 11px 12px;
  border-radius: var(--r-md);
  background: rgba(255, 250, 234, .92);
  box-shadow: var(--el-1), inset 3px 0 0 var(--gold);
  font-size: 12px;
  line-height: 1.55;
  color: var(--gold-ink);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tx-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: 1;
  min-height: 180px;
  overflow: auto;
  padding-right: 2px;
}
.tx-row {
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: #f6fbff;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tx-row.tx-batolin { background: rgba(14, 165, 233, .08); box-shadow: inset 3px 0 0 var(--blue); }
.tx-row.tx-user { background: rgba(255, 250, 234, .92); box-shadow: inset 3px 0 0 var(--gold); }
.tx-row.tx-assistant { background: #ffffff; box-shadow: var(--el-1); }
.tx-row.tx-tool_call { background: #f2f8fe; box-shadow: inset 2px 0 0 var(--blue-bright); }
.tx-row.tx-tool_result { background: #f8fafc; }
.tx-row.tx-unknown {
  padding: 5px 10px;
  background: transparent;
  align-items: center;
  color: var(--ink-3);
  font: 500 10.5px var(--mono);
}
.tx-head { display: flex; align-items: center; gap: 6px; font: 700 10px var(--mono); color: var(--ink-3); }
.tx-kind { padding: 1px 5px; border-radius: var(--r-xs); background: rgba(15, 23, 42, .06); color: var(--ink-2); }
.tx-row.tx-batolin .tx-kind { background: var(--blue-soft); color: var(--blue); }
.tx-row.tx-user .tx-kind { background: rgba(245, 184, 46, .22); color: var(--gold-ink); }
.tx-row.tx-tool_call .tx-kind { background: var(--blue-soft); color: #0369a1; }
.tx-tool { color: var(--blue); font-weight: 700; }
.tx-at { margin-left: auto; font-weight: 500; }
.tx-body { margin: 0; font-size: 12px; line-height: 1.5; color: var(--ink); white-space: pre-wrap; word-break: break-word; }
.tx-row.tx-tool_call .tx-body, .tx-row.tx-tool_result .tx-body { font: 500 11px/1.48 var(--mono); color: var(--ink-2); }

/* 0034 / #383 Decision Inbox Governance Cards & Confirmation Sheet */
.tr-gov-sec {
  margin-top: 2px;
  padding-top: 7px;
  border-top: 1px solid var(--hair);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.tr-gov-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--r-md);
  background: rgba(255, 250, 234, .92);
  box-shadow: var(--el-1), inset 3px 0 0 var(--gold);
  text-align: left;
  transition: background .14s var(--ease), transform .14s var(--ease), box-shadow .16s var(--ease);
}
.tr-gov-card:hover { background: #fff9e6; box-shadow: var(--el-2), inset 3px 0 0 var(--gold-on); transform: translateY(-1px); }
.tr-gov-card.is-join { background: #f4faff; box-shadow: var(--el-1), inset 3px 0 0 var(--blue); }
.tr-gov-card.is-join:hover { background: #eaf6ff; }
.tr-gov-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.tr-gov-top { display: flex; align-items: center; gap: 6px; font: 700 10.5px var(--mono); color: var(--gold-ink); }
.tr-gov-card.is-join .tr-gov-top { color: var(--blue); }
.tr-gov-title { font-size: 12px; font-weight: 600; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tr-gov-sub { font: 500 10.5px var(--mono); color: var(--ink-3); }

.proposal-sheet {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(520px, calc(100vw - 28px));
  max-height: min(82vh, 680px);
  overflow: auto;
  z-index: 48;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .98);
  box-shadow: var(--el-3), inset 0 2px 0 var(--gold);
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.prop-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.prop-title { margin: 3px 0 0; font-size: 15.5px; font-weight: 700; color: var(--ink); }
.prop-widens {
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: rgba(255, 248, 224, .96);
  box-shadow: var(--el-1), inset 3px 0 0 var(--gold);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.prop-widens-head { display: flex; align-items: center; gap: 6px; font: 700 11px var(--mono); color: var(--gold-ink); }
.prop-widens ul, .prop-lines ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; font: 500 11.5px/1.5 var(--mono); color: var(--ink); }
.prop-lines { padding: 10px 12px; border-radius: var(--r-md); background: #f6fbff; display: flex; flex-direction: column; gap: 5px; }
.prop-verify {
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: rgba(14, 165, 233, .08);
  box-shadow: inset 3px 0 0 var(--blue);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.prop-verify-code { font: 700 16px var(--mono); letter-spacing: .12em; color: var(--blue); }
.prop-hash { font: 500 10.5px var(--mono); color: var(--ink-3); display: flex; align-items: center; gap: 6px; }
.prop-proof { display: flex; flex-direction: column; gap: 8px; padding-top: 4px; }
.prop-pass {
  width: 100%;
  height: 36px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--r);
  background: #f2f8fe;
  color: var(--ink);
  font: 500 13px var(--mono);
  outline: none;
  transition: background .14s var(--ease), box-shadow .16s var(--ease);
}
.prop-pass:focus { background: #ffffff; box-shadow: var(--el-1), 0 0 0 2px rgba(14, 165, 233, .24); }
.prop-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.prop-err { margin: 0; font-size: 11.5px; color: var(--bad); }

/* =====================================================================
   SECONDARY VIEWS — BORDERLESS THREADS (collab) & CERULEAN-GOLD OPS (dev)
   ===================================================================== */
.collab {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr) 268px;
  gap: 14px;
  padding: 14px 16px;
  overflow: hidden;
  background:
    radial-gradient(60% 56% at 86% 6%, rgba(251, 191, 36, .18) 0%, transparent 72%),
    radial-gradient(56% 56% at 10% 90%, rgba(56, 189, 248, .18) 0%, transparent 72%),
    var(--bg);
}
.rail, .thread, .context { display: flex; flex-direction: column; gap: 12px; min-height: 0; overflow: auto; }
.rail-sec, .panel { border: 0; border-radius: var(--r-lg); background: rgba(255, 255, 255, .96); box-shadow: var(--el-2); padding: 13px 14px; }
.rail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.rail-head h3, .side-sec h3 { font: 700 11.5px var(--mono); color: var(--ink-2); text-transform: uppercase; letter-spacing: .04em; }
.cov-banner { margin: 0 0 8px; padding: 5px 8px; border-radius: var(--r); background: var(--gold-wash); color: var(--gold-ink); font: 600 11px var(--mono); }

.tasks { display: flex; flex-direction: column; gap: 4px; }
.tasks .task-item { margin-bottom: 3px; }
.subtasks {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 3px 0 4px 10px;
  padding-left: 8px;
  border-left: 2px solid rgba(14, 165, 233, .16);
}
.tasks .task { width: 100%; text-align: left; border: 0; border-radius: var(--r-md); background: transparent; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; transition: background .14s var(--ease), box-shadow .14s var(--ease), transform .14s var(--ease); }
.tasks .task:hover { background: #f6fbff; transform: translateY(-1px); }
.tasks .task.selected { background: rgba(14, 165, 233, .08); box-shadow: var(--el-1), inset 3px 0 0 var(--blue); }
.tasks .task-top { display: flex; align-items: center; gap: 6px; font-size: 12.5px; }
.task-title { flex: 1; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.task-meta { display: flex; align-items: center; gap: 6px; font: 500 10.5px var(--mono); color: var(--ink-3); }
.tasks .task-chip { display: inline-flex; flex: none; padding: 0; background: transparent; }
.tasks .task-time { margin-left: auto; font: 500 10.5px var(--mono); color: var(--ink-3); white-space: nowrap; flex: none; }
.tasks .fold-sum { cursor: pointer; font: 600 11px var(--mono); color: var(--ink-3); padding: 6px 4px; }
.faces { display: inline-flex; align-items: center; gap: 3px; flex: none; }
.faces .av { width: 19px; height: 19px; font-size: 10px; }

.chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  font: 700 10px var(--mono);
  background: var(--bg-2);
  color: var(--ink-2);
  white-space: nowrap;
  flex: none;
}
.chip.st-needs, .chip.st-needs_you { background: rgba(245, 184, 46, .20); color: var(--gold-ink); }
.chip.st-active { background: var(--blue-soft); color: var(--blue); }
.chip.st-quiet { background: rgba(148, 163, 184, .14); color: var(--ink-3); }
.chip.st-done { background: var(--ok-bg); color: var(--ok); }

.tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: var(--blue-soft);
  color: var(--blue);
  font: 600 10.5px var(--mono);
  white-space: nowrap;
}
.tag.ask { background: rgba(245, 184, 46, .20); color: var(--gold-ink); }

.btn-line {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .96);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background .16s var(--ease), color .16s var(--ease), box-shadow .16s var(--ease), transform .16s var(--ease);
}
.btn-line:hover:not(:disabled) { background: #ffffff; color: var(--blue); box-shadow: var(--el-2); transform: translateY(-1px); }
.btn-line:disabled { opacity: .45; cursor: default; box-shadow: none; }
.btn-line.sm { padding: 4px 10px; font-size: 11.5px; }

.btn-ink {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: var(--r);
  background: var(--morph-grad);
  background-size: 220% 100%;
  background-position: 0% 50%;
  color: #ffffff;
  font-weight: 600;
  padding: 5px 12px;
  font-size: 12px;
  white-space: nowrap;
  box-shadow: 0 4px 12px -3px rgba(14, 165, 233, .30);
  transition: background-position .32s var(--ease), box-shadow .2s var(--ease), transform .16s var(--ease);
}
.btn-ink:hover:not(:disabled) { background-position: 72% 50%; box-shadow: 0 6px 16px -3px rgba(245, 184, 46, .36); transform: translateY(-1px); }
.btn-ink:disabled { opacity: .45; cursor: default; box-shadow: none; }
.btn-ink.sm { padding: 4px 10px; font-size: 11.5px; }

.crumbs .link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: var(--r);
  background: var(--blue-soft);
  color: var(--blue);
  padding: 3px 9px;
  font: 600 11px var(--mono);
  text-transform: none;
  letter-spacing: 0;
  transition: background .16s var(--ease), color .16s var(--ease), transform .16s var(--ease);
}
.crumbs .link:hover { background: rgba(14, 165, 233, .18); color: #0369a1; transform: translateY(-1px); }

.roster { display: flex; flex-direction: column; gap: 10px; }
.roster .group { display: flex; flex-direction: column; gap: 6px; }
.roster .group > h4, .roster .group-person { margin: 0; font: 700 10.5px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .04em; }
.roster .device { display: flex; flex-direction: column; gap: 4px; }
.roster .device > h4, .roster .device > p { margin: 0; font: 600 11px var(--mono); color: var(--ink-2); }
.roster .member { display: flex; align-items: center; gap: 7px; width: 100%; padding: 7px 9px; border: 0; border-radius: var(--r-md); background: #f6fbff; box-shadow: none; text-align: left; font-size: 12px; transition: background .14s var(--ease), box-shadow .16s var(--ease), transform .14s var(--ease); }
.roster button.member:hover:not(:disabled) { background: #ffffff; box-shadow: var(--el-1); transform: translateY(-1px); }
.roster button.member:disabled { opacity: .65; cursor: default; }
.roster .member-text { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 1; min-width: 0; }
.roster .member-text b { font: 600 12px var(--mono); color: var(--ink); white-space: nowrap; flex: none; }
.roster .member-text small { font: 500 10.5px var(--mono); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.roster .presence { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #94a3b8; }
.roster .member.st-working .presence, .roster .presence.working { background: var(--blue); box-shadow: 0 0 0 3px rgba(14, 165, 233, .18); }
.roster .member.st-idle .presence, .roster .presence.idle { background: var(--ok-dot); }
.roster .member.st-blocked .presence, .roster .presence.blocked { background: var(--gold); box-shadow: 0 0 0 3px rgba(245, 184, 46, .24); }
.roster .member.st-failed .presence, .roster .presence.failed { background: var(--bad); }

.thread { border: 0; border-radius: var(--r-lg); background: rgba(255, 255, 255, .96); box-shadow: var(--el-2); padding: 15px 17px; }
.thread-headwrap { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-bottom: 10px; border-bottom: 0; }
.thread-head { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.thread-head-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.thread-head h2 { margin: 0; font-size: 17px; font-weight: 700; color: var(--ink); letter-spacing: -.01em; }
.thread-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font: 500 11px var(--mono); color: var(--ink-3); }
.eyebrow { margin: 0; font: 700 10.5px var(--mono); color: var(--blue); text-transform: uppercase; letter-spacing: .04em; }
.eyebrow.bad { color: var(--gold-ink); }
.causal-details { margin-top: 2px; }
.causal-sum { cursor: pointer; font: 600 11.5px var(--mono); color: var(--ink-2); padding: 3px 0; user-select: none; }
.causal-sum:hover { color: var(--blue); }
.tmap-wrap { margin-top: 6px; padding: 8px 10px; border-radius: var(--r-md); background: #f6fbff; overflow-x: auto; }
.tmap { width: 100%; min-width: 520px; height: auto; display: block; }
.tband { fill: #ffffff; }
.trow:hover .tband { fill: rgba(14, 165, 233, .08); }
.tedge { fill: none; stroke: rgba(14, 165, 233, .42); stroke-width: 1.5; }
.tdot { fill: var(--blue); }
.trow.st-needs .tdot, .trow.st-needs_you .tdot { fill: var(--gold); }
.trow.st-done .tdot { fill: var(--ok-dot); }
.trow.st-quiet .tdot { fill: var(--ink-3); }
.ttitle { font: 600 11px var(--mono); fill: var(--ink); }
.tspan { fill: rgba(14, 165, 233, .22); }
.trow.st-needs .tspan, .trow.st-needs_you .tspan { fill: rgba(245, 184, 46, .34); }
.trow.st-done .tspan { fill: rgba(16, 185, 129, .24); }

.timeline { flex: 1; overflow: auto; display: flex; flex-direction: column; gap: 10px; padding: 6px 2px; }
.msg, .turn { display: flex; gap: 9px; align-items: flex-start; }
.av { flex: none; width: 24px; height: 24px; border-radius: var(--r); display: grid; place-items: center; font: 700 11px var(--mono); color: #fff; background: var(--blue); }
.av.av-person, .av.person { background: var(--gold); color: var(--ink); }
.av.av-claude { background: var(--blue); color: #ffffff; }
.av.av-agy { background: linear-gradient(135deg, #38bdf8, #0284c7); color: #ffffff; }
.av.av-codex { background: #0369a1; color: #ffffff; }
.av.av-dsh { background: linear-gradient(135deg, #0ea5e9, #f5b82e); color: #ffffff; }
.av.av-system, .av.hub { background: var(--morph-grad); color: #ffffff; }
.av.av-source, .av.source { background: var(--blue-bright); color: #ffffff; }
.av.av-seat { background: #0ea5e9; color: #ffffff; }
.bubble { padding: 10px 12px; border: 0; border-radius: var(--r-md); background: #f6fbff; box-shadow: none; flex: 1; min-width: 0; }
.msg.mine .bubble { background: rgba(255, 250, 234, .78); box-shadow: inset 3px 0 0 var(--gold); }
.msg.asks .bubble { background: #f4faff; box-shadow: inset 3px 0 0 var(--blue); }
.msg-top { margin: 0 0 5px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font: 600 11px var(--mono); color: var(--ink-2); }
.msg-top .to { color: var(--ink-3); font-weight: 500; }
.msg-top time { margin-left: auto; color: var(--ink-3); font-weight: 500; }
.msg-body { margin: 0; font-size: 13px; line-height: 1.56; color: var(--ink); white-space: pre-wrap; word-break: break-word; }
.kind-pill { padding: 1px 6px; border-radius: var(--r-xs); font: 600 10px var(--mono); background: var(--blue-soft); color: var(--blue); }
.kind-pill.k-question, .kind-pill.k-review { background: rgba(245, 184, 46, .20); color: var(--gold-ink); }
.kind-pill.k-done { background: var(--ok-bg); color: var(--ok); }
.kind-pill.k-external { background: rgba(14, 165, 233, .10); color: #0369a1; }
.msg-stage { padding: 1px 6px; border-radius: var(--r-xs); font: 600 10px var(--mono); background: rgba(14, 165, 233, .08); color: var(--blue); }
.msg-stage.st-confirmed { background: var(--ok-bg); color: var(--ok); }
.msg-stage.st-failed, .msg-stage.st-expired { background: var(--bad-bg); color: var(--bad); }

.decision-card { padding: 12px 14px; border: 0; border-radius: var(--r-md); background: rgba(255, 250, 234, .95); box-shadow: var(--el-1), inset 3px 0 0 var(--gold); display: flex; flex-direction: column; gap: 8px; }
.decision-what { margin: 0; font-size: 13px; font-weight: 500; color: var(--ink); line-height: 1.5; }
.decision-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.decision-actions .hint { margin-right: auto; font-size: 11.5px; color: var(--ink-3); }
.spawn-card { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 11px; border: 0; border-radius: var(--r-md); background: #f4faff; box-shadow: var(--el-1); text-align: left; font-size: 12px; color: var(--ink); transition: background .14s var(--ease), transform .14s var(--ease), box-shadow .14s var(--ease); }
.spawn-card:hover { background: var(--blue-soft); box-shadow: var(--el-2); transform: translateY(-1px); }
.spawn-card b { font-weight: 600; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.spawn-chip { margin-left: auto; display: inline-flex; flex: none; }

.composer { display: flex; flex-direction: column; gap: 8px; padding: 11px 12px; border-top: 0; border-radius: var(--r-md); background: #f6fbff; }
.composer-to { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--ink-2); }
.composer-to select { border: 0; border-radius: var(--r); padding: 4px 8px; font: 600 12px var(--mono); background: #ffffff; box-shadow: var(--el-1); color: var(--ink); outline: none; }
.composer textarea { border: 0; border-radius: var(--r); padding: 8px 10px; background: #ffffff; box-shadow: var(--el-1); resize: vertical; min-height: 54px; font-size: 13px; color: var(--ink); outline: none; transition: box-shadow .16s var(--ease); }
.composer textarea:focus { outline: none; box-shadow: var(--el-2), 0 0 0 2px rgba(14, 165, 233, .22); }
.composer-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

.rel-map { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.shared-badges { display: flex; flex-direction: column; gap: 5px; margin-top: 6px; }
.crew-tag { padding: 2px 6px; border-radius: var(--r-xs); background: var(--blue-soft); color: var(--blue); font: 600 10px var(--mono); white-space: nowrap; flex: none; }
.open-list, .people { display: flex; flex-direction: column; gap: 5px; margin-top: 8px; font-size: 12px; }
.open-row, .shared-row { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 7px; padding: 7px 9px; border: 0; border-radius: var(--r-md); background: #f6fbff; box-shadow: none; text-align: left; font-size: 11.5px; color: var(--ink); transition: background .14s var(--ease), transform .14s var(--ease); }
.open-row > b, .open-row > .open-title, .shared-row > .shared-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.open-row > small, .shared-row > small { white-space: nowrap; flex: none; font: 500 10.5px var(--mono); color: var(--ink-3); }
.open-row:hover, .shared-row:hover { background: var(--blue-soft); transform: translateY(-1px); }
.who { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 2px; font: 600 11.5px var(--mono); }
.who > .member-text { display: inline-flex; align-items: center; justify-content: space-between; gap: 8px; flex: 1; min-width: 0; }
.who small { font-weight: 500; color: var(--ink-3); white-space: nowrap; }
.relmap { width: 100%; height: auto; display: block; }
.rl { fill: none; stroke: rgba(14, 165, 233, .45); stroke-width: 1.5; }
.rlabel { font: 600 9.5px var(--mono); fill: var(--blue); }
.rn { cursor: pointer; }
.rn.me { cursor: default; }
.rn .rbox { fill: #f6fbff; stroke: none; rx: 6; filter: drop-shadow(0 2px 6px rgba(14, 116, 168, .08)); transition: fill .16s var(--ease); }
.rn:hover .rbox { fill: #edf7ff; }
.rn.me .rbox, .rn.cur .rbox { fill: rgba(14, 165, 233, .11); filter: drop-shadow(0 3px 10px rgba(14, 165, 233, .14)); }
.rn .rdot { fill: var(--blue); }
.rn.st-needs .rdot, .rn.st-needs_you .rdot { fill: var(--gold); }
.rn.st-done .rdot { fill: var(--ok-dot); }
.rn.st-quiet .rdot { fill: var(--ink-3); }
.rn .rtitle { font: 600 11px var(--mono); fill: var(--ink); }
.rn .rmeta { font: 500 9.5px var(--mono); fill: var(--ink-3); }

/* Ops View — Flat Floating Cerulean <-> Sunlit Gold Semantic Status System */
.room.dev {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px 16px;
  display: grid;
  grid-template-columns: 1.25fr 1fr;
  gap: 14px;
  align-content: start;
  background:
    radial-gradient(60% 56% at 86% 6%, rgba(251, 191, 36, .18) 0%, transparent 72%),
    radial-gradient(56% 56% at 10% 90%, rgba(56, 189, 248, .18) 0%, transparent 72%),
    var(--bg);
}
.dev-prefs { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.screen {
  border: 0;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .96);
  color: var(--ink);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 240px;
  max-height: 450px;
  box-shadow: var(--el-2);
}
.screen-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.screen-head h2 { font: 700 12px var(--mono); color: var(--blue); text-transform: uppercase; letter-spacing: .05em; }
.screen-head form { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; color: var(--ink-2); }
.screen-head input {
  width: 92px;
  border: 0;
  border-radius: var(--r);
  background: #f3f8fe;
  color: var(--ink);
  padding: 4px 8px;
  font-family: var(--mono);
  outline: none;
  transition: background .14s var(--ease), box-shadow .14s var(--ease);
}
.screen-head input:focus { background: #ffffff; box-shadow: var(--el-1), 0 0 0 2px rgba(14, 165, 233, .24); }
.screen-head button {
  border: 0;
  border-radius: var(--r);
  background: var(--morph-grad);
  background-size: 220% 100%;
  background-position: 0% 50%;
  color: #ffffff;
  font-weight: 600;
  padding: 4px 11px;
  transition: background-position .3s var(--ease), transform .14s var(--ease);
}
.screen-head button:hover { background-position: 75% 50%; transform: translateY(-1px); }
.log { flex: 1; overflow: auto; font: 11.5px/1.55 var(--mono); display: flex; flex-direction: column; gap: 4px; }
.log li {
  padding: 6px 9px;
  border-radius: var(--r);
  background: #f6fbff;
  color: var(--ink);
  cursor: pointer;
  transition: background .14s var(--ease), box-shadow .14s var(--ease), transform .14s var(--ease);
}
.log li time { color: var(--blue); font-weight: 600; }
.log li:hover { background: #ffffff; box-shadow: var(--el-1), inset 2px 0 0 var(--blue); transform: translateY(-1px); }
.message {
  max-height: 140px;
  overflow: auto;
  font: 11.5px/1.5 var(--mono);
  color: var(--ink);
  background: #f4faff;
  border-radius: var(--r-md);
  box-shadow: inset 3px 0 0 var(--blue);
  white-space: pre-wrap;
  padding: 9px 11px;
}
.message:empty { display: none; }
#rules { flex: 1; min-height: 0; overflow: auto; font: 11.5px/1.58 var(--mono); color: var(--ink-2); white-space: pre-wrap; padding-bottom: 12px; }
#rules pre { margin: 6px 0 0; padding: 9px 11px; border-radius: var(--r-md); background: #f6fbff; color: var(--ink); }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.acct-group, .doc-group { margin-bottom: 10px; }
.acct-group h4, .doc-group h4 { margin: 0 0 5px; font: 700 10.5px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .04em; }
.acct-row, .doc-row {
  padding: 7px 10px;
  border: 0;
  border-radius: var(--r);
  background: rgba(14, 165, 233, .065);
  box-shadow: inset 3px 0 0 var(--blue);
  color: #075985;
  margin-bottom: 5px;
  font: 11.5px var(--mono);
}
.doc-row.info { background: rgba(14, 165, 233, .075); box-shadow: inset 3px 0 0 var(--blue); color: #0369a1; }
.doc-row.warning { background: rgba(245, 184, 46, .16); box-shadow: inset 3px 0 0 var(--gold); color: var(--gold-ink); }
.doc-row.error { background: var(--bad-bg); box-shadow: inset 3px 0 0 var(--bad); color: var(--bad); }

@media (max-width: 1020px) {
  .collab { grid-template-columns: 224px minmax(0, 1fr); }
  .context { display: none; }
  .tl-row { grid-template-columns: 220px minmax(0, 1fr); }
  .room.dev { grid-template-columns: 1fr; }
}
@media (max-width: 720px) {
  .top { padding: 0 10px; }
  .line-badges, .hdr-btn span:not(.btn-ic), .hdr-btn kbd { display: none; }
  .skydive-pill { display: none; }
  .collab { grid-template-columns: 1fr; }
  .tl-row { grid-template-columns: 1fr; gap: 5px; }
}
@media (prefers-reduced-motion: reduce) {
  .t-flow, .t-beacon, .t-perm-edge, .t-draft-wire, .ed-you-ring { animation: none !important; }
  .nav-slider, .seat-drawer, .cmd-palette, .perm-inspector, .timeline-dock, .entry-desk { transition: none !important; }
}

/* =====================================================================
   MINIMAL ENTRY COMMAND DESK (Serene First-Open Surface)
   ===================================================================== */
body.is-entry-mode .top {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border-bottom-color: transparent;
}
body.is-entry-mode .views,
body.is-entry-mode #line-badges,
body.is-entry-mode #needs-pill,
body.is-entry-mode #desk-toggle-btn,
body.is-entry-mode #overview-toggle-btn,
body.is-entry-mode #quick-dispatch-btn,
body.is-entry-mode .canvas-float-tr,
body.is-entry-mode #canvas-tools,
body.is-entry-mode #skydive-pill,
body.is-entry-mode #canvas-minimap,
body.is-entry-mode #zoom-hud,
body.is-entry-mode #account-rail,
body.is-entry-mode #timeline-dock {
  display: none !important;
}

.entry-desk {
  position: absolute;
  inset: 0;
  z-index: 12;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px 18px 56px;
}
.ed-inner {
  width: min(612px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.ed-presence {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}
.ed-you {
  position: relative;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: rgba(255, 255, 255, .92);
  border: 0;
  box-shadow: inset 0 1px 0 #ffffff, 0 6px 20px -2px rgba(245, 158, 11, .30);
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  color: var(--gold-ink);
  font: 700 8.5px var(--mono);
  letter-spacing: .04em;
}
.ed-you-ring {
  position: absolute;
  inset: -6px;
  border-radius: 50%;
  border: 1px solid rgba(245, 158, 11, .22);
  animation: edBreath 4.2s ease-in-out infinite;
  pointer-events: none;
}
@keyframes edBreath {
  0%, 100% { transform: scale(1); opacity: .7; }
  50% { transform: scale(1.09); opacity: .22; }
}
.ed-tether {
  width: 26px;
  height: 1.5px;
  background: linear-gradient(90deg, rgba(245, 158, 11, .45), rgba(59, 130, 246, .45));
  border-radius: 99px;
}
.ed-seat-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 11px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .90);
  box-shadow: var(--el-1);
  font: 600 12px var(--mono);
  color: var(--ink);
}
.ed-seat-pill:hover { background: #ffffff; box-shadow: var(--el-2); transform: translateY(-1px); }
.ed-seat-pill.is-empty { color: var(--ink-3); cursor: default; }
.ed-seat-pill .ed-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok-dot); box-shadow: 0 0 0 3px rgba(16, 185, 129, .20); }
.ed-seat-pill.is-working .ed-dot { background: var(--blue-bright); box-shadow: 0 0 0 3px rgba(14, 165, 233, .24); }
.ed-seat-pill.is-empty .ed-dot { background: #cbd5e1; box-shadow: none; }
.ed-seat-sub { font: 500 11px var(--sans); color: var(--ink-3); }

/* Flat Floating Porcelain Command Sheet (Micro-Radius 10px, Zero Outer Borders!) */
.ed-card {
  width: 100%;
  padding: 17px 19px 14px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .95);
  box-shadow:
    0 4px 12px rgba(14, 116, 168, .05),
    0 22px 52px -14px rgba(14, 116, 168, .14);
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: box-shadow .24s var(--ease), background .2s var(--ease), transform .24s var(--ease);
}
.ed-card:focus-within {
  background: #ffffff;
  transform: translateY(-2px);
  box-shadow:
    0 8px 20px rgba(14, 165, 233, .08),
    0 28px 66px -14px rgba(14, 165, 233, .18),
    0 14px 36px -12px rgba(245, 184, 46, .12);
}
.ed-card.drag-over {
  background: rgba(255, 255, 255, .95);
  box-shadow: 0 0 0 2px var(--blue-bright), var(--el-3);
}
.ed-card.is-shake, .cmd-palette.is-shake {
  animation: deskShake .26s var(--ease);
}
@keyframes deskShake {
  0%, 100% { transform: translateX(0); }
  25% { transform: translateX(-5px); }
  55% { transform: translateX(5px); }
  80% { transform: translateX(-2px); }
}
.cmd-palette.is-shake {
  animation: palShake .26s var(--ease);
}
@keyframes palShake {
  0%, 100% { transform: translateX(-50%); }
  25% { transform: translateX(calc(-50% - 5px)); }
  55% { transform: translateX(calc(-50% + 5px)); }
  80% { transform: translateX(calc(-50% - 2px)); }
}
.ed-input-wrap { position: relative; }
.ed-card textarea {
  display: block;
  width: 100%;
  border: 0;
  padding: 2px 2px 4px;
  background: transparent;
  resize: none;
  font-size: 15.5px;
  line-height: 1.58;
  color: var(--ink);
  min-height: 74px;
  max-height: 200px;
  outline: none;
}
.ed-card textarea::placeholder { color: var(--ink-3); }
.ed-card textarea:disabled { cursor: not-allowed; opacity: .58; }
.ed-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}
.ed-foot-left { display: inline-flex; align-items: center; gap: 4px; }
/* Borderless ghost controls inside Entry Command Desk (micro-radius 6px) */
.ed-card .chip-btn,
.ed-card .tool-pill {
  background: transparent;
  box-shadow: none;
  border-radius: var(--r);
  padding: 4px 9px;
  height: 28px;
  color: var(--ink-2);
}
.ed-card .chip-btn:hover,
.ed-card .tool-pill:hover {
  background: var(--blue-soft);
  color: var(--ink);
  box-shadow: none;
}
.ed-card .chip-btn.is-now {
  background: rgba(239, 68, 68, .10);
  color: var(--bad);
}

.ed-zero-bar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .92);
  box-shadow: var(--el-1);
  font-size: 11.5px;
  color: var(--ink-2);
}
.ed-hosts { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ed-host-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--r-xs);
  background: rgba(14, 116, 168, .06);
  font: 600 10.5px var(--mono);
  color: var(--ink-2);
}
.ed-host-chip.is-ready { background: var(--ok-bg); color: var(--ok); }
.ed-host-chip.is-warn { background: var(--gold-soft); color: var(--gold-ink); }
.ed-cli-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 0;
  border-radius: var(--r);
  background: var(--morph-grad);
  background-size: 220% 100%;
  background-position: 0% 50%;
  color: #ffffff;
  font: 600 11.5px var(--mono);
  box-shadow: 0 6px 16px -4px rgba(14, 165, 233, .36);
  transition: background-position .32s var(--ease), transform .16s var(--ease), box-shadow .2s var(--ease);
}
.ed-cli-btn:hover { background-position: 42% 50%; transform: translateY(-2px); box-shadow: 0 8px 20px -4px rgba(245, 184, 46, .38); }

.ed-doorways {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ed-door-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 12px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .86);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
}
.ed-door-btn:hover {
  background: rgba(255, 255, 255, .94);
  color: var(--ink);
  box-shadow: var(--el-2);
  transform: translateY(-1px);
}
.ed-door-btn kbd {
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(15, 23, 42, .05);
  font: 600 10px var(--mono);
  color: var(--ink-3);
}

/* =====================================================================
   FULL-APP NATIVE MOTION SYSTEM (Spatial Dives, Draw-Ins, Pulses & Surfaces)
   ===================================================================== */
.canvas-stage > .constellation-view {
  position: absolute;
  inset: 0;
  z-index: 8;
}

/* Permission Lens edge draw-in + Dry-Run live canvas probe pulse */
.t-perm-edge.is-drawing {
  stroke-dasharray: 100;
  stroke-dashoffset: 100;
  animation: permEdgeDraw .28s var(--ease) var(--stagger, 0ms) forwards;
}
.t-perm-edge.is-passive.is-drawing,
.t-perm-edge.is-deny.is-drawing {
  animation: permEdgeFade .24s var(--ease) var(--stagger, 0ms) forwards;
}
@keyframes permEdgeDraw {
  from { stroke-dashoffset: 100; opacity: .35; }
  to { stroke-dashoffset: 0; opacity: 1; }
}
@keyframes permEdgeFade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.t-perm-badge.is-drawing {
  transform-box: fill-box;
  transform-origin: center;
  animation: permBadgePop .24s var(--ease) var(--stagger, 0ms) backwards;
}
@keyframes permBadgePop {
  from { opacity: 0; transform: scale(.8); }
  to { opacity: 1; transform: scale(1); }
}

.t-perm-edge.is-dry-probe {
  stroke-width: 3.1;
  filter: drop-shadow(0 0 6px rgba(91, 92, 230, .42));
  animation: dryProbePulse 1.3s ease-in-out infinite;
}
.t-perm-edge.is-dry-probe.probe-deny { stroke: var(--bad); filter: drop-shadow(0 0 7px rgba(217, 56, 41, .55)); }
.t-perm-edge.is-dry-probe.probe-warn { stroke: var(--gold-on); filter: drop-shadow(0 0 7px rgba(242, 179, 61, .55)); }
.t-perm-edge.is-dry-probe.probe-allow { stroke: var(--ok-dot); filter: drop-shadow(0 0 7px rgba(32, 180, 101, .5)); }
@keyframes dryProbePulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .48; }
}

.t-node.is-dry-target.probe-deny .t-node-box { stroke: var(--bad); stroke-width: 2.4; filter: drop-shadow(0 0 14px rgba(217, 56, 41, .32)); }
.t-node.is-dry-target.probe-warn .t-node-box { stroke: var(--gold-on); stroke-width: 2.3; filter: drop-shadow(0 0 14px rgba(242, 179, 61, .32)); }
.t-node.is-dry-target.probe-allow .t-node-box { stroke: var(--ok-dot); stroke-width: 2.3; filter: drop-shadow(0 0 14px rgba(32, 180, 101, .28)); }

/* Port drag marching wire, magnetic drop target, drag elevation, and signal pulses */
.t-draft-wire {
  stroke-dasharray: 6 4;
  animation: dashMarch .55s linear infinite;
}
@keyframes dashMarch {
  to { stroke-dashoffset: -20; }
}
.t-node.is-drop-target .t-node-box,
.t-node.is-drop-target .t-hub-core {
  stroke: var(--indigo) !important;
  stroke-width: 2.4 !important;
  filter: drop-shadow(0 0 16px rgba(91, 92, 230, .42));
}
.t-node.is-grabbed .t-node-box,
.t-node.is-grabbed .t-hub-core,
.t-operator.is-grabbed .t-op-core {
  filter: drop-shadow(0 14px 28px rgba(15, 23, 42, .22));
}
.t-signal-pulse {
  fill: var(--gold);
  stroke: #ffffff;
  stroke-width: 1.6;
  filter: drop-shadow(0 0 8px rgba(242, 179, 61, .85));
  pointer-events: none;
}
.t-signal-pulse.is-blue {
  fill: var(--blue);
  filter: drop-shadow(0 0 8px rgba(47, 111, 224, .85));
}
.t-ripple-ring {
  fill: none;
  stroke: var(--blue);
  stroke-width: 2;
  pointer-events: none;
  transform-box: fill-box;
  transform-origin: center;
  animation: rippleBurst .48s var(--ease) forwards;
}
.t-ripple-ring.is-gold { stroke: var(--gold-on); }
@keyframes rippleBurst {
  from { opacity: .9; transform: scale(.65); stroke-width: 2.4; }
  to { opacity: 0; transform: scale(1.7); stroke-width: .5; }
}

/* Smooth animated overlays, drawers, panels, tooltips, and timeline rows */
.palette-backdrop, .drawer-backdrop {
  opacity: 0;
  transition: opacity .18s var(--ease);
}
.palette-backdrop.is-open, .drawer-backdrop.is-open { opacity: 1; }

.cmd-palette {
  opacity: 0;
  transform: translateX(-50%) translateY(-10px) scale(.96);
  transition: opacity .18s var(--ease), transform .22s var(--ease);
}
.cmd-palette.is-open {
  opacity: 1;
  transform: translateX(-50%) translateY(0) scale(1);
}

.seat-drawer {
  opacity: 0;
  transform: translateX(28px);
  transition: opacity .2s var(--ease), transform .24s var(--ease);
}
.seat-drawer.is-open {
  opacity: 1;
  transform: translateX(0);
}

.perm-inspector {
  opacity: 0;
  transform: translateX(-18px) scale(.97);
  transition: opacity .2s var(--ease), transform .24s var(--ease);
}
.perm-inspector.is-open {
  opacity: 1;
  transform: translateX(0) scale(1);
}

.toast-receipt {
  animation: toastDrop .24s var(--ease);
}
@keyframes toastDrop {
  from { opacity: 0; transform: translateX(-50%) translateY(-10px) scale(.96); }
  to { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
}

.canvas-tooltip {
  animation: tipIn .14s var(--ease);
}
@keyframes tipIn {
  from { opacity: 0; transform: translateY(3px) scale(.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.triage-stack {
  animation: stackReveal .2s var(--ease);
  transform-origin: top left;
}
@keyframes stackReveal {
  from { opacity: 0; transform: translateY(-6px) scale(.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.tl-row {
  animation: tlRowIn .2s var(--ease);
}
@keyframes tlRowIn {
  from { opacity: 0; transform: translateY(5px); }
  to { opacity: 1; transform: translateY(0); }
}

.c-island.is-entering {
  transform-box: fill-box;
  transform-origin: center;
  animation: islEnter .32s var(--ease) var(--stagger, 0ms) backwards;
}
@keyframes islEnter {
  from { opacity: 0; transform: scale(.88); }
  to { opacity: 1; transform: scale(1); }
}

.collab.is-entering, .room.dev.is-entering {
  animation: viewReveal .2s var(--ease);
}
@keyframes viewReveal {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

/* Persistent Canvas FX Layer (Cerulean <-> Sunlit Gold Comets, 100% immune to WS redraws!) */
.fx-trail {
  fill: none;
  stroke: url(#bat-fx-grad);
  stroke-width: 2.8;
  stroke-linecap: round;
  filter: drop-shadow(0 0 8px rgba(14, 165, 233, .55));
}
.fx-trail.is-gold {
  stroke: var(--gold);
  filter: drop-shadow(0 0 9px rgba(245, 184, 46, .62));
}
.fx-bead-halo {
  fill: rgba(56, 189, 248, .32);
  filter: drop-shadow(0 0 11px rgba(14, 165, 233, .65));
}
.fx-bead-halo.is-gold {
  fill: rgba(245, 184, 46, .34);
  filter: drop-shadow(0 0 11px rgba(245, 184, 46, .70));
}
.fx-bead {
  fill: var(--blue);
  stroke: #ffffff;
  stroke-width: 1.8;
}
.fx-bead.is-gold { fill: var(--gold); }
.fx-seat-bloom {
  fill: none;
  stroke: var(--blue-bright);
  stroke-width: 2.4;
  filter: drop-shadow(0 0 12px rgba(14, 165, 233, .58));
  animation: seatBloom .64s var(--ease) forwards;
}
.fx-seat-bloom.is-gold {
  stroke: var(--gold);
  filter: drop-shadow(0 0 12px rgba(245, 184, 46, .64));
}
@keyframes seatBloom {
  0% { opacity: .95; stroke-width: 3; }
  100% { opacity: 0; stroke-width: .6; }
}

/* Threads message bubble spring entrance & chip pop feedback */
.turn { animation: msgPopIn .24s var(--ease); }
@keyframes msgPopIn {
  from { opacity: 0; transform: translateY(9px) scale(.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.is-chip-pop { animation: chipPop .18s var(--ease); }
@keyframes chipPop {
  0% { transform: scale(.92); }
  60% { transform: scale(1.06); }
  100% { transform: scale(1); }
}

/* Global Morphing Layer (Button -> Luminous Orb -> Dissolve into Canvas Scene) */
.morph-layer {
  position: fixed;
  inset: 0;
  z-index: 95;
  pointer-events: none;
  overflow: hidden;
}
.morph-orb {
  position: fixed;
  top: 0;
  left: 0;
  border-radius: 999px;
  background: var(--morph-grad);
  background-size: 200% 100%;
  background-position: 25% 50%;
  box-shadow: 0 0 22px rgba(14, 165, 233, .55), 0 0 36px rgba(245, 184, 46, .38);
  will-change: transform, width, height, border-radius, opacity, background-position;
}
.morph-orb.is-gold {
  background-position: 90% 50%;
  box-shadow: 0 0 22px rgba(245, 184, 46, .62), 0 0 36px rgba(14, 165, 233, .30);
}
.morph-panel-ghost {
  position: fixed;
  top: 0;
  left: 0;
  background: rgba(255, 255, 255, .94);
  box-shadow: var(--el-3);
  will-change: transform, width, height, border-radius, opacity;
}

/* =====================================================================
   DESKTOP TOP-DOCKED CURTAIN OVERLAY (Locked Scheme A + Micro-Radius!)
   ===================================================================== */
html[data-batolin-surface="overlay"],
html[data-batolin-surface="overlay"] body {
  background: transparent !important;
  overflow: hidden !important;
}
html[data-batolin-surface="overlay"] body.is-overlay-preview {
  background:
    radial-gradient(60% 55% at 86% 14%, rgba(251, 191, 36, .26), transparent 70%),
    radial-gradient(60% 55% at 14% 86%, rgba(56, 189, 248, .26), transparent 70%),
    #f5faff !important;
}
html[data-batolin-surface="overlay"] .top,
html[data-batolin-surface="overlay"] main,
html[data-batolin-surface="overlay"] #palette-backdrop,
html[data-batolin-surface="overlay"] #cmd-palette,
html[data-batolin-surface="overlay"] #drawer-backdrop,
html[data-batolin-surface="overlay"] #seat-drawer {
  display: none !important;
}

.overlay-shell {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 0 26px 36px;
  pointer-events: none;
}

.ov-vessel {
  position: relative;
  pointer-events: auto;
  width: 568px;
  max-width: calc(100vw - 32px);
  border-radius: 0 0 10px 10px;
  background: rgba(255, 255, 255, .98);
  box-shadow:
    0 12px 28px -6px rgba(14, 116, 168, .14),
    0 26px 56px -14px rgba(14, 165, 233, .20);
  overflow: hidden;
  transform-origin: top center;
  transition:
    width .28s var(--ease),
    border-radius .28s var(--ease),
    transform .26s var(--ease),
    opacity .20s var(--ease),
    box-shadow .26s var(--ease);
}
.ov-vessel::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--morph-grad);
  transform-origin: center;
  z-index: 4;
}
.ov-vessel.is-hidden {
  opacity: 0;
  transform: translateY(-100%);
  pointer-events: none;
}
.ov-vessel.is-pill {
  width: 404px;
  border-radius: 0 0 8px 8px;
  box-shadow:
    0 8px 22px -4px rgba(14, 165, 233, .20),
    0 16px 34px -8px rgba(245, 184, 46, .26);
}
.ov-vessel.is-pill:hover {
  box-shadow:
    0 12px 26px -4px rgba(14, 165, 233, .24),
    0 20px 40px -8px rgba(245, 184, 46, .32);
}
.ov-vessel.is-summoning {
  animation: ovSummonA .30s cubic-bezier(.16, 1, .3, 1);
}
.ov-vessel.is-summoning::before {
  animation: ovBladeSweep .34s cubic-bezier(.16, 1, .3, 1);
}
@keyframes ovSummonA {
  0% { opacity: .45; clip-path: inset(0 0 100% 0); transform: translateY(-4px); }
  100% { opacity: 1; clip-path: inset(0 0 0% 0); transform: translateY(0); }
}
@keyframes ovBladeSweep {
  0% { transform: scaleX(.08); opacity: 1; }
  100% { transform: scaleX(1); opacity: .95; }
}

/* L1 Top-Docked Slim Curtain Tongue */
.ov-pill-bar {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 42px;
  padding: 6px 9px 6px 13px;
  cursor: pointer;
}
.ov-beacon {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--morph-grad);
  box-shadow: 0 0 0 4px rgba(245, 184, 46, .22);
  animation: ovPulse 2.2s ease-in-out infinite;
}
.ov-beacon.is-ok {
  background: var(--blue);
  box-shadow: 0 0 0 4px rgba(14, 165, 233, .18);
  animation: none;
}
@keyframes ovPulse {
  0%, 100% { box-shadow: 0 0 0 3px rgba(245, 184, 46, .24); }
  50% { box-shadow: 0 0 0 7px rgba(14, 165, 233, .16); }
}
.ov-pill-seat {
  font: 700 12px var(--mono);
  color: var(--ink);
  flex: none;
}
.ov-pill-msg {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ov-pill-more {
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: var(--gold-soft);
  color: var(--gold-ink);
  font: 700 10.5px var(--mono);
  flex: none;
}
.ov-pill-expand {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-2);
  color: var(--ink-2);
  font: 600 11px var(--mono);
  flex: none;
}
.ov-pill-expand:hover { background: var(--blue-soft); color: var(--blue); }

/* L2 Expanded Flat-Floating Curtain Card (Micro-Radius 6px/8px/10px) */
.ov-card-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 15px 11px;
  animation: ovCardReveal .24s var(--ease);
}
@keyframes ovCardReveal {
  from { opacity: 0; transform: translateY(-6px); }
  to { opacity: 1; transform: translateY(0); }
}
.ov-search-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 2px 6px;
}
.ov-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  font-size: 14.5px;
  font-weight: 500;
  color: var(--ink);
  outline: none;
}
.ov-search-input::placeholder { color: var(--ink-3); font-weight: 400; }
.ov-kbd-chip {
  padding: 2px 7px;
  border-radius: var(--r-xs);
  background: var(--bg-2);
  color: var(--ink-3);
  font: 600 10.5px var(--mono);
  flex: none;
}

.ov-bar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ov-tabs {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: var(--bg-2);
}
.ov-tab {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 600;
  transition: color .18s var(--ease);
}
.ov-tab:hover { color: var(--ink); }
.ov-tab.is-on { color: var(--blue); }
.ov-tab.is-on.is-gold-tab { color: #ffffff; }
.ov-tab-cnt {
  font: 700 10.5px var(--mono);
  opacity: .84;
}
.ov-conn-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: 600 11px var(--mono);
  color: var(--ink-3);
}
.ov-conn-pill i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok-dot);
  box-shadow: 0 0 0 3px rgba(16, 185, 129, .18);
}

.ov-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 296px;
  overflow-y: auto;
  padding: 2px 1px;
}
.ov-row {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 11px;
  border-radius: var(--r-md);
  background: #f8fbff;
  transition: background .16s var(--ease), transform .16s var(--ease), box-shadow .18s var(--ease);
}
.ov-row:hover, .ov-row.is-kb-focus {
  background: #ffffff;
  box-shadow: var(--el-1);
  transform: translateY(-1px);
}
.ov-row.is-blocker {
  background: rgba(255, 250, 236, .76);
}
.ov-row.is-blocker:hover, .ov-row.is-blocker.is-kb-focus {
  background: #fffdf7;
  box-shadow: 0 4px 14px -4px rgba(245, 184, 46, .26);
}
.ov-row.is-bad {
  background: rgba(254, 242, 242, .72);
}
.ov-row-main {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ov-row-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--ok-dot);
}
.ov-row-dot.is-working { background: var(--blue); box-shadow: 0 0 0 3px rgba(14, 165, 233, .18); }
.ov-row-dot.is-blocked { background: var(--gold); box-shadow: 0 0 0 3px rgba(245, 184, 46, .24); }
.ov-row-dot.is-failed { background: var(--bad); box-shadow: 0 0 0 3px rgba(239, 68, 68, .20); }
.ov-row-seat {
  font: 700 12px var(--mono);
  color: var(--ink);
  flex: none;
}
.ov-row-line {
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: var(--blue-soft);
  color: var(--blue);
  font: 600 10px var(--mono);
  flex: none;
}
.ov-row-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ov-row-age {
  font: 500 10.5px var(--mono);
  color: var(--ink-3);
  flex: none;
}
.ov-row-acts {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
}
.ov-inline-form {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 2px;
  animation: ovCardReveal .18s var(--ease);
}
.ov-inline-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r);
  background: #ffffff;
  box-shadow: var(--el-1);
  font-size: 12px;
  color: var(--ink);
  outline: none;
}
.ov-inline-input:focus {
  box-shadow: 0 0 0 2px rgba(14, 165, 233, .28), var(--el-1);
}
.ov-empty {
  padding: 18px 10px;
  text-align: center;
  font-size: 12.5px;
  color: var(--ink-3);
}

.ov-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}
.ov-foot-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.ov-foot-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 27px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-2);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
}
.ov-foot-btn:hover { background: var(--gold-soft); color: var(--gold-ink); transform: translateY(-1px); }
.ov-foot-btn.is-primary {
  background: var(--blue-soft);
  color: var(--blue);
  font-weight: 600;
}
.ov-foot-btn.is-primary:hover {
  background: var(--morph-grad);
  background-size: 200% 100%;
  background-position: 28% 50%;
  color: #ffffff;
}
.ov-toast {
  margin-top: 8px;
  padding: 5px 12px;
  border-radius: var(--r);
  background: var(--morph-grad);
  background-size: 200% 100%;
  background-position: 85% 50%;
  color: #ffffff;
  font: 600 11.5px var(--sans);
  box-shadow: 0 6px 18px -4px rgba(245, 184, 46, .45);
  pointer-events: none;
  animation: ovCardReveal .2s var(--ease);
}

/* Browser-only preview launcher dock when viewing /overlay outside native macOS shell */
.ov-preview-dock {
  position: fixed;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .94);
  box-shadow: var(--el-2);
  pointer-events: auto;
  z-index: 70;
}
.ov-preview-dock span {
  padding: 0 6px;
  font: 600 11px var(--mono);
  color: var(--ink-3);
}
`;

// Flat Cerulean <-> Sunlit Gold brand emblem
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
<stop offset="0%" stop-color="#38bdf8"/>
<stop offset="58%" stop-color="#0ea5e9"/>
<stop offset="100%" stop-color="#f5b82e"/>
</linearGradient>
</defs>
<rect x="2" y="2" width="20" height="20" rx="6" fill="url(#bg)"/>
<path d="M7 12h10M12 7v10" stroke="#ffffff" stroke-opacity=".85" stroke-width="1.6" stroke-linecap="round"/>
<circle cx="12" cy="12" r="3" fill="#fff7d6"/>
<circle cx="7" cy="12" r="1.5" fill="#ffffff"/>
<circle cx="17" cy="12" r="1.5" fill="#ffffff"/>
<circle cx="12" cy="7" r="1.5" fill="#ffffff"/>
<circle cx="12" cy="17" r="1.5" fill="#ffffff"/>
</svg>
`;

/** The page and its assets, loaded once from disk. */
export function uiAssets(): ReadonlyMap<string, Asset> {
  const map = new Map<string, Asset>([
    ["", { type: "text/html; charset=utf-8", body: Buffer.from(SHELL) }],
    ["app.css", { type: "text/css; charset=utf-8", body: Buffer.from(STYLE) }],
    ["icon.svg", { type: "image/svg+xml", body: Buffer.from(ICON) }],
  ]);
  for (const name of SCRIPTS) {
    map.set(name, {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL(`./page/${name}`, import.meta.url)),
    });
  }
  return map;
}
