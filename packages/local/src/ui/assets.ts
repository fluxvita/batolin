// batolin ui's page assets (spec §4.13 & decision 0034): served under the random prefix without a
// credential, and holding none of batolin's data. The scripts and stylesheet live in page/ next to
// this module and are copied into dist/ on build. Nothing is read by the request's path: the
// server looks names up in this fixed map.

import { readFileSync } from "node:fs";
import type { Asset } from "./server.ts";

const SCRIPTS = [
  "app.js",
  "avatars.js",
  "boot.js",
  "capabilities.js",
  "collab-view.js",
  "collab.js",
  "dom.js",
  "graph.js",
  "icons.js",
  "inbox-sheet.js",
  "model.js",
  "motion.js",
  "notify.js",
  "ops-view.js",
  "overlay.js",
  "overview.js",
  "popovers.js",
  "seat-drawer.js",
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
<button type="button" id="brand-home-btn" class="brand" title="全线总览 (G)" aria-label="全线总览"><img src="icon.svg" alt="" width="20" height="20"><h1>batolin</h1></button>
<span class="top-sep">/</span>
<select id="line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="line-picker-btn" class="line-picker-btn" title="切换当前 line" aria-haspopup="listbox" aria-expanded="false"><span id="line-picker-dot" class="ui-picker-dot"></span><span id="line-picker-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
<div id="line-badges" class="line-badges" aria-label="line 摘要"></div>
</div>
<button type="button" id="entry-plus-btn" class="top-plus-btn" title="入口视图 (⌘.)" aria-label="入口视图" aria-pressed="false"><span class="btn-ic" data-icon="plus"></span></button>
</div>
<nav aria-label="Views" class="views">
<span id="nav-slider" class="nav-slider" aria-hidden="true"></span>
<button type="button" data-view="now" class="selected" title="看板与席位拓扑"><span class="nav-ic" data-icon="canvas"></span><span>看板</span></button>
<button type="button" data-view="collab" title="消息线程"><span class="nav-ic" data-icon="threads"></span><span>线程</span></button>
<button type="button" data-view="dev" title="运行记录、规则、账号与诊断"><span class="nav-ic" data-icon="ops"></span><span>运维</span></button>
</nav>
<div class="top-right">
<button type="button" id="bg-pill" class="bg-pill-btn" title="后台任务摘要" hidden></button>
<button type="button" id="needs-pill" class="needs-btn" title="决策收件箱与待处理席位" hidden></button>
<button type="button" id="history-toggle-btn" class="hdr-btn is-icon-only" title="会话操作记录" aria-label="会话操作记录" aria-expanded="false"><span class="btn-ic" data-icon="clock"></span></button>
<button type="button" id="notify-toggle-btn" class="hdr-btn is-icon-only" title="通知与提醒设置" aria-label="通知与提醒设置" aria-expanded="false"><span class="btn-ic" data-icon="bell"></span></button>
<button type="button" id="quiet-toggle-btn" class="hdr-btn is-icon-only" title="静默模式（仅保留 P0 紧急提醒）" aria-label="静默模式" aria-pressed="false"><span class="btn-ic" data-icon="sleep"></span></button>
<button type="button" id="desk-toggle-btn" class="hdr-btn is-icon-only" title="入口视图 (⌘.)" aria-label="入口视图" hidden><span class="btn-ic" data-icon="desk"></span><span id="desk-toggle-label" class="sr-only">入口</span></button>
<button type="button" id="overview-toggle-btn" class="hdr-btn is-icon-only" title="全线总览 (G)" aria-label="全线总览"><span class="btn-ic" data-icon="orbit"></span><span id="overview-toggle-label" class="sr-only">全线</span></button>
<button type="button" id="quick-dispatch-btn" class="hdr-btn is-gold-soft" title="快速定位席位与 line (⌘K)" aria-label="快速定位"><span class="btn-ic" data-icon="search"></span><kbd>⌘K</kbd></button>
<span id="status" role="status" class="conn" title="本机进程连接状态">…</span>
</div>
</header>
<div id="bg-popover" class="bg-popover" role="dialog" aria-label="后台任务列表" hidden></div>
<div id="history-popover" class="history-popover" role="dialog" aria-label="会话操作记录" hidden></div>
<div id="notify-popover" class="notify-popover" role="dialog" aria-label="通知与提醒设置" hidden></div>
<div id="live-nudge-bar" class="live-nudge-bar" role="status" aria-live="polite" hidden></div>

<main>
<div id="view-now" class="workspace-shell">
<section id="canvas-stage" class="canvas-stage" aria-label="看板画布">
<canvas id="canvas-ambient" class="canvas-ambient" aria-hidden="true"></canvas>

<!-- Entry desk surface -->
<section id="entry-desk" class="entry-desk" aria-label="入口总览" hidden>
<div class="ed-inner">
<div id="entry-presence" class="ed-presence"></div>
<form id="entry-form" class="ed-card">
<div class="ed-input-wrap">
<textarea id="entry-text" rows="2" disabled placeholder="暂不支持从网页向席位发消息（需要「人作为发件方」协议支持）；请从下方进入席位或切换看板。"></textarea>
</div>
<div id="entry-note" class="cmd-note-row"></div>
<div class="ed-foot">
<div class="ed-foot-left">
<button type="button" id="entry-open-board-btn" class="btn-subtle sm"><span>打开看板画布</span></button>
</div>
<button type="submit" id="entry-send-btn" class="btn-gold" disabled title="暂不支持从网页发送消息"><span class="btn-ic" data-icon="send"></span><span>暂不可发送</span></button>
</div>
</form>
<div id="entry-zero-bar" class="ed-zero-bar" hidden></div>
<div id="entry-doorways" class="ed-doorways"></div>
</div>
</section>

<!-- Decision Inbox & Permission Inspector -->
<div id="triage-dock" class="triage-dock" hidden></div>
<div id="perm-inspector" class="perm-inspector" hidden></div>

<!-- Top-Right Canvas Controls -->
<div class="canvas-float-tr">
<div id="lens-switch" class="lens-switch" role="tablist" aria-label="画布视图切换">
<span id="lens-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="lens-flow-btn" class="lens-btn is-on" title="状态与流转视图" aria-label="状态"><span class="btn-ic" data-icon="pulse"></span></button>
<button type="button" id="lens-perm-btn" class="lens-btn" title="规则权限视图 (P)" aria-label="权限"><span class="btn-ic" data-icon="shield"></span></button>
</div>
<div class="canvas-meta" id="canvas-meta"></div>
<div class="canvas-controls">
<button type="button" id="ctrl-rules" class="ctrl-btn is-on" title="显示 / 隐藏规则连线 (L)"><span class="btn-ic" data-icon="layers"></span></button>
<button type="button" id="ctrl-active-only" class="ctrl-btn" title="仅高亮运行中与异常席位"><span class="btn-ic" data-icon="filter"></span></button>
<button type="button" id="ctrl-smart-sort" class="ctrl-btn" title="按紧急度重排席位 (S)"><span class="btn-ic" data-icon="spark"></span></button>
<button type="button" id="ctrl-reset-pos" class="ctrl-btn" title="恢复默认位置" hidden><span class="btn-ic" data-icon="reset-pos"></span></button>
<button type="button" id="ctrl-clear-focus" class="ctrl-btn is-accent" title="清除高亮与筛选 (Esc)" hidden><span class="btn-ic" data-icon="close"></span></button>
</div>
</div>

<!-- Needs-Attention Swimlane -->
<div id="attention-swimlane" class="attn-swimlane" role="region" aria-label="待处理席位与提案" hidden></div>

<!-- Interactive Pan/Zoom Board Viewport -->
<div id="territory-viewport" class="territory-viewport" aria-label="看板视口：拖拽平移，缩放查看席位">
<div id="territory-world" class="territory-world">
<div class="territory-stage-stack">
<div id="territory-graph" class="territory-graph"></div>
<svg id="canvas-fx-layer" class="canvas-fx-layer" aria-hidden="true"></svg>
</div>
</div>
<div id="marquee-box" class="marquee-box" hidden></div>
<div id="canvas-tooltip" class="canvas-tooltip" hidden></div>
</div>

<!-- Multi-Line Constellation Overview -->
<div id="constellation-view" class="constellation-view" hidden>
<div class="const-head">
<div class="const-title"><span class="btn-ic" data-icon="orbit"></span><h2>全线总览</h2></div>
<div class="const-actions">
<button type="button" id="const-exit-btn" class="btn-glass sm" title="返回当前 line (G)"><span class="btn-ic" data-icon="zoom-in"></span><kbd>G</kbd></button>
</div>
</div>
<div id="cosmos-viewport" class="cosmos-viewport" aria-label="全线总览画布">
<div id="cosmos-stage" class="cosmos-stage"></div>
<div id="cosmos-tooltip" class="canvas-tooltip" hidden></div>
</div>
</div>

<!-- Bottom-Left Canvas Tools -->
<div id="canvas-left-dock" class="canvas-left-dock">
<div id="canvas-tools" class="canvas-tools" aria-label="画布工具">
<span id="tool-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="tool-pan-btn" class="zh-btn is-on" title="抓手平移 (H)"><span class="btn-ic" data-icon="hand"></span></button>
<button type="button" id="tool-select-btn" class="zh-btn" title="框选节点 (V)"><span class="btn-ic" data-icon="cursor"></span></button>
</div>
</div>

<!-- Bottom-Center Quick Jump Trigger -->
<button type="button" id="skydive-pill" class="skydive-pill" title="快速定位席位或切换 line (⌘K)">
<span class="sk-dot"></span>
<span class="sk-label">定位 @seat / line…</span>
<kbd class="sk-kbd">⌘K</kbd>
</button>

<!-- Bottom-Right MiniMap & Zoom HUD -->
<div id="canvas-minimap" class="canvas-minimap" aria-label="画布缩略图"></div>
<div id="zoom-hud" class="zoom-hud" aria-label="画布缩放">
<button type="button" id="zoom-out-btn" class="zh-btn" title="缩小 (-)"><span class="btn-ic" data-icon="zoom-out"></span></button>
<button type="button" id="zoom-pct-btn" class="zh-pct" title="重置 100% (0)">100%</button>
<button type="button" id="zoom-in-btn" class="zh-btn" title="放大 (+)"><span class="btn-ic" data-icon="zoom-in"></span></button>
<span class="zh-sep"></span>
<button type="button" id="zoom-fit-btn" class="zh-btn" title="适配视口 (F)"><span class="btn-ic" data-icon="fit"></span></button>
<button type="button" id="zoom-map-btn" class="zh-btn is-on" title="切换缩略图 (M)"><span class="btn-ic" data-icon="map"></span></button>
<button type="button" id="zoom-const-btn" class="zh-btn" title="切换全线总览 (G)"><span class="btn-ic" data-icon="overview"></span></button>
</div>

<!-- Account Quota Rail -->
<div id="account-rail" class="account-rail" aria-label="账号额度" hidden></div>
</section>

<!-- Bottom Thread Timeline -->
<section id="timeline-dock" class="timeline-dock" aria-label="消息线程时间轴">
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
<div id="tl-body" class="tl-body"></div>
</section>
</div>

<div id="view-collab" class="collab" hidden>
<aside class="rail">
<section class="rail-sec rail-threads"><div class="rail-head"><h3>线程</h3></div><div id="tasks-filter-bar" class="tasks-filter-bar"><div class="tasks-search-wrap"><span class="btn-ic" data-icon="search"></span><input id="tasks-search" type="search" autocomplete="off" placeholder="搜索线程、席位…" aria-label="筛选线程"></div><div id="tasks-status-pills" class="tasks-status-pills" role="tablist" aria-label="线程状态筛选"></div></div><p id="tasks-coverage" class="cov-banner" hidden></p><ul id="tasks" class="tasks"></ul></section>
<section class="rail-sec rail-roster"><div class="rail-head"><h3>席位</h3></div><div id="roster" class="roster"></div></section>
</aside>
<section class="thread">
<div id="thread-head" class="thread-headwrap"></div>
<ol id="thread-body" class="timeline"></ol>
<form id="composer" class="composer">
<div class="composer-to"><select id="composer-to" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select><button type="button" id="composer-to-btn" class="ui-picker-btn is-composer" disabled title="暂不支持网页发消息" aria-haspopup="listbox" aria-expanded="false"><span class="btn-ic" data-icon="send"></span><span id="composer-to-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button><span id="composer-mode" class="composer-mode-pill">只读</span><label id="composer-cc-wrap" class="check-pill cc" hidden><input type="checkbox" id="composer-cc" disabled><span>抄送</span></label><label class="check-pill"><input type="checkbox" id="composer-now-mode" disabled><span>now</span></label><div id="composer-risks" class="cmd-risks" hidden></div></div>
<p id="composer-guard" class="cmd-guard" hidden></p>
<textarea id="composer-text" rows="2" disabled placeholder="暂不支持从网页向席位发消息（需要「人作为发件方」协议支持）。"></textarea>
<div class="composer-foot"><p id="composer-note" class="hint"></p><button type="submit" id="composer-send" class="btn-gold sm" disabled title="暂不支持网页发消息"><span class="btn-ic" data-icon="send"></span><span>暂不可发送</span></button></div>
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
<section class="panel dev-prefs"><div class="dev-prefs-left"><h3>会话偏好</h3><span class="btn-ic dev-info-ic" data-icon="info" title="仅存当前标签页会话，不影响本机配置与规则"></span></div><button type="button" id="default-view-btn" class="btn-subtle sm">默认视图：看板</button></section>
<section class="screen log-panel"><div class="screen-head"><h2>Run log</h2>
<form id="log-filter"><input name="seat" autocomplete="off" placeholder="seat" aria-label="seat"><input name="subject" autocomplete="off" placeholder="subject" aria-label="subject"><button type="submit" title="筛选运行记录" aria-label="Filter"><span class="btn-ic" data-icon="filter"></span></button></form></div>
<ul id="log" class="log"></ul><div id="message" class="message"></div></section>
<section class="screen rules-panel"><div class="screen-head"><h2>Rules</h2><div class="rules-actions"><span id="rules-verdict" class="rules-verdict" hidden></span><button type="button" id="rules-check-btn" class="ic-btn sm" title="校验规则 (rules.check)"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="rules-edit-btn" class="ic-btn sm" title="读取并编辑规则 (rules.read / rules.write)"><span class="btn-ic" data-icon="edit"></span></button><button type="button" id="rules-save-btn" class="btn-gold sm" title="写入规则 (rules.write)" hidden><span class="btn-ic" data-icon="save"></span></button><button type="button" id="rules-cancel-btn" class="ic-btn sm" title="取消编辑" hidden><span class="btn-ic" data-icon="close"></span></button></div></div><div id="rules"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>Accounts</h3><div class="card-head-acts"><button id="account-add-btn" type="button" class="ic-btn sm" title="添加账号 (account.add)"><span class="btn-ic" data-icon="plus"></span></button><button id="accounts-again" type="button" class="ic-btn sm" title="刷新账号"><span class="btn-ic" data-icon="refresh"></span></button></div></div><form id="account-add-form" class="acct-add-bar" hidden><select id="acct-add-host" aria-label="host"><option value="claude-code">claude-code</option><option value="dsh">dsh</option><option value="antigravity">antigravity</option></select><input id="acct-add-dir" type="text" placeholder="/path/to/config-dir" autocomplete="off" aria-label="config_dir"><button type="submit" class="btn-gold sm" title="添加账号"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="acct-add-cancel" class="ic-btn sm" title="取消"><span class="btn-ic" data-icon="close"></span></button></form><div id="accounts"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>Doctor</h3><button id="doctor-again" type="button" class="ic-btn sm" title="复查诊断"><span class="btn-ic" data-icon="refresh"></span></button></div><div id="doctor"></div></section>
</div>
</main>

<!-- Cross-Line Quick Jump Palette (⌘K) -->
<div id="palette-backdrop" class="palette-backdrop" hidden></div>
<section id="cmd-palette" class="cmd-palette" role="dialog" aria-label="快速定位席位与 line" hidden>
<form id="now-composer" class="pal-form">
<div class="pal-top">
<div class="pal-top-left">
<select id="pal-line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="pal-line-btn" class="ui-picker-btn is-pal" title="切换当前 line" aria-haspopup="listbox" aria-expanded="false"><span id="pal-line-dot" class="ui-picker-dot"></span><span id="pal-line-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
</div>
<button type="button" id="pal-close-btn" class="ic-btn" title="关闭 (Esc)"><span class="btn-ic" data-icon="close"></span></button>
</div>
<div class="cmd-input-wrap">
<input id="now-text" type="search" autocomplete="off" class="ov-search-input" placeholder="搜索席位或 line（回车打开详情）…">
</div>
<div id="pal-results" class="pal-results"></div>
<div id="now-note-row" class="cmd-note-row"><span id="now-note" class="cmd-note"></span></div>
<div class="pal-foot">
<div class="pal-tools">
<button type="button" id="pal-use-line-btn" class="btn-subtle sm" title="将所选 line 设为本机当前 line (line.use)">设为当前 line</button>
</div>
<div class="pal-submit-wrap">
<button type="submit" id="now-send" class="btn-gold" disabled title="暂不支持从网页发消息"><span class="btn-ic" data-icon="send"></span><span>暂不可发送</span></button>
</div>
</div>
</form>
</section>

<!-- Status Receipt Toast -->
<div id="now-receipt" class="toast-receipt" hidden></div>

<!-- Slide-Over Seat Detail Drawer -->
<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="seat-drawer" class="seat-drawer" role="dialog" aria-label="席位详情" hidden>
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
<button type="button" id="drawer-tab-overview" class="drawer-tab is-on" role="tab" aria-selected="true" title="概览与队列"><span class="btn-ic" data-icon="layers"></span><span>概览与队列</span></button>
<button type="button" id="drawer-tab-transcript" class="drawer-tab" role="tab" aria-selected="false" title="只读会话记录 (seat.transcript.follow)"><span class="btn-ic" data-icon="transcript"></span><span>会话记录</span><span id="drawer-tx-badge" class="drawer-tab-cnt" hidden>0</span></button>
</div>
<div class="drawer-split">
<div id="drawer-overview-pane" class="drawer-pane drawer-pane-left">
<section id="drawer-ephemeral-sec" class="drawer-ephemeral-sec" hidden></section>
<section id="drawer-question-sec" class="drawer-sec is-gold-sec" hidden></section>
<section id="drawer-health-sec" class="drawer-health" hidden></section>
<section id="drawer-bg-sec" class="drawer-sec is-sky-sec" hidden></section>
<section id="drawer-steps-sec" class="drawer-sec" hidden>
<div class="drawer-sec-head"><span class="drawer-subhead">当前步骤</span></div>
<div id="drawer-steps" class="drawer-steps"></div>
</section>
<div class="drawer-sec-head"><span class="drawer-subhead">排队与送达</span><span id="drawer-queue-cnt" class="badge-muted mono">0</span></div>
<ul id="drawer-queue" class="queue"></ul>
<details class="drawer-meta-fold" open>
<summary class="drawer-subhead">状态对象字段</summary>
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
<span id="drawer-tx-scope" class="badge-muted"><span class="btn-ic" data-icon="lock"></span><span>只读</span></span>
</div>
<div id="drawer-tx-notice" class="tx-notice" hidden></div>
<ul id="drawer-tx-list" class="tx-list"></ul>
</div>
</div>
<form id="drawer-composer" class="drawer-composer">
<textarea id="drawer-compose-input" class="drawer-compose-input" rows="2" disabled placeholder="暂不支持从网页向席位发消息。"></textarea>
<div class="drawer-compose-foot">
<div class="drawer-compose-left">
<button type="button" id="drawer-compose-attach" class="btn-subtle sm drawer-compose-attach-btn" disabled><span class="btn-ic" data-icon="paperclip"></span><span>附件</span></button>
<label class="check-inline"><input type="checkbox" id="drawer-compose-now" disabled><span>now</span></label>
<span id="drawer-compose-hint" class="hint">暂不支持从网页向席位发消息</span>
</div>
<button type="submit" id="drawer-compose-send" class="btn-gold sm" disabled><span class="btn-ic" data-icon="send"></span><span>暂不可发送</span></button>
</div>
</form>
</aside>

<!-- 0034 Decision Inbox Confirmation Sheet -->
<div id="proposal-backdrop" class="drawer-backdrop" hidden></div>
<section id="proposal-sheet" class="proposal-sheet" aria-label="提案与设备加入确认" hidden></section>
<section id="overlay-shell" class="overlay-shell" aria-label="桌面悬浮层" hidden></section>
<div id="morph-layer" class="morph-layer" aria-hidden="true"></div>
<div id="ui-menu" class="ui-menu" role="listbox" hidden></div>
<div id="avatar-popover" class="avatar-popover" role="dialog" aria-label="席位图标设置" hidden></div>
<div id="ui-tooltip" class="ui-tooltip" role="tooltip" hidden></div>
</body>
</html>
`;

// Board favicons (same-origin SVG, CSP img-src 'self').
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
    [
      "app.css",
      {
        type: "text/css; charset=utf-8",
        body: readFileSync(new URL("./page/app.css", import.meta.url)),
      },
    ],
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
