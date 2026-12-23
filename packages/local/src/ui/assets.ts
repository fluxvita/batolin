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
  "avatars.js",
  "boot.js",
  "collab.js",
  "dom.js",
  "graph.js",
  "icons.js",
  "model.js",
  "motion.js",
  "notify.js",
  "overlay.js",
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
<link id="app-favicon" rel="icon" href="icon.svg">
<script type="module" src="app.js"></script>
</head>
<body>
<header class="top">
<div class="top-left-group">
<div class="top-left">
<button type="button" id="brand-home-btn" class="brand" title="返回全线星环总览 (G)" aria-label="返回全线星环总览"><img src="icon.svg" alt="" width="20" height="20"><h1>batolin</h1></button>
<span class="top-sep">/</span>
<select id="line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="line-picker-btn" class="line-picker-btn" title="切换当前项目 / Line" aria-haspopup="listbox" aria-expanded="false"><span id="line-picker-dot" class="ui-picker-dot"></span><span id="line-picker-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
<div id="line-badges" class="line-badges" aria-label="Line 摘要"></div>
</div>
<button type="button" id="entry-plus-btn" class="top-plus-btn" title="独立派发输入框 (⌘.)" aria-label="独立派发输入框" aria-pressed="false"><span class="btn-ic" data-icon="plus"></span></button>
</div>
<nav aria-label="Views" class="views">
<span id="nav-slider" class="nav-slider" aria-hidden="true"></span>
<button type="button" data-view="now" class="selected" title="空间领地画布与时间轴"><span class="nav-ic" data-icon="canvas"></span><span>画布</span></button>
<button type="button" data-view="collab" title="消息线程与完整对话"><span class="nav-ic" data-icon="threads"></span><span>线程</span></button>
<button type="button" data-view="dev" title="运行日志、规则与诊断"><span class="nav-ic" data-icon="ops"></span><span>运维</span></button>
</nav>
<div class="top-right">
<button type="button" id="bg-pill" class="bg-pill-btn" title="查看所有席位挂载的后台任务" hidden></button>
<button type="button" id="needs-pill" class="needs-btn" title="查看当前待决策与卡点" hidden></button>
<button type="button" id="review-pill" class="review-btn" title="最近完工待验收（认可归档 / 打回重做）" hidden></button>
<button type="button" id="history-toggle-btn" class="hdr-btn is-icon-only" title="操作与决策历史记录" aria-label="操作历史记录" aria-expanded="false"><span class="btn-ic" data-icon="clock"></span></button>
<button type="button" id="notify-toggle-btn" class="hdr-btn is-icon-only" title="通知与提醒设置" aria-label="通知与提醒设置" aria-expanded="false"><span class="btn-ic" data-icon="bell"></span></button>
<button type="button" id="quiet-toggle-btn" class="hdr-btn is-icon-only" title="勿扰静默模式（仅保留 P0 紧急提醒）" aria-label="静默模式" aria-pressed="false"><span class="btn-ic" data-icon="sleep"></span></button>
<button type="button" id="desk-toggle-btn" class="hdr-btn is-icon-only" title="独立派发输入框 (⌘.)" aria-label="指令台" hidden><span class="btn-ic" data-icon="desk"></span><span id="desk-toggle-label" class="sr-only">指令台</span></button>
<button type="button" id="overview-toggle-btn" class="hdr-btn is-icon-only" title="全线星环总览 (G)" aria-label="全线星环"><span class="btn-ic" data-icon="orbit"></span><span id="overview-toggle-label" class="sr-only">全线</span></button>
<button type="button" id="quick-dispatch-btn" class="hdr-btn is-gold-soft" title="全局跨 Line 快捷派发面板 (⌘K)" aria-label="派发"><span class="btn-ic" data-icon="bolt"></span><kbd>⌘K</kbd></button>
<span id="status" role="status" class="conn" title="本机服务实时连接状态">…</span>
</div>
</header>
<div id="bg-popover" class="bg-popover" role="dialog" aria-label="后台任务清单" hidden></div>
<div id="review-popover" class="review-popover" role="dialog" aria-label="结案待验收清单" hidden></div>
<div id="history-popover" class="history-popover" role="dialog" aria-label="决策与操作记录" hidden></div>
<div id="notify-popover" class="notify-popover" role="dialog" aria-label="通知与提醒设置" hidden></div>
<div id="live-nudge-bar" class="live-nudge-bar" role="status" aria-live="polite" hidden></div>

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
<textarea id="entry-text" rows="3" placeholder="@seat · 指令 / 拖入文件或粘贴截图…"></textarea>
</div>
<div id="entry-tray" class="cmd-tray" hidden></div>
<div id="entry-note" class="cmd-note-row" hidden></div>
<div class="ed-foot">
<div class="ed-foot-left">
<button type="button" id="entry-target-btn" class="chip-btn target-btn" title="切换目标席位 (@)"></button>
<button type="button" id="entry-mode-btn" class="chip-btn mode-btn" title="切换送达级别 (turn / now)">turn</button>
<button type="button" id="entry-attach-btn" class="tool-pill" title="附加文件或粘贴截图"><span class="btn-ic" data-icon="paperclip"></span></button>
</div>
<button type="submit" id="entry-send-btn" class="btn-gold" title="发送指令 (⌘↵)"><span class="btn-ic" data-icon="send"></span><kbd>⌘↵</kbd></button>
</div>
<div id="entry-popover" class="cmd-popover ed-popover" hidden></div>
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
<button type="button" id="lens-flow-btn" class="lens-btn is-on" title="运行流转拓扑视图" aria-label="流转"><span class="btn-ic" data-icon="pulse"></span></button>
<button type="button" id="lens-perm-btn" class="lens-btn" title="权限与隔离透视 (P)" aria-label="权限"><span class="btn-ic" data-icon="shield"></span></button>
</div>
<div class="canvas-meta" id="canvas-meta"></div>
<div class="canvas-controls">
<button type="button" id="ctrl-new-squad" class="ctrl-btn" title="新建小团队分组"><span class="btn-ic" data-icon="folder-plus"></span></button>
<button type="button" id="ctrl-rules" class="ctrl-btn is-on" title="显示 / 隐藏路由规则连线 (L)"><span class="btn-ic" data-icon="layers"></span></button>
<button type="button" id="ctrl-active-only" class="ctrl-btn" title="仅高亮运行中与异常席位"><span class="btn-ic" data-icon="filter"></span></button>
<button type="button" id="ctrl-smart-sort" class="ctrl-btn" title="按紧急度与负载智能排序 (S)"><span class="btn-ic" data-icon="spark"></span></button>
<button type="button" id="ctrl-reset-pos" class="ctrl-btn" title="恢复节点默认排布" hidden><span class="btn-ic" data-icon="reset-pos"></span></button>
<button type="button" id="ctrl-clear-focus" class="ctrl-btn is-accent" title="清除联动筛选与高亮 (Esc)" hidden><span class="btn-ic" data-icon="close"></span></button>
</div>
</div>

<!-- Full-Width Top Horizontal "Needs You" Swimlane (0px when all healthy!) -->
<div id="attention-swimlane" class="attn-swimlane" role="region" aria-label="需要你优先处理泳道" hidden></div>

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
<div class="const-title"><span class="btn-ic" data-icon="orbit"></span><h2>全线星环</h2></div>
<div class="const-actions">
<button type="button" id="const-new-proj-btn" class="btn-glass sm" title="新建大项目（独立星岛）"><span class="btn-ic" data-icon="plus"></span><span>新建项目</span></button>
<button type="button" id="const-exit-btn" class="btn-glass sm" title="返回当前 Line (G)"><span class="btn-ic" data-icon="zoom-in"></span><kbd>G</kbd></button>
</div>
</div>
<div id="cosmos-viewport" class="cosmos-viewport" aria-label="全线空间星环画布">
<div id="cosmos-stage" class="cosmos-stage"></div>
<div id="cosmos-tooltip" class="canvas-tooltip" hidden></div>
</div>
</div>

<!-- Floating Bottom-Left: Unified Non-Overlapping Flex Dock (Tools + Selection + Archived) -->
<div id="canvas-left-dock" class="canvas-left-dock">
<div id="canvas-tools" class="canvas-tools" aria-label="画布交互工具">
<span id="tool-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="tool-pan-btn" class="zh-btn is-on" title="抓手平移画布，可按住 Space (H)"><span class="btn-ic" data-icon="hand"></span></button>
<button type="button" id="tool-select-btn" class="zh-btn" title="框选多选节点，可 Shift+拖拽 (V)"><span class="btn-ic" data-icon="cursor"></span></button>
<span class="zh-sep"></span>
<button type="button" id="add-agent-btn" class="zh-btn add-agent-btn" title="新建 Agent 席位 (N)" aria-label="新建 Agent"><span class="btn-ic" data-icon="plus"></span></button>
<button type="button" id="sel-count-badge" class="sel-badge" title="点击取消多选 (Esc)" hidden></button>
<button type="button" id="sel-group-btn" class="sel-group-btn" title="将框选席位打包成小团队或移入已有小组 (⌘G)" hidden><span class="btn-ic" data-icon="folder-plus"></span><span>成组</span></button>
</div>
<div id="archived-dock" class="archived-dock" hidden>
<button type="button" id="archived-toggle-btn" class="archived-toggle-btn" title="查看与恢复已归档会话" aria-expanded="false">
<span class="btn-ic" data-icon="archive"></span>
<span id="archived-toggle-label">已归档</span>
</button>
<div id="archived-popover" class="archived-popover" hidden></div>
</div>
</div>

<!-- Floating Bottom-Center: Skydive-style Command Trigger Pill (always 1 click away) -->
<button type="button" id="skydive-pill" class="skydive-pill" title="跨 Line 快捷派发指令 (⌘K)">
<span class="sk-dot"></span>
<span class="sk-label">@seat / Line…</span>
<kbd class="sk-kbd">⌘K</kbd>
</button>

<!-- Floating Bottom-Right: Live Interactive MiniMap + Zoom & Semantic Overview HUD -->
<div id="canvas-minimap" class="canvas-minimap" aria-label="画布缩略导航图（点击或拖拽跳转视口）"></div>
<div id="zoom-hud" class="zoom-hud" aria-label="画布缩放控制">
<button type="button" id="zoom-out-btn" class="zh-btn" title="缩小画布，缩至 <62% 进入星环 (-)"><span class="btn-ic" data-icon="zoom-out"></span></button>
<button type="button" id="zoom-pct-btn" class="zh-pct" title="复位 100% 缩放并居中 (0)">100%</button>
<button type="button" id="zoom-in-btn" class="zh-btn" title="放大画布 (+)"><span class="btn-ic" data-icon="zoom-in"></span></button>
<span class="zh-sep"></span>
<button type="button" id="zoom-fit-btn" class="zh-btn" title="自适应铺满居中 (F)"><span class="btn-ic" data-icon="fit"></span></button>
<button type="button" id="zoom-map-btn" class="zh-btn is-on" title="显示 / 隐藏右下角小地图 (M)"><span class="btn-ic" data-icon="map"></span></button>
<button type="button" id="zoom-const-btn" class="zh-btn" title="切回全线星环总览 (G)"><span class="btn-ic" data-icon="overview"></span></button>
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
<section class="rail-sec rail-threads"><div class="rail-head"><h3>线程</h3><button type="button" id="new-task" class="ic-btn sm" title="新建消息线程"><span class="btn-ic" data-icon="plus"></span></button></div><div id="tasks-filter-bar" class="tasks-filter-bar"><div class="tasks-search-wrap"><span class="btn-ic" data-icon="search"></span><input id="tasks-search" type="search" autocomplete="off" placeholder="搜索线程、MR、席位…" aria-label="筛选线程"></div><div id="tasks-status-pills" class="tasks-status-pills" role="tablist" aria-label="线程状态筛选"></div></div><p id="tasks-coverage" class="cov-banner" hidden></p><ul id="tasks" class="tasks"></ul></section>
<section class="rail-sec rail-roster"><div class="rail-head"><h3>席位</h3></div><div id="roster" class="roster"></div></section>
</aside>
<section class="thread">
<div id="thread-head" class="thread-headwrap"></div>
<ol id="thread-body" class="timeline"></ol>
<form id="composer" class="composer">
<div class="composer-to"><select id="composer-to" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select><button type="button" id="composer-to-btn" class="ui-picker-btn is-composer" title="选择接收席位" aria-haspopup="listbox" aria-expanded="false"><span class="btn-ic" data-icon="send"></span><span id="composer-to-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button><span id="composer-mode" class="composer-mode-pill">turn</span><label id="composer-cc-wrap" class="check-pill cc" title="同时向总控抄送上下文" hidden><input type="checkbox" id="composer-cc" checked><span>抄送总控</span></label><label class="check-pill" title="立即插队（打断当前等待优先送达）"><input type="checkbox" id="composer-now-mode"><span>立即插队</span></label><div id="composer-risks" class="cmd-risks" hidden></div></div>
<p id="composer-guard" class="cmd-guard" hidden></p>
<textarea id="composer-text" rows="2" placeholder="回复当前线程或派发指令… (⌘↵)"></textarea>
<div class="composer-foot"><p id="composer-note" class="hint"></p><span class="composer-kbd-hint"><kbd>⌘↵</kbd> 发送</span><button type="submit" id="composer-send" class="btn-gold sm" title="发送消息 (⌘↵)"><span class="btn-ic" data-icon="send"></span><span>发送</span></button></div>
</form>
</section>
<aside class="context">
<div class="context-card">
<section class="ctx-sec"><h3>因果关系 (refs)</h3><div id="rel-map" class="rel-map"></div></section>
<section class="ctx-sec"><h3>其他未结束</h3><ul id="rel-list" class="open-list"></ul></section>
<section class="ctx-sec"><h3>参与者</h3><ul id="participants" class="people"></ul></section>
</div>
</aside>
</div>

<div id="view-dev" class="room dev" hidden>
<section class="panel dev-prefs"><div class="dev-prefs-left"><h3>会话偏好</h3><span class="btn-ic dev-info-ic" data-icon="info" title="仅存当前标签页会话，不影响本机配置与规则"></span></div><button type="button" id="default-view-btn" class="btn-subtle sm">默认视图：画布</button></section>
<section class="screen log-panel"><div class="screen-head"><h2>Run log</h2>
<form id="log-filter"><input name="seat" autocomplete="off" placeholder="seat" aria-label="seat"><input name="subject" autocomplete="off" placeholder="subject" aria-label="subject"><button type="submit" title="筛选日志" aria-label="Filter"><span class="btn-ic" data-icon="filter"></span></button></form></div>
<ul id="log" class="log"></ul><div id="message" class="message"></div></section>
<section class="screen rules-panel"><div class="screen-head"><h2>Rules</h2><div class="rules-actions"><span id="rules-verdict" class="rules-verdict" hidden></span><button type="button" id="rules-check-btn" class="ic-btn sm" title="校验规则 (rules.check)"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="rules-edit-btn" class="ic-btn sm" title="编辑规则 (rules.write)"><span class="btn-ic" data-icon="edit"></span></button><button type="button" id="rules-save-btn" class="btn-gold sm" title="保存规则 (rules.write)" hidden><span class="btn-ic" data-icon="save"></span></button><button type="button" id="rules-cancel-btn" class="ic-btn sm" title="取消编辑" hidden><span class="btn-ic" data-icon="close"></span></button></div></div><div id="rules"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>Accounts</h3><div class="card-head-acts"><button id="account-add-btn" type="button" class="ic-btn sm" title="接管账号 (account.add)"><span class="btn-ic" data-icon="plus"></span></button><button id="accounts-again" type="button" class="ic-btn sm" title="刷新账号"><span class="btn-ic" data-icon="refresh"></span></button></div></div><form id="account-add-form" class="acct-add-bar" hidden><select id="acct-add-host" aria-label="host"><option value="claude-code">claude-code</option><option value="dsh">dsh</option><option value="codex">codex</option><option value="antigravity">antigravity</option></select><input id="acct-add-dir" type="text" placeholder="~/.dsh" autocomplete="off" aria-label="config_dir"><button type="submit" class="btn-gold sm" title="接管账号"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="acct-add-cancel" class="ic-btn sm" title="取消"><span class="btn-ic" data-icon="close"></span></button></form><div id="accounts"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>Doctor</h3><button id="doctor-again" type="button" class="ic-btn sm" title="复查诊断"><span class="btn-ic" data-icon="refresh"></span></button></div><div id="doctor"></div></section>
</div>
</main>

<!-- Global Cross-Line ⌘K Floating Command Palette (works above ANY view & ANY line!) -->
<div id="palette-backdrop" class="palette-backdrop" hidden></div>
<section id="cmd-palette" class="cmd-palette" role="dialog" aria-label="全局跨 Line 派发指令台" hidden>
<form id="now-composer" class="pal-form">
<input type="file" id="now-file-input" multiple hidden>
<div class="pal-top">
<div class="pal-top-left">
<select id="pal-line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="pal-line-btn" class="ui-picker-btn is-pal" title="选择目标项目 / Line" aria-haspopup="listbox" aria-expanded="false"><span id="pal-line-dot" class="ui-picker-dot"></span><span id="pal-line-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
<span class="pal-slash">/</span>
<button type="button" id="now-target-btn" class="chip-btn target-btn" title="切换目标席位 (@)"></button>
<button type="button" id="now-rescue-ctx-btn" class="chip-btn pal-rescue-ctx" title="切换临时协同所属小团队上下文" hidden></button>
<button type="button" id="now-mode-chip" class="chip-btn mode-btn" title="切换送达级别 (turn / now)">turn</button>
<button type="button" id="now-wait-btn" class="chip-btn wait-btn" title="添加前置条件依赖（满足后自动投递）"><span class="btn-ic" data-icon="hourglass"></span><span id="now-wait-label">直接</span></button>
</div>
<button type="button" id="pal-close-btn" class="ic-btn" title="关闭 (Esc)"><span class="btn-ic" data-icon="close"></span></button>
</div>
<div class="cmd-input-wrap">
<textarea id="now-text" rows="3" placeholder="@seat · 跨 Line 派发指令 / 拖入文件或截图…"></textarea>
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
<button type="button" id="now-attach-btn" class="tool-pill" title="添加文件或图片"><span class="btn-ic" data-icon="paperclip"></span></button>
<button type="button" id="now-at-btn" class="tool-pill" title="提及席位或线程 (@)"><span class="btn-ic" data-icon="at"></span></button>
<button type="button" id="now-slash-btn" class="tool-pill" title="快捷指令 (/)"><span class="btn-ic" data-icon="slash"></span></button>
<button type="button" id="now-rescue-btn" class="pal-rescue-btn" title="为小团队开启一个带共享上下文的临时协同会话"><span>临时协同</span></button>
</div>
<div class="pal-submit-wrap">
<button type="submit" id="now-send" class="btn-gold" title="发送 (⌘↵)"><span class="btn-ic" data-icon="send"></span><kbd>⌘↵</kbd></button>
</div>
</div>
<div id="now-popover" class="cmd-popover pal-popover" hidden></div>
</form>
</section>

<!-- Floating Post-Send Receipt Toast & 4s Undoable Dispatch Buffer -->
<div id="now-receipt" class="toast-receipt" hidden></div>
<div id="undo-toast" class="undo-toast" role="status" aria-live="polite" hidden></div>

<!-- Centered Wide Seat Workspace Modal -->
<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="seat-drawer" class="seat-drawer" role="dialog" aria-label="会话详情与直发工作台" hidden>
<div class="drawer-head">
<div class="drawer-head-info">
<div class="drawer-title-row"><span id="drawer-host-ic" class="drawer-host-ic"></span><h2 id="drawer-seat-name"></h2><span id="drawer-seat-state" class="state-pill"></span></div>
<p id="drawer-seat-sub" class="hint mono"></p>
</div>
<div class="drawer-head-right">
<div id="drawer-actions" class="drawer-actions"></div>
<button type="button" id="drawer-close" class="ic-btn" title="关闭 (Esc)"><span class="btn-ic" data-icon="close"></span></button>
</div>
</div>
<div id="drawer-tabs" class="drawer-tabs" role="tablist" aria-label="席位详情标签">
<span id="drawer-tab-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="drawer-tab-overview" class="drawer-tab is-on" role="tab" aria-selected="true" title="概览与进度"><span class="btn-ic" data-icon="layers"></span><span>概览与进度</span></button>
<button type="button" id="drawer-tab-transcript" class="drawer-tab" role="tab" aria-selected="false" title="0036 实时多轮会话"><span class="btn-ic" data-icon="transcript"></span><span>实时会话</span><span id="drawer-tx-badge" class="drawer-tab-cnt" hidden>0</span></button>
</div>
<div class="drawer-split">
<div id="drawer-overview-pane" class="drawer-pane drawer-pane-left">
<section id="drawer-ephemeral-sec" class="drawer-ephemeral-sec" hidden></section>
<section id="drawer-question-sec" class="drawer-sec is-gold-sec" hidden></section>
<section id="drawer-health-sec" class="drawer-health" hidden></section>
<section id="drawer-bg-sec" class="drawer-sec is-sky-sec" hidden></section>
<section id="drawer-steps-sec" class="drawer-sec" hidden>
<div class="drawer-sec-head"><span class="drawer-subhead">当前进度</span></div>
<div id="drawer-steps" class="drawer-steps"></div>
</section>
<div class="drawer-sec-head"><span class="drawer-subhead">队列</span><span id="drawer-queue-cnt" class="badge-muted mono">0</span></div>
<ul id="drawer-queue" class="queue"></ul>
<details class="drawer-meta-fold">
<summary class="drawer-subhead">运行元信息</summary>
<dl id="drawer-detail" class="detail"></dl>
</details>
</div>
<div id="drawer-transcript-pane" class="drawer-pane drawer-pane-right" hidden>
<section id="drawer-result-sec" class="drawer-result-sec" hidden></section>
<div class="tx-toolbar">
<div id="drawer-tx-filters" class="tx-filters">
<button type="button" class="tx-filter is-on" data-tx-filter="all" title="全部条目"><span class="btn-ic" data-icon="layers"></span><span>全部</span></button>
<button type="button" class="tx-filter" data-tx-filter="chat" title="仅对话"><span class="btn-ic" data-icon="chat"></span><span>对话</span></button>
<button type="button" class="tx-filter" data-tx-filter="tools" title="仅工具调用"><span class="btn-ic" data-icon="tool"></span><span>工具</span></button>
</div>
<span id="drawer-tx-scope" class="badge-muted"><span class="btn-ic" data-icon="lock"></span><span>0036</span></span>
</div>
<div id="drawer-tx-notice" class="tx-notice" hidden></div>
<ul id="drawer-tx-list" class="tx-list"></ul>
</div>
</div>
<form id="drawer-composer" class="drawer-composer">
<div id="drawer-compose-tray" class="drawer-compose-tray" hidden></div>
<input id="drawer-compose-file" type="file" multiple hidden>
<textarea id="drawer-compose-input" class="drawer-compose-input" rows="2" placeholder="直接向当前会话追加任务或指令… (Enter 发送 · Shift+Enter 换行 · ⌘V 粘贴截图)"></textarea>
<div class="drawer-compose-foot">
<div class="drawer-compose-left">
<button type="button" id="drawer-compose-attach" class="btn-subtle sm drawer-compose-attach-btn" title="附加文件或 ⌘V 粘贴截图"><span class="btn-ic" data-icon="paperclip"></span><span>附件</span></button>
<label class="check-inline"><input type="checkbox" id="drawer-compose-now"><span>立即插队</span></label>
<span id="drawer-compose-hint" class="hint">发送后直接进入该会话，无需切换窗口</span>
</div>
<button type="submit" id="drawer-compose-send" class="btn-gold sm"><span class="btn-ic" data-icon="send"></span><span>派发追加任务</span></button>
</div>
</form>
</aside>
<!-- 0034 / #383 Decision Inbox Confirmation Sheet (Proof of Presence) -->
<div id="proposal-backdrop" class="drawer-backdrop" hidden></div>
<section id="proposal-sheet" class="proposal-sheet" aria-label="治理提案确认" hidden></section>
<!-- In-Page Artifact Preview Lightbox Modal (zero extra browser tabs!) -->
<div id="artifact-backdrop" class="artifact-backdrop" hidden></div>
<section id="artifact-lightbox" class="artifact-lightbox" role="dialog" aria-label="产物内嵌预览" hidden></section>
<section id="overlay-shell" class="overlay-shell" aria-label="Batolin 桌面悬浮浮层" hidden></section>
<div id="morph-layer" class="morph-layer" aria-hidden="true"></div>
<div id="ui-menu" class="ui-menu" role="listbox" hidden></div>
<div id="avatar-popover" class="avatar-popover" role="dialog" aria-label="自定义席位外观" hidden></div>
<div id="ui-tooltip" class="ui-tooltip" role="tooltip" hidden></div>
</body>
</html>
`;

const STYLE = `:root {
  color-scheme: light;
  --sans: "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", system-ui, sans-serif;
  --mono: "SF Mono", ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace;

  /* 2026 Solar Chronometer System: 92% Warm Mineral Studio + Obsidian Ink + 8% Optical Cerulean/Gold Light */
  --bg: #f4f3ee;
  --bg-2: #eae8e0;
  --bg-well: #f2f1ec;
  --surface: rgba(255, 255, 255, .90);
  --glass: rgba(255, 255, 255, .74);
  --glass-strong: rgba(255, 255, 255, .88);
  --ink: #111318;
  --ink-2: #4b505c;
  --ink-3: #848996;

  --obsidian: #111318;
  --obsidian-hover: #1b1f27;

  /* Optical Light Accents (used strictly as refractive energy & telemetry signals, never plastic paint) */
  --gold: #e5a119;
  --gold-on: #c48208;
  --gold-soft: rgba(229, 161, 25, .12);
  --gold-wash: rgba(229, 161, 25, .17);
  --gold-ink: #8a5600;

  --blue: #0284c7;
  --blue-bright: #38bdf8;
  --blue-sky: #7dd3fc;
  --blue-soft: rgba(2, 132, 199, .09);
  --blue-wash: rgba(56, 189, 248, .15);
  --indigo: #0369a1;
  --indigo-soft: rgba(2, 132, 199, .09);
  --morph-grad: linear-gradient(118deg, #0ea5e9 0%, #38bdf8 44%, #f5b82e 100%);
  --prism-sheen: radial-gradient(128px circle at var(--mx, 50%) var(--my, 50%), rgba(56, 189, 248, .36), rgba(245, 184, 46, .24) 48%, transparent 74%);

  --hair: rgba(17, 19, 24, .065);
  --hair-mid: rgba(17, 19, 24, .11);
  --hair-strong: rgba(17, 19, 24, .18);
  --eng-line: rgba(17, 19, 24, .12);
  --eng-mid: rgba(17, 19, 24, .22);
  --eng-tick: rgba(17, 19, 24, .48);

  --ok: #047857;
  --ok-dot: #10b981;
  --ok-bg: rgba(16, 185, 129, .10);
  --bad: #dc2626;
  --bad-bg: rgba(220, 38, 38, .085);

  --scr: #111318;
  --scr-row: #1b1f27;
  --scr-text: #ecebe6;

  /* Architectural micro-radii & physical spring deceleration */
  --r-xs: 4px;
  --r: 6px;
  --r-md: 8px;
  --r-lg: 10px;
  --ease: cubic-bezier(.19, 1, .22, 1);

  /* Optical Glass Slab Elevation: 1px specular top bevel + crisp contact rim + restrained studio lift */
  --el-1: inset 0 1px 0 rgba(255, 255, 255, .92), 0 0 0 1px rgba(17, 19, 24, .06), 0 1px 2px rgba(17, 19, 24, .05), 0 6px 16px -8px rgba(17, 19, 24, .08);
  --el-2: inset 0 1px 0 rgba(255, 255, 255, .95), 0 0 0 1px rgba(17, 19, 24, .068), 0 2px 5px rgba(17, 19, 24, .05), 0 14px 32px -12px rgba(17, 19, 24, .12);
  --el-3: inset 0 1px 0 rgba(255, 255, 255, .97), 0 0 0 1px rgba(17, 19, 24, .08), 0 4px 10px rgba(17, 19, 24, .06), 0 24px 60px -16px rgba(17, 19, 24, .18);
}

* { box-sizing: border-box; }
html, body { height: 100%; background: var(--bg); }
body {
  margin: 0;
  color: var(--ink);
  font: 13px/1.48 var(--sans);
  letter-spacing: -.006em;
  -webkit-font-smoothing: antialiased;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
h1, h2, h3 { margin: 0; font-weight: 600; letter-spacing: -.022em; }
ul, ol { margin: 0; padding: 0; list-style: none; }
li, dd, pre, p, span, time { overflow-wrap: anywhere; }
button { font: inherit; color: inherit; cursor: pointer; transition: transform .13s var(--ease), background .18s var(--ease), color .16s var(--ease), box-shadow .18s var(--ease), opacity .16s var(--ease); }
button:not(:disabled):active { transform: scale(.965); }
input, select, textarea { font: inherit; color: inherit; }
.mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.hint { margin: 0; color: var(--ink-3); font-size: 11.5px; }
.error { color: var(--bad); }
[hidden] { display: none !important; }
.ic { display: inline-block; vertical-align: middle; flex: none; }
.btn-ic, .nav-ic, .tl-title-ic { display: inline-flex; align-items: center; justify-content: center; flex: none; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
body.is-panning .t-working-beam,
body.is-panning .t-state-sheen,
body.is-panning .t-beacon,
body.is-panning .t-flow,
body.is-panning .t-perm-edge,
body.is-panning .t-draft-wire,
body.is-panning .cr-peek-body,
body.is-panning .cr-pupil-scan,
body.is-panning .cr-key-wiggle,
body.is-panning .t-unread-halo,
body.is-panning .t-ctx-health-dot,
body.is-panning .c-sat-pulse { animation-play-state: paused !important; }

/* =====================================================================
   FRAMELESS FLOATING TOP INSTRUMENT ISLANDS (Zero 2015 Full-Width Navbar!)
   ===================================================================== */
.top {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 25;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 10px;
  height: 56px;
  padding: 12px 16px 0;
  background: transparent;
  border-bottom: 0;
  pointer-events: none;
}
.top-left-group {
  justify-self: start;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.top-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 36px;
  padding: 0 9px 0 8px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .88);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: var(--el-1);
  contain: layout style;
}
.top-plus-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .90);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  transition: transform .18s var(--ease), background .18s var(--ease), color .16s var(--ease), box-shadow .18s var(--ease);
}
.top-plus-btn:hover {
  background: #ffffff;
  color: var(--blue);
  box-shadow: var(--el-2), inset 0 0 0 1px rgba(14, 165, 233, .22);
  transform: translateY(-1px);
}
.top-plus-btn .btn-ic { transition: transform .24s var(--ease); }
.top-plus-btn.is-on {
  background: var(--obsidian);
  color: #fafaf8;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .18), 0 6px 18px -6px rgba(17, 19, 24, .34);
}
.top-plus-btn.is-on .btn-ic { transform: rotate(45deg); }
.brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: none;
  border: 0;
  background: transparent;
  padding: 2px 4px;
  margin: 0 -2px;
  border-radius: var(--r-xs);
  cursor: pointer;
}
.brand:hover { background: rgba(17, 19, 24, .045); }
.brand h1 { font-size: 13.5px; font-weight: 700; letter-spacing: -.03em; color: var(--ink); }
.top-sep { color: var(--hair-strong); font-family: var(--mono); font-size: 12px; }
.sr-only-sel {
  position: absolute !important;
  width: 1px !important;
  height: 1px !important;
  padding: 0 !important;
  margin: -1px !important;
  overflow: hidden !important;
  clip: rect(0, 0, 0, 0) !important;
  white-space: nowrap !important;
  border: 0 !important;
  pointer-events: none !important;
}
.line-picker-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  padding: 4px 7px;
  border-radius: 7px;
  font: 600 12.5px var(--sans);
  color: var(--ink);
  cursor: pointer;
  max-width: 190px;
  transition: background .15s var(--ease), color .15s var(--ease);
}
.line-picker-btn:hover, .line-picker-btn.is-open { background: rgba(17, 19, 24, .055); }
.line-picker-btn > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-picker-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--blue-bright);
  box-shadow: 0 0 0 2px rgba(14, 165, 233, .14);
}
.ui-picker-chev {
  display: inline-flex;
  align-items: center;
  color: var(--ink-3);
  transition: transform .18s var(--ease), color .15s;
  flex: none;
}
.is-open > .ui-picker-chev { transform: rotate(180deg); color: var(--ink); }

.ui-picker-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: 8px;
  background: rgba(255, 255, 255, .86);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .95), 0 0 0 1px rgba(17, 19, 24, .065);
  font: 600 11.5px var(--sans);
  color: var(--ink);
  cursor: pointer;
  max-width: 100%;
  transition: background .15s var(--ease), box-shadow .16s var(--ease), color .15s;
}
.ui-picker-btn:hover, .ui-picker-btn.is-open {
  background: #ffffff;
  box-shadow: inset 0 1px 0 #ffffff, 0 0 0 1px rgba(14, 165, 233, .36), 0 4px 12px -6px rgba(14, 165, 233, .22);
}
.ui-picker-btn.is-composer {
  height: 26px;
  border-radius: 999px;
  background: rgba(17, 19, 24, .048);
  box-shadow: none;
  padding: 0 10px;
}
.ui-picker-btn.is-composer:hover, .ui-picker-btn.is-composer.is-open {
  background: rgba(17, 19, 24, .085);
  box-shadow: none;
}
.ui-picker-btn.is-composer .btn-ic { color: var(--blue); }
.ui-picker-btn.is-pal {
  height: 26px;
  padding: 0 8px;
  background: rgba(17, 19, 24, .05);
  box-shadow: none;
  font-size: 12px;
}
.ui-picker-btn.is-pal:hover, .ui-picker-btn.is-pal.is-open { background: rgba(17, 19, 24, .09); box-shadow: none; }
.ui-picker-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* Unified Porcelain-Glass Custom Popover Menu (zero OS native select popups!) */
.ui-menu {
  position: fixed;
  z-index: 96;
  min-width: 176px;
  max-width: 288px;
  max-height: 300px;
  overflow-y: auto;
  padding: 5px;
  border-radius: 12px;
  background: rgba(255, 255, 255, .95);
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .98),
    0 0 0 1px rgba(17, 19, 24, .07),
    0 18px 42px -14px rgba(17, 19, 24, .22);
  display: flex;
  flex-direction: column;
  gap: 2px;
  opacity: 0;
  transform: translateY(4px) scale(.97);
  transition: opacity .13s var(--ease), transform .14s var(--ease);
}
.ui-menu.is-visible { opacity: 1; transform: translateY(0) scale(1); }
.ui-menu.is-above { transform: translateY(-4px) scale(.97); }
.ui-menu.is-above.is-visible { transform: translateY(0) scale(1); }
.ui-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  font: 500 12px var(--sans);
  color: var(--ink);
  cursor: pointer;
  transition: background .12s var(--ease), color .12s;
}
.ui-menu-item:hover, .ui-menu-item.is-hi { background: rgba(14, 165, 233, .085); }
.ui-menu-item.is-selected { background: rgba(14, 165, 233, .11); font-weight: 600; color: var(--ink); }
.ui-menu-item.is-action { color: #0369a1; font-weight: 600; }
.ui-menu-item.is-action:hover, .ui-menu-item.is-action.is-hi { background: rgba(14, 165, 233, .12); }
.ui-menu-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--ink-3); }
.ui-menu-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.ui-menu-lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-menu-sub { font: 500 10px var(--mono); color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ui-menu-chk { flex: none; color: var(--blue); display: inline-flex; align-items: center; margin-left: auto; }
.ui-menu-sep { height: 1px; margin: 4px 6px; background: rgba(17, 19, 24, .065); }

/* GrokBot-style Peeking Flat Shape Critters & Porcelain 3-Slot Avatar Popover */
@keyframes cr-work-bob {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(1.2px); }
}
@keyframes cr-pupil-scan {
  0%, 100% { transform: translateX(0); }
  25% { transform: translateX(-1.8px); }
  75% { transform: translateX(1.8px); }
}
@keyframes cr-key-wiggle {
  0%, 100% { transform: rotate(0deg); }
  35% { transform: rotate(10deg); }
  70% { transform: rotate(-7deg); }
}
.t-node:hover .cr-peek-body.is-working,
.sd-avatar .cr-peek-body.is-working { animation: cr-work-bob 2.2s ease-in-out infinite; }
.t-node:hover .cr-pupil-scan,
.sd-avatar .cr-pupil-scan { animation: cr-pupil-scan 2.4s ease-in-out infinite; }
.t-node:hover .cr-key-wiggle,
.sd-avatar .cr-key-wiggle {
  transform-box: fill-box;
  transform-origin: 50% 90%;
  animation: cr-key-wiggle 2s ease-in-out infinite;
}
.cr-svg {
  display: block;
  flex: none;
  transition: transform .22s cubic-bezier(.34, 1.56, .64, 1);
}
.cr-medallion {
  position: relative;
  flex: none;
  padding: 0;
  border: 0;
  overflow: hidden;
  display: inline-flex;
  align-items: flex-end;
  justify-content: center;
  background: var(--bg-well);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .92), 0 0 0 1px rgba(17, 19, 24, .07);
  transition: box-shadow .16s var(--ease), background .16s var(--ease);
}
.cr-medallion.is-squircle { border-radius: var(--r); }
.cr-medallion.is-circle { border-radius: 50%; }
.cr-medallion.is-blocked {
  background: rgba(255, 251, 238, .96);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .95), 0 0 0 1px rgba(229, 161, 25, .42);
}
.cr-medallion.is-failed {
  background: rgba(255, 247, 247, .96);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .95), 0 0 0 1px rgba(220, 38, 38, .38);
}
.cr-medallion.is-interactive { cursor: pointer; }
.cr-medallion.is-interactive:hover,
.cr-medallion.is-interactive.is-open {
  background: #ffffff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .98), 0 0 0 1.5px rgba(2, 132, 199, .36);
}
.cr-medallion.is-interactive:hover .cr-svg {
  transform: translateY(-2px) scale(1.04, .97);
}
.t-avatar-slot { cursor: pointer; }
.t-avatar-well { fill: var(--bg-well); transition: fill .14s var(--ease); }
.t-avatar-rim {
  fill: none;
  stroke: rgba(17, 19, 24, .075);
  stroke-width: 1;
  transition: stroke .14s var(--ease);
}
.t-avatar-slot.is-blocked .t-avatar-well { fill: rgba(255, 251, 238, .96); }
.t-avatar-slot.is-blocked .t-avatar-rim { stroke: rgba(229, 161, 25, .44); }
.t-avatar-slot.is-failed .t-avatar-well { fill: rgba(255, 247, 247, .96); }
.t-avatar-slot.is-failed .t-avatar-rim { stroke: rgba(220, 38, 38, .40); }
.t-avatar-slot:hover .t-avatar-well { fill: #ffffff; }
.t-avatar-slot:hover .t-avatar-rim { stroke: rgba(2, 132, 199, .45); stroke-width: 1.3; }
.t-avatar-lift { transition: transform .2s cubic-bezier(.34, 1.56, .64, 1); }

/* Lightweight Porcelain 3-Slot Avatar Popover (exact .ui-menu glass & micro-radius spec) */
.avatar-popover {
  position: fixed;
  z-index: 97;
  width: 284px;
  padding: 10px 11px 11px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .96);
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .98),
    0 0 0 1px rgba(17, 19, 24, .075),
    0 18px 42px -14px rgba(17, 19, 24, .22);
  display: flex;
  flex-direction: column;
  gap: 9px;
  opacity: 0;
  transform: translateY(4px) scale(.97);
  transition: opacity .13s var(--ease), transform .14s var(--ease);
}
.avatar-popover.is-visible { opacity: 1; transform: translateY(0) scale(1); }
.avatar-popover.is-above { transform: translateY(-4px) scale(.97); }
.avatar-popover.is-above.is-visible { transform: translateY(0) scale(1); }
.avp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--hair);
}
.avp-id { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.avp-meta { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.avp-name {
  font: 600 12.5px/1.25 var(--sans);
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.avp-sub {
  font: 500 10.5px/1.25 var(--mono);
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.avp-head-acts { display: flex; align-items: center; gap: 4px; flex: none; }
.avp-reset {
  border: 0;
  background: transparent;
  padding: 3px 6px;
  border-radius: var(--r-xs);
  font: 500 11px var(--sans);
  color: var(--blue);
  cursor: pointer;
  transition: background .12s var(--ease);
}
.avp-reset:hover { background: var(--blue-soft); }
.avp-sec { display: flex; flex-direction: column; gap: 5px; }
.avp-lbl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font: 600 10.5px/1.2 var(--sans);
  color: var(--ink-3);
}
.avp-lbl-val { font: 500 10.5px/1.2 var(--mono); color: var(--ink-2); }
.avp-skins {
  display: grid;
  grid-template-columns: repeat(10, 1fr);
  gap: 5px;
  align-items: center;
}
.avp-skin {
  width: 18px;
  height: 18px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid rgba(17, 19, 24, .12);
  cursor: pointer;
  justify-self: center;
  transition: transform .12s var(--ease), box-shadow .12s var(--ease);
}
.avp-skin:hover { transform: scale(1.12); }
.avp-skin.is-on {
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 3.4px var(--obsidian);
  transform: scale(1.06);
}
.avp-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.avp-chip {
  padding: 4px 7.5px;
  border-radius: var(--r);
  border: 1px solid var(--hair-mid);
  background: rgba(244, 243, 238, .66);
  font: 500 11.5px/1.2 var(--sans);
  color: var(--ink);
  cursor: pointer;
  transition: background .12s var(--ease), border-color .12s var(--ease), color .12s var(--ease);
}
.avp-chip:hover {
  background: var(--blue-soft);
  border-color: rgba(2, 132, 199, .26);
}
.avp-chip.is-on {
  background: var(--obsidian);
  border-color: var(--obsidian);
  color: #ffffff;
  font-weight: 600;
}
.drawer-host-ic {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
}
.av.av-critter {
  padding: 0;
  overflow: hidden;
  display: inline-flex;
  align-items: flex-end;
  justify-content: center;
  background: var(--bg-well);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .90), 0 0 0 1px rgba(17, 19, 24, .07);
}
.av.av-critter.is-interactive { cursor: pointer; }
.av.av-critter.is-interactive:hover {
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .95), 0 0 0 1.5px rgba(2, 132, 199, .36);
}
.av.av-critter.is-interactive:hover .cr-svg {
  transform: translateY(-1.5px) scale(1.04, .97);
}
.ov-seat-av {
  margin-right: 4px;
  vertical-align: middle;
}
.line-badges { display: inline-flex; align-items: center; gap: 4px; }
.lb-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: var(--r-xs);
  background: rgba(17, 19, 24, .048);
  font: 600 10.5px var(--mono);
  color: var(--ink-2);
}
.lb-chip.is-star { color: var(--gold-ink); background: var(--gold-soft); }
.lb-chip.is-mesh { color: var(--blue); background: var(--blue-soft); }

/* Precision Detent Segmented Dial (Anodized Obsidian Slider) */
.views {
  pointer-events: auto;
  position: relative;
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  height: 36px;
  align-items: center;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .88);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: var(--el-1);
  justify-self: center;
}
.nav-slider {
  position: absolute;
  top: 3px;
  left: 0;
  height: calc(100% - 6px);
  border-radius: var(--r);
  background: var(--obsidian);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .18), 0 2px 6px rgba(17, 19, 24, .18);
  transition: transform .26s var(--ease), width .26s var(--ease), opacity .16s;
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
  height: 30px;
  padding: 0 12px;
  border-radius: var(--r);
  font-size: 12px;
  font-weight: 500;
  color: var(--ink-2);
  transition: color .18s var(--ease);
}
.views button:hover { color: var(--ink); }
.views button.selected {
  color: #fafaf8;
  font-weight: 600;
}

.top-right {
  justify-self: end;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 36px;
  padding: 3px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .88);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: var(--el-1);
  contain: layout style;
}
.needs-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r);
  background: var(--gold-soft);
  color: var(--gold-ink);
  font: 700 11px var(--mono);
  box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .24);
}
.needs-btn:hover { background: rgba(229, 161, 25, .22); transform: translateY(-1px); }

/* Global Background Tasks Dream Cloud Pill & Popover */
.bg-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r);
  background: rgba(14, 165, 233, .11);
  color: #0369a1;
  font: 600 11px var(--mono);
  box-shadow: inset 0 0 0 1px rgba(14, 165, 233, .24);
  transition: background .16s var(--ease), transform .14s var(--ease);
}
.bg-pill-btn:hover { background: rgba(14, 165, 233, .18); transform: translateY(-1px); }
.bg-pill-btn.is-paused {
  background: rgba(139, 92, 246, .10);
  color: #6d28d9;
  box-shadow: inset 0 0 0 1px rgba(139, 92, 246, .24);
}
.bg-popover {
  position: fixed;
  top: 56px;
  right: 16px;
  z-index: 68;
  width: min(410px, calc(100vw - 32px));
  max-height: min(72vh, 540px);
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 13px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .97);
  box-shadow: var(--el-3), inset 0 0 0 1px rgba(14, 165, 233, .16);
  overflow-y: auto;
  animation: popReveal .18s var(--ease-spring) both;
}
.bg-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(17, 19, 24, .06);
}
.bg-pop-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: 700 12.5px var(--sans);
  color: var(--ink);
}
.bg-pop-title svg { color: #0284c7; }
.bg-pop-sub { font: 500 11px var(--sans); color: var(--ink-3); }
.bg-seat-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: var(--r-md);
  background: #f8fbfe;
  box-shadow: inset 0 0 0 1px rgba(14, 165, 233, .14);
}
.bg-seat-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.bg-seat-name {
  font: 600 12px var(--sans);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bg-seat-meta { font: 500 10.5px var(--mono); color: var(--ink-3); }
.bg-seat-open { margin-left: auto; }
.bg-item-list { display: flex; flex-direction: column; gap: 5px; }
.bg-item-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--r);
  background: #ffffff;
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .06);
}
.bg-item-row.is-paused {
  background: #faf9fd;
  box-shadow: inset 0 0 0 1px rgba(139, 92, 246, .18);
}
.bg-item-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bg-item-top {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.bg-kind-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(14, 165, 233, .12);
  color: #0369a1;
  font: 600 9.5px var(--mono);
  white-space: nowrap;
}
.bg-kind-tag.is-subagent { background: rgba(99, 102, 241, .12); color: #4338ca; }
.bg-kind-tag.is-cron { background: rgba(16, 185, 129, .12); color: #047857; }
.bg-kind-tag.is-paused { background: rgba(139, 92, 246, .14); color: #6d28d9; }
.bg-item-lbl {
  font: 600 11.5px/1.38 var(--sans);
  color: var(--ink);
  word-break: break-word;
}
.bg-item-detail {
  font: 400 10.5px/1.4 var(--sans);
  color: var(--ink-3);
  word-break: break-word;
}
.bg-item-acts {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.bg-act-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: rgba(17, 19, 24, .06);
  color: var(--ink-2);
  font: 600 10.5px var(--sans);
  white-space: nowrap;
  cursor: pointer;
  transition: background .14s var(--ease), color .14s var(--ease);
}
.bg-act-btn:hover { background: var(--obsidian); color: #fafaf8; }
.bg-act-btn.is-stop:hover { background: #dc2626; color: #ffffff; }
.bg-act-btn.is-pause { background: rgba(14, 165, 233, .12); color: #0369a1; }
.bg-act-btn.is-pause:hover { background: #0284c7; color: #ffffff; }
.bg-act-btn.is-resume { background: rgba(16, 185, 129, .14); color: #047857; }
.bg-act-btn.is-resume:hover { background: #059669; color: #ffffff; }

/* External Dream Cloud floating on top-right shoulder of Seat Pods (lineless flat, zero border) */
.t-dream-cloud {
  cursor: pointer;
  transition: transform .16s var(--ease);
}
.t-dream-cloud:hover { transform: translateY(-2px); }
.t-dream-dot {
  fill: #5cc8ff;
  stroke: none;
}
.t-dream-body {
  fill: #5cc8ff;
  stroke: none;
  transition: fill .14s var(--ease);
}
.t-dream-cloud:hover .t-dream-dot,
.t-dream-cloud:hover .t-dream-body {
  fill: #2cb5ff;
}
.t-dream-cnt {
  font: 700 10.5px var(--mono);
  fill: #ffffff;
}
.t-dream-pause-bar {
  fill: #ffffff;
  stroke: none;
}
.t-dream-cloud.is-paused .t-dream-dot,
.t-dream-cloud.is-paused .t-dream-body {
  fill: #a78bfa;
  stroke: none;
}
.t-dream-cloud.is-paused:hover .t-dream-dot,
.t-dream-cloud.is-paused:hover .t-dream-body {
  fill: #8b5cf6;
}

/* D2 45° lineless flat rescue flame badge + ephemeral temporary collaborative session styling */
.rescue-flame-svg {
  display: inline-block;
  flex: none;
  vertical-align: middle;
}
.t-rescue-flame {
  cursor: pointer;
  transition: transform .16s var(--ease);
}
.t-rescue-flame:hover { transform: translateY(-2px) scale(1.06); }
.t-node.is-ephemeral .t-node-box {
  fill: url(#bat-wash-ephemeral);
  stroke: rgba(17, 19, 24, .06);
  stroke-width: 1;
  filter: drop-shadow(0 4px 12px rgba(255, 90, 48, .08));
}
.t-node.is-ephemeral:hover .t-node-box {
  stroke: rgba(255, 90, 48, .28);
  filter: drop-shadow(0 6px 16px rgba(255, 90, 48, .13));
}
.t-sq-rescue {
  cursor: pointer;
  opacity: .86;
  transition: opacity .15s var(--ease);
}
.t-squad:hover .t-sq-rescue,
.t-sq-rescue:hover { opacity: 1; }
.t-sq-rescue-bg {
  fill: rgba(255, 90, 48, .10);
  stroke: none;
  transition: fill .15s var(--ease);
}
.t-sq-rescue:hover .t-sq-rescue-bg {
  fill: rgba(255, 90, 48, .18);
}
.t-sq-rescue-lbl {
  font: 600 9.5px var(--sans);
  fill: #c2410c;
}

/* Squad MOC Context Editor (de-boxed warm studio styling) */
.sq-moc-section {
  padding-top: 12px;
  border-top: 1px solid rgba(17, 19, 24, .065);
}
.sq-moc-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.sq-moc-pill {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 7px;
  border-radius: 999px;
  background: rgba(17, 19, 24, .048);
  font: 600 10px var(--sans);
  color: var(--ink-3);
}
.sq-moc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sq-moc-rev {
  font: 600 10.5px var(--mono);
  color: var(--ink-3);
}
.sq-brief-ta {
  width: 100%;
  min-height: 64px;
  max-height: 124px;
  resize: vertical;
  padding: 9px 11px;
  border: 0;
  border-radius: 10px;
  background: rgba(246, 245, 240, .86);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .06);
  font: 400 12.5px/1.5 var(--sans);
  color: var(--ink);
  outline: none;
  transition: background .15s var(--ease), box-shadow .15s var(--ease);
}
.sq-brief-ta::placeholder { color: rgba(17, 19, 24, .36); }
.sq-brief-ta:focus {
  background: #ffffff;
  box-shadow: inset 0 0 0 1.5px rgba(14, 165, 233, .7), 0 0 0 3px rgba(14, 165, 233, .10);
}
.sq-ptr-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sq-ptr-row {
  display: grid;
  grid-template-columns: 78px minmax(84px, 114px) minmax(0, 1fr) 26px;
  gap: 6px;
  align-items: center;
}
.sq-ptr-acc {
  height: 32px;
  padding: 0 6px;
  border: 0;
  border-radius: 8px;
  background: rgba(14, 165, 233, .10);
  font: 700 10.5px var(--mono);
  color: #0369a1;
  outline: none;
  cursor: pointer;
}
.sq-ptr-acc.is-rw { background: rgba(245, 184, 46, .16); color: #9a5b00; }
.sq-ptr-acc.is-out { background: rgba(16, 185, 129, .14); color: #047857; }
.sq-ptr-inp {
  height: 32px;
  padding: 0 9px;
  border: 0;
  border-radius: 8px;
  background: rgba(246, 245, 240, .86);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .06);
  font: 400 12px var(--sans);
  color: var(--ink);
  min-width: 0;
  outline: none;
  transition: background .14s var(--ease), box-shadow .14s var(--ease);
}
.sq-ptr-inp.is-mono { font-family: var(--mono); font-size: 11px; }
.sq-ptr-inp:focus {
  background: #ffffff;
  box-shadow: inset 0 0 0 1.5px rgba(14, 165, 233, .7);
}
.sq-ptr-del {
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-3);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background .14s var(--ease), color .14s var(--ease);
}
.sq-ptr-del:hover { background: rgba(239, 68, 68, .12); color: #dc2626; }
.sq-ptr-add-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sq-ptr-add {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px 0 8px;
  border: 0;
  border-radius: 8px;
  background: rgba(17, 19, 24, .045);
  font: 600 11.5px var(--sans);
  color: var(--ink-2);
  cursor: pointer;
  transition: background .14s var(--ease), color .14s var(--ease);
}
.sq-ptr-add:hover { background: rgba(17, 19, 24, .09); color: var(--ink); }
.sq-ptr-hint {
  font: 500 10.5px var(--mono);
  color: var(--ink-3);
  opacity: .72;
}

/* Rescue Temporary Session Launch & 3-way Closeout Banner */
.rescue-preview-fold {
  border-radius: 9px;
  background: rgba(17, 19, 24, .03);
  padding: 7px 10px;
}
.rescue-preview-fold > summary {
  cursor: pointer;
  font: 600 11.5px var(--sans);
  color: var(--ink-2);
  user-select: none;
}
.rescue-preview-pre {
  margin: 7px 0 0;
  padding: 8px 9px;
  border-radius: 7px;
  background: rgba(255, 255, 255, .88);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .07);
  font: 400 11px/1.45 var(--mono);
  color: var(--ink-2);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 170px;
  overflow-y: auto;
}
.drawer-ephemeral-sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: var(--r-md);
  background: linear-gradient(155deg, rgba(255, 246, 242, .96) 0%, rgba(255, 252, 246, .95) 100%);
  box-shadow: inset 0 0 0 1.2px rgba(255, 90, 48, .28);
}
.drawer-eph-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.drawer-eph-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: 700 12px var(--sans);
  color: #b83214;
}
.drawer-eph-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.btn-rescue {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border: 0;
  border-radius: 8px;
  background: var(--obsidian);
  color: #fafaf8;
  font: 600 11.5px var(--sans);
  cursor: pointer;
  transition: background .15s var(--ease), transform .14s var(--ease), box-shadow .15s var(--ease);
}
.btn-rescue:hover {
  background: #222632;
  box-shadow: 0 6px 16px -6px rgba(255, 90, 48, .38);
  transform: translateY(-1px);
}
.btn-rescue:disabled { opacity: .55; cursor: default; transform: none; }
.pal-rescue-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px 0 8px;
  border: 0;
  border-radius: 999px;
  background: rgba(255, 90, 48, .10);
  color: #c2410c;
  font: 600 11.5px var(--sans);
  cursor: pointer;
  transition: background .15s var(--ease), color .15s var(--ease), box-shadow .15s var(--ease);
}
.pal-rescue-btn:hover {
  background: rgba(255, 90, 48, .18);
}
.pal-rescue-btn.is-active {
  background: var(--obsidian);
  color: #fafaf8;
  box-shadow: 0 4px 12px -4px rgba(255, 90, 48, .42);
}
.chip-btn.pal-rescue-ctx {
  background: rgba(255, 90, 48, .10);
  color: #b83214;
  border: 0;
}
.chip-btn.pal-rescue-ctx:hover { background: rgba(255, 90, 48, .18); }
.cmd-guard-row.is-rescue-info {
  background: rgba(246, 245, 240, .86);
  color: var(--ink-2);
  padding: 6px 10px;
}
.cmd-guard-row.is-rescue-info .btn-ic { display: none; }
.cmd-guard-row.is-rescue-info .cmd-guard { color: var(--ink-2); font-weight: 500; }
.cmd-palette.is-rescue-mode {
  box-shadow: var(--el-3), inset 0 2px 0 0 rgba(255, 102, 51, .55);
}
.cmd-palette.is-rescue-mode .pal-form textarea:focus {
  box-shadow: 0 0 0 3px rgba(255, 102, 51, .14);
}
.btn-gold.is-rescue {
  background: var(--obsidian);
  color: #fafaf8;
}
.btn-gold.is-rescue:hover {
  background: #222632;
  box-shadow: 0 6px 16px -6px rgba(255, 90, 48, .42);
}
.ov-eph-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 90, 48, .12);
  color: #c2410c;
  font: 700 10px var(--sans);
  flex: none;
}

.drawer-sec.is-sky-sec {
  background: linear-gradient(180deg, rgba(240, 249, 255, .94), rgba(248, 252, 255, .92));
  box-shadow: inset 0 0 0 1px rgba(14, 165, 233, .20);
  border-radius: var(--r-md);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.drawer-bg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.drawer-bg-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: 700 11.5px var(--sans);
  color: #0369a1;
}
.drawer-bg-hint { font: 500 10px var(--sans); color: var(--ink-3); }
.ov-bg-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(14, 165, 233, .12);
  color: #0369a1;
  font: 600 10px var(--mono);
  flex: none;
}
.ov-bg-pill.is-paused {
  background: rgba(139, 92, 246, .12);
  color: #6d28d9;
}

.hdr-btn {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 500;
  transition: transform .16s var(--ease), background .2s var(--ease), color .18s var(--ease), box-shadow .18s var(--ease);
}
.hdr-btn:hover { color: var(--ink); background: rgba(17, 19, 24, .055); }
.hdr-btn.is-icon-only { width: 30px; padding: 0; justify-content: center; gap: 0; }
.hdr-btn.is-quiet-on, .ov-foot-btn.is-quiet-on {
  background: var(--gold-soft);
  color: var(--gold-ink);
  box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .30);
}
.hdr-btn.is-on {
  background: var(--obsidian);
  color: #fafaf8;
  font-weight: 600;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .16), 0 3px 10px -3px rgba(17, 19, 24, .30);
}
.hdr-btn.is-active { background: var(--obsidian); color: #fafaf8; }
.hdr-btn.is-gold-soft {
  background: var(--obsidian);
  color: #fafaf8;
  font-weight: 600;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .16), 0 2px 8px -2px rgba(17, 19, 24, .28);
}
.hdr-btn.is-gold-soft::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--prism-sheen);
  opacity: 0;
  transition: opacity .22s var(--ease);
  pointer-events: none;
}
.hdr-btn.is-gold-soft:hover::before { opacity: 1; }
.hdr-btn.is-gold-soft:hover {
  background: var(--obsidian-hover);
  color: #ffffff;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .24), 0 6px 18px -5px rgba(2, 132, 199, .34);
}
.hdr-btn kbd {
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: rgba(255, 255, 255, .12);
  font: 600 10px var(--mono);
  color: inherit;
}

.conn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 8px;
  border-radius: var(--r);
  background: transparent;
  font: 600 10.5px var(--mono);
  color: var(--ink-3);
}
.conn::before { content: ""; width: 5.5px; height: 5.5px; border-radius: 50%; background: var(--ink-3); }
.conn.on { color: var(--ink-2); }
.conn.on::before { background: var(--ok-dot); box-shadow: 0 0 0 3px rgba(16, 185, 129, .18); }
.conn.off { color: var(--bad); }
.conn.off::before { background: var(--bad); }

/* =====================================================================
   ANODIZED OBSIDIAN PRIMARY KEYS + CURSOR-TRACKED OPTICAL PRISM SHEEN
   ===================================================================== */
.btn-gold {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: var(--r);
  background: var(--obsidian);
  color: #fafaf8;
  font-weight: 600;
  padding: 6px 14px;
  font-size: 12px;
  white-space: nowrap;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .18), 0 1px 2px rgba(17, 19, 24, .20), 0 8px 20px -8px rgba(17, 19, 24, .34);
  transition: transform .16s var(--ease), box-shadow .22s var(--ease), padding .22s var(--ease), color .18s var(--ease), background .22s var(--ease);
}
.btn-gold::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--prism-sheen);
  opacity: 0;
  transition: opacity .22s var(--ease);
  pointer-events: none;
}
.btn-gold:hover:not(:disabled)::before { opacity: 1; }
.btn-gold:hover:not(:disabled) {
  background: var(--obsidian-hover);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .26), 0 2px 6px rgba(17, 19, 24, .20), 0 12px 26px -10px rgba(2, 132, 199, .34);
  transform: translateY(-1px);
}
.btn-gold.is-idle-empty {
  background: rgba(17, 19, 24, .07);
  color: var(--ink-2);
  box-shadow: none;
}
.btn-gold.is-idle-empty::before { display: none; }
.btn-gold.is-idle-empty:hover:not(:disabled) {
  background: rgba(17, 19, 24, .12);
  color: var(--ink);
  box-shadow: none;
  transform: none;
}
.btn-gold.is-morphed-gold,
.hdr-btn.is-morphed-gold,
.btn-subtle.is-morphed-gold,
.ed-cli-btn.is-morphed-gold,
.tl-release-btn.is-morphed-gold {
  background: var(--morph-grad) !important;
  background-size: 200% 100% !important;
  background-position: 92% 50% !important;
  color: #ffffff !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .36), 0 6px 18px -4px rgba(229, 161, 25, .48) !important;
}
.btn-gold:disabled { opacity: .34; cursor: default; box-shadow: none; }
.btn-gold kbd { font: 600 10px var(--mono); opacity: .70; }
.btn-gold.sm { padding: 4px 11px; font-size: 11.5px; }

.btn-glass, .btn-subtle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .82);
  backdrop-filter: blur(14px);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.btn-glass:hover:not(:disabled), .btn-subtle:hover:not(:disabled) {
  color: var(--ink);
  background: #ffffff;
  box-shadow: var(--el-2);
  transform: translateY(-1px);
}
.btn-glass.sm, .btn-subtle.sm { padding: 3.5px 10px; font-size: 11.5px; }
.btn-subtle.danger { color: var(--bad); background: var(--bad-bg); box-shadow: none; }
.btn-subtle.danger:hover { background: rgba(220, 38, 38, .15); color: var(--bad); }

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
.ic-btn:hover { background: rgba(17, 19, 24, .07); color: var(--ink); }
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
  background: rgba(17, 19, 24, .05);
  color: var(--ink);
  font: 600 11.5px var(--mono);
  white-space: nowrap;
  transition: background .14s, color .14s;
}
.chip-btn:hover { background: rgba(17, 19, 24, .09); }
.chip-btn.is-now { background: var(--bad-bg); color: var(--bad); }
.chip-btn.is-wait { background: var(--blue-soft); color: var(--blue); }

/* =====================================================================
   MAIN SHELL + SPATIAL DEPTH-OF-FIELD LAYERING (VisionOS / Arc Depth)
   ===================================================================== */
main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transform-origin: center center;
  transition: transform .36s var(--ease), filter .32s var(--ease), border-radius .32s var(--ease);
  will-change: transform;
}
body.has-depth-layer main {
  transform: scale(.986);
  filter: saturate(.86) brightness(.98);
  border-radius: 14px;
}

.workspace-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background:
    radial-gradient(54% 50% at 88% 4%, rgba(229, 161, 25, .13) 0%, rgba(229, 161, 25, .02) 56%, transparent 78%),
    radial-gradient(54% 52% at 8% 92%, rgba(56, 189, 248, .12) 0%, rgba(56, 189, 248, .02) 56%, transparent 78%),
    linear-gradient(155deg, #f6f5f0 0%, #f1f0ea 100%);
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
  top: 64px;
  left: 16px;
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
  top: 64px;
  right: 16px;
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
  background: rgba(255, 255, 255, .92);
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
  background: rgba(255, 255, 255, .94);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
  transition: background .14s, color .14s, box-shadow .14s;
}
.ctrl-btn:hover { color: var(--ink); background: #fff; box-shadow: var(--el-2); }
.ctrl-btn.is-on { color: #fafaf8; background: var(--obsidian); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .16), 0 2px 6px rgba(17, 19, 24, .18); }
.ctrl-btn.is-accent { color: var(--gold-ink); background: var(--gold-soft); }

/* Sliding flat floating pill indicator shared by segmented controls (micro-radius!) */
.seg-slider {
  position: absolute;
  top: 3px;
  left: 0;
  height: calc(100% - 6px);
  border-radius: var(--r);
  background: #ffffff;
  box-shadow: 0 1px 4px rgba(17, 19, 24, .10);
  transition: transform .28s var(--ease), width .28s var(--ease), background .24s var(--ease), box-shadow .24s var(--ease);
  pointer-events: none;
  z-index: 0;
}
.seg-slider.is-gold,
.lens-switch .seg-slider.is-gold,
.ov-tabs .seg-slider.is-gold {
  background-color: #f0b429;
  background-image: linear-gradient(120deg, #f6c74e 0%, #e5a119 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .58), 0 3px 10px -2px rgba(229, 161, 25, .42);
}
.seg-slider.is-ok,
.ov-tabs .seg-slider.is-ok {
  background-color: #10b981;
  background-image: linear-gradient(120deg, #10b981 0%, #059669 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .36), 0 3px 10px -2px rgba(16, 185, 129, .38);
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

/* Contextual Receding Secondary Chrome — Unified Non-Overlapping Bottom-Left Flex Dock */
.canvas-left-dock {
  position: absolute;
  left: 14px;
  bottom: 44px;
  z-index: 14;
  display: inline-flex;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
.canvas-tools {
  position: relative;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  background: var(--glass);
  box-shadow: var(--el-1);
  opacity: .84;
  transition: opacity .18s var(--ease), box-shadow .18s var(--ease), transform .18s var(--ease);
}
.canvas-tools:hover { opacity: 1; box-shadow: var(--el-2); transform: translateY(-1px); }
.canvas-tools .zh-btn { position: relative; z-index: 1; border-radius: var(--r); }
.canvas-tools .seg-slider { background: var(--obsidian); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .16), 0 2px 6px rgba(17, 19, 24, .18); }
.canvas-tools .zh-btn.is-on { background: transparent; color: #fafaf8; }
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
.sel-group-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  margin-left: 3px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r);
  background: var(--obsidian);
  color: #fafaf8;
  font: 600 11px var(--sans);
  cursor: pointer;
  transition: background .15s var(--ease), transform .14s var(--ease);
}
.sel-group-btn:hover { background: #262b38; transform: translateY(-1px); }
.t-ghost-slot.is-multi-sel .t-ghost-box {
  fill: rgba(14, 165, 233, .12);
  stroke: var(--blue);
  stroke-width: 1.6;
  stroke-dasharray: none;
}

/* Floating Bottom-Right Interactive MiniMap (recedes quietly until hovered) */
.canvas-minimap {
  position: absolute;
  right: 14px;
  bottom: 84px;
  z-index: 12;
  width: 158px;
  height: 94px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .92);
  box-shadow: var(--el-1);
  overflow: hidden;
  cursor: crosshair;
  opacity: .72;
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
.zh-btn.is-on { background: var(--obsidian); color: #fafaf8; }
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

/* Hardware Enclosures — Borderless Sunlit Studio Mist (zero factory cages!) */
.t-encl-group { cursor: grab; }
.t-encl-group:hover .t-encl { fill: rgba(255, 255, 255, .44); stroke: rgba(17, 19, 24, .07); }
.t-encl { fill: rgba(255, 255, 255, .24); stroke: none; stroke-width: 1; transition: fill .22s var(--ease), stroke .22s var(--ease); }
.t-encl.is-local { fill: rgba(255, 255, 255, .28); stroke: none; }
.t-encl.is-asleep { fill: rgba(236, 234, 226, .34); stroke: rgba(17, 19, 24, .11); stroke-width: 1; stroke-dasharray: 4 4; }
.t-encl-bar, .t-encl-tick { display: none; }
.t-encl-name { font: 600 11px var(--mono); fill: var(--ink-3); letter-spacing: -.01em; }
.t-encl-tag { font: 600 9px var(--mono); fill: var(--ink-3); letter-spacing: .06em; opacity: .82; }
.t-encl-add { cursor: pointer; opacity: .55; transition: opacity .16s var(--ease); }
.t-encl-add circle { fill: rgba(255, 255, 255, .86); stroke: rgba(17, 19, 24, .12); stroke-width: 1; transition: fill .16s var(--ease), stroke .16s var(--ease); }
.t-encl-add path { stroke: var(--ink-2); stroke-width: 1.5; stroke-linecap: round; transition: stroke .16s var(--ease); }
.t-encl-add:hover { opacity: 1; }
.t-encl-add:hover circle { fill: var(--blue-bright); stroke: var(--blue-bright); }
.t-encl-add:hover path { stroke: #ffffff; }
.t-encl-tag.remote { fill: var(--ink-3); }
.t-encl-ic { color: var(--ink-3); }

/* Edges: Whisper-quiet at rest; warm cerulean→gold silk filaments bloom on hover or thread focus */
.t-bus { fill: none; stroke: rgba(17, 19, 24, .048); stroke-width: 1; stroke-linecap: round; transition: opacity .22s var(--ease); }
.t-rule { fill: none; stroke: rgba(17, 19, 24, .058); stroke-width: 1; transition: opacity .22s var(--ease); }
.t-rule.is-deny { stroke: rgba(220, 38, 38, .28); stroke-dasharray: 3 4; }
.t-rule.is-manage { stroke: rgba(229, 161, 25, .36); stroke-dasharray: 4 4; }
.t-rule.is-unused { stroke-dasharray: 2 5; opacity: .35; }
.t-rules-hidden .t-bus, .t-rules-hidden .t-rule { opacity: 0; }

@keyframes flow-march { to { stroke-dashoffset: -24; } }
.t-flow { fill: none; stroke: rgba(17, 19, 24, .16); stroke-width: 1.15; stroke-linecap: round; opacity: .14; transition: opacity .22s var(--ease), stroke-width .22s var(--ease), stroke .22s var(--ease); }
.t-flow.is-cross-dev { stroke: rgba(2, 132, 199, .32); opacity: .20; }
.t-flow.is-cross-user { stroke: rgba(229, 161, 25, .72); stroke-dasharray: 5 4; animation: flow-march 1.6s linear infinite; opacity: .76; }
.t-flow.is-live { stroke: url(#bat-flow-grad); stroke-width: 1.3; stroke-dasharray: none; animation: none; opacity: .22; }
.t-flow.is-cond { stroke: var(--gold); stroke-width: 1.45; stroke-dasharray: 3 4; opacity: .82; }
.t-flow.is-hi { stroke: url(#bat-flow-grad); stroke-width: 2.1; opacity: .96; }
.t-flow.is-dim { opacity: .03; animation: none; }
.t-svg.is-seat-hover .t-bus,
.t-svg.is-seat-hover .t-rule { opacity: .02; }
.t-svg.is-seat-hover .t-rule.is-hover-hi {
  stroke: rgba(2, 132, 199, .48);
  stroke-width: 1.5;
  stroke-dasharray: none;
  opacity: .84;
}
.t-svg.is-seat-hover .t-flow { opacity: .03; animation: none; }
.t-svg.is-seat-hover .t-flow.is-hover-hi {
  stroke: url(#bat-flow-grad);
  stroke-width: 2.2;
  stroke-dasharray: 8 4;
  animation: flow-march 1.3s linear infinite;
  opacity: 1;
}
.t-svg.is-seat-hover .t-node:not(.is-hover-peer):not(.is-selected) { opacity: .44; }
.t-draft-wire { fill: none; stroke: var(--obsidian); stroke-width: 1.9; stroke-dasharray: 6 4; pointer-events: none; }

.t-cond-pill { cursor: pointer; }
.t-cond-pill rect { fill: rgba(255, 255, 255, .94); stroke: rgba(17, 19, 24, .09); stroke-width: 1; filter: drop-shadow(0 2px 8px rgba(17, 19, 24, .08)); transition: fill .14s; }
.t-cond-pill:hover rect { fill: #ffffff; }
.t-cond-pill text { font: 700 9.5px var(--mono); fill: var(--ink); }
.t-cond-pill .svg-ic { color: var(--gold-ink); }

/* Seat Modules — Borderless White-Base Luminous Gradient States (zero dashed/noisy card outlines!) */
.t-node { cursor: grab; transition: opacity .22s var(--ease); }
.t-node.is-dragging { cursor: grabbing; }
.t-node.is-dim { opacity: .16; }
.t-node-box {
  fill: #ffffff;
  stroke: rgba(17, 19, 24, .06);
  stroke-width: 1;
  filter: drop-shadow(0 3px 9px rgba(96, 78, 54, .065));
  transition: fill .2s var(--ease), stroke .18s var(--ease), filter .18s var(--ease);
}
.t-node:hover .t-node-box {
  fill: #ffffff;
  stroke: rgba(17, 19, 24, .14);
  filter: drop-shadow(0 6px 15px rgba(96, 78, 54, .11));
}
.t-node.is-selected .t-node-box {
  fill: #ffffff;
  stroke: rgba(17, 19, 24, .22);
  stroke-width: 1.25;
  filter: drop-shadow(0 6px 16px rgba(17, 19, 24, .12));
}
.t-node.is-multi-sel .t-node-box {
  stroke: rgba(14, 165, 233, .45);
  stroke-width: 1.25;
  fill: #ffffff;
  filter: drop-shadow(0 4px 12px rgba(14, 165, 233, .14));
}
.t-node.is-hi .t-node-box {
  fill: #fffefb;
  stroke: rgba(17, 19, 24, .12);
  filter: drop-shadow(0 6px 16px rgba(229, 161, 25, .14));
}
.t-node.is-drop-target .t-node-box { stroke: var(--blue); stroke-width: 1.6; fill: #ffffff; }
.t-node.st-working .t-node-box {
  fill: #ffffff;
  stroke: rgba(14, 165, 233, .12);
  filter: drop-shadow(0 4px 12px rgba(2, 132, 199, .09));
}
.t-node.st-working:hover .t-node-box {
  stroke: rgba(14, 165, 233, .26);
  filter: drop-shadow(0 6px 16px rgba(2, 132, 199, .14));
}
.t-node.st-blocked .t-node-box,
.t-node.is-unread-ask .t-node-box {
  fill: url(#bat-wash-ask-rest);
  stroke: rgba(229, 161, 25, .18);
  stroke-width: 1;
  filter: drop-shadow(0 5px 14px rgba(229, 161, 25, .14));
}
.t-node.st-failed .t-node-box {
  fill: url(#bat-wash-fail-rest);
  stroke: rgba(220, 38, 38, .18);
  stroke-width: 1;
  filter: drop-shadow(0 5px 14px rgba(220, 38, 38, .12));
}
.t-node.st-stopped .t-node-box,
.t-node.st-unknown .t-node-box {
  fill: #f5f4ef;
  stroke: rgba(17, 19, 24, .06);
  stroke-width: 1;
  filter: none;
}
.t-node.is-blackbox .t-node-box { fill: rgba(255, 255, 255, .82); stroke: rgba(17, 19, 24, .06); filter: none; }

/* GPU-composited clipped flowing gradient washes inside stateful white cards */
.t-state-sheen {
  pointer-events: none;
  transform-box: fill-box;
  will-change: transform, opacity;
}
.t-state-sheen.is-working {
  animation: bat-sheen-glide 4.2s ease-in-out infinite alternate;
}
.t-state-sheen.is-ask {
  animation: bat-sheen-flow 3.0s ease-in-out infinite alternate;
}
.t-state-sheen.is-done {
  animation: bat-sheen-once 2.1s ease-out 1 forwards;
}
.t-state-sheen.is-failed {
  animation: bat-sheen-breathe 2.4s ease-in-out infinite;
}
@keyframes bat-sheen-glide {
  0% { transform: translateX(-22%); opacity: .72; }
  100% { transform: translateX(22%); opacity: .95; }
}
@keyframes bat-sheen-flow {
  0% { transform: translateX(-24%); opacity: .78; }
  100% { transform: translateX(24%); opacity: 1; }
}
@keyframes bat-sheen-once {
  0% { transform: translateX(-34%); opacity: 0; }
  22% { opacity: 1; }
  75% { opacity: .9; }
  100% { transform: translateX(34%); opacity: 0; }
}
@keyframes bat-sheen-breathe {
  0%, 100% { transform: translateX(-14%); opacity: .48; }
  50% { transform: translateX(14%); opacity: .94; }
}

/* Figma-style dashed group selection bounding box & floating inline CTA */
.t-sel-group-box {
  fill: rgba(14, 165, 233, .04);
  stroke: #0ea5e9;
  stroke-width: 1.5;
  stroke-dasharray: 5.5 4;
  pointer-events: none;
}
.t-sel-handle {
  fill: #ffffff;
  stroke: #0ea5e9;
  stroke-width: 1.4;
  pointer-events: none;
}
.t-sel-cta { cursor: pointer; }
.t-sel-cta-bg {
  fill: var(--obsidian);
  filter: drop-shadow(0 6px 14px rgba(17, 19, 24, .22));
  transition: fill .15s var(--ease);
}
.t-sel-cta:hover .t-sel-cta-bg { fill: #252b38; }
.t-sel-cta-ic { color: #fafaf8; }
.t-sel-cta-lbl {
  font: 600 11px var(--sans);
  fill: #fafaf8;
}

/* Whisper-soft Optical Perimeter Rim on Active Working Seat Bezels (static at rest for 0% CPU, brightens on hover) */
.t-working-beam {
  fill: none;
  stroke: url(#bat-hub-grad);
  stroke-width: 1.25;
  stroke-linecap: round;
  opacity: .34;
  transition: opacity .22s var(--ease);
}
.t-node:hover .t-working-beam { opacity: .82; }

/* Right-edge Port Handle (hover to drag-connect conditional dependency to another seat!) */
.t-port { cursor: crosshair; opacity: 0; transition: opacity .15s var(--ease); }
.t-node:hover .t-port, .t-port:hover { opacity: 1; }
.t-port circle { fill: #ffffff; stroke: var(--blue-bright); stroke-width: 1.5; filter: drop-shadow(0 2px 6px rgba(37, 99, 235, .22)); }
.t-port:hover circle { fill: var(--blue); }
.t-port path { stroke: var(--blue); stroke-width: 1.4; }
.t-port:hover path { stroke: #ffffff; }

.t-stripe-claude, .t-stripe-codex, .t-stripe-antigravity, .t-stripe-dsh { display: none; }
.t-stripe-hub { fill: url(#bat-hub-grad); }

.t-node-name { font: 600 12px var(--sans); fill: var(--ink); letter-spacing: -.01em; }
.t-node.is-hub .t-node-name { fill: var(--ink); font-size: 13px; font-weight: 700; }
.t-node-sub { font: 500 10px var(--mono); fill: var(--ink-3); opacity: .84; transition: opacity .18s var(--ease); }
.t-node:hover .t-node-sub { opacity: 1; }
.t-node.is-hub .t-node-sub { fill: var(--ink-2); opacity: .9; }
.t-node-ic { color: var(--ink-3); opacity: .66; transition: opacity .18s var(--ease); }
.t-node:hover .t-node-ic { opacity: 1; }
.t-node.is-hub .t-node-ic { color: var(--blue); opacity: .88; }

.t-dot-working { fill: var(--blue-bright); }
.t-dot-idle { fill: var(--ok-dot); opacity: .78; }
.t-dot-blocked { fill: var(--gold); }
.t-dot-failed { fill: var(--bad); }
.t-dot-starting { fill: var(--blue-sky); }
.t-dot-stopped { fill: none; stroke: #94a3b8; stroke-width: 1.5; }
.t-dot-unknown { fill: none; stroke: #94a3b8; stroke-width: 1.4; stroke-dasharray: 2 1.5; }

@keyframes pulse-ring { 0% { opacity: .48; transform: scale(1); } 100% { opacity: 0; transform: scale(2.1); } }
.t-beacon { transform-box: fill-box; transform-origin: center; fill: none; stroke-width: 1.25; }
.t-beacon.working { stroke: var(--blue-bright); opacity: .28; }
.t-beacon.blocked { stroke: var(--gold); animation: pulse-ring 2.2s ease-out infinite; }
.t-beacon.failed { stroke: var(--bad); animation: pulse-ring 1.9s ease-out infinite; }

/* 90/10 Quiet Telemetry: calm warm graphite at healthy load; glows amber/crimson only when warm/critical! */
.t-ctx-track { fill: rgba(17, 19, 24, .04); }
.t-node.is-hub .t-ctx-track { fill: rgba(17, 19, 24, .055); }
.t-ctx-fill, .t-ctx-fill.is-healthy { fill: rgba(17, 19, 24, .16); transition: fill .18s var(--ease); }
.t-node:hover .t-ctx-fill.is-healthy { fill: var(--blue-bright); }
.t-ctx-fill.is-high, .t-ctx-fill.is-warm { fill: var(--gold); }
.t-ctx-fill.is-crit, .t-ctx-fill.is-critical { fill: var(--bad); }
.t-ctx-health-dot.is-warm { fill: var(--gold); }
.t-ctx-health-dot.is-critical { fill: var(--bad); animation: pulseBeacon 2.1s ease-out infinite; }
.t-node-ctx.is-warm { fill: var(--gold-ink); font-weight: 600; opacity: 1; }
.t-node-ctx.is-critical { fill: var(--bad); font-weight: 700; opacity: 1; }
.t-step-pill rect { fill: transparent; stroke: none; transition: fill .18s var(--ease); }
.t-step-pill text { font: 500 9.5px var(--mono); fill: var(--ink-3); opacity: .72; transition: fill .18s var(--ease), opacity .18s var(--ease); }
.t-node:hover .t-step-pill rect { fill: var(--blue-soft); }
.t-node:hover .t-step-pill text { fill: var(--blue); opacity: 1; }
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

/* Human Operator Medallion (YOU) — Anodized Obsidian Solar Chronometer Core */
.t-operator { cursor: grab; transition: opacity .16s; }
.t-op-halo { fill: rgba(229, 161, 25, .07); stroke: rgba(229, 161, 25, .34); stroke-width: 1; stroke-dasharray: 3 4; }
.t-op-core { fill: #111318; stroke: rgba(229, 161, 25, .55); stroke-width: 1.25; filter: drop-shadow(0 6px 18px rgba(17, 19, 24, .22)); transition: filter .16s var(--ease); }
.t-operator:hover .t-op-core { filter: drop-shadow(0 8px 22px rgba(229, 161, 25, .28)); }
.t-operator.perm-actor .t-op-core { stroke: var(--blue-bright); stroke-width: 2; fill: #111318; }
.t-op-label { font: 700 9.5px var(--mono); fill: #fafaf8; letter-spacing: .06em; }
.t-op-link { fill: none; stroke: rgba(229, 161, 25, .42); stroke-width: 1.25; stroke-dasharray: 3 4; }

/* Luminous Architectural Crystal Hub Core (Warm Porcelain Centerpiece + Soft Halo) */
.t-hub-halo { fill: none; stroke: rgba(17, 19, 24, .05); stroke-width: 1; }
.t-hub-core { fill: rgba(255, 255, 255, .96); stroke: rgba(17, 19, 24, .11); stroke-width: 1.2; filter: drop-shadow(0 3px 8px rgba(96, 78, 54, .055)) drop-shadow(0 14px 32px rgba(96, 78, 54, .09)); transition: filter .18s var(--ease), stroke-width .16s, stroke .16s; }
.t-node.is-hub:hover .t-hub-core { stroke: var(--obsidian); stroke-width: 1.6; filter: drop-shadow(0 6px 14px rgba(17, 19, 24, .09)) drop-shadow(0 18px 36px rgba(2, 132, 199, .14)); }
.t-node.is-hub.is-selected .t-hub-core { stroke: var(--obsidian); stroke-width: 1.8; }
.t-node.is-hub.perm-actor .t-hub-core { fill: #ffffff; stroke: var(--obsidian); stroke-width: 2; filter: drop-shadow(0 0 20px rgba(2, 132, 199, .24)); }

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
  background: rgba(255, 255, 255, .93);
  box-shadow: var(--el-1);
  contain: layout style;
}
.lens-switch .seg-slider {
  background: var(--obsidian);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .16), 0 2px 6px rgba(17, 19, 24, .18);
}
.lens-btn {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 25px;
  min-width: 28px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--r);
  background: transparent;
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
  transition: color .2s var(--ease);
}
.lens-btn:hover { color: var(--ink); }
.lens-btn.is-on { background: transparent; color: #fafaf8; font-weight: 600; box-shadow: none; }
.lens-btn.is-perm-on { background: transparent; color: #111318; font-weight: 700; box-shadow: none; }

.perm-inspector {
  position: absolute;
  top: 64px;
  left: 16px;
  z-index: 15;
  width: min(274px, calc(100vw - 32px));
  padding: 12px 14px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .86);
  backdrop-filter: blur(22px) saturate(160%);
  box-shadow: var(--el-3);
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
  padding: 64px 18px 4px;
}
.const-title { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.const-title h2 { font-size: 14.5px; font-weight: 700; color: var(--ink); }
.const-actions { display: inline-flex; align-items: center; gap: 8px; }
.const-sub { font-size: 11.5px; color: var(--ink-3); }

.cosmos-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-bottom: 54px;
  -webkit-user-select: none;
  user-select: none;
}
.cosmos-stage { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 100%; }
.cosmos-stage svg { display: block; width: 100%; height: 100%; max-width: 1380px; max-height: 520px; overflow: visible; }

.c-tether { fill: none; stroke: rgba(96, 126, 162, .22); stroke-width: 1.3; transition: opacity .16s, stroke .16s, stroke-width .16s; }
.c-tether.is-quota { stroke: rgba(242, 179, 61, .28); stroke-dasharray: 4 3; }
.c-tether.is-hot { stroke: var(--gold-on); stroke-width: 2; opacity: .92; }
.c-tether.is-crit { stroke: var(--bad); stroke-width: 2.2; opacity: .95; }
.c-tether.is-hi { stroke: var(--blue); stroke-width: 2.4; opacity: 1; }
.c-tether.is-quota.is-hi { stroke: var(--gold-on); }
.c-tether.is-dim { opacity: .06; }

@keyframes c-sat-breathe {
  0%, 100% { opacity: .28; }
  50% { opacity: .72; }
}
.c-island { cursor: pointer; transition: opacity .18s var(--ease); }
.c-island.is-dim { opacity: .18; }
.c-isl-bloom { pointer-events: none; transition: opacity .22s var(--ease); opacity: .82; }
.c-island:hover .c-isl-bloom { opacity: 1; }
.c-isl-aura { stroke: rgba(255, 255, 255, .92); stroke-width: 1.2; filter: drop-shadow(0 12px 26px rgba(24, 52, 92, .10)); transition: filter .2s var(--ease), stroke .18s var(--ease); }
.c-island:hover .c-isl-aura { filter: drop-shadow(0 16px 34px rgba(14, 165, 233, .20)); stroke: rgba(56, 189, 248, .55); }
.c-island.is-current .c-isl-aura { stroke: rgba(14, 165, 233, .46); stroke-width: 1.5; }
.c-island.has-needs .c-isl-aura { stroke: rgba(245, 184, 46, .56); stroke-width: 1.4; }
.c-isl-specular { pointer-events: none; opacity: .85; }
.c-isl-inner-orbit { fill: none; stroke: rgba(56, 145, 196, .16); stroke-width: 1; stroke-dasharray: 2 4; pointer-events: none; }
.c-isl-inner-orbit.is-soft { stroke: rgba(56, 145, 196, .10); stroke-dasharray: none; }
.c-isl-ring-back { pointer-events: none; opacity: .55; transition: opacity .2s var(--ease); }
.c-isl-ring-front { pointer-events: none; opacity: .88; transition: opacity .2s var(--ease); }
.c-island:hover .c-isl-ring-back { opacity: .82; }
.c-island:hover .c-isl-ring-front { opacity: 1; }
.c-sat-pulse { animation: c-sat-breathe 2.4s ease-in-out infinite; pointer-events: none; }
.c-isl-track { fill: none; stroke: rgba(56, 145, 196, .10); stroke-width: 2.6; }
.c-isl-prog { fill: none; stroke-width: 2.8; stroke-linecap: round; }
.c-isl-name { font: 700 12.5px var(--sans); fill: var(--ink); }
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
.c-isl-edit { opacity: .68; transition: opacity .16s var(--ease); }
.c-island:hover .c-isl-edit, .c-isl-edit:hover { opacity: 1; }
.c-isl-edit-ic { color: var(--ink-2); }
.c-isl-edit:hover .c-isl-edit-ic { color: #ffffff; }
.c-ghost-island .c-ghost-ring { fill: none; stroke: rgba(14, 165, 233, .30); stroke-width: 1.4; stroke-dasharray: 4 4; transition: stroke .18s var(--ease); }
.c-ghost-island .c-ghost-orb { fill: rgba(255, 255, 255, .52); stroke: rgba(14, 165, 233, .28); stroke-width: 1.3; stroke-dasharray: 4 4; filter: drop-shadow(0 8px 20px rgba(14, 116, 168, .06)); transition: fill .18s var(--ease), stroke .18s var(--ease), filter .18s var(--ease); }
.c-ghost-island .c-ghost-ic { color: var(--blue); opacity: .75; transition: opacity .16s, transform .18s; }
.c-ghost-island .c-ghost-lbl { fill: var(--ink-2); }
.c-ghost-island:hover .c-ghost-orb { fill: rgba(255, 255, 255, .92); stroke: rgba(14, 165, 233, .62); stroke-dasharray: none; filter: drop-shadow(0 12px 28px rgba(14, 165, 233, .16)); }
.c-ghost-island:hover .c-ghost-ring { stroke: rgba(14, 165, 233, .58); }
.c-ghost-island:hover .c-ghost-ic { opacity: 1; }
.c-ghost-island:hover .c-ghost-lbl { fill: var(--blue); }

/* ── Scheme 1: Docked Left Vertical "Needs You" Swimlane + Fixed Spatial Ghost Footprints ── */
.attn-swimlane {
  position: absolute;
  top: 56px;
  left: 0;
  bottom: 0;
  z-index: 13;
  width: var(--attn-lane-w, 252px);
  padding: 12px 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: linear-gradient(
    180deg,
    rgba(255, 250, 238, .95) 0%,
    rgba(255, 252, 246, .93) 58%,
    rgba(255, 250, 242, .91) 100%
  );
  border-top: 1px solid rgba(17, 19, 24, .055);
  border-right: 1px solid rgba(229, 161, 25, .20);
}
.attn-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 2px 2px 9px;
  border-bottom: 1px solid rgba(17, 19, 24, .065);
}
.attn-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--gold);
  box-shadow: 0 0 0 3px rgba(229, 161, 25, .20);
  flex: none;
}
.attn-dot.is-bad {
  background: var(--bad);
  box-shadow: 0 0 0 3px rgba(220, 38, 38, .18);
}
.attn-title {
  font: 600 12px var(--sans);
  color: var(--gold-ink);
  letter-spacing: -.01em;
  white-space: nowrap;
}
.attn-cnt {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 19px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(229, 161, 25, .14);
  font: 600 10.5px var(--mono);
  color: var(--gold-ink);
}
.attn-hint {
  margin-left: auto;
  font: 500 10px var(--sans);
  color: var(--ink-3);
  opacity: .74;
  white-space: nowrap;
}
.attn-rail {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  padding: 1px 2px 8px 0;
  scrollbar-width: thin;
}
.attn-card {
  position: relative;
  flex: 0 0 auto;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 11px 10px;
  border: 1px solid rgba(17, 19, 24, .068);
  border-radius: 10px;
  background: rgba(255, 255, 255, .94);
  box-shadow: 0 1px 2px rgba(17, 19, 24, .04), 0 6px 14px -8px rgba(17, 19, 24, .09);
  text-align: left;
  overflow: hidden;
  transition: transform .14s var(--ease), border-color .16s var(--ease), box-shadow .16s var(--ease), background .16s var(--ease);
}
.attn-card.is-blocked,
.attn-card.is-ask { border-color: rgba(229, 161, 25, .28); }
.attn-card.is-failed,
.attn-card.is-critical { border-color: rgba(220, 38, 38, .22); }
.attn-card:hover,
.attn-card.is-hi {
  transform: translateX(2px);
  background: #ffffff;
  border-color: rgba(229, 161, 25, .56);
  box-shadow: 0 4px 12px -3px rgba(229, 161, 25, .16), 0 0 0 1px rgba(229, 161, 25, .16);
}
.attn-card.is-failed:hover,
.attn-card.is-critical:hover,
.attn-card.is-failed.is-hi,
.attn-card.is-critical.is-hi {
  border-color: rgba(220, 38, 38, .48);
  box-shadow: 0 4px 12px -3px rgba(220, 38, 38, .14), 0 0 0 1px rgba(220, 38, 38, .12);
}
.attn-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.attn-st-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  flex: none;
  background: var(--gold);
}
.attn-card.is-failed .attn-st-dot,
.attn-card.is-critical .attn-st-dot { background: var(--bad); }
.attn-card.is-ask .attn-st-dot { background: var(--ok-dot); }
.attn-card-name {
  flex: 1 1 auto;
  min-width: 0;
  font: 600 12px/1.32 var(--sans);
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.attn-tag {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: 5px;
  font: 600 10px/1.45 var(--mono);
  background: rgba(229, 161, 25, .14);
  color: var(--gold-ink);
}
.attn-card.is-failed .attn-tag,
.attn-card.is-critical .attn-tag {
  background: rgba(220, 38, 38, .10);
  color: var(--bad);
}
.attn-card-sub {
  font: 500 11px/1.42 var(--sans);
  color: var(--ink-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.attn-card-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: rgba(17, 19, 24, .05);
}
.attn-card-bar > i {
  display: block;
  height: 100%;
  background: var(--gold);
}
.attn-card.is-critical .attn-card-bar > i,
.attn-card.is-failed .attn-card-bar > i { background: var(--bad); }
.canvas-stage.has-attn-lane { --attn-lane-w: 252px; }
@media (max-width: 1180px) {
  .canvas-stage.has-attn-lane { --attn-lane-w: 224px; }
}
.canvas-stage.has-attn-lane .territory-viewport {
  margin-left: var(--attn-lane-w, 252px);
}
.canvas-stage.has-attn-lane .triage-dock {
  left: calc(var(--attn-lane-w, 252px) + 14px);
  max-width: min(460px, calc(100vw - var(--attn-lane-w, 252px) - 270px));
}
.canvas-stage.has-attn-lane .canvas-left-dock {
  left: calc(var(--attn-lane-w, 252px) + 14px);
}
.canvas-stage.has-attn-lane .account-rail {
  padding-left: calc(var(--attn-lane-w, 252px) + 18px);
}
.canvas-stage.has-attn-lane .skydive-pill {
  left: calc(50% + var(--attn-lane-w, 252px) / 2);
}
.t-ghost-slot { cursor: pointer; transition: opacity .18s var(--ease); }
.t-ghost-box {
  fill: rgba(255, 255, 255, .24);
  stroke: rgba(17, 19, 24, .11);
  stroke-width: 1;
  stroke-dasharray: 4 4;
  transition: fill .16s var(--ease), stroke .16s var(--ease);
}
.t-ghost-lbl { font: 500 10.5px var(--sans); fill: var(--ink-3); opacity: .66; transition: fill .16s var(--ease), opacity .16s var(--ease); }
.t-ghost-slot:hover .t-ghost-box,
.t-ghost-slot.is-hi .t-ghost-box {
  fill: rgba(255, 250, 236, .66);
  stroke: rgba(229, 161, 25, .52);
}
.t-ghost-slot:hover .t-ghost-lbl,
.t-ghost-slot.is-hi .t-ghost-lbl {
  fill: var(--gold-ink);
  opacity: 1;
}

/* ── L2 Squad / Folder Clusters inside Project Canvas (Borderless Sunlit Mist when expanded!) ── */
.t-squad { cursor: grab; }
.t-squad.is-collapsed { cursor: pointer; }
.territory-viewport.is-select-mode .t-squad.is-ungrouped { cursor: default; }
.t-squad.is-grabbed { cursor: grabbing; }
.t-sq-stack-back { fill: rgba(255, 255, 255, .58); stroke: rgba(15, 23, 42, .05); stroke-width: 1; }
.t-sq-box { fill: rgba(255, 255, 255, .36); stroke: none; stroke-width: 1; filter: drop-shadow(0 10px 28px rgba(96, 78, 54, .035)); transition: fill .2s var(--ease), stroke .2s var(--ease), filter .2s var(--ease); }
.t-squad:not(.is-collapsed):hover .t-sq-box { fill: rgba(255, 255, 255, .52); stroke: rgba(17, 19, 24, .07); }
.t-squad.is-collapsed .t-sq-box { fill: rgba(255, 255, 255, .90); stroke: rgba(17, 19, 24, .06); filter: drop-shadow(0 8px 22px rgba(96, 78, 54, .065)); }
.t-squad.is-collapsed:hover .t-sq-box { fill: #ffffff; filter: drop-shadow(0 12px 28px rgba(14, 165, 233, .13)); }
.t-squad.is-ungrouped .t-sq-box { fill: rgba(255, 255, 255, .20); stroke: none; stroke-dasharray: none; filter: none; }
.t-squad.is-ungrouped:not(.is-collapsed) .t-sq-box { pointer-events: none; }
.t-squad.has-alert.is-collapsed .t-sq-box { stroke: rgba(229, 161, 25, .58); stroke-width: 1.4; }
.t-squad.is-drop-target .t-sq-box { fill: rgba(232, 247, 255, .88) !important; stroke: #0ea5e9 !important; stroke-width: 1.8 !important; stroke-dasharray: none !important; filter: drop-shadow(0 12px 30px rgba(14, 165, 233, .22)) !important; }
.t-sq-bar { display: none; }
.t-squad.is-collapsed .t-sq-bar { display: block; opacity: .72; }
.t-sq-ic { color: var(--ink-3); }
.t-sq-name { font: 600 12px var(--sans); fill: var(--ink-2); }
.t-sq-name.is-editable { cursor: text; }
.t-sq-name.is-editable:hover { fill: var(--ink); text-decoration: underline; text-decoration-color: rgba(17, 19, 24, .28); text-underline-offset: 3px; }
.sq-inline-rename {
  position: fixed;
  z-index: 80;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: #ffffff;
  box-shadow: 0 0 0 1.5px #0ea5e9, 0 8px 20px rgba(17, 19, 24, .14);
  font: 600 12.5px var(--sans);
  color: var(--ink);
  outline: none;
}
.t-sq-meta { font: 500 10px var(--mono); fill: var(--ink-3); opacity: .82; }
.t-sq-meta.is-alert { fill: var(--gold-ink); }
.t-sq-hint { font: 500 10.5px var(--sans); fill: var(--ink-3); }
.t-sq-toggle { cursor: pointer; }
.t-sq-btn { cursor: pointer; opacity: 0; transition: opacity .15s var(--ease); }
.t-squad:hover .t-sq-btn, .t-sq-btn:hover { opacity: 1; }
.t-sq-btn rect { fill: rgba(255, 255, 255, .85); stroke: rgba(15, 23, 42, .08); stroke-width: 1; }
.t-sq-btn:hover rect { fill: #ffffff; stroke: rgba(14, 165, 233, .45); }
.t-sq-btn.is-del:hover rect { fill: #fef2f2; stroke: rgba(239, 68, 68, .45); }
.t-sq-btn.is-del:hover .t-sq-ic { color: var(--bad); }
.t-empty-proj-box { fill: rgba(255, 255, 255, .82); stroke: rgba(14, 165, 233, .24); stroke-width: 1.2; stroke-dasharray: 4 4; filter: drop-shadow(0 12px 30px rgba(15, 23, 42, .06)); }
.t-empty-proj-title { font: 700 13px var(--sans); fill: var(--ink); }
.t-empty-btn.is-alt rect { fill: rgba(241, 245, 249, .95); }
.t-empty-btn.is-alt text { fill: var(--ink-2); }
.t-empty-btn.is-alt:hover rect { fill: var(--ink); }
.t-empty-btn.is-alt:hover text { fill: #ffffff; }

/* ── Project & Squad Modal (Linear × Warm Porcelain Studio Sheet) ── */
.org-head-title-row {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.org-head-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
  box-shadow: 0 0 0 3px rgba(17, 19, 24, .05);
}
.org-head-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(17, 19, 24, .055);
  font: 600 10.5px var(--mono);
  color: var(--ink-3);
  letter-spacing: .01em;
}
.org-form { display: flex; flex-direction: column; gap: 14px; margin-top: 2px; }
.org-field { display: flex; flex-direction: column; gap: 6px; }
.org-field-lbl { font: 600 12px var(--sans); color: var(--ink-2); letter-spacing: -.01em; }
.org-input {
  width: 100%;
  padding: 8px 11px;
  border-radius: 10px;
  border: 0;
  background: rgba(246, 245, 240, .86);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .07);
  font: 500 13px var(--sans);
  color: var(--ink);
  outline: none;
  transition: background .15s var(--ease), box-shadow .15s var(--ease);
}
.org-input:focus {
  background: #ffffff;
  box-shadow: inset 0 0 0 1.5px rgba(14, 165, 233, .72), 0 0 0 3px rgba(14, 165, 233, .10);
}
.org-identity-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.org-name-wrap {
  position: relative;
  flex: 1 1 220px;
  min-width: 0;
  display: flex;
  align-items: center;
}
.org-name-dot {
  position: absolute;
  left: 12px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  pointer-events: none;
  transition: background .16s var(--ease);
}
.org-name-input {
  width: 100%;
  height: 38px;
  padding: 0 12px 0 28px;
  border: 0;
  border-radius: 10px;
  background: rgba(246, 245, 240, .88);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .07);
  font: 600 13.5px var(--sans);
  color: var(--ink);
  outline: none;
  transition: background .15s var(--ease), box-shadow .15s var(--ease);
}
.org-name-input::placeholder { color: rgba(17, 19, 24, .34); font-weight: 500; }
.org-name-input:focus {
  background: #ffffff;
  box-shadow: inset 0 0 0 1.5px rgba(14, 165, 233, .75), 0 0 0 3px rgba(14, 165, 233, .10);
}
.org-dot-row {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 10px;
  background: rgba(246, 245, 240, .86);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .055);
}
.org-dot-btn {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--sw, #0ea5e9);
  cursor: pointer;
  transition: transform .14s var(--ease), box-shadow .14s var(--ease);
}
.org-dot-btn:hover { transform: scale(1.14); }
.org-dot-btn.is-on {
  transform: scale(1.06);
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 3.5px var(--sw, #0ea5e9);
}
.org-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.org-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.org-section-count {
  font: 600 10.5px var(--mono);
  color: var(--ink-3);
}
.org-seat-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  max-height: 224px;
  overflow-y: auto;
  padding: 2px 2px 6px;
}
.org-seat-empty {
  padding: 14px;
  border-radius: 10px;
  background: rgba(246, 245, 240, .72);
  text-align: center;
}
.org-seat-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 44px;
  padding: 7px 9px 7px 7px;
  border: 0;
  border-radius: 10px;
  background: rgba(246, 245, 240, .78);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .055);
  text-align: left;
  cursor: pointer;
  transition: background .14s var(--ease), box-shadow .14s var(--ease), transform .12s var(--ease);
}
.org-seat-chip:hover {
  background: rgba(255, 255, 255, .95);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .12), 0 2px 6px rgba(17, 19, 24, .04);
}
.org-seat-chip.is-on {
  background: #ffffff;
  box-shadow: inset 0 0 0 1.25px rgba(17, 19, 24, .46), 0 3px 10px rgba(17, 19, 24, .055);
}
.org-seat-chip-av {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.org-seat-chip-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.org-seat-chip-name {
  font: 600 12px/1.25 var(--sans);
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.org-seat-chip-sub {
  font: 500 10px/1.2 var(--mono);
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.org-seat-chip-sub.is-moved { color: #b45309; }
.org-seat-chip-chk {
  flex: none;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, .8);
  box-shadow: inset 0 0 0 1.3px rgba(17, 19, 24, .18);
  color: transparent;
  transition: background .14s var(--ease), box-shadow .14s var(--ease), color .14s var(--ease);
}
.org-seat-chip.is-on .org-seat-chip-chk {
  background: var(--obsidian);
  box-shadow: none;
  color: #ffffff;
}
.org-foot {
  padding-top: 12px;
  border-top: 1px solid rgba(17, 19, 24, .065);
  margin-top: 2px;
}
.btn-danger-ghost {
  height: 29px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  font: 600 12px var(--sans);
  color: var(--ink-3);
  cursor: pointer;
  transition: background .14s var(--ease), color .14s var(--ease);
}
.btn-danger-ghost:hover {
  background: rgba(239, 68, 68, .10);
  color: #dc2626;
}
@media (max-width: 520px) {
  .org-seat-grid { grid-template-columns: 1fr; }
}
.drawer-org-bar {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 8px;
  border-top: 1px solid rgba(17, 19, 24, .055);
  min-width: 0;
}
.drawer-org-sep {
  color: rgba(17, 19, 24, .22);
  font: 500 12px var(--mono);
  user-select: none;
  flex: none;
}
.drawer-org-bar .ui-picker-btn {
  flex: 1 1 0;
  min-width: 0;
  justify-content: space-between;
  height: 28px;
  padding: 0 9px;
  background: rgba(255, 255, 255, .78);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .95), 0 1px 2px rgba(17, 19, 24, .04);
}
.drawer-org-bar .ui-picker-btn:hover,
.drawer-org-bar .ui-picker-btn.is-open {
  background: #ffffff;
  box-shadow: inset 0 1px 0 #ffffff, 0 0 0 1px rgba(14, 165, 233, .32), 0 4px 12px -6px rgba(14, 165, 233, .20);
}
.drawer-org-btn-lead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}
.drawer-org-btn-lead .btn-ic { color: var(--ink-3); }
.drawer-org-btn-lead.is-empty { color: var(--ink-3); font-weight: 500; }
.drawer-meta-ribbon {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.ov-sq-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px 3px;
  font: 600 10.5px var(--sans);
  color: var(--ink-3);
}
.ov-sq-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.ov-sq-cnt { font: 600 10px var(--mono); color: var(--ink-3); opacity: .8; }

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
  margin: 0 16px 14px;
  border-radius: var(--r-lg);
  display: flex;
  flex-direction: column;
  background: rgba(255, 255, 255, .94);
  box-shadow: var(--el-2);
  overflow: hidden;
  transition: flex-basis .22s var(--ease), background .18s var(--ease);
}
.timeline-dock:hover { background: rgba(255, 255, 255, .88); }
.timeline-dock.is-expanded { flex-basis: 332px; }
.timeline-dock.is-compact { flex-basis: 112px; }

.tl-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px 5px;
  border-bottom: 1px solid var(--hair);
}
.tl-head-left, .tl-head-right { display: flex; align-items: center; gap: 8px; min-width: 0; }
.tl-title-ic { color: var(--ink-2); }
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
.tl-fbtn:hover { background: rgba(17, 19, 24, .055); color: var(--ink); }
.tl-fbtn.is-on { background: var(--obsidian); color: #fafaf8; box-shadow: none; font-weight: 600; }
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
  background: rgba(242, 241, 236, .72);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .045);
  cursor: pointer;
  transition: background .14s var(--ease), box-shadow .14s var(--ease);
}
.tl-row:hover { background: #ffffff; box-shadow: var(--el-1); }
.tl-row.is-hi { background: #ffffff; box-shadow: 0 0 0 1.25px var(--obsidian), var(--el-1); }
.tl-row.st-needs_you { background: rgba(255, 250, 236, .84); box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .24); }
.tl-row.st-active { background: rgba(255, 255, 255, .72); }
.tl-row.st-done { opacity: .66; }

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
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: 4px;
  padding: 2px 7px;
  border: 0;
  border-radius: var(--r-xs);
  background: var(--obsidian);
  color: #fafaf8;
  font: 700 10px var(--mono);
  transition: transform .16s var(--ease), box-shadow .18s var(--ease), background .18s var(--ease);
}
.tl-release-btn:hover { background: var(--obsidian-hover); transform: translateY(-1px); box-shadow: 0 4px 12px -3px rgba(17, 19, 24, .36); }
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
.pal-form { position: relative; display: flex; flex-direction: column; gap: 9px; }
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
  top: calc(100% + 8px);
  z-index: 62;
  min-width: 280px;
  max-width: min(420px, calc(100vw - 32px));
  max-height: 236px;
  overflow: auto;
  padding: 5px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .96);
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  box-shadow: var(--el-3), inset 0 0 0 1px rgba(17, 19, 24, .08);
  animation: popReveal .15s var(--ease);
}
.ed-popover { left: 14px; top: calc(100% + 8px); }
.pal-popover { left: 0; top: calc(100% + 10px); }
@keyframes popReveal {
  from { opacity: 0; transform: translateY(-4px) scale(.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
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
  box-shadow: var(--el-3), inset 0 2px 0 var(--ok-dot);
  font-size: 12px;
}
.receipt-left { display: inline-flex; align-items: center; gap: 6px; color: var(--ok); font-weight: 600; }
.dec-actions { display: inline-flex; align-items: center; gap: 5px; }

/* =====================================================================
   FLOATING SEAT INSPECTOR DRAWER (Aligned Micro-Radius + Zero Hairlines)
   ===================================================================== */
.drawer-backdrop { position: fixed; inset: 0; z-index: 30; background: rgba(17, 19, 24, .08); backdrop-filter: blur(2.5px); -webkit-backdrop-filter: blur(2.5px); }
#proposal-backdrop { z-index: 68; }
.seat-drawer {
  position: fixed;
  top: 50%;
  left: 50%;
  width: min(920px, calc(100vw - 48px));
  height: min(82vh, 720px);
  max-height: calc(100vh - 48px);
  z-index: 36;
  background: rgba(252, 251, 248, .94);
  backdrop-filter: blur(30px) saturate(170%);
  -webkit-backdrop-filter: blur(30px) saturate(170%);
  border-radius: 14px;
  box-shadow: 0 28px 68px -18px rgba(17, 19, 24, .26), inset 0 1px 0 rgba(255, 255, 255, .92);
  padding: 18px 20px 16px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex: none; }
.drawer-head-info { min-width: 0; flex: 1; }
.drawer-head-right { display: flex; align-items: center; gap: 8px; flex: none; flex-wrap: wrap; justify-content: flex-end; }
.drawer-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.drawer-title-row h2 { font: 700 17px var(--sans); color: var(--ink); letter-spacing: -.02em; }
.drawer-host-ic { display: inline-flex; color: var(--ink); }
.drawer-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.drawer-split {
  display: grid;
  grid-template-columns: minmax(300px, 360px) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 16px;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.drawer-pane { display: flex; flex-direction: column; gap: 11px; flex: 1; min-height: 0; height: 100%; }
.drawer-pane-left { overflow-y: auto; overscroll-behavior: contain; padding-right: 4px; }
.drawer-pane-left > * { flex-shrink: 0; }
.drawer-pane-right {
  overflow-y: auto;
  overscroll-behavior: contain;
  background: rgba(255, 255, 255, .56);
  border-radius: var(--r-md);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .06);
  padding: 10px 12px;
}
.drawer-pane-right > .drawer-result-sec,
.drawer-pane-right > .tx-toolbar,
.drawer-pane-right > .tx-notice { flex-shrink: 0; }
.drawer-pane-right .tx-list { flex: 1 0 auto; min-height: 0; overflow: visible; padding-right: 2px; }
.drawer-meta-fold {
  border-radius: var(--r-md);
  background: var(--bg-well);
  padding: 8px 12px;
}
.drawer-meta-fold summary { cursor: pointer; user-select: none; list-style: none; }
.drawer-meta-fold summary::-webkit-details-marker { display: none; }
.drawer-meta-fold[open] .detail { margin-top: 8px; padding: 6px 0 2px; background: transparent; }
.drawer-composer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  background: rgba(255, 255, 255, .86);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .09), 0 4px 14px -8px rgba(17, 19, 24, .12);
  transition: box-shadow .16s ease, background .16s ease;
}
.drawer-composer.drag-over {
  background: rgba(240, 249, 255, .94);
  box-shadow: inset 0 0 0 1.5px var(--blue), 0 6px 18px -8px rgba(14, 165, 233, .22);
}
.drawer-compose-tray {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.drawer-compose-tray[hidden] { display: none; }
.drawer-compose-attach-btn {
  padding: 3px 8px;
  height: 24px;
  font-size: 11px;
  gap: 4px;
}
.tray-saved {
  font: 600 10px var(--sans);
  color: #059669;
  background: rgba(16, 185, 129, .12);
  padding: 1px 5px;
  border-radius: 999px;
}
.tray-uploading {
  font: 500 10px var(--sans);
  color: var(--ink-3);
}
.drawer-compose-input {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--ink);
  font: 400 13px/1.5 var(--sans);
  resize: none;
  outline: none;
  min-height: 38px;
  max-height: 96px;
}
.drawer-compose-input::placeholder { color: var(--ink-3); }
.drawer-compose-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.drawer-compose-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.drawer-compose-left .hint { font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (min-width: 720px) {
  .seat-drawer .drawer-tabs { display: inline-grid; align-self: flex-start; width: 256px; }
  .seat-drawer:not(.is-focus-transcript) .drawer-pane-left[hidden],
  .seat-drawer:not(.is-focus-transcript) .drawer-pane-right[hidden] { display: flex !important; }
  .seat-drawer.is-focus-transcript .drawer-split { grid-template-columns: minmax(0, 1fr); }
  .seat-drawer.is-focus-transcript .drawer-pane-left { display: none !important; }
  .seat-drawer.is-focus-transcript .drawer-pane-right[hidden] { display: flex !important; }
}
@media (max-width: 719px) {
  .seat-drawer { width: calc(100vw - 24px); height: min(88vh, 720px); }
  .drawer-split { display: flex; flex-direction: column; }
  .drawer-pane-right { flex: 1; }
}
.archived-dock {
  position: relative;
  pointer-events: auto;
  display: flex;
  flex-direction: column-reverse;
  align-items: flex-start;
  gap: 8px;
}
.archived-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 0;
  border-radius: 9px;
  background: rgba(255, 255, 255, .94);
  box-shadow: var(--el-1), inset 0 0 0 1px rgba(17, 19, 24, .07);
  color: var(--ink-2);
  font: 600 11.5px var(--sans);
  cursor: pointer;
}
.archived-toggle-btn:hover { background: rgba(255, 255, 255, .96); color: var(--ink); }
.archived-popover {
  width: 310px;
  max-height: 280px;
  overflow-y: auto;
  padding: 8px;
  border-radius: 12px;
  background: rgba(255, 255, 255, .92);
  backdrop-filter: blur(24px);
  -webkit-backdrop-filter: blur(24px);
  box-shadow: var(--el-3), inset 0 0 0 1px rgba(17, 19, 24, .08);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.arch-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(244, 243, 238, .72);
}
.arch-row-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; cursor: pointer; }
.arch-row-title { font: 600 12px var(--sans); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.arch-row-sub { font: 500 10.5px var(--mono); color: var(--ink-3); }
.drawer-sec { padding: 10px 12px; border-radius: var(--r-md); background: var(--bg-well); display: flex; flex-direction: column; gap: 7px; }
.drawer-sec-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.drawer-subhead { font: 700 10.5px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .07em; }
.badge-muted { padding: 2px 6px; border-radius: var(--r-xs); background: rgba(17, 19, 24, .06); font: 600 10px var(--mono); color: var(--ink-2); }
.drawer-steps { display: flex; flex-direction: column; gap: 5px; }
.step-row { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-2); }
.step-row.is-done { color: var(--ok); }
.step-row.is-now { color: var(--blue); font-weight: 600; }

.state-pill { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: var(--r-xs); font: 600 10.5px var(--mono); background: var(--bg-2); color: var(--ink-2); }
.state-pill.st-working { background: var(--blue-soft); color: var(--blue); }
.state-pill.st-idle { background: var(--ok-bg); color: var(--ok); }
.state-pill.st-blocked { background: var(--gold-soft); color: var(--gold-ink); }
.state-pill.st-failed { background: var(--bad-bg); color: var(--bad); }

.detail { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; padding: 11px 12px; border-radius: var(--r-md); background: var(--bg-well); font-size: 12px; }
.detail dt { color: var(--ink-3); font-family: var(--mono); font-size: 11px; }
.detail dd { margin: 0; color: var(--ink); font-family: var(--mono); font-size: 11.5px; }
.queue { display: flex; flex-direction: column; gap: 6px; }
.queue li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border-radius: var(--r-md); background: var(--bg-well); box-shadow: inset 0 0 0 1px var(--hair); font-size: 11.5px; }
.queue .q-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.queue .stage { font: 700 10.5px var(--mono); color: var(--blue); }
.queue .stage.is-cond { color: var(--gold-ink); }

.drawer-tabs {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 3px;
  border-radius: var(--r-md);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
}
.drawer-tabs .seg-slider {
  background: var(--obsidian);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .16), 0 2px 6px rgba(17, 19, 24, .20);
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
.drawer-tab.is-on { color: #fafaf8; font-weight: 600; }
.drawer-tab-cnt {
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: rgba(17, 19, 24, .08);
  color: var(--ink-2);
  font: 700 10px var(--mono);
}
.drawer-tab.is-on .drawer-tab-cnt { background: rgba(255, 255, 255, .18); color: #fafaf8; }
.drawer-pane { display: flex; flex-direction: column; gap: 11px; flex: 1; min-height: 0; }
.drawer-sec.is-gold-sec {
  background: rgba(255, 250, 234, .92);
}
.drawer-q-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font: 700 11px var(--mono); color: var(--gold-ink); }
.drawer-q-text { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--ink); }
.drawer-q-md {
  font-size: 12px;
  line-height: 1.55;
  color: var(--ink);
  max-height: 280px;
  overflow-y: auto;
  padding: 6px 8px;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .72);
}
.drawer-q-opts { display: flex; flex-direction: column; gap: 6px; }
.drawer-q-opt {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .88);
  box-shadow: var(--el-1);
  font: 600 11.5px/1.42 var(--sans);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition: background .14s var(--ease), box-shadow .16s var(--ease), transform .14s var(--ease);
}
.drawer-q-opt:hover {
  background: #ffffff;
  box-shadow: var(--el-2);
  transform: translateY(-1px);
}
.drawer-q-opt.is-rec {
  background: rgba(255, 251, 236, .96);
  box-shadow: var(--el-1);
}
.drawer-q-opt.is-rec:hover {
  background: #ffffff;
  box-shadow: var(--el-2), 0 6px 18px -8px rgba(245, 184, 46, .34);
}
.drawer-q-opt-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.drawer-q-opt-top {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  min-width: 0;
}
.drawer-q-opt-top .t-primary-star { flex: none; margin-top: 3px; }
.drawer-q-opt-lbl {
  flex: 1;
  min-width: 0;
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
  line-height: 1.42;
}
.drawer-q-opt-desc {
  font: 400 11px/1.45 var(--sans);
  color: var(--ink-2);
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.drawer-q-opt-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
}
.drawer-q-opt-go {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-top: 3px;
  color: var(--ink-3);
  transition: transform .14s var(--ease), color .14s var(--ease);
}
.drawer-q-opt:hover .drawer-q-opt-go { color: var(--ink); transform: translateX(2px); }
.drawer-q-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding-top: 2px; }
.tr-opt-list { display: flex; flex-direction: column; gap: 5px; margin-top: 2px; }
.tr-opt-btn {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .88);
  box-shadow: var(--el-1);
  color: var(--ink);
  font: 600 11.5px/1.4 var(--sans);
  text-align: left;
  cursor: pointer;
  transition: background .14s var(--ease), box-shadow .14s var(--ease), transform .12s var(--ease);
}
.tr-opt-btn:hover { background: #ffffff; box-shadow: var(--el-2); transform: translateY(-.5px); }
.tr-opt-btn.is-rec { background: rgba(255, 250, 234, .95); box-shadow: var(--el-1); }
.tr-opt-btn.is-rec:hover { background: #ffffff; box-shadow: var(--el-2), 0 6px 16px -8px rgba(245, 184, 46, .34); }
.tr-opt-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.tr-opt-top { display: flex; align-items: flex-start; gap: 5px; min-width: 0; }
.tr-opt-top .t-primary-star { flex: none; margin-top: 3px; }
.tr-opt-lbl {
  flex: 1;
  min-width: 0;
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
  line-height: 1.4;
}
.tr-opt-desc {
  font: 400 11px/1.42 var(--sans);
  color: var(--ink-2);
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.tr-opt-go { flex: none; display: inline-flex; align-items: center; margin-top: 3px; color: var(--ink-3); }
.tr-opt-btn:hover .tr-opt-go { color: var(--ink); }
.decision-opts { display: flex; flex-direction: column; gap: 5px; }

/* 0036 Read-Only Live Session Transcript — Precision Telemetry Tape */
.tx-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.tx-filters { display: inline-flex; align-items: center; gap: 4px; }
.tx-filter {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: var(--r-xs);
  padding: 3px 8px;
  background: var(--bg-well);
  color: var(--ink-2);
  font: 600 11px var(--mono);
  transition: background .14s var(--ease), color .14s var(--ease);
}
.tx-filter:hover { background: var(--bg-2); color: var(--ink); }
.tx-filter.is-on { background: var(--obsidian); color: #fafaf8; }
.tx-notice {
  padding: 11px 12px;
  border-radius: var(--r-md);
  background: rgba(255, 250, 234, .92);
  box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .28);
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
  padding: 9px 11px;
  border-radius: var(--r-md);
  background: var(--bg-well);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tx-row.tx-batolin { background: rgba(2, 132, 199, .065); box-shadow: inset 0 0 0 1px rgba(2, 132, 199, .14); }
.tx-row.tx-user { background: rgba(255, 250, 234, .92); box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .26); }
.tx-row.tx-assistant { background: #ffffff; box-shadow: var(--el-1); }
.tx-row.tx-tool_call { background: var(--bg-well); box-shadow: inset 0 0 0 1px var(--hair); }
.tx-row.tx-tool_result { background: rgba(242, 241, 236, .62); }
.tx-row.tx-unknown {
  padding: 5px 10px;
  background: transparent;
  align-items: center;
  color: var(--ink-3);
  font: 500 10.5px var(--mono);
}
.tx-head { display: flex; align-items: center; gap: 6px; font: 700 10px var(--mono); color: var(--ink-3); }
.tx-kind { padding: 1px 5px; border-radius: var(--r-xs); background: rgba(17, 19, 24, .06); color: var(--ink-2); }
.tx-row.tx-batolin .tx-kind { background: var(--blue-soft); color: var(--blue); }
.tx-row.tx-user .tx-kind { background: var(--gold-soft); color: var(--gold-ink); }
.tx-row.tx-tool_call .tx-kind { background: rgba(17, 19, 24, .07); color: var(--ink); }
.tx-tool { color: var(--blue); font-weight: 700; }
.tx-at { margin-left: auto; font-weight: 500; }
.tx-body { margin: 0; font-size: 12.5px; line-height: 1.58; color: var(--ink); white-space: pre-wrap; word-break: break-word; }
.tx-row.tx-tool_call .tx-body, .tx-row.tx-tool_result .tx-body { font: 500 11px/1.48 var(--mono); color: var(--ink-2); }

/* 0034 / #383 Decision Inbox Governance Cards & Optical Confirmation Sheet */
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
  background: rgba(255, 250, 236, .92);
  text-align: left;
  transition: background .14s var(--ease), transform .14s var(--ease), box-shadow .16s var(--ease);
}
.tr-gov-card:hover { background: #fff9e6; box-shadow: var(--el-1); transform: translateY(-1px); }
.tr-gov-card.is-join { background: var(--bg-well); }
.tr-gov-card.is-join:hover { background: #ffffff; box-shadow: var(--el-1); }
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
  width: min(544px, calc(100vw - 28px));
  max-height: min(86vh, 740px);
  overflow-y: auto;
  z-index: 70;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .93);
  backdrop-filter: blur(28px) saturate(165%);
  -webkit-backdrop-filter: blur(28px) saturate(165%);
  box-shadow: var(--el-3);
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}
.proposal-sheet.has-dec-scroll {
  overflow: hidden;
}
.dec-sheet-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 1px;
}
.proposal-sheet:focus { outline: none; }
.prop-head { flex: none; display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.prop-title { margin: 4px 0 0; font-size: 17px; font-weight: 700; letter-spacing: -.024em; color: var(--ink); }
.prop-widens {
  flex: none;
  padding: 11px 13px;
  border-radius: var(--r-md);
  background: rgba(255, 249, 229, .96);
  box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .32);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.prop-widens-head { display: flex; align-items: center; gap: 6px; font: 700 11px var(--mono); color: var(--gold-ink); }
.prop-widens ul, .prop-lines ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; font: 500 11.5px/1.55 var(--mono); color: var(--ink); }
.prop-lines { flex: none; padding: 11px 13px; border-radius: var(--r-md); background: var(--bg-well); display: flex; flex-direction: column; gap: 5px; }
.prop-verify {
  flex: none;
  padding: 11px 13px;
  border-radius: var(--r-md);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair-mid);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.prop-verify-code { font: 700 17px var(--mono); letter-spacing: .14em; color: var(--ink); }
.prop-hash { flex: none; font: 500 10.5px var(--mono); color: var(--ink-3); display: flex; align-items: center; gap: 6px; }
.prop-proof { flex: none; display: flex; flex-direction: column; gap: 9px; padding-top: 4px; }
.prop-pass {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
  color: var(--ink);
  font: 500 13px var(--mono);
  outline: none;
  transition: background .14s var(--ease), box-shadow .16s var(--ease);
}
.prop-pass:focus { background: #ffffff; box-shadow: inset 0 0 0 1.5px var(--obsidian), 0 0 0 3px rgba(17, 19, 24, .06); }
.prop-foot { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.prop-err { flex: none; margin: 0; font-size: 11.5px; color: var(--bad); }

/* 0031 Dynamic Agent Creation & Auto-Spawn Indicators */
.add-agent-btn { color: var(--blue-ink); }
.add-agent-btn:hover { background: var(--blue-soft) !important; color: var(--blue-bright) !important; }
.chip-btn.target-btn.is-auto-spawn {
  background: linear-gradient(135deg, rgba(14, 165, 233, .13), rgba(245, 197, 66, .14));
  color: var(--blue-ink);
  box-shadow: inset 0 0 0 1px rgba(14, 165, 233, .28);
}
.chip-btn.target-btn.is-auto-spawn:hover {
  background: linear-gradient(135deg, rgba(14, 165, 233, .19), rgba(245, 197, 66, .20));
}
.ed-seat-pill.is-auto-spawn {
  background: linear-gradient(135deg, rgba(255, 255, 255, .94), rgba(240, 249, 255, .94));
  box-shadow: var(--el-1), inset 0 0 0 1px rgba(14, 165, 233, .24);
}
.ed-seat-pill.is-auto-spawn .ed-dot {
  background: var(--blue-bright);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, .18);
}
.spawn-pool-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(146px, 1fr));
  gap: 8px;
}
.spawn-pool-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 11px;
  border: 0;
  border-radius: var(--r-md);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition: background .14s var(--ease), box-shadow .16s var(--ease), transform .16s var(--ease);
}
.spawn-pool-card:hover { background: #ffffff; transform: translateY(-1px); box-shadow: var(--el-1), inset 0 0 0 1px var(--hair-mid); }
.spawn-pool-card.is-picked {
  background: rgba(240, 249, 255, .96);
  box-shadow: inset 0 0 0 1.5px var(--blue-bright), 0 4px 12px rgba(14, 165, 233, .12);
}
.spawn-pool-card:disabled { opacity: .48; cursor: not-allowed; transform: none; }
.spawn-pool-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; font: 700 12px var(--mono); color: var(--ink); }
.spawn-pool-top-l { display: inline-flex; align-items: center; gap: 5px; }
.spawn-pool-meta { font: 500 10.5px var(--mono); color: var(--ink-3); }
.spawn-name-row {
  display: flex;
  align-items: center;
  border-radius: var(--r);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
  overflow: hidden;
  transition: box-shadow .16s var(--ease), background .14s var(--ease);
}
.spawn-name-row:focus-within { background: #ffffff; box-shadow: inset 0 0 0 1.5px var(--obsidian), 0 0 0 3px rgba(17, 19, 24, .06); }
.spawn-prefix-chip {
  flex: none;
  padding: 0 10px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  background: rgba(17, 19, 24, .055);
  font: 700 12.5px var(--mono);
  color: var(--blue-ink);
  border-right: 1px solid var(--hair);
}
.spawn-name-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 11px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font: 600 13px var(--mono);
  outline: none;
}
.spawn-prompt-ta {
  width: 100%;
  min-height: 70px;
  padding: 9px 11px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
  color: var(--ink);
  font: 400 12.5px/1.55 var(--sans);
  resize: vertical;
  outline: none;
  transition: background .14s var(--ease), box-shadow .16s var(--ease);
}
.spawn-prompt-ta:focus { background: #ffffff; box-shadow: inset 0 0 0 1.5px var(--obsidian), 0 0 0 3px rgba(17, 19, 24, .06); }
.spawn-code-box {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
  font: 500 11px/1.55 var(--mono);
  color: var(--ink);
  overflow-x: auto;
  white-space: pre;
}
.ov-add-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--r-sm);
  background: rgba(14, 165, 233, .12);
  color: var(--blue-ink);
  cursor: pointer;
  flex: none;
  transition: background .14s var(--ease), color .14s var(--ease), transform .14s var(--ease);
}
.ov-add-btn:hover { background: var(--blue-bright); color: #ffffff; transform: translateY(-.5px); }

/* Priority Micro-Badges (P0 / P1 / P2), Context Health Strip & High-Context Multi-Option Decision Sheet */
.prio-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 17px;
  padding: 0 5px;
  border: 0;
  border-radius: var(--r-xs);
  font: 700 9.5px/1 var(--mono);
  letter-spacing: .02em;
  flex: none;
}
button.prio-tag { cursor: pointer; }
button.prio-tag:hover { filter: brightness(.95); transform: translateY(-.5px); }
.prio-tag.is-p0 { background: var(--bad-bg); color: var(--bad); box-shadow: inset 0 0 0 1px rgba(220, 38, 38, .26); }
.prio-tag.is-p1 { background: var(--gold-soft); color: var(--gold-ink); box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .30); }
.prio-tag.is-p2 { background: rgba(17, 19, 24, .065); color: var(--ink-2); }

.drawer-health {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 9px;
  padding: 12px 13px;
  border-radius: 12px;
  background: rgba(246, 245, 240, .76);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .88), 0 0 0 1px rgba(17, 19, 24, .045);
}
.drawer-health.is-warm { background: rgba(255, 250, 234, .88); box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .24); }
.drawer-health.is-critical { background: rgba(254, 242, 242, .90); box-shadow: inset 0 0 0 1px rgba(220, 38, 38, .20); }
.dh-left { display: flex; align-items: center; gap: 7px; width: 100%; min-width: 0; }
.dh-left .badge-muted { flex: none; white-space: nowrap; }
.dh-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--blue-bright); }
.drawer-health.is-warm .dh-dot { background: var(--gold); }
.drawer-health.is-critical .dh-dot { background: var(--bad); }
.dh-track { flex: 1; height: 4px; border-radius: 99px; background: rgba(17, 19, 24, .08); overflow: hidden; }
.dh-fill { display: block; height: 100%; border-radius: 99px; background: var(--blue-bright); }
.drawer-health.is-warm .dh-fill { background: var(--gold); }
.drawer-health.is-critical .dh-fill { background: var(--bad); }
.dh-pct { font: 700 11px var(--mono); color: var(--ink); flex: none; }
.drawer-health.is-warm .dh-pct { color: var(--gold-ink); }
.drawer-health.is-critical .dh-pct { color: var(--bad); }

.ov-ctx-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
  border-radius: var(--r-xs);
  font: 700 10px var(--mono);
  flex: none;
  background: rgba(17, 19, 24, .055);
  color: var(--ink-2);
}
.ov-ctx-pill.is-warm { background: var(--gold-soft); color: var(--gold-ink); }
.ov-ctx-pill.is-critical { background: var(--bad-bg); color: var(--bad); }
.ov-ctx-pill.is-ok { background: rgba(16, 185, 129, .14); color: #047857; }

.dec-meta-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dec-ctx-wrap {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dec-ctx-box {
  flex: none;
  padding: 10px 13px;
  border-radius: var(--r-md);
  background: var(--bg-well);
  color: var(--ink-2);
  font: 400 12px/1.6 var(--sans);
  white-space: pre-wrap;
  max-height: 162px;
  overflow: auto;
  cursor: pointer;
}
.dec-ctx-box.is-clamped:not(.is-expanded) {
  -webkit-mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 72%, transparent 100%);
}
.dec-ctx-more {
  align-self: flex-start;
  border: 0;
  background: transparent;
  padding: 1px 4px;
  color: var(--ink-3);
  font: 600 11px var(--mono);
  cursor: pointer;
}
.dec-ctx-more:hover { color: var(--blue); }
.dec-ref-row { flex: none; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dec-ref-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  color: var(--ink-2);
  font: 600 11px var(--mono);
  cursor: pointer;
}
.dec-ref-chip:hover { background: #ffffff; color: var(--ink); box-shadow: var(--el-1); }
.dec-opt-list { flex: none; display: flex; flex-direction: column; gap: 7px; }
.dec-opt-card {
  flex: none;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  text-align: left;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 0;
  border-radius: var(--r-md);
  background: var(--bg-well);
  cursor: pointer;
  transition: background .16s var(--ease), box-shadow .16s var(--ease), transform .14s var(--ease);
}
.dec-opt-card:hover { background: #ffffff; box-shadow: var(--el-2); transform: translateY(-1px); }
.dec-opt-card.is-picked {
  background: #ffffff;
  box-shadow: var(--el-2);
}
.dec-opt-card.is-rec:not(.is-picked) {
  background: rgba(255, 250, 234, .88);
}
.dec-opt-card.is-rec:hover {
  background: #ffffff;
  box-shadow: var(--el-2), 0 8px 22px -10px rgba(245, 184, 46, .36);
}
.dec-opt-go {
  flex: none;
  white-space: nowrap;
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 7px;
  border-radius: var(--r-xs);
  background: rgba(17, 19, 24, .055);
  color: var(--ink-3);
  font: 600 10.5px var(--mono);
  opacity: .55;
  transition: opacity .15s var(--ease), background .15s var(--ease), color .15s var(--ease), transform .15s var(--ease);
}
.dec-opt-card:hover .dec-opt-go,
.dec-opt-card.is-picked .dec-opt-go {
  opacity: 1;
  background: var(--obsidian);
  color: #fafaf8;
  transform: translateX(1px);
}
.dec-opt-list:hover .dec-opt-card.is-picked:not(:hover) {
  background: var(--bg-well);
  box-shadow: none;
}
.dec-opt-list:hover .dec-opt-card.is-rec.is-picked:not(:hover) {
  background: rgba(255, 250, 234, .88);
}
.dec-opt-list:hover .dec-opt-card.is-picked:not(:hover) .dec-opt-go {
  opacity: .55;
  background: rgba(17, 19, 24, .055);
  color: var(--ink-3);
  transform: none;
}
.dec-opt-list:hover .dec-opt-card.is-picked:not(:hover) .dec-opt-key {
  background: rgba(17, 19, 24, .07);
  color: var(--ink-2);
}
.dec-opt-card.is-rec:hover .dec-opt-go {
  background: var(--gold);
  color: var(--obsidian);
}
.dec-foot-hint { font: 500 11px var(--mono); color: var(--ink-3); }
.dec-opt-key {
  width: 20px;
  height: 20px;
  border-radius: var(--r-xs);
  background: rgba(17, 19, 24, .07);
  color: var(--ink-2);
  font: 700 10.5px var(--mono);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  margin-top: 1px;
}
.dec-opt-card.is-picked .dec-opt-key,
.dec-opt-card:hover .dec-opt-key { background: var(--obsidian); color: #fafaf8; }
.dec-opt-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.dec-opt-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dec-opt-lbl {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
  line-height: 1.4;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.dec-opt-rec {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: var(--gold-soft);
  color: var(--gold-ink);
  font: 700 9.5px var(--mono);
}
.dec-opt-desc {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ink-2);
  word-break: break-word;
  overflow-wrap: anywhere;
}
.dec-opt-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 4px;
}
.dec-meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1.5px 6.5px;
  border-radius: 5px;
  font: 600 10.5px var(--sans);
  background: rgba(17, 19, 24, .06);
  color: var(--ink-2);
}
.dec-meta-chip.is-cross {
  background: rgba(245, 184, 46, .22);
  color: #9a5b00;
  box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .36);
}
.dec-meta-chip.is-overload {
  background: rgba(239, 68, 68, .14);
  color: #b91c1c;
  box-shadow: inset 0 0 0 1px rgba(239, 68, 68, .28);
}
.dec-meta-chip.is-running {
  background: rgba(14, 165, 233, .13);
  color: #0369a1;
}
.dec-meta-chip.is-ext {
  background: rgba(239, 68, 68, .10);
  color: #b91c1c;
}
.dec-meta-chip.is-code {
  background: rgba(14, 165, 233, .10);
  color: #0369a1;
}
.dec-opt-card.is-armed {
  background: rgba(255, 246, 230, .96) !important;
  box-shadow: 0 0 0 2px #d97706, 0 8px 20px -10px rgba(217, 119, 6, .35) !important;
}
.dec-opt-card.is-armed .dec-opt-go {
  background: #dc2626 !important;
  color: #fff !important;
  opacity: 1 !important;
  transform: translateX(0) !important;
}
.dec-opt-arm-note {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 6px;
  padding: 5px 8px;
  border-radius: var(--r-xs);
  background: rgba(220, 38, 38, .095);
  box-shadow: inset 0 0 0 1px rgba(220, 38, 38, .24);
  color: #b91c1c;
  font: 600 11px/1.45 var(--sans);
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.dec-opt-arm-note svg {
  flex: none;
  margin-top: 2px;
}
.drawer-q-opt.is-armed {
  background: rgba(255, 246, 230, .96) !important;
  box-shadow: 0 0 0 1.5px #d97706 !important;
}
.drawer-q-opt.is-armed .drawer-q-opt-go {
  color: #dc2626;
  font-weight: 700;
  white-space: nowrap;
}
.ov-insp-tx-body {
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.52;
}
.dec-custom-form { flex: none; display: flex; align-items: center; gap: 7px; padding-top: 2px; }
.dec-custom-input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
  color: var(--ink);
  font-size: 12px;
  outline: none;
}
.dec-custom-input:focus { background: #ffffff; box-shadow: inset 0 0 0 1.4px var(--obsidian); }

/* =====================================================================
   SECONDARY VIEWS — SOLAR CHRONOMETER THREADS (collab) & RAMS OPS (dev)
   ===================================================================== */
.collab {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 296px minmax(0, 1fr) 286px;
  gap: 14px;
  padding: 64px 18px 16px;
  overflow: hidden;
  background:
    radial-gradient(56% 52% at 86% 4%, rgba(229, 161, 25, .11) 0%, transparent 72%),
    radial-gradient(54% 52% at 8% 92%, rgba(56, 189, 248, .10) 0%, transparent 72%),
    var(--bg);
}
.collab ::-webkit-scrollbar { width: 5px; height: 5px; }
.collab ::-webkit-scrollbar-track { background: transparent; }
.collab ::-webkit-scrollbar-thumb {
  background: rgba(17, 19, 24, .10);
  border-radius: 999px;
}
.collab ::-webkit-scrollbar-thumb:hover { background: rgba(17, 19, 24, .22); }

.rail { display: flex; flex-direction: column; gap: 12px; min-height: 0; overflow: hidden; }
.rail > .rail-sec:first-child { flex: 1 1 58%; min-height: 180px; display: flex; flex-direction: column; overflow: hidden; }
.rail > .rail-sec:last-child { flex: 1 1 42%; min-height: 140px; display: flex; flex-direction: column; overflow: hidden; }
.rail .tasks, .rail .roster { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.thread { display: flex; flex-direction: column; gap: 0; min-height: 0; overflow: hidden; }
.context { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.rail-sec, .panel, .context-card {
  border: 0;
  border-radius: 14px;
  background: rgba(255, 255, 255, .74);
  backdrop-filter: blur(22px) saturate(160%);
  -webkit-backdrop-filter: blur(22px) saturate(160%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .94),
    0 1px 2px rgba(17, 19, 24, .035),
    0 12px 32px -16px rgba(17, 19, 24, .10);
  padding: 14px 14px 12px;
}
.context-card {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 6px 15px 14px;
}
.ctx-sec {
  padding: 12px 0;
  border-bottom: 1px solid rgba(17, 19, 24, .055);
}
.ctx-sec:last-child { border-bottom: 0; padding-bottom: 2px; }
.rail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.rail-head h3, .side-sec h3, .ctx-sec h3 {
  font: 700 10.5px var(--mono);
  color: var(--ink-3);
  text-transform: uppercase;
  letter-spacing: .09em;
}
.cov-banner { margin: 0 0 8px; padding: 5px 9px; border-radius: 8px; background: var(--gold-soft); color: var(--gold-ink); font: 600 11px var(--mono); }

.tasks { display: flex; flex-direction: column; gap: 4px; }
.tasks .task-item { margin-bottom: 1px; }
.subtasks {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 3px 0 4px 11px;
  padding-left: 9px;
  border-left: 1.5px solid rgba(14, 165, 233, .22);
}
.tasks .task {
  position: relative;
  width: 100%;
  text-align: left;
  border: 0;
  border-radius: 10px;
  background: transparent;
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: background .16s var(--ease), box-shadow .18s var(--ease), transform .14s var(--ease);
}
.tasks .task:hover { background: rgba(255, 255, 255, .64); }
.tasks .task.selected {
  background: rgba(255, 255, 255, .96);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 1),
    0 2px 10px -4px rgba(17, 19, 24, .10),
    0 0 0 1px rgba(14, 165, 233, .14);
}
.tasks .task.selected::before {
  content: "";
  position: absolute;
  left: 3px;
  top: 9px;
  bottom: 9px;
  width: 2.5px;
  border-radius: 99px;
  background: linear-gradient(180deg, var(--blue-bright), var(--gold));
}
.tasks .task-top { display: flex; align-items: center; gap: 6px; font-size: 12.5px; }
.task-title { flex: 1; font-weight: 600; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: -.012em; }
.task-meta { display: flex; align-items: center; gap: 7px; font: 500 10.5px var(--mono); color: var(--ink-3); }
.tasks .task-chip { display: inline-flex; flex: none; padding: 0; background: transparent; }
.tasks .task-time { margin-left: auto; font: 500 10.5px var(--mono); color: var(--ink-3); white-space: nowrap; flex: none; }
.tasks .fold-sum {
  cursor: pointer;
  font: 600 11px var(--mono);
  color: var(--ink-3);
  padding: 7px 6px;
  border-radius: 8px;
  transition: color .14s, background .14s;
}
.tasks .fold-sum:hover { color: var(--ink); background: rgba(17, 19, 24, .035); }
.faces { display: inline-flex; align-items: center; flex: none; }
.faces .av { width: 19px; height: 19px; font-size: 9.5px; }
.faces .av + .av { margin-left: -4px; box-shadow: 0 0 0 1.5px rgba(255, 255, 255, .96); }

.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font: 600 10px var(--sans);
  background: rgba(17, 19, 24, .055);
  color: var(--ink-2);
  white-space: nowrap;
  flex: none;
}
.chip.st-needs, .chip.st-needs_you { background: rgba(245, 184, 46, .18); color: var(--gold-ink); }
.chip.st-active { background: rgba(14, 165, 233, .13); color: #0369a1; }
.chip.st-quiet { background: rgba(17, 19, 24, .055); color: var(--ink-3); }
.chip.st-done { background: rgba(16, 185, 129, .13); color: #047857; }

.tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(17, 19, 24, .055);
  color: var(--ink-2);
  font: 600 10px var(--sans);
  white-space: nowrap;
}
.tag.ask { background: rgba(245, 184, 46, .18); color: var(--gold-ink); }

.btn-line {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, .86);
  box-shadow: var(--el-1);
  color: var(--ink-2);
  padding: 5px 12px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background .16s var(--ease), color .16s var(--ease), box-shadow .16s var(--ease), transform .14s var(--ease);
}
.btn-line:hover:not(:disabled) { background: #ffffff; color: var(--ink); box-shadow: var(--el-2); transform: translateY(-1px); }
.btn-line:disabled { opacity: .45; cursor: default; box-shadow: none; }
.btn-line.sm { padding: 4px 11px; font-size: 11.5px; }

.btn-ink {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: 999px;
  background: var(--obsidian);
  color: #fafaf8;
  font-weight: 600;
  padding: 5px 12px;
  font-size: 12px;
  white-space: nowrap;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .18), 0 4px 12px -4px rgba(17, 19, 24, .34);
  transition: box-shadow .2s var(--ease), transform .16s var(--ease), background .18s var(--ease);
}
.btn-ink::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--prism-sheen);
  opacity: 0;
  transition: opacity .22s var(--ease);
  pointer-events: none;
}
.btn-ink:hover:not(:disabled)::before { opacity: 1; }
.btn-ink:hover:not(:disabled) { background: var(--obsidian-hover); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .24), 0 6px 16px -4px rgba(2, 132, 199, .32); transform: translateY(-1px); }
.btn-ink:disabled { opacity: .45; cursor: default; box-shadow: none; }
.btn-ink.sm { padding: 4px 11px; font-size: 11.5px; }

.crumbs .link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: 999px;
  background: rgba(14, 165, 233, .10);
  color: #0369a1;
  padding: 3px 10px;
  font: 600 11px var(--sans);
  text-transform: none;
  letter-spacing: 0;
  transition: background .16s var(--ease), color .16s var(--ease), transform .14s var(--ease);
}
.crumbs .link:hover { background: rgba(14, 165, 233, .18); color: #0284c7; transform: translateY(-1px); }

.roster { display: flex; flex-direction: column; gap: 10px; }
.roster .group { display: flex; flex-direction: column; gap: 5px; }
.roster .group > h4, .roster .group-person { margin: 0; font: 700 10px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .07em; }
.roster .device { display: flex; flex-direction: column; gap: 3px; }
.roster .device > h4, .roster .device > p { margin: 2px 0 3px 2px; font: 600 10.5px var(--mono); color: var(--ink-3); }
.roster .member {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  box-shadow: none;
  text-align: left;
  font-size: 12px;
  transition: background .15s var(--ease), box-shadow .16s var(--ease), transform .14s var(--ease);
}
.roster button.member:hover:not(:disabled) {
  background: rgba(255, 255, 255, .92);
  box-shadow: 0 2px 8px -4px rgba(17, 19, 24, .10);
  transform: translateY(-1px);
}
.roster button.member:disabled { opacity: .65; cursor: default; }
.roster .member-text { display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0; }
.roster .member-text b { font: 600 12px var(--sans); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.roster .member-text small { font: 500 10.5px var(--mono); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.roster .presence { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #cbd5e1; }
.roster .member.st-working .presence, .roster .presence.working { background: var(--blue-bright); box-shadow: 0 0 0 3px rgba(56, 189, 248, .22); }
.roster .member.st-idle .presence, .roster .presence.idle { background: var(--ok-dot); }
.roster .member.st-blocked .presence, .roster .presence.blocked { background: var(--gold); box-shadow: 0 0 0 3px rgba(229, 161, 25, .24); }
.roster .member.st-failed .presence, .roster .presence.failed { background: var(--bad); }

.thread {
  border: 0;
  border-radius: 16px;
  background: rgba(255, 255, 255, .82);
  backdrop-filter: blur(24px) saturate(165%);
  -webkit-backdrop-filter: blur(24px) saturate(165%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .96),
    0 2px 6px rgba(17, 19, 24, .04),
    0 18px 42px -20px rgba(17, 19, 24, .12);
  padding: 18px 22px 16px;
}
.thread-headwrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 14px;
  border-bottom: 1px solid rgba(17, 19, 24, .06);
}
.thread-head { display: flex; flex-direction: column; gap: 8px; width: 100%; }
.thread-head-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.thread-head h2 {
  margin: 0;
  font-size: 18.5px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -.024em;
  line-height: 1.32;
}
.thread-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font: 500 11.5px var(--sans); color: var(--ink-3); }
.eyebrow { margin: 0; font: 700 10px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .09em; }
.eyebrow.bad { color: var(--gold-ink); }
.causal-details { margin-top: 2px; }
.causal-sum { cursor: pointer; font: 600 11.5px var(--sans); color: var(--ink-2); padding: 3px 0; user-select: none; }
.causal-sum:hover { color: var(--ink); }
.tmap-wrap { margin-top: 6px; padding: 8px 10px; border-radius: 10px; background: rgba(17, 19, 24, .03); overflow-x: auto; }
.tmap { width: 100%; min-width: 520px; height: auto; display: block; }
.tband { fill: rgba(255, 255, 255, .86); }
.trow:hover .tband { fill: #ffffff; }
.tedge { fill: none; stroke: rgba(14, 165, 233, .36); stroke-width: 1.5; }
.tdot { fill: var(--blue); }
.trow.st-needs .tdot, .trow.st-needs_you .tdot { fill: var(--gold); }
.trow.st-done .tdot { fill: var(--ok-dot); }
.trow.st-quiet .tdot { fill: var(--ink-3); }
.ttitle { font: 600 11px var(--sans); fill: var(--ink); }
.tspan { fill: rgba(14, 165, 233, .16); }
.trow.st-needs .tspan, .trow.st-needs_you .tspan { fill: rgba(229, 161, 25, .30); }
.trow.st-done .tspan { fill: rgba(16, 185, 129, .22); }

.timeline { flex: 1; overflow-y: auto; overflow-x: hidden; display: flex; flex-direction: column; gap: 12px; padding: 14px 4px 18px; }
.msg, .turn { display: flex; gap: 10px; align-items: flex-start; }

/* Soft Circular Porcelain-Glass Avatars (replaces 2015 solid black squares) */
.av {
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  font: 700 10.5px var(--sans);
  background: linear-gradient(145deg, #f1f5f9, #e2e8f0);
  color: #334155;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .85), 0 1px 3px rgba(17, 19, 24, .06);
}
.av.av-person, .av.person {
  background: linear-gradient(145deg, #fef3c7, #fde68a);
  color: #92400e;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .90), 0 0 0 1px rgba(217, 119, 6, .14);
}
.av.av-claude {
  background: linear-gradient(145deg, #fef2e8, #fde2c8);
  color: #9a3412;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .90), 0 0 0 1px rgba(234, 88, 12, .14);
}
.av.av-agy {
  background: linear-gradient(145deg, #e0f2fe, #bae6fd);
  color: #0369a1;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .90), 0 0 0 1px rgba(14, 165, 233, .16);
}
.av.av-codex {
  background: linear-gradient(145deg, #ecfdf5, #d1fae5);
  color: #047857;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .90), 0 0 0 1px rgba(16, 185, 129, .16);
}
.av.av-dsh {
  background: linear-gradient(145deg, #e0f2fe, #dbeafe);
  color: #1d4ed8;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .90), 0 0 0 1px rgba(59, 130, 246, .18);
}
.av.av-system, .av.hub {
  background: linear-gradient(145deg, #e0f2fe 0%, #fef3c7 100%);
  color: #1e293b;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .92), 0 0 0 1px rgba(14, 165, 233, .18);
}
.av.av-source, .av.source {
  background: linear-gradient(145deg, #f3e8ff, #e9d5ff);
  color: #6b21a8;
}
.av.av-seat {
  background: linear-gradient(145deg, #f0f9ff, #e0f2fe);
  color: #0369a1;
}

.bubble {
  padding: 12px 15px;
  border: 0;
  border-radius: 12px;
  background: rgba(246, 245, 240, .82);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .75);
  flex: 1;
  min-width: 0;
}
.msg.mine .bubble {
  background: linear-gradient(155deg, rgba(255, 251, 240, .92), rgba(254, 247, 224, .76));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .92),
    0 2px 10px -6px rgba(217, 119, 6, .18);
}
.msg.asks .bubble {
  background: rgba(255, 255, 255, .96);
  box-shadow: var(--el-1), inset 0 0 0 1px rgba(245, 184, 46, .20);
}
.msg-top { margin: 0 0 7px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font: 600 11.5px var(--sans); color: var(--ink); }
.msg-top .to { color: var(--ink-3); font-weight: 500; font-size: 11px; }
.msg-top time { margin-left: auto; color: var(--ink-3); font: 500 10.5px var(--mono); }
.msg-body { margin: 0; font-size: 13px; line-height: 1.64; color: var(--ink); word-break: break-word; }
.kind-pill { padding: 1px 7px; border-radius: 999px; font: 600 10px var(--sans); background: rgba(17, 19, 24, .055); color: var(--ink-2); }
.kind-pill.k-question, .kind-pill.k-review { background: var(--gold-soft); color: var(--gold-ink); }
.kind-pill.k-done { background: var(--ok-bg); color: var(--ok); }
.kind-pill.k-external { background: var(--blue-soft); color: var(--blue); }
.msg-stage { padding: 1px 7px; border-radius: 999px; font: 600 10px var(--sans); background: rgba(17, 19, 24, .05); color: var(--ink-3); }
.msg-stage.st-confirmed { background: var(--ok-bg); color: var(--ok); }
.msg-stage.st-failed, .msg-stage.st-expired { background: var(--bad-bg); color: var(--bad); }

.decision-card {
  padding: 14px 16px;
  border: 0;
  border-radius: 12px;
  background: rgba(255, 250, 234, .92);
  box-shadow: var(--el-1), inset 0 0 0 1px rgba(229, 161, 25, .26);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.decision-what { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--ink); line-height: 1.5; }
.decision-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.decision-actions .hint { margin-right: auto; font-size: 11.5px; color: var(--ink-3); }
.spawn-card {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 13px;
  border: 0;
  border-radius: 10px;
  background: rgba(240, 249, 255, .62);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .9), 0 0 0 1px rgba(14, 165, 233, .14);
  text-align: left;
  font-size: 12px;
  color: var(--ink);
  transition: background .16s var(--ease), transform .14s var(--ease), box-shadow .16s var(--ease);
}
.spawn-card:hover { background: rgba(240, 249, 255, .96); box-shadow: var(--el-1), 0 0 0 1px rgba(14, 165, 233, .26); transform: translateY(-1px); }
.spawn-card .spawn-eyebrow { color: #0369a1; font: 700 10px var(--mono); letter-spacing: .06em; text-transform: uppercase; flex: none; }
.spawn-card b { font-weight: 600; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.spawn-chip { margin-left: auto; display: inline-flex; flex: none; }

/* Floating Porcelain Thread Composer */
.composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
  padding: 11px 13px 10px;
  border: 0;
  border-radius: 14px;
  background: rgba(255, 255, 255, .94);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 1),
    0 0 0 1px rgba(17, 19, 24, .07),
    0 10px 26px -14px rgba(17, 19, 24, .14);
  transition: box-shadow .18s var(--ease);
}
.composer:focus-within {
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 1),
    0 0 0 1.4px rgba(14, 165, 233, .45),
    0 12px 30px -14px rgba(14, 165, 233, .20);
}
.composer-to { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12px; color: var(--ink-2); }
.composer-sel-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px 2px 9px;
  border-radius: 999px;
  background: rgba(17, 19, 24, .048);
  color: var(--ink-2);
  transition: background .15s;
}
.composer-sel-wrap:hover { background: rgba(17, 19, 24, .08); }
.composer-sel-wrap .btn-ic { color: var(--blue); }
.composer-to select {
  border: 0;
  background: transparent;
  padding: 2px 2px;
  font: 600 12px var(--sans);
  color: var(--ink);
  outline: none;
  cursor: pointer;
  max-width: 240px;
}
.composer-mode-pill {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(14, 165, 233, .10);
  color: #0369a1;
  font: 600 10.5px var(--mono);
}
.check-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(17, 19, 24, .042);
  font: 500 11px var(--sans);
  color: var(--ink-2);
  cursor: pointer;
  user-select: none;
  transition: background .15s, color .15s;
}
.check-pill:hover { background: rgba(17, 19, 24, .08); color: var(--ink); }
.check-pill:has(input:checked) { background: rgba(245, 184, 46, .18); color: var(--gold-ink); font-weight: 600; }
.check-pill input { margin: 0; accent-color: var(--gold); cursor: pointer; }
.composer textarea {
  border: 0;
  border-radius: 8px;
  padding: 4px 2px;
  background: transparent;
  box-shadow: none;
  resize: none;
  min-height: 48px;
  max-height: 150px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ink);
  outline: none;
}
.composer textarea::placeholder { color: var(--ink-3); }
.composer-foot { display: flex; align-items: center; justify-content: flex-end; gap: 10px; padding-top: 4px; border-top: 1px solid rgba(17, 19, 24, .05); }
.composer-foot .hint { margin-right: auto; }
.composer-kbd-hint { font: 500 11px var(--sans); color: var(--ink-3); display: inline-flex; align-items: center; gap: 4px; }
.composer-kbd-hint kbd {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(17, 19, 24, .06);
  font: 600 10px var(--mono);
  color: var(--ink-2);
}

.rel-map { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.shared-badges { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; padding-top: 8px; border-top: 1px dashed rgba(17, 19, 24, .08); }
.crew-tag {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(14, 165, 233, .10);
  color: #0369a1;
  font: 600 10px var(--sans);
  white-space: nowrap;
  flex: none;
}
.open-list, .people { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; font-size: 12px; }
.open-row, .shared-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 7px;
  padding: 7px 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  box-shadow: none;
  text-align: left;
  font-size: 12px;
  color: var(--ink);
  transition: background .15s var(--ease), transform .14s var(--ease), box-shadow .15s var(--ease);
}
.open-row > b, .open-row > .open-title, .shared-row > .shared-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}
.open-row > small, .shared-row > small { white-space: nowrap; flex: none; font: 500 10.5px var(--sans); color: var(--ink-3); }
.open-row:hover, .shared-row:hover {
  background: rgba(255, 255, 255, .92);
  box-shadow: 0 2px 8px -4px rgba(17, 19, 24, .10);
  transform: translateY(-1px);
}
.open-dot { width: 6.5px; height: 6.5px; border-radius: 50%; flex: none; background: var(--blue-bright); }
.open-dot.st-needs, .open-dot.st-needs_you { background: var(--gold); }
.open-dot.st-quiet { background: #cbd5e1; }
.open-dot.st-done { background: var(--ok-dot); }
.who { display: flex; align-items: center; justify-content: space-between; gap: 9px; padding: 6px 4px; font: 600 12px var(--sans); }
.who > .member-text { display: inline-flex; align-items: center; justify-content: space-between; gap: 8px; flex: 1; min-width: 0; }
.who > .member-text b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.who small { font-weight: 500; font-size: 11px; color: var(--ink-3); white-space: nowrap; }
.relmap { width: 100%; height: auto; display: block; }
.rl { fill: none; stroke: rgba(14, 165, 233, .38); stroke-width: 1.5; stroke-linecap: round; }
.rlabel { font: 600 9.5px var(--sans); fill: #0369a1; }
.rn { cursor: pointer; }
.rn.me { cursor: default; }
.rn .rbox {
  fill: rgba(255, 255, 255, .86);
  stroke: rgba(17, 19, 24, .08);
  stroke-width: 1;
  transition: fill .16s var(--ease), stroke .16s var(--ease);
}
.rn:hover .rbox { fill: #ffffff; stroke: rgba(14, 165, 233, .42); }
.rn.me .rbox, .rn.cur .rbox {
  fill: #ffffff;
  stroke: rgba(14, 165, 233, .55);
  stroke-width: 1.35;
  filter: drop-shadow(0 4px 12px rgba(14, 165, 233, .14));
}
.rn .rdot { fill: var(--blue-bright); }
.rn.st-needs .rdot, .rn.st-needs_you .rdot { fill: var(--gold); }
.rn.st-done .rdot { fill: var(--ok-dot); }
.rn.st-quiet .rdot { fill: #94a3b8; }
.rn .rtitle { font: 600 11px var(--sans); fill: var(--ink); }
.rn .rmeta { font: 500 9.5px var(--sans); fill: var(--ink-3); }

/* Global Instant Porcelain-Obsidian Hover Tooltip */
.ui-tooltip {
  position: fixed;
  z-index: 95;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 280px;
  padding: 5px 9px;
  border-radius: 7px;
  background: rgba(17, 19, 24, .92);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: #fafaf8;
  font: 500 11.5px/1.35 var(--sans);
  letter-spacing: -.005em;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, .14),
    0 10px 26px -8px rgba(17, 19, 24, .38);
  white-space: nowrap;
  opacity: 0;
  transform: translateY(3px) scale(.98);
  transition: opacity .12s var(--ease), transform .12s var(--ease);
}
.ui-tooltip.is-visible {
  opacity: 1;
  transform: translateY(0) scale(1);
}
.ui-tooltip.is-above {
  transform: translateY(-3px) scale(.98);
}
.ui-tooltip.is-above.is-visible {
  transform: translateY(0) scale(1);
}
.ui-tooltip kbd {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(255, 255, 255, .15);
  color: rgba(255, 255, 255, .94);
  font: 600 10px var(--mono);
}

/* Ops View — Dieter Rams / Precision Telemetry Sheet (Micro-LED Status Pips, Zero Baby-Blue!) */
.room.dev {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 66px 18px 18px;
  display: grid;
  grid-template-columns: 1.25fr 1fr;
  gap: 14px;
  align-content: start;
  background:
    radial-gradient(52% 48% at 88% 6%, rgba(229, 161, 25, .12) 0%, transparent 72%),
    radial-gradient(52% 48% at 8% 90%, rgba(56, 189, 248, .10) 0%, transparent 72%),
    var(--bg);
}
.dev-prefs { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 16px; }
.dev-prefs-left { display: inline-flex; align-items: center; gap: 7px; }
.dev-info-ic { color: var(--ink-3); cursor: help; }
.rules-actions, .card-head-acts { display: inline-flex; align-items: center; gap: 5px; }
.rules-actions .ic-btn, .rules-actions .btn-gold { width: 26px; height: 26px; padding: 0; display: inline-flex; align-items: center; justify-content: center; }
.rules-verdict {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--r);
  font: 600 10.5px var(--mono);
  background: var(--ok-bg);
  color: var(--ok);
}
.rules-verdict.is-bad { background: var(--bad-bg); color: var(--bad); }
.rules-editor {
  width: 100%;
  min-height: 240px;
  flex: 1;
  resize: vertical;
  border: 0;
  border-radius: var(--r-md);
  padding: 10px 12px;
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1.4px var(--obsidian);
  color: var(--ink);
  font: 11.5px/1.56 var(--mono);
  outline: none;
}
.acct-add-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 9px;
  margin-bottom: 10px;
  border-radius: var(--r-md);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair-mid);
}
.acct-add-bar select, .acct-add-bar input {
  border: 0;
  border-radius: var(--r-xs);
  background: #ffffff;
  box-shadow: inset 0 0 0 1px var(--hair-mid);
  padding: 4px 7px;
  font: 11.5px var(--mono);
  color: var(--ink);
  outline: none;
}
.acct-add-bar input { flex: 1; min-width: 0; }
.acct-row-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--r);
  background: var(--bg-well);
  margin-bottom: 5px;
  font: 11.5px var(--mono);
  color: var(--ink);
}
.acct-row-left { display: inline-flex; align-items: center; gap: 7px; min-width: 0; overflow: hidden; }
.acct-led { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--blue-bright); box-shadow: 0 0 0 3px rgba(56, 189, 248, .18); }
.acct-led.is-warn { background: var(--gold); box-shadow: 0 0 0 3px rgba(229, 161, 25, .22); }
.acct-dir { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.acct-row-right { display: inline-flex; align-items: center; gap: 5px; flex: none; }
.acct-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: rgba(17, 19, 24, .055);
  color: var(--ink-2);
  font: 600 10px var(--mono);
}
.acct-tag.is-gold { background: var(--gold-soft); color: var(--gold-ink); }
.acct-tag.is-ok { background: var(--ok-bg); color: var(--ok); }
.acct-tag.is-warn { background: var(--gold-soft); color: var(--gold-ink); }
.acct-rm-btn { opacity: .55; }
.acct-row-item:hover .acct-rm-btn { opacity: 1; }
.t-primary-star { color: var(--gold); }
.tl-kbd-hints { display: inline-flex; align-items: center; gap: 4px; }
.tl-kbd-hints kbd {
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: var(--bg-2);
  color: var(--ink-3);
  font: 600 9.5px var(--mono);
}
.drawer-actions { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.drawer-actions .ic-act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--hair);
}
.drawer-actions .ic-act:hover:not(:disabled) { background: #ffffff; color: var(--ink); box-shadow: var(--el-1); }
.drawer-actions .ic-act:disabled { opacity: .45; cursor: not-allowed; }
.drawer-actions .ic-act.is-danger:hover:not(:disabled) { background: var(--bad-bg); color: var(--bad); }
.drawer-actions .ic-act.is-ok:hover:not(:disabled) { background: var(--ok-bg); color: var(--ok); }
.drawer-actions .ic-act.is-sq { width: 28px; padding: 0; }
.ov-tab { gap: 4px; padding: 0 9px; }
.ov-row-acts .btn-gold.sm { padding: 0 8px; height: 24px; gap: 4px; }
.ov-row-acts .ov-foot-btn { padding: 0 7px; height: 24px; }
.ov-vessel { contain: layout style; }
.seat-drawer { contain: layout style; }
.timeline-dock { contain: layout style; }
.rail, .thread, .panel, .screen { contain: layout style; }
.screen {
  border: 0;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .94);
  color: var(--ink);
  padding: 15px 17px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 360px;
  max-height: 460px;
  box-shadow: var(--el-2);
}
.screen-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.screen-head h2 { font: 700 10.5px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .09em; }
.screen-head form { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; color: var(--ink-2); }
.screen-head input {
  width: 92px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  box-shadow: inset 0 0 0 1px var(--hair);
  color: var(--ink);
  padding: 4px 8px;
  font-family: var(--mono);
  outline: none;
  transition: background .14s var(--ease), box-shadow .14s var(--ease);
}
.screen-head input:focus { background: #ffffff; box-shadow: inset 0 0 0 1.4px var(--obsidian); }
.screen-head button {
  border: 0;
  border-radius: var(--r);
  background: var(--obsidian);
  color: #fafaf8;
  font-weight: 600;
  padding: 4px 11px;
  transition: background .18s var(--ease), transform .14s var(--ease);
}
.screen-head button:hover { background: var(--obsidian-hover); transform: translateY(-1px); }
.log { flex: 1; min-height: 136px; overflow: auto; font: 11.5px/1.55 var(--mono); display: flex; flex-direction: column; gap: 4px; }
.log li {
  padding: 6px 10px;
  border-radius: var(--r);
  background: var(--bg-well);
  color: var(--ink);
  cursor: default;
  transition: background .14s var(--ease), box-shadow .14s var(--ease);
}
.log li.is-clickable { cursor: pointer; }
.log li time { color: var(--ink-3); font-weight: 600; margin-right: 4px; }
.log li.is-clickable:hover { background: #ffffff; box-shadow: var(--el-1); }
.log li.is-selected { background: #ffffff; box-shadow: inset 0 0 0 1.4px var(--blue-bright), var(--el-1); }
.message {
  flex: none;
  max-height: 185px;
  overflow: auto;
  font: 11.5px/1.52 var(--mono);
  color: var(--ink);
  background: var(--bg-well);
  border-radius: var(--r-md);
  box-shadow: inset 0 0 0 1px var(--hair-mid);
  white-space: pre-wrap;
  padding: 10px 12px;
}
.message-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.message-head h3 { margin: 0; font: 700 11.5px var(--mono); color: var(--ink); }
.message:empty { display: none; }
#rules { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 6px; font: 11.5px/1.58 var(--mono); color: var(--ink-2); overflow: hidden; }
#rules .hint { flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#rules pre { flex: 1; min-height: 0; overflow: auto; margin: 0; padding: 10px 12px; border-radius: var(--r-md); background: var(--bg-well); color: var(--ink); white-space: pre-wrap; }
.rules-editor { flex: 1; min-height: 180px; }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.acct-group, .doc-group { margin-bottom: 10px; }
.acct-group h4, .doc-group h4 { margin: 0 0 5px; font: 700 10px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .08em; }
.acct-row, .doc-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 11px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  color: var(--ink);
  margin-bottom: 5px;
  font: 11.5px var(--mono);
}
.acct-row::before, .doc-row::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--blue-bright);
  box-shadow: 0 0 0 3px rgba(56, 189, 248, .18);
}
.doc-row.info { background: var(--bg-well); color: var(--ink-2); }
.doc-row.info::before { background: var(--blue-bright); box-shadow: 0 0 0 3px rgba(56, 189, 248, .18); }
.doc-row.warning { background: rgba(255, 250, 234, .92); box-shadow: inset 0 0 0 1px rgba(229, 161, 25, .28); color: var(--gold-ink); }
.doc-row.warning::before { background: var(--gold); box-shadow: 0 0 0 3px rgba(229, 161, 25, .24); }
.doc-row.error { background: var(--bad-bg); box-shadow: inset 0 0 0 1px rgba(220, 38, 38, .22); color: var(--bad); }
.doc-row.error::before { background: var(--bad); box-shadow: 0 0 0 3px rgba(220, 38, 38, .20); }

.pool-collapse-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r-xs);
  background: var(--blue-soft);
  color: var(--blue-ink);
  font: 600 10.5px var(--mono);
  cursor: pointer;
  white-space: nowrap;
}
.pool-collapse-pill:hover { background: var(--blue-bright); color: #ffffff; }

@media (max-width: 1020px) {
  .top-left, .top-right, .views { min-width: 0; }
  .line-select, .needs-btn, .status, .views button, .hdr-btn { white-space: nowrap; flex-shrink: 0; }
  .collab { grid-template-columns: 224px minmax(0, 1fr); overflow: auto; }
  .rail { max-height: calc(100vh - 84px); }
  .context { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); overflow: visible; }
  .tl-row { grid-template-columns: 200px minmax(0, 1fr); }
  .tl-steps { overflow-x: auto; scrollbar-width: none; }
  .room.dev { grid-template-columns: 1fr; }
}
@media (max-width: 960px) {
  .top { padding: 0 10px; gap: 6px; }
  .brand h1, .line-badges, .hdr-btn kbd { display: none; }
  .line-select { max-width: 132px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .needs-btn { padding: 0 7px; white-space: nowrap; }
  .status { white-space: nowrap; padding: 0 7px; }
  .views button { padding: 0 9px; gap: 4px; font-size: 11.5px; white-space: nowrap; }
  .account-rail { max-width: calc(100vw - 24px); overflow-x: auto; scrollbar-width: none; }
}
@media (max-width: 720px) {
  .top { padding: 0 10px; }
  .line-badges, .hdr-btn span:not(.btn-ic), .hdr-btn kbd { display: none; }
  .skydive-pill { display: none; }
  .collab { grid-template-columns: 1fr; }
  .rail { max-height: none; overflow: visible; }
  .tl-row { grid-template-columns: 1fr; gap: 5px; }
}
@media (prefers-reduced-motion: reduce) {
  .t-flow, .t-beacon, .t-working-beam, .t-perm-edge, .t-draft-wire, .ed-you-ring { animation: none !important; }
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
body.is-entry-mode #quiet-toggle-btn,
body.is-entry-mode #desk-toggle-btn,
body.is-entry-mode #overview-toggle-btn,
body.is-entry-mode #quick-dispatch-btn,
body.is-entry-mode .canvas-float-tr,
body.is-entry-mode #attention-swimlane,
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
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: var(--obsidian);
  border: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .20), 0 8px 22px -4px rgba(17, 19, 24, .30);
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  color: #fafaf8;
  font: 700 8.5px var(--mono);
  letter-spacing: .06em;
}
.ed-you-ring {
  position: absolute;
  inset: -6px;
  border-radius: 50%;
  border: 1px solid rgba(229, 161, 25, .36);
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

/* Optical Glass Drafting Slate (Micro-Radius 10px, Studio Specular Bevel) */
.ed-card {
  position: relative;
  z-index: 6;
  width: 100%;
  padding: 18px 20px 14px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .86);
  backdrop-filter: blur(26px) saturate(165%);
  -webkit-backdrop-filter: blur(26px) saturate(165%);
  box-shadow: var(--el-3);
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: box-shadow .24s var(--ease), background .2s var(--ease), transform .24s var(--ease);
}
.ed-card:focus-within {
  background: rgba(255, 255, 255, .96);
  transform: translateY(-2px);
  box-shadow:
    inset 0 1px 0 #ffffff,
    0 0 0 1px rgba(17, 19, 24, .12),
    0 24px 64px -16px rgba(17, 19, 24, .20),
    0 12px 32px -12px rgba(229, 161, 25, .14);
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
.ed-door-btn.is-alert {
  background: rgba(255, 251, 235, .92);
  color: #92400e;
  box-shadow: var(--el-1), 0 0 0 1px rgba(245, 158, 11, .28) inset;
}
.ed-door-btn.is-alert:hover {
  background: rgba(254, 243, 199, .96);
  color: #78350f;
}
.ed-door-btn.is-alert.is-p0 {
  background: rgba(254, 242, 242, .94);
  color: #991b1b;
  box-shadow: var(--el-1), 0 0 0 1px rgba(220, 38, 38, .28) inset;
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
  transform: translate(-50%, -48%) scale(.96);
  transition: opacity .2s var(--ease), transform .24s cubic-bezier(.22, 1.15, .36, 1);
}
.seat-drawer.is-open {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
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
    radial-gradient(36% 40% at 50% 6%, rgba(56, 189, 248, .26), transparent 70%),
    radial-gradient(34% 38% at 62% 14%, rgba(245, 184, 46, .24), transparent 70%),
    radial-gradient(48% 46% at 86% 18%, rgba(229, 161, 25, .18), transparent 72%),
    radial-gradient(50% 48% at 14% 84%, rgba(56, 189, 248, .18), transparent 72%),
    radial-gradient(circle at 1px 1px, rgba(17, 19, 24, .065) 1px, transparent 0),
    #f1f0ea !important;
  background-size: 100% 100%, 100% 100%, 100% 100%, 100% 100%, 26px 26px, 100% 100% !important;
}
html[data-batolin-surface="overlay"] .top,
html[data-batolin-surface="overlay"] main,
html[data-batolin-surface="overlay"] #palette-backdrop,
html[data-batolin-surface="overlay"] #cmd-palette,
html[data-batolin-surface="overlay"] #drawer-backdrop,
html[data-batolin-surface="overlay"] #seat-drawer,
html[data-batolin-surface="overlay"] #notify-popover,
html[data-batolin-surface="overlay"] #review-popover,
html[data-batolin-surface="overlay"] #history-popover,
html[data-batolin-surface="overlay"] #live-nudge-bar {
  display: none !important;
}
html[data-batolin-surface="overlay"] #proposal-backdrop {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
html[data-batolin-surface="overlay"] body.has-ov-sheet .ov-vessel {
  opacity: 0 !important;
  visibility: hidden !important;
  transition: none !important;
  pointer-events: none !important;
}
html[data-batolin-surface="overlay"] body.has-ov-sheet .ov-toast {
  display: none !important;
}
html[data-batolin-surface="overlay"] .proposal-sheet {
  top: 0;
  left: 0;
  right: 0;
  margin: 0 auto;
  transform: none;
  width: 576px;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 20px);
  border-radius: 0 0 12px 12px;
  padding: 16px 20px 14px;
  gap: 11px;
  background: linear-gradient(
    166deg,
    rgba(255, 255, 255, .90) 0%,
    rgba(248, 252, 255, .84) 52%,
    rgba(255, 251, 240, .86) 100%
  );
  backdrop-filter: blur(34px) saturate(215%) brightness(1.04);
  -webkit-backdrop-filter: blur(34px) saturate(215%) brightness(1.04);
  box-shadow:
    0 14px 34px -12px rgba(2, 132, 199, .14),
    0 18px 42px -16px rgba(17, 19, 24, .20);
}
html[data-batolin-surface="overlay"] body.has-undo-toast .proposal-sheet {
  max-height: calc(100vh - 76px);
}
html[data-batolin-surface="overlay"] .undo-toast {
  bottom: 10px;
  min-width: 0;
  width: min(556px, calc(100vw - 24px));
  padding: 8px 11px 10px;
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
  padding: 0 12px 20px;
  pointer-events: none;
}

.ov-vessel {
  position: relative;
  pointer-events: auto;
  width: 576px;
  max-width: calc(100vw - 24px);
  border-radius: 0 0 12px 12px;
  background: linear-gradient(
    166deg,
    rgba(255, 255, 255, .60) 0%,
    rgba(246, 251, 255, .44) 48%,
    rgba(255, 250, 238, .50) 100%
  );
  backdrop-filter: blur(34px) saturate(215%) brightness(1.04);
  -webkit-backdrop-filter: blur(34px) saturate(215%) brightness(1.04);
  box-shadow:
    0 14px 36px -12px rgba(2, 132, 199, .14),
    0 24px 56px -18px rgba(17, 19, 24, .18);
  overflow: hidden;
  transform-origin: top center;
  will-change: transform, width, opacity;
  transition:
    width .46s cubic-bezier(.22, 1.28, .36, 1),
    border-radius .42s cubic-bezier(.22, 1.28, .36, 1),
    transform .44s cubic-bezier(.22, 1.32, .36, 1),
    opacity .24s var(--ease),
    box-shadow .32s var(--ease);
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
.ov-vessel::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 3;
  background: radial-gradient(
    240px circle at var(--ov-mx, 50%) var(--ov-my, 12%),
    rgba(255, 255, 255, .46) 0%,
    rgba(56, 189, 248, .13) 38%,
    rgba(245, 184, 46, .09) 66%,
    transparent 82%
  );
  opacity: var(--ov-glint, .55);
  transition: opacity .26s var(--ease);
}
.ov-vessel.is-hidden {
  opacity: 0;
  transform: translateY(-104%) scaleX(.86) scaleY(.70);
  pointer-events: none;
}

/* L0.5 Frosted Alabaster Bead & L1 Liquid Flow Pill — ZERO borders, pure ceramic translucency */
.ov-vessel.is-bead,
.ov-vessel.is-pill {
  background: rgba(252, 251, 247, .94);
  backdrop-filter: blur(22px) saturate(150%);
  -webkit-backdrop-filter: blur(22px) saturate(150%);
  border: 0;
  outline: none;
  box-shadow:
    0 10px 26px -6px rgba(17, 19, 24, .14),
    0 16px 32px -12px rgba(245, 184, 46, .20);
  transition:
    width .44s cubic-bezier(.22, 1.24, .36, 1),
    height .38s cubic-bezier(.22, 1.24, .36, 1),
    border-radius .40s cubic-bezier(.22, 1.2, .36, 1),
    transform .44s cubic-bezier(.20, 1.30, .34, 1),
    opacity .26s ease,
    box-shadow .32s ease;
}
.ov-vessel.is-bead::before,
.ov-vessel.is-pill::before {
  opacity: 0;
  height: 0;
}
.ov-vessel.is-bead::after,
.ov-vessel.is-pill::after {
  background: radial-gradient(
    120px circle at var(--ov-mx, 50%) var(--ov-my, 18%),
    rgba(255, 255, 255, .52) 0%,
    rgba(56, 189, 248, .08) 46%,
    transparent 78%
  );
  opacity: .68;
}
.ov-vessel.is-bead {
  width: 44px;
  height: 36px;
  border-radius: 0 0 18px 18px;
  cursor: pointer;
}
.ov-vessel.is-bead.has-multi {
  width: 60px;
}
.ov-vessel.is-bead:hover {
  transform: translateY(1.5px) scaleX(1.04) scaleY(.97);
}
.ov-vessel.is-pill {
  width: 408px;
  height: 44px;
  border-radius: 0 0 16px 16px;
  cursor: pointer;
}
.ov-vessel.is-pill:hover {
  transform: translateY(1px) scaleX(1.01) scaleY(.99);
}

/* Diffused tonal light bloom beneath ceramic droplet (zero outline strokes) */
.ov-vessel.is-bead.tone-question,
.ov-vessel.is-pill.tone-question {
  box-shadow:
    0 10px 26px -6px rgba(245, 184, 46, .30),
    0 16px 32px -12px rgba(17, 19, 24, .16);
}
.ov-vessel.is-bead.tone-alert,
.ov-vessel.is-pill.tone-alert {
  box-shadow:
    0 10px 28px -6px rgba(225, 29, 72, .34),
    0 16px 34px -12px rgba(17, 19, 24, .18);
}
.ov-vessel.is-bead.tone-done,
.ov-vessel.is-pill.tone-done {
  box-shadow:
    0 10px 24px -6px rgba(16, 185, 129, .26),
    0 16px 30px -12px rgba(17, 19, 24, .14);
}
.ov-vessel.is-bead.tone-idle,
.ov-vessel.is-pill.tone-idle {
  box-shadow:
    0 10px 24px -8px rgba(17, 19, 24, .14),
    0 16px 30px -12px rgba(14, 165, 233, .14);
}
.ov-vessel.is-bead.is-p0-pulse,
.ov-vessel.is-pill.is-p0-pulse {
  animation: ovP0LiquidBreath 2.2s ease-in-out infinite;
}
.ov-vessel.is-bead-drop {
  animation: ovBeadDrop .58s cubic-bezier(.20, 1.30, .34, 1) both;
}
.ov-vessel.is-bead-absorb {
  animation: ovBeadAbsorb .36s cubic-bezier(.55, 0, .85, .36) forwards;
}
.ov-vessel.is-squishing {
  transform: translateY(1.5px) scaleX(1.014) scaleY(.986);
}
.ov-vessel.is-summoning {
  animation: ovJellyDrop .58s cubic-bezier(.22, 1, .36, 1) both;
}
.ov-vessel.is-jelly {
  animation: ovJellyPulse .46s cubic-bezier(.22, 1, .36, 1);
}
.ov-vessel.is-summoning::before {
  animation: ovBladeSweep .42s cubic-bezier(.22, 1.24, .36, 1);
}
@keyframes ovBeadDrop {
  0% { opacity: 0; transform: translateY(-22px) scaleX(.58) scaleY(1.38); }
  34% { opacity: 1; transform: translateY(5px) scaleX(.86) scaleY(1.14); }
  58% { transform: translateY(-1px) scaleX(1.08) scaleY(.92); }
  78% { transform: translateY(1.5px) scaleX(.98) scaleY(1.02); }
  100% { opacity: 1; transform: translateY(0) scaleX(1) scaleY(1); }
}
@keyframes ovBeadAbsorb {
  0% { opacity: 1; transform: translateY(0) scaleX(1) scaleY(1); }
  38% { opacity: .94; transform: translateY(3px) scaleX(.92) scaleY(1.08); }
  100% { opacity: 0; transform: translateY(-26px) scaleX(.50) scaleY(1.34); }
}
@keyframes ovP0LiquidBreath {
  0%, 100% {
    box-shadow:
      0 10px 26px -6px rgba(225, 29, 72, .28),
      0 16px 32px -12px rgba(17, 19, 24, .16);
  }
  50% {
    box-shadow:
      0 12px 38px -2px rgba(225, 29, 72, .50),
      0 18px 40px -10px rgba(17, 19, 24, .20);
  }
}
@keyframes ovQuietGlow {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .82; transform: scale(.965); }
}
@keyframes ovRippleOut {
  0% { opacity: .65; transform: scale(.75); stroke-width: 2.2; }
  100% { opacity: 0; transform: scale(1.62); stroke-width: .4; }
}
@keyframes ovJellyDrop {
  0% { opacity: 0; transform: translateY(-26px) scaleX(.84) scaleY(.44); }
  32% { opacity: 1; transform: translateY(4px) scaleX(.958) scaleY(1.062); }
  56% { transform: translateY(-1.5px) scaleX(1.024) scaleY(.976); }
  76% { transform: translateY(.6px) scaleX(.992) scaleY(1.008); }
  100% { opacity: 1; transform: translateY(0) scaleX(1) scaleY(1); }
}
@keyframes ovJellyPulse {
  0% { transform: scaleX(1) scaleY(1); }
  28% { transform: scaleX(1.028) scaleY(.972); }
  58% { transform: scaleX(.988) scaleY(1.014); }
  80% { transform: scaleX(1.006) scaleY(.994); }
  100% { transform: scaleX(1) scaleY(1); }
}
@keyframes ovBladeSweep {
  0% { transform: scaleX(.08); opacity: 1; }
  65% { transform: scaleX(1.03); opacity: 1; }
  100% { transform: scaleX(1); opacity: .95; }
}

/* Unified L0.5 Bead <-> L1 Flow Bar (shared conserved-dot SVG morph node) */
.ov-signal-bar {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  padding: 0 8px;
  cursor: pointer;
  user-select: none;
}
.ov-vessel.is-bead.has-multi .ov-signal-bar {
  padding: 0 9px;
}
.ov-vessel.is-pill .ov-signal-bar {
  padding: 0 9px 0 11px;
}
.ov-morph-badge {
  position: relative;
  flex: none;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
}
.ov-vessel.is-bead.is-resting .ov-morph-badge {
  animation: ovQuietGlow 3.8s ease-in-out infinite;
}
.ov-morph-svg {
  width: 25px;
  height: 25px;
  overflow: visible;
  display: block;
}
.ov-m-ripple {
  fill: none;
  stroke-width: 1.5;
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
}
.ov-m-ring {
  fill: none;
  stroke-width: 2.1;
  stroke-linecap: round;
  stroke-dasharray: 56;
  stroke-dashoffset: 56;
  transform-box: fill-box;
  transform-origin: center;
  opacity: 0;
}
.ov-m-dot {
  transform-box: fill-box;
  transform-origin: center;
  transition:
    cy .34s cubic-bezier(.22, 1.32, .36, 1),
    r .30s cubic-bezier(.22, 1.24, .36, 1),
    fill .24s ease,
    opacity .22s ease;
}
.ov-m-q-hook,
.ov-m-bang-bar,
.ov-m-check {
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0;
}
.ov-m-q-hook {
  stroke-width: 2.3;
  stroke-dasharray: 28;
  stroke-dashoffset: 28;
}
.ov-m-bang-bar {
  stroke-width: 2.5;
  stroke-dasharray: 12;
  stroke-dashoffset: 12;
}
.ov-m-check {
  stroke-width: 2.3;
  stroke-dasharray: 22;
  stroke-dashoffset: 22;
}
.ov-morph-svg[data-phase="ring"] .ov-m-ring {
  opacity: 1;
  stroke-dashoffset: 0;
  transition:
    stroke-dashoffset .30s cubic-bezier(.22, 1, .36, 1),
    opacity .15s ease;
}
.ov-morph-svg[data-phase="ring"] .ov-m-ripple {
  animation: ovRippleOut .54s cubic-bezier(.16, 1, .3, 1) forwards;
}
/* Ring dissolves completely to opacity: 0 once semantic glyph forms — zero residual circle border! */
.ov-morph-svg[data-glyph="question"][data-phase="glyph"] .ov-m-ring,
.ov-morph-svg[data-glyph="alert"][data-phase="glyph"] .ov-m-ring,
.ov-morph-svg[data-glyph="done"][data-phase="glyph"] .ov-m-ring {
  opacity: 0;
  stroke-dashoffset: 0;
  transform: scale(1.15);
  transition: opacity .28s ease, transform .32s ease;
}
.ov-morph-svg[data-glyph="question"][data-phase="glyph"] .ov-m-q-hook {
  opacity: 1;
  stroke-dashoffset: 0;
  transition: stroke-dashoffset .36s cubic-bezier(.22, 1.20, .36, 1), opacity .12s ease;
}
.ov-morph-svg[data-glyph="alert"][data-phase="glyph"] .ov-m-bang-bar {
  opacity: 1;
  stroke-dashoffset: 0;
  transition: stroke-dashoffset .26s cubic-bezier(.22, 1.36, .36, 1), opacity .10s ease;
}
.ov-morph-svg[data-glyph="done"][data-phase="glyph"] .ov-m-check {
  opacity: 1;
  stroke-dashoffset: 0;
  transition: stroke-dashoffset .34s cubic-bezier(.22, 1.18, .36, 1), opacity .12s ease;
}
.ov-bead-count {
  flex: none;
  margin-left: 2px;
  font: 700 11px var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--ink);
  opacity: .92;
}
.ov-vessel.is-pill .ov-bead-count {
  display: none;
}
.ov-pill-content {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  margin-left: 6px;
  opacity: 0;
  transform: translateX(-6px);
  pointer-events: none;
  white-space: nowrap;
  transition:
    opacity .20s ease,
    transform .26s cubic-bezier(.22, 1, .36, 1);
}
.ov-vessel.is-bead .ov-pill-content {
  max-width: 0;
  margin-left: 0;
  overflow: hidden;
}
.ov-vessel.is-pill .ov-pill-content {
  opacity: 1;
  transform: translateX(0);
  pointer-events: auto;
  transition-delay: .10s;
}
.ov-pill-prio {
  padding: 1.5px 5.5px;
  border-radius: 5px;
  font: 700 9.5px var(--mono);
  flex: none;
}
.ov-pill-prio.is-p0 { background: rgba(225, 29, 72, .15); color: #e11d48; }
.ov-pill-prio.is-p1 { background: rgba(245, 184, 46, .24); color: #b45309; }
.ov-pill-prio.is-p2 { background: rgba(14, 165, 233, .14); color: #0369a1; }
.ov-pill-prio.is-ok { background: rgba(16, 185, 129, .16); color: #047857; }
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
  max-width: 170px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ov-pill-seat.is-titled {
  font-family: var(--sans);
  font-weight: 600;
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
  padding: 1.5px 5.5px;
  border-radius: 5px;
  background: rgba(245, 184, 46, .20);
  color: var(--gold-ink);
  font: 700 10px var(--mono);
  flex: none;
}
.ov-pill-act {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: #111318;
  color: #fafaf8;
  font: 600 11px var(--sans);
  cursor: pointer;
  transition: transform .14s ease, filter .14s ease;
}
.ov-pill-act:hover { transform: translateY(-.5px); filter: brightness(1.08); }
.ov-pill-act.is-gold {
  background: linear-gradient(135deg, #f5c142, #e59d14);
  color: #111318;
}
.ov-pill-act.is-red { background: #e11d48; color: #fff; }
.ov-pill-act.is-ok { background: #10b981; color: #fff; }
.ov-pill-later {
  flex: none;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-3);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  display: inline-grid;
  place-items: center;
}
.ov-pill-later:hover { background: rgba(17, 19, 24, .08); color: var(--ink); }
.ov-pill-progress {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 0;
  height: 2px;
  border-radius: 99px;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  transition: opacity .18s ease;
}
.ov-pill-progress.is-running { opacity: 1; }
.ov-pill-progress i {
  display: block;
  width: 100%;
  height: 100%;
  transform-origin: left center;
  background: linear-gradient(90deg, #38bdf8, #f5b82e);
}
.ov-vessel.tone-alert .ov-pill-progress i {
  background: linear-gradient(90deg, #f5b82e, #e11d48);
}
.ov-vessel.tone-done .ov-pill-progress i {
  background: linear-gradient(90deg, #38bdf8, #10b981);
}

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
  background: rgba(255, 255, 255, .44);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .06);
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
  background: rgba(255, 255, 255, .36);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .74), inset 0 0 0 1px rgba(17, 19, 24, .065);
}
.ov-tabs .seg-slider {
  background-color: var(--obsidian);
  background-image: none;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .18), 0 3px 10px -2px rgba(17, 19, 24, .22);
  transition:
    transform .38s cubic-bezier(.24, 1.34, .42, 1),
    width .38s cubic-bezier(.24, 1.34, .42, 1),
    background-color .24s var(--ease),
    box-shadow .24s var(--ease);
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
.ov-tab.is-on { color: #fafaf8; }
.ov-tab.is-on.is-gold-tab { color: #111318; font-weight: 700; }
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

.ov-vessel.is-expanded.is-inspecting {
  width: min(720px, calc(100vw - 24px));
}
.ov-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 360px;
  overflow-y: auto;
  padding: 2px 1px;
}
.ov-list.is-inspecting {
  max-height: none;
  overflow: visible;
  padding: 0;
}
.ov-inspector {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.ov-insp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(17, 19, 24, .06);
}
.ov-insp-head-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.ov-insp-title { font: 700 14px var(--sans); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ov-insp-handle { font: 500 11px var(--mono); color: var(--ink-3); flex: none; }
.ov-insp-acts { display: inline-flex; align-items: center; gap: 5px; flex: none; }
.ov-insp-abort {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  background: rgba(239, 68, 68, .10);
  box-shadow: inset 0 0 0 1px rgba(239, 68, 68, .24);
  font-size: 12px;
  color: #b91c1c;
}
.ov-insp-body {
  display: grid;
  grid-template-columns: minmax(210px, 248px) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 10px;
  min-height: 180px;
  max-height: 340px;
  overflow: hidden;
}
.ov-insp-col {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-height: 0;
  min-width: 0;
  max-height: 340px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, .52);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .06);
}
.ov-insp-col > * { flex-shrink: 0; }
.ov-insp-sec-lbl { font: 700 10px var(--mono); color: var(--ink-3); text-transform: uppercase; letter-spacing: .06em; }
.ov-insp-badges { display: flex; flex-wrap: wrap; gap: 4px; }
.ov-insp-step { display: flex; align-items: flex-start; gap: 5px; font-size: 11.5px; color: var(--ink-2); line-height: 1.38; }
.ov-insp-step.is-done { color: var(--ok); }
.ov-insp-step.is-now { color: var(--blue); font-weight: 600; }
.ov-insp-tx-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(244, 243, 238, .66);
  font-size: 11.5px;
  line-height: 1.42;
  color: var(--ink);
}
.ov-insp-tx-item.is-user { background: rgba(14, 165, 233, .10); }
.ov-insp-tx-item.is-abort { background: rgba(239, 68, 68, .12); color: #b91c1c; }
.ov-insp-tx-item.is-tool { background: rgba(17, 19, 24, .04); color: var(--ink-2); font-family: var(--mono); font-size: 10.5px; }
.ov-insp-tx-meta { font: 700 9.5px var(--mono); color: var(--ink-3); letter-spacing: .04em; }
.ov-inspector.drag-over {
  border-radius: 12px;
  box-shadow: inset 0 0 0 1.5px var(--blue);
  background: rgba(240, 249, 255, .42);
}
.ov-insp-compose-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 4px;
  flex: none;
  position: relative;
  z-index: 2;
}
.ov-insp-attach-tray {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ov-insp-attach-tray[hidden] { display: none; }
.ov-insp-compose {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  position: relative;
  z-index: 2;
}
.ov-insp-attach-btn {
  width: 32px;
  height: 34px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 9px;
  background: rgba(255, 255, 255, .78);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .09);
  color: var(--ink-2);
  cursor: pointer;
}
.ov-insp-attach-btn:hover { background: rgba(255, 255, 255, .96); color: var(--ink); }
.ov-att-saved {
  font: 600 9.5px var(--sans);
  color: #059669;
  background: rgba(16, 185, 129, .12);
  padding: 1px 4px;
  border-radius: 999px;
  flex: none;
}
.ov-insp-input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border: 0;
  border-radius: 9px;
  background: rgba(255, 255, 255, .82);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .09);
  color: var(--ink);
  font: 400 12.5px var(--sans);
  outline: none;
}
.ov-insp-input:focus { box-shadow: inset 0 0 0 1.5px var(--blue); }
.ov-archived-wrap {
  margin-top: 4px;
  padding-top: 6px;
  border-top: 1px dashed rgba(17, 19, 24, .10);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ov-archived-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  align-self: flex-start;
  padding: 3px 8px;
  border: 0;
  border-radius: 7px;
  background: rgba(17, 19, 24, .05);
  color: var(--ink-2);
  font: 600 11px var(--sans);
  cursor: pointer;
}
.ov-archived-toggle:hover { background: rgba(17, 19, 24, .09); color: var(--ink); }
.ov-row.is-archived { opacity: .78; background: rgba(244, 243, 238, .54); }
.ov-row {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 11px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .44);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .74), inset 0 0 0 1px rgba(17, 19, 24, .05);
  transition:
    background .22s var(--ease),
    transform .28s cubic-bezier(.22, 1.28, .36, 1),
    box-shadow .22s var(--ease);
}
.ov-row.is-clickable { cursor: pointer; }
.ov-row:hover, .ov-row.is-kb-focus {
  background: rgba(255, 255, 255, .76);
  box-shadow: var(--el-1);
  transform: translateY(-1px) scaleX(1.005);
}
.ov-row.is-blocker {
  background: rgba(255, 249, 228, .54);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .72), inset 0 0 0 1px rgba(229, 161, 25, .24);
}
.ov-row.is-blocker:hover, .ov-row.is-blocker.is-kb-focus {
  background: rgba(255, 252, 240, .82);
  box-shadow: var(--el-1), inset 0 0 0 1px rgba(229, 161, 25, .38);
}
.ov-row.is-bad {
  background: rgba(255, 238, 238, .56);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .68), inset 0 0 0 1px rgba(220, 38, 38, .22);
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
  max-width: 240px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ov-row-seat.is-titled {
  font-family: var(--sans);
  font-weight: 600;
  font-size: 12.5px;
}
.ov-row-handle {
  font: 500 11px var(--mono);
  color: var(--ink-3);
  flex: none;
}
.ov-row-line {
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: rgba(17, 19, 24, .06);
  color: var(--ink-2);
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
.ov-row-text.is-handle {
  font: 500 11px var(--mono);
  color: var(--ink-3);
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
  white-space: nowrap;
  border: 0;
  border-radius: var(--r);
  background: rgba(255, 255, 255, .44);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .74), inset 0 0 0 1px rgba(17, 19, 24, .06);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
  transition: background .18s var(--ease), color .18s var(--ease), transform .26s cubic-bezier(.22, 1.32, .36, 1), box-shadow .18s var(--ease);
}
.ov-foot-btn:hover { background: rgba(255, 255, 255, .78); color: var(--ink); transform: translateY(-1px) scale(1.02); box-shadow: var(--el-1); }
.ov-foot-btn.is-primary {
  position: relative;
  overflow: hidden;
  background: var(--obsidian);
  color: #fafaf8;
  font-weight: 600;
}
.ov-foot-btn.is-primary::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--prism-sheen);
  opacity: 0;
  transition: opacity .22s var(--ease);
  pointer-events: none;
}
.ov-foot-btn.is-primary:hover::before { opacity: 1; }
.ov-foot-btn.is-primary:hover {
  background: var(--obsidian-hover);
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
  background: rgba(255, 255, 255, .64);
  backdrop-filter: blur(26px) saturate(190%);
  -webkit-backdrop-filter: blur(26px) saturate(190%);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .76), var(--el-2);
  pointer-events: auto;
  z-index: 62;
}
@media (prefers-reduced-motion: reduce) {
  .ov-vessel, .ov-vessel.is-summoning, .ov-vessel.is-jelly, .ov-vessel::before {
    animation: none !important;
    transition: opacity .15s linear !important;
  }
}
.ov-preview-dock span {
  padding: 0 6px;
  font: 600 11px var(--mono);
  color: var(--ink-3);
}

/* =====================================================================
   DAILY-DRIVER UPGRADES: 4s UNDO BUFFER, COLLAB SEARCH, WORKTREE TELEMETRY
   ===================================================================== */
.undo-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 88;
  min-width: 320px;
  max-width: min(520px, calc(100vw - 24px));
  padding: 9px 12px 11px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .96);
  backdrop-filter: blur(22px) saturate(185%);
  -webkit-backdrop-filter: blur(22px) saturate(185%);
  box-shadow: var(--el-3);
  overflow: hidden;
  animation: undoReveal .2s var(--ease);
}
@keyframes undoReveal {
  from { opacity: 0; transform: translate(-50%, 10px); }
  to { opacity: 1; transform: translate(-50%, 0); }
}
.undo-toast[hidden] { display: none; }
.undo-toast-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.undo-toast-msg {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--ink);
}
.undo-toast-msg span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.undo-toast-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.undo-toast-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2.5px;
  background: rgba(15, 23, 42, .06);
}
.undo-toast-fill {
  display: block;
  height: 100%;
  width: 100%;
  transform-origin: left center;
  background: linear-gradient(90deg, #0ea5e9, #f5b82e);
  animation: undoDrain var(--undo-ms, 4000ms) linear forwards;
}
@keyframes undoDrain {
  from { transform: scaleX(1); }
  to { transform: scaleX(0); }
}

.tasks-filter-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.tasks-search-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  border-radius: 10px;
  background: rgba(17, 19, 24, .04);
  color: var(--ink-3);
  transition: background .16s var(--ease), box-shadow .16s var(--ease);
}
.tasks-search-wrap:focus-within {
  background: rgba(255, 255, 255, .96);
  box-shadow: 0 0 0 1.4px rgba(14, 165, 233, .42), 0 4px 12px -6px rgba(14, 165, 233, .18);
  color: var(--ink);
}
.tasks-search-wrap input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  font: 500 12px var(--sans);
  color: var(--ink);
  outline: none;
}
.tasks-status-pills {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: rgba(17, 19, 24, .042);
}
.tasks-st-pill {
  padding: 4px 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-3);
  font: 600 11px var(--sans);
  cursor: pointer;
  transition: background .16s var(--ease), color .14s var(--ease), box-shadow .16s var(--ease);
}
.tasks-st-pill:hover { color: var(--ink); }
.tasks-st-pill.is-on {
  background: #ffffff;
  color: var(--ink);
  box-shadow: 0 1px 3px rgba(17, 19, 24, .08);
}

.drawer-wt-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.drawer-sig-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.sig-badge {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 7px;
  border-radius: 999px;
  font: 500 10.5px var(--sans);
  background: rgba(17, 19, 24, .048);
  color: var(--ink-2);
}
.sig-badge.is-ok { background: rgba(16, 185, 129, .10); color: #047857; }
.sig-badge.is-warn { background: rgba(245, 184, 46, .16); color: var(--gold-ink); }
.sig-badge.is-bad { background: rgba(225, 29, 72, .10); color: #be123c; }
.ide-engaged-tag {
  flex: none;
  white-space: nowrap;
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  height: 19px;
  padding: 0 6px;
  font-size: 10px;
  font-weight: 600;
}
.drawer-wt-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 6px;
  background: rgba(14, 165, 233, .08);
  color: #0369a1;
  font: 600 11px var(--mono);
}
.drawer-wt-pill.is-dirty {
  background: rgba(245, 158, 11, .14);
  color: #92400e;
}
.drawer-cid-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border: 0;
  border-radius: 6px;
  background: rgba(15, 23, 42, .05);
  color: var(--ink-2);
  font: 500 10.5px var(--mono);
  cursor: pointer;
}
.drawer-cid-btn:hover {
  background: rgba(15, 23, 42, .1);
  color: var(--ink);
}
.t-wt-dirty-dot {
  fill: #f59e0b;
  stroke: #ffffff;
  stroke-width: 1;
}

/* L2 Declarative Artifact Capsules (Drawer / Decision Sheet / Overlay -> L3 Preview Studio) */
.drawer-art-sec {
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px dashed rgba(15, 23, 42, .08);
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 100%;
}
.drawer-art-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.drawer-art-summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: 600 11px var(--mono);
  color: var(--ink-2);
}
.drawer-art-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.drawer-art-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 4px 8px;
  border: 0;
  border-radius: 7px;
  background: rgba(2, 132, 199, .08);
  color: #0369a1;
  font: 500 11px var(--mono);
  cursor: pointer;
  transition: background .14s var(--ease), transform .12s var(--ease);
}
.drawer-art-chip:hover {
  background: rgba(2, 132, 199, .15);
  transform: translateY(-1px);
}
.drawer-art-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 168px;
}
.drawer-art-chip.is-video {
  background: rgba(245, 158, 11, .13);
  color: #92400e;
}
.drawer-art-chip.is-video:hover { background: rgba(245, 158, 11, .22); }
.drawer-art-chip.is-html {
  background: rgba(16, 185, 129, .12);
  color: #047857;
}
.drawer-art-chip.is-html:hover { background: rgba(16, 185, 129, .2); }
.dec-ref-chip.is-art {
  background: rgba(2, 132, 199, .1);
  color: #0369a1;
}
.dec-ref-chip.is-art:hover { background: rgba(2, 132, 199, .18); }
.ov-art-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 6px;
  border: 0;
  border-radius: 6px;
  background: rgba(2, 132, 199, .1);
  color: #0369a1;
  font: 600 10.5px var(--mono);
  cursor: pointer;
}
.ov-art-btn:hover { background: rgba(2, 132, 199, .18); }

/* =====================================================================
   WEB APP PROACTIVE NOTIFICATIONS — LIQUID DROP TOP NUDGE & PREFS POPOVER
   ===================================================================== */
.needs-btn.is-pulsing {
  animation: needsPulse 2.4s ease-in-out infinite;
}
.needs-btn.is-alert-tone {
  background: rgba(254, 226, 226, .95);
  color: var(--bad);
  box-shadow: var(--el-1);
}
@keyframes needsPulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(229, 161, 25, .36), var(--el-1); }
  50% { box-shadow: 0 0 0 5px rgba(229, 161, 25, .0), var(--el-1); }
}

.live-nudge-bar {
  position: fixed;
  top: 54px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 66;
  width: min(468px, calc(100vw - 24px));
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px 9px 11px;
  border-radius: 12px 12px 16px 16px;
  background: linear-gradient(
    165deg,
    rgba(255, 255, 255, .92) 0%,
    rgba(246, 251, 255, .84) 55%,
    rgba(255, 250, 238, .90) 100%
  );
  backdrop-filter: blur(28px) saturate(200%);
  -webkit-backdrop-filter: blur(28px) saturate(200%);
  box-shadow:
    0 12px 32px -10px rgba(245, 184, 46, .26),
    0 18px 40px -14px rgba(17, 19, 24, .16);
  overflow: hidden;
  transform-origin: top center;
  animation: liveNudgeDrop .52s cubic-bezier(.20, 1.28, .36, 1) both;
}
.live-nudge-bar[hidden] { display: none; }
.live-nudge-bar.tone-alert {
  box-shadow:
    0 12px 34px -10px rgba(225, 29, 72, .28),
    0 18px 42px -14px rgba(17, 19, 24, .18);
}
.live-nudge-bar.tone-done {
  box-shadow:
    0 12px 30px -10px rgba(16, 185, 129, .24),
    0 18px 38px -14px rgba(17, 19, 24, .14);
}
@keyframes liveNudgeDrop {
  0% { opacity: 0; transform: translateX(-50%) translateY(-18px) scaleX(.76) scaleY(.70); }
  45% { opacity: 1; transform: translateX(-50%) translateY(3px) scaleX(1.03) scaleY(.96); }
  76% { transform: translateX(-50%) translateY(-1px) scaleX(.99) scaleY(1.01); }
  100% { opacity: 1; transform: translateX(-50%) translateY(0) scaleX(1) scaleY(1); }
}

.ln-morph {
  flex: none;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
}
.ln-morph svg { width: 24px; height: 24px; overflow: visible; display: block; }
.ln-m-ring {
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-dasharray: 56;
  stroke-dashoffset: 56;
  animation: lnRingSweep .78s cubic-bezier(.22, 1, .36, 1) forwards;
}
.ln-m-stroke {
  fill: none;
  stroke-width: 2.3;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 32;
  stroke-dashoffset: 32;
  animation: lnGlyphDraw .42s cubic-bezier(.22, 1.24, .36, 1) .28s forwards;
}
.ln-m-dot {
  animation: lnDotSettle .44s cubic-bezier(.22, 1.32, .36, 1) .24s both;
}
.ln-m-dot.is-done-dot {
  animation: lnDotFade .26s ease .26s forwards;
}
@keyframes lnRingSweep {
  0% { stroke-dashoffset: 56; opacity: 0; }
  48% { stroke-dashoffset: 0; opacity: 1; }
  100% { stroke-dashoffset: 0; opacity: 0; }
}
@keyframes lnGlyphDraw {
  from { stroke-dashoffset: 32; opacity: 0; }
  to { stroke-dashoffset: 0; opacity: 1; }
}
@keyframes lnDotSettle {
  0% { transform: translateY(0) scale(1.7); }
  100% { transform: translateY(5px) scale(1); }
}
@keyframes lnDotFade {
  to { opacity: 0; transform: scale(0); }
}

.ln-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ln-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ln-seat { font: 700 11.5px var(--mono); color: var(--ink); flex: none; }
.ln-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ln-sub {
  font-size: 11px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ln-acts {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.ln-drain {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 0;
  height: 2px;
  border-radius: 99px;
  overflow: hidden;
  background: rgba(17, 19, 24, .05);
}
.ln-drain i {
  display: block;
  width: 100%;
  height: 100%;
  transform-origin: left center;
  background: linear-gradient(90deg, #38bdf8, #f5b82e);
  animation: undoDrain var(--ln-ms, 3500ms) linear forwards;
}
.live-nudge-bar:hover .ln-drain i { animation-play-state: paused; }
.live-nudge-bar.tone-alert .ln-drain i { background: linear-gradient(90deg, #f5b82e, #e11d48); }
.live-nudge-bar.tone-done .ln-drain i { background: linear-gradient(90deg, #38bdf8, #10b981); }

.notify-popover {
  position: fixed;
  top: 52px;
  right: 14px;
  z-index: 65;
  width: 288px;
  padding: 13px 14px;
  border-radius: var(--r-lg);
  background: rgba(255, 255, 255, .95);
  backdrop-filter: blur(26px) saturate(185%);
  -webkit-backdrop-filter: blur(26px) saturate(185%);
  box-shadow: var(--el-3);
  display: flex;
  flex-direction: column;
  gap: 10px;
  animation: popReveal .16s var(--ease);
}
.notify-popover[hidden] { display: none; }
.np-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.np-head h3 { font: 700 12px var(--sans); color: var(--ink); }
.np-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 9px;
  border-radius: var(--r);
  background: var(--bg-well);
}
.np-row-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.np-row-title { font-size: 12px; font-weight: 600; color: var(--ink); }
.np-row-sub { font-size: 10.5px; color: var(--ink-3); line-height: 1.35; }
.np-toggle {
  flex: none;
  width: 34px;
  height: 20px;
  padding: 2px;
  border: 0;
  border-radius: 99px;
  background: rgba(17, 19, 24, .16);
  position: relative;
  cursor: pointer;
  transition: background .18s var(--ease);
}
.np-toggle::after {
  content: "";
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, .2);
  transition: transform .18s var(--ease);
}
.np-toggle.is-on { background: var(--obsidian); }
.np-toggle.is-on::after { transform: translateX(14px); }
.np-test-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 2px;
  border-top: 1px solid var(--hair);
}
.np-test-btn {
  flex: 1;
  height: 27px;
  border: 0;
  border-radius: var(--r);
  background: var(--bg-well);
  color: var(--ink-2);
  font: 600 11px var(--sans);
  cursor: pointer;
  transition: background .14s, color .14s;
}
.np-test-btn:hover { background: var(--obsidian); color: #fafaf8; }

/* ================= REVIEW & REJECT INBOX, HISTORY AUDIT & RAPID TRIAGE ================= */
.review-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r);
  background: rgba(16, 185, 129, .14);
  color: #047857;
  font: 700 11.5px var(--mono);
  cursor: pointer;
  transition: background .16s var(--ease), transform .14s var(--ease);
}
.review-btn:hover { background: rgba(16, 185, 129, .22); transform: translateY(-.5px); }
.hdr-btn.has-hist-dot { position: relative; }
.hdr-btn.has-hist-dot::after {
  content: "";
  position: absolute;
  top: 5px;
  right: 5px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--blue);
}

.review-popover,
.history-popover {
  position: fixed;
  top: 56px;
  right: 18px;
  z-index: 64;
  width: min(408px, calc(100vw - 24px));
  max-height: min(520px, calc(100vh - 84px));
  overflow-y: auto;
  padding: 14px 15px;
  border: 0;
  border-radius: 12px;
  background: rgba(252, 251, 247, .96);
  backdrop-filter: blur(26px) saturate(165%);
  -webkit-backdrop-filter: blur(26px) saturate(165%);
  box-shadow: 0 22px 54px -16px rgba(17, 19, 24, .22);
  display: flex;
  flex-direction: column;
  gap: 10px;
  animation: lnDropIn .20s cubic-bezier(.22, 1.18, .36, 1);
}
.review-popover[hidden],
.history-popover[hidden] { display: none; }

.rv-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 11px;
  border-radius: 9px;
  background: rgba(255, 255, 255, .78);
  box-shadow: 0 4px 14px -6px rgba(17, 19, 24, .08);
}
.rv-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.rv-seat { font: 700 12px var(--mono); color: var(--ink); }
.rv-line {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(17, 19, 24, .06);
  font: 600 10px var(--mono);
  color: var(--ink-2);
}
.rv-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1.5px 6px;
  border-radius: 5px;
  background: rgba(14, 165, 233, .11);
  color: #0369a1;
  font: 600 10px var(--mono);
}
.rv-chip.is-ok { background: rgba(16, 185, 129, .14); color: #047857; }
.rv-chip.is-warn { background: rgba(245, 184, 46, .20); color: #9a5b00; }
.rv-title { font-size: 12.5px; font-weight: 700; color: var(--ink); line-height: 1.4; }
.rv-summary { font-size: 11.5px; color: var(--ink-2); line-height: 1.45; }
.rv-acts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 2px; }
.rv-reject-form { display: flex; gap: 6px; padding-top: 4px; }
.rv-reject-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: rgba(17, 19, 24, .05);
  font-size: 12px;
  color: var(--ink);
  outline: none;
}
.rv-reject-input:focus { background: #fff; box-shadow: 0 0 0 2px rgba(225, 29, 72, .22); }
.rv-empty { padding: 18px 8px; text-align: center; font-size: 12px; color: var(--ink-3); }

.hist-snooze-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(245, 184, 46, .16);
  font-size: 11.5px;
  color: #854d0e;
}
.hist-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(255, 255, 255, .74);
  font-size: 11.5px;
}
.hist-time { font: 600 10px var(--mono); color: var(--ink-3); flex: none; }
.hist-tag {
  padding: 1.5px 6px;
  border-radius: 5px;
  font: 700 10px var(--mono);
  flex: none;
}
.hist-tag.is-decide, .hist-tag.is-gov { background: rgba(245, 184, 46, .22); color: #9a5b00; }
.hist-tag.is-review_ok { background: rgba(16, 185, 129, .16); color: #047857; }
.hist-tag.is-review_reject { background: rgba(225, 29, 72, .14); color: #be123c; }
.hist-tag.is-handover, .hist-tag.is-recover { background: rgba(14, 165, 233, .14); color: #0369a1; }
.hist-tag.is-interrupt, .hist-tag.is-snooze { background: rgba(17, 19, 24, .08); color: var(--ink-2); }
.hist-main { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); }

/* Rapid Triage Queue Rail inside Decision Sheet */
.dec-queue-rail {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(17, 19, 24, .04);
  font: 600 11px var(--mono);
  color: var(--ink-2);
}
.dec-q-left { display: inline-flex; align-items: center; gap: 6px; }
.dec-q-dots { display: inline-flex; align-items: center; gap: 4px; }
.dec-q-dot {
  width: 7px;
  height: 7px;
  padding: 0;
  border: 0;
  border-radius: 99px;
  background: rgba(17, 19, 24, .18);
  cursor: pointer;
  transition: width .20s var(--ease), background .20s var(--ease);
}
.dec-q-dot.is-cur { width: 18px; background: var(--obsidian); }
.dec-q-right { display: inline-flex; align-items: center; gap: 6px; }
.dec-ctx-box.is-expanded { max-height: 280px; }

/* Self-Heal Action Strip inside Seat Drawer */
.sd-heal-bar {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid rgba(17, 19, 24, .055);
}
.sd-heal-bar.is-urgent { padding-top: 8px; }
.sd-heal-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: rgba(255, 255, 255, .90);
  color: var(--ink);
  font: 600 11.5px var(--sans);
  cursor: pointer;
  box-shadow: 0 2px 8px -3px rgba(17, 19, 24, .12);
  transition: transform .14s ease, background .14s ease;
}
.sd-heal-btn:hover { transform: translateY(-.5px); background: #fff; }
.sd-heal-btn.is-handover { background: linear-gradient(135deg, #0ea5e9, #38bdf8); color: #fff; }
.sd-heal-btn.is-stop { background: rgba(225, 29, 72, .12); color: #be123c; }
.sd-heal-btn.is-recover { background: rgba(16, 185, 129, .15); color: #047857; }

/* Overlay Magnetic Drop-to-Dispatch Zone & Attachment Tray */
.ov-vessel.is-drop {
  width: 340px;
  height: 56px;
  border-radius: 0 0 18px 18px;
  background: rgba(252, 251, 247, .96);
  backdrop-filter: blur(24px) saturate(160%);
  -webkit-backdrop-filter: blur(24px) saturate(160%);
  border: 0;
  box-shadow:
    0 12px 32px -6px rgba(14, 165, 233, .34),
    0 18px 36px -12px rgba(17, 19, 24, .16);
}
.ov-vessel.is-drop::before { opacity: 0; height: 0; }
.ov-vessel.is-drag-over {
  box-shadow:
    0 14px 36px -4px rgba(14, 165, 233, .42),
    0 20px 42px -12px rgba(245, 184, 46, .28) !important;
}
.ov-drop-zone {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 100%;
  padding: 0 16px;
  color: #0369a1;
  font: 600 12.5px var(--sans);
  white-space: nowrap;
  overflow: hidden;
}
.ov-drop-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ov-drop-zone[hidden] { display: none; }
.ov-attach-tray {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 2px 2px 4px;
}
.ov-attach-tray[hidden] { display: none; }
.ov-att-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 220px;
  padding: 3px 6px;
  border-radius: 7px;
  background: rgba(255, 255, 255, .82);
  font-size: 11px;
  color: var(--ink);
  box-shadow: 0 2px 6px -2px rgba(17, 19, 24, .10);
}
.ov-att-thumb { width: 20px; height: 20px; border-radius: 4px; object-fit: cover; flex: none; }
.ov-att-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.ov-att-meta { font: 500 10px var(--mono); color: var(--ink-3); flex: none; }
.ov-att-rm {
  border: 0;
  background: transparent;
  color: var(--ink-3);
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
}
.ov-att-rm:hover { color: var(--ink); }
.ov-row.is-review { background: rgba(236, 253, 245, .64); }
.ov-row.is-review.is-needs-input { background: rgba(254, 249, 232, .78); }

/* ── Unread Natural Completion Badges (Mint-white subtle resting gradient + corner badge; zero harsh outline!) ── */
.t-node.is-unread-done .t-node-box {
  fill: url(#bat-wash-done-rest);
  stroke: rgba(16, 185, 129, .14);
  stroke-width: 1;
}
.t-node.is-unread-ask .t-node-box {
  fill: url(#bat-wash-ask-rest);
  stroke: rgba(229, 161, 25, .18);
  stroke-width: 1;
}
.t-unread-halo {
  fill: rgba(16, 185, 129, .12);
  animation: bat-unread-pulse 3.2s ease-in-out infinite;
  transform-box: fill-box;
  transform-origin: center;
}
.t-unread-dot {
  fill: #10b981;
  stroke: #ffffff;
  stroke-width: 1.6;
  opacity: .88;
}
.t-unread-ic {
  color: #ffffff;
  stroke: #ffffff;
}
.t-unread-badge.is-ask .t-unread-halo { fill: rgba(229, 161, 25, .24); }
.t-unread-badge.is-ask .t-unread-dot { fill: #e5a119; }
@keyframes bat-unread-pulse {
  0%, 100% { opacity: .35; transform: scale(.94); }
  50% { opacity: .82; transform: scale(1.14); }
}

.ov-unread-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(16, 185, 129, .14);
  color: #047857;
  font: 600 10px/1.3 var(--sans);
  flex: none;
}
.ov-unread-pill.is-ask {
  background: rgba(229, 161, 25, .18);
  color: #9a6700;
}
.ov-review-head-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 6px 6px;
  font-size: 11px;
  color: var(--ink-3);
}
.rv-head-acts {
  display: flex;
  align-items: center;
  gap: 6px;
}
.rv-card.is-completion {
  cursor: pointer;
  transition: background .14s ease, transform .14s ease;
}
.rv-card.is-completion:hover {
  background: rgba(236, 253, 245, .56);
}
.rv-card.is-needs-input {
  border-color: rgba(229, 161, 25, .36);
  background: rgba(254, 249, 232, .42);
}
.rv-meta-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font: 500 10.5px/1.3 var(--mono);
  color: var(--ink-3);
  margin-top: 2px;
}

/* ── Centered Modal & Overlay Top Result Card (本轮结案结果卡) ── */
.drawer-result-sec {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 13px 15px 12px;
  margin-bottom: 10px;
  border-radius: 10px;
  background: linear-gradient(160deg, rgba(236, 253, 245, .74) 0%, rgba(255, 255, 255, .94) 54%);
  box-shadow: 0 0 0 1px rgba(16, 185, 129, .24), 0 6px 18px -12px rgba(16, 185, 129, .26);
}
.drawer-result-sec.is-needs-input {
  background: linear-gradient(160deg, rgba(254, 249, 232, .84) 0%, rgba(255, 255, 255, .95) 54%);
  box-shadow: 0 0 0 1px rgba(229, 161, 25, .32), 0 6px 18px -12px rgba(229, 161, 25, .28);
}
.dr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.dr-head-left {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.dr-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(16, 185, 129, .14);
  color: #047857;
  font: 600 11px/1.35 var(--sans);
}
.drawer-result-sec.is-needs-input .dr-badge,
.ov-insp-result.is-needs-input .dr-badge {
  background: rgba(229, 161, 25, .20);
  color: #9a6700;
}
.dr-meta {
  font: 500 11px/1.3 var(--mono);
  color: var(--ink-3);
}
.dr-prompt {
  font-size: 11.5px;
  color: var(--ink-3);
  padding: 5px 8px;
  border-radius: 6px;
  background: rgba(17, 19, 24, .035);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dr-extras {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 2px;
}
.dr-closure-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid rgba(17, 19, 24, .07);
}
.dr-closure-left, .dr-closure-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.dr-read-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font: 600 11px/1.2 var(--sans);
  color: #047857;
}

.ov-insp-result {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  padding: 10px 12px;
  border-radius: 9px;
  background: linear-gradient(160deg, rgba(236, 253, 245, .78) 0%, rgba(255, 255, 255, .94) 60%);
  box-shadow: 0 0 0 1px rgba(16, 185, 129, .24);
  margin-bottom: 8px;
}
.ov-insp-result.is-needs-input {
  background: linear-gradient(160deg, rgba(254, 249, 232, .84) 0%, rgba(255, 255, 255, .94) 60%);
  box-shadow: 0 0 0 1px rgba(229, 161, 25, .32);
}
.ov-insp-tx-fold {
  border-radius: 8px;
  background: rgba(17, 19, 24, .025);
  padding: 6px 8px;
}
.ov-insp-tx-fold > summary {
  cursor: pointer;
  font: 600 11px/1.4 var(--sans);
  color: var(--ink-2);
  user-select: none;
  list-style: none;
}
.ov-insp-tx-fold > summary::-webkit-details-marker { display: none; }
.ov-insp-tx-fold[open] > summary { margin-bottom: 6px; }

/* ── Pure-DOM Safe Lightweight Markdown Typography ── */
.md-root {
  font-size: 12.5px;
  line-height: 1.62;
  color: var(--ink);
  word-break: break-word;
}
.md-content.is-clamped {
  max-height: 290px;
  overflow: hidden;
  position: relative;
  mask-image: linear-gradient(to bottom, #000 76%, transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, #000 76%, transparent 100%);
}
.md-expand-btn {
  margin-top: 6px;
  border: 0;
  background: rgba(14, 165, 233, .10);
  color: #0369a1;
  font: 600 11px/1.2 var(--sans);
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.md-expand-btn:hover { background: rgba(14, 165, 233, .18); }
.md-h {
  margin: 10px 0 4px;
  font-weight: 700;
  color: var(--ink);
  line-height: 1.35;
}
.md-h:first-child { margin-top: 0; }
.md-h1 { font-size: 14.5px; }
.md-h2 { font-size: 13.5px; }
.md-h3, .md-h4 { font-size: 12.5px; }
.md-p { margin: 0 0 7px; }
.md-p:last-child { margin-bottom: 0; }
.md-ul, .md-ol {
  margin: 4px 0 8px;
  padding-left: 18px;
}
.md-ul li, .md-ol li { margin: 2px 0; }
.md-quote {
  margin: 6px 0;
  padding: 5px 10px;
  border-left: 2.5px solid rgba(14, 165, 233, .55);
  background: rgba(14, 165, 233, .05);
  border-radius: 0 6px 6px 0;
  color: var(--ink-2);
}
.md-hr {
  border: 0;
  border-top: 1px solid rgba(17, 19, 24, .10);
  margin: 8px 0;
}
.md-inline-code {
  font: 500 11.5px/1.35 var(--mono);
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(17, 19, 24, .065);
  color: #0f172a;
}
.md-code-wrap {
  margin: 6px 0 8px;
  border-radius: 8px;
  overflow: hidden;
  background: #141821;
  color: #e2e8f0;
}
.md-code-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px;
  background: rgba(255, 255, 255, .06);
  font: 500 10px/1.2 var(--mono);
  color: #94a3b8;
}
.md-code-copy {
  border: 0;
  background: rgba(255, 255, 255, .10);
  color: #e2e8f0;
  font: 500 10px/1.2 var(--sans);
  padding: 2px 7px;
  border-radius: 4px;
  cursor: pointer;
}
.md-code-copy:hover { background: rgba(255, 255, 255, .20); }
.md-code-copy.is-copied { background: rgba(16, 185, 129, .28); color: #a7f3d0; }
.md-code {
  margin: 0;
  padding: 8px 10px;
  overflow-x: auto;
  font: 400 11px/1.5 var(--mono);
  white-space: pre;
}
.md-table-wrap {
  margin: 6px 0 8px;
  overflow-x: auto;
  border-radius: 7px;
  box-shadow: 0 0 0 1px rgba(17, 19, 24, .09);
}
.md-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
}
.md-table th, .md-table td {
  padding: 5px 8px;
  text-align: left;
  border-bottom: 1px solid rgba(17, 19, 24, .07);
}
.md-table th {
  background: rgba(17, 19, 24, .035);
  font-weight: 600;
}
.md-link {
  color: #0284c7;
  text-decoration: underline;
  text-decoration-color: rgba(2, 132, 199, .36);
  text-underline-offset: 2px;
}
.md-link:hover { color: #0369a1; }
.md-file-chip {
  display: inline-flex;
  align-items: center;
  border: 0;
  padding: 1px 6px;
  margin: 0 1px;
  border-radius: 5px;
  background: rgba(14, 165, 233, .10);
  color: #0369a1;
  font: 500 11px/1.35 var(--mono);
  cursor: pointer;
  vertical-align: baseline;
}
.md-file-chip:hover { background: rgba(14, 165, 233, .18); }
.md-file-chip.is-copied { background: rgba(16, 185, 129, .18); color: #047857; }

/* ── In-Page Artifact Lightbox Modal (Zero Extra Browser Tabs!) ── */
.artifact-backdrop {
  position: fixed;
  inset: 0;
  z-index: 62;
  background: rgba(15, 18, 26, .48);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.artifact-backdrop[hidden] { display: none; }
.artifact-lightbox {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(980px, calc(100vw - 36px));
  height: min(86vh, 760px);
  z-index: 64;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  overflow: hidden;
  background: rgba(250, 249, 246, .97);
  box-shadow: 0 32px 84px -20px rgba(10, 14, 24, .42), inset 0 1px 0 rgba(255, 255, 255, .92);
}
.artifact-lightbox[hidden] { display: none; }
body.has-ov-sheet .artifact-backdrop { display: none !important; }
body.has-ov-sheet .artifact-lightbox {
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  width: min(820px, calc(100vw - 24px));
  height: min(580px, calc(100vh - 24px));
}
.al-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  background: rgba(255, 255, 255, .90);
  border-bottom: 1px solid rgba(17, 19, 24, .08);
  flex: none;
}
.al-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.al-kind-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(14, 165, 233, .12);
  color: #0369a1;
  font: 600 10.5px/1.3 var(--sans);
  flex: none;
}
.al-kind-pill.is-video { background: rgba(245, 158, 11, .16); color: #9a6700; }
.al-kind-pill.is-html { background: rgba(16, 185, 129, .14); color: #047857; }
.al-title {
  font: 600 13px/1.3 var(--sans);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.al-counter {
  font: 500 11px/1 var(--mono);
  color: var(--ink-3);
  flex: none;
}
.al-head-acts {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
  flex-wrap: wrap;
}
.al-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  border-radius: 7px;
  background: rgba(17, 19, 24, .06);
  color: var(--ink-2);
  font: 500 11px/1.2 var(--sans);
  padding: 5px 8px;
  cursor: pointer;
}
.al-btn:hover { background: rgba(17, 19, 24, .11); color: var(--ink); }
.al-btn.is-on { background: var(--ink); color: #ffffff; }
.al-btn:disabled { opacity: .38; cursor: default; }
.al-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 14px;
  background: #f1f0ec;
}
.al-stage.is-dark {
  background: #14171f;
}
.al-stage.is-studio {
  padding: 0;
  overflow: hidden;
}
.al-img {
  display: block;
  border-radius: 8px;
  box-shadow: 0 12px 36px -10px rgba(10, 14, 24, .28);
  cursor: zoom-in;
  transition: transform .16s ease;
}
.al-img.zoom-fit {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.al-img.zoom-100 {
  max-width: none;
  max-height: none;
  cursor: zoom-out;
}
.al-img.zoom-200 {
  max-width: none;
  max-height: none;
  transform: scale(2);
  transform-origin: top left;
  cursor: zoom-out;
}
.al-video {
  max-width: 100%;
  max-height: 100%;
  border-radius: 8px;
  background: #000000;
  box-shadow: 0 12px 36px -10px rgba(10, 14, 24, .34);
}
.al-html-frame {
  border: 0;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 14px 40px -12px rgba(10, 14, 24, .30);
  height: 100%;
  width: 100%;
}
.al-html-frame.vp-tablet { width: min(820px, 100%); }
.al-html-frame.vp-mobile { width: min(390px, 100%); }
.al-studio-frame {
  border: 0;
  width: 100%;
  height: 100%;
  background: #14171f;
}
.al-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  overflow-x: auto;
  background: rgba(255, 255, 255, .92);
  border-top: 1px solid rgba(17, 19, 24, .08);
  flex: none;
}
.al-thumb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  max-width: 190px;
  padding: 4px 8px;
  border-radius: 7px;
  border: 0;
  background: rgba(17, 19, 24, .055);
  color: var(--ink-2);
  font: 500 11px/1.2 var(--sans);
  cursor: pointer;
}
.al-thumb:hover { background: rgba(17, 19, 24, .10); color: var(--ink); }
.al-thumb.is-active {
  background: rgba(14, 165, 233, .16);
  color: #0369a1;
  box-shadow: inset 0 0 0 1.2px rgba(14, 165, 233, .45);
}
.al-thumb-img {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  object-fit: cover;
  flex: none;
}
.al-thumb-lbl {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ov-inline-detail {
  margin-top: 6px;
  padding: 9px 11px;
  border-radius: 9px;
  background: rgba(255, 255, 255, .86);
  box-shadow: inset 0 0 0 1px rgba(17, 19, 24, .08);
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}
.ov-inline-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ov-inline-detail-lbl {
  font: 600 11px/1.3 var(--sans);
  color: var(--ink-2);
}
.ov-inline-detail-body {
  font-size: 12px;
  line-height: 1.55;
}
.ov-inline-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
}
.ov-insp-ask {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(245, 184, 46, .11);
  box-shadow: inset 0 0 0 1px rgba(217, 119, 6, .22);
  max-height: 260px;
  overflow-y: auto;
}
.ov-insp-ask-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ov-insp-ask-head .ov-inline-actions {
  margin-top: 0;
  margin-left: auto;
}

/* ── Inline Horizontal Visual Artifact Carousel (Default Visible, Zero New Pages!) ── */
.art-carousel-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.art-carousel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.art-carousel-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: 600 11px/1.3 var(--sans);
  color: var(--ink-2);
}
.art-carousel {
  display: flex;
  align-items: stretch;
  gap: 8px;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 2px 2px 6px;
  scroll-snap-type: x proximity;
  -webkit-overflow-scrolling: touch;
}
.art-carousel::-webkit-scrollbar { height: 5px; }
.art-carousel::-webkit-scrollbar-thumb {
  background: rgba(17, 19, 24, .18);
  border-radius: 999px;
}
.art-card {
  position: relative;
  flex: none;
  width: 146px;
  height: 102px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  overflow: hidden;
  background: #161a24;
  box-shadow: 0 0 0 1px rgba(17, 19, 24, .10), 0 6px 14px -8px rgba(17, 19, 24, .22);
  cursor: pointer;
  scroll-snap-align: start;
  transition: transform .15s ease, box-shadow .15s ease;
  text-align: left;
}
.art-carousel.is-compact .art-card {
  width: 126px;
  height: 86px;
}
.art-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 0 0 1.5px rgba(14, 165, 233, .55), 0 10px 20px -10px rgba(14, 165, 233, .36);
}
.art-card-img,
.art-card-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.art-card-html {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  background: linear-gradient(145deg, #ecfdf5 0%, #f0f9ff 100%);
  color: #047857;
  font: 600 11px/1.2 var(--sans);
}
.art-card-play {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -62%);
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: rgba(17, 19, 24, .68);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px rgba(0, 0, 0, .32);
  pointer-events: none;
}
.art-card-badge {
  position: absolute;
  top: 5px;
  left: 5px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(17, 19, 24, .66);
  color: #f8fafc;
  font: 600 9px/1.3 var(--mono);
  letter-spacing: .02em;
  pointer-events: none;
}
.art-card-badge.is-video { background: rgba(217, 119, 6, .88); }
.art-card-badge.is-html { background: rgba(5, 150, 105, .86); }
.art-card-cap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 12px 7px 5px;
  background: linear-gradient(to top, rgba(15, 18, 26, .84) 0%, rgba(15, 18, 26, .45) 60%, transparent 100%);
  color: #f8fafc;
  font: 500 10px/1.25 var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
}
.art-card.is-html-card .art-card-cap {
  background: rgba(255, 255, 255, .92);
  color: var(--ink);
  padding: 4px 7px;
  border-top: 1px solid rgba(17, 19, 24, .06);
}
`;

// Anodized Obsidian Solar Chronometer Monogram + Dynamic State Favicons (100% CSP img-src 'self'!)
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
<stop offset="0%" stop-color="#38bdf8"/>
<stop offset="52%" stop-color="#0ea5e9"/>
<stop offset="100%" stop-color="#f5b82e"/>
</linearGradient>
</defs>
<rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#111318"/>
<circle cx="12" cy="12" r="6.5" fill="none" stroke="url(#bg)" stroke-width="1.35" stroke-opacity=".92"/>
<path d="M12 4.2v2.4M12 17.4v2.4M4.2 12h2.4M17.4 12h2.4" stroke="#ffffff" stroke-opacity=".42" stroke-width="1.2" stroke-linecap="round"/>
<circle cx="12" cy="12" r="2.3" fill="url(#bg)"/>
</svg>
`;

const ICON_WORKING = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
<rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#111318"/>
<circle cx="12" cy="12" r="6.8" fill="none" stroke="#38bdf8" stroke-width="2" stroke-dasharray="30 14" stroke-linecap="round"/>
<circle cx="12" cy="12" r="2.4" fill="#0ea5e9"/>
</svg>
`;

const ICON_QUESTION = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
<rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#e5a119"/>
<path d="M9.1 9.5C9.1 6.5 14.9 6.5 14.9 9.5C14.9 11.4 12.6 12 12 13.4" fill="none" stroke="#111318" stroke-width="2.4" stroke-linecap="round"/>
<circle cx="12" cy="17.3" r="1.65" fill="#111318"/>
</svg>
`;

const ICON_ALERT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
<rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#e11d48"/>
<path d="M12 6.5V13.5" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round"/>
<circle cx="12" cy="17.4" r="1.7" fill="#ffffff"/>
</svg>
`;

/** The page and its assets, loaded once from disk. */
export function uiAssets(): ReadonlyMap<string, Asset> {
  const map = new Map<string, Asset>([
    ["", { type: "text/html; charset=utf-8", body: Buffer.from(SHELL) }],
    ["app.css", { type: "text/css; charset=utf-8", body: Buffer.from(STYLE) }],
    ["icon.svg", { type: "image/svg+xml", body: Buffer.from(ICON) }],
    ["icon-working.svg", { type: "image/svg+xml", body: Buffer.from(ICON_WORKING) }],
    ["icon-question.svg", { type: "image/svg+xml", body: Buffer.from(ICON_QUESTION) }],
    ["icon-alert.svg", { type: "image/svg+xml", body: Buffer.from(ICON_ALERT) }],
  ]);
  for (const name of SCRIPTS) {
    map.set(name, {
      type: "text/javascript; charset=utf-8",
      body: readFileSync(new URL(`./page/${name}`, import.meta.url)),
    });
  }
  return map;
}
