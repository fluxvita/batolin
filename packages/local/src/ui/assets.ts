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
  "canvas-camera.js",
  "canvas-shared.js",
  "capabilities.js",
  "collab-view.js",
  "collab.js",
  "constellation-interior.js",
  "constellation.js",
  "dom.js",
  "drawer-compose.js",
  "ending-lines.js",
  "for-you.js",
  "graph.js",
  "host-bridge.js",
  "hub-notices.js",
  "icons.js",
  "inbox-sheet.js",
  "line-describe.js",
  "message-flight.js",
  "model.js",
  "motion.js",
  "not-delivered.js",
  "notify.js",
  "ops-view.js",
  "overlay.js",
  "overview.js",
  "perm-inspector.js",
  "popovers.js",
  "same-seat.js",
  "seat-drawer.js",
  "seat-form.js",
  "seat-rebind.js",
  "stats-view.js",
  "text.js",
  "threads.js",
  "timeline-rail.js",
  "triage-dock.js",
  "wakes.js",
] as const;

const SHELL = `<!doctype html>
<html lang="en">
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
<button type="button" id="brand-home-btn" class="brand" title="All lines overview (G)" aria-label="All lines overview"><img src="icon.svg" alt="" width="20" height="20"><h1>batolin</h1></button>
<span class="top-sep">/</span>
<select id="line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="line-picker-btn" class="line-picker-btn" title="Switch active line" aria-haspopup="listbox" aria-expanded="false"><span id="line-picker-dot" class="ui-picker-dot"></span><span id="line-picker-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
<div id="line-badges" class="line-badges" aria-label="Line summary"></div>
</div>
<button type="button" id="entry-plus-btn" class="top-plus-btn" title="Entry view (⌘.)" aria-label="Entry view" aria-pressed="false"><span class="btn-ic" data-icon="plus"></span></button>
</div>
<nav aria-label="Views" class="views">
<span id="nav-slider" class="nav-slider" aria-hidden="true"></span>
<button type="button" data-view="now" class="selected" title="Board and seat topology"><span class="nav-ic" data-icon="canvas"></span><span>Board</span></button>
<button type="button" data-view="dev" title="Logs, rules, accounts, and doctor"><span class="nav-ic" data-icon="ops"></span><span>Ops</span></button>
</nav>
<div class="top-right">
<button type="button" id="bg-pill" class="bg-pill-btn" title="Background tasks summary" aria-expanded="false" hidden></button>
<button type="button" id="for-you-pill" class="needs-btn is-for-you-pill" title="Messages for you from your sessions" aria-expanded="false" hidden></button>
<button type="button" id="needs-pill" class="needs-btn" title="Decision inbox and seats needing attention" aria-expanded="false" hidden></button>
<button type="button" id="history-toggle-btn" class="hdr-btn is-icon-only" title="Session activity" aria-label="Session activity" aria-expanded="false"><span class="btn-ic" data-icon="clock"></span></button>
<button type="button" id="notify-toggle-btn" class="hdr-btn is-icon-only" title="Notification settings" aria-label="Notification settings" aria-expanded="false"><span class="btn-ic" data-icon="bell"></span></button>
<button type="button" id="quiet-toggle-btn" class="hdr-btn is-icon-only" title="Quiet mode (P0 alerts only)" aria-label="Quiet mode" aria-pressed="false"><span class="btn-ic" data-icon="sleep"></span></button>
<button type="button" id="desk-toggle-btn" class="hdr-btn is-icon-only" title="Entry view (⌘.)" aria-label="Entry view" hidden><span class="btn-ic" data-icon="desk"></span><span id="desk-toggle-label" class="sr-only">Entry</span></button>
<button type="button" id="overview-toggle-btn" class="hdr-btn is-icon-only" title="All lines overview (G)" aria-label="All lines overview"><span class="btn-ic" data-icon="orbit"></span><span id="overview-toggle-label" class="sr-only">All lines</span></button>
<button type="button" id="quick-dispatch-btn" class="hdr-btn is-gold-soft" title="Jump to seat or line (⌘K)" aria-label="Quick jump"><span class="btn-ic" data-icon="search"></span><kbd>⌘K</kbd></button>
<span id="status" role="status" class="conn" title="Local process connection status">…</span>
</div>
</header>
<div id="bg-popover" class="bg-popover" role="dialog" aria-label="Background tasks" hidden></div>
<div id="history-popover" class="history-popover" role="dialog" aria-label="Session activity" hidden></div>
<div id="notify-popover" class="notify-popover" role="dialog" aria-label="Notification settings" hidden></div>
<div id="live-nudge-bar" class="live-nudge-bar" role="status" aria-live="polite" hidden></div>
<div id="desktop-notify-hint" class="desktop-notify-hint" role="region" aria-label="Desktop notifications" hidden></div>

<main>
<div class="top-notes">
<div id="hub-notices" class="hub-notices" role="region" aria-label="Hub notices" hidden></div>
<div id="line-about-bar" class="top-note line-about-bar" role="region" aria-label="Line description" hidden></div>
<div id="ending-lines" class="top-note-list" role="status" hidden></div>
<div id="refused-names" class="top-note is-warn" role="status" hidden></div>
<div id="wakes-note" class="top-note is-warn" role="status" hidden></div>
</div>
<div id="view-now" class="workspace-shell">
<div class="board-stage-row">
<section id="canvas-stage" class="canvas-stage" aria-label="Board canvas">
<canvas id="canvas-ambient" class="canvas-ambient" aria-hidden="true"></canvas>
<div id="blueprint-tide" class="blueprint-tide" aria-hidden="true">
<svg class="bt-defs" width="1" height="1" focusable="false"><defs><filter id="bt-edge-rough" x="-10%" y="-25%" width="120%" height="150%"><feTurbulence type="fractalNoise" baseFrequency="0.018 0.058" numOctaves="3" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="30" xChannelSelector="R" yChannelSelector="G"/></filter><filter id="bt-foam-lace" x="-10%" y="-30%" width="120%" height="160%"><feTurbulence type="fractalNoise" baseFrequency="0.044 0.11" numOctaves="4" seed="19" result="f"/><feDisplacementMap in="SourceGraphic" in2="f" scale="20" xChannelSelector="R" yChannelSelector="G"/></filter><linearGradient id="bt-back-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8" stop-opacity="0.46"/><stop offset="48%" stop-color="#60a5fa" stop-opacity="0.28"/><stop offset="100%" stop-color="#dbeafe" stop-opacity="0"/></linearGradient><linearGradient id="bt-front-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0ea5e9" stop-opacity="0.54"/><stop offset="32%" stop-color="#38bdf8" stop-opacity="0.44"/><stop offset="68%" stop-color="#93c5fd" stop-opacity="0.28"/><stop offset="100%" stop-color="#dbeafe" stop-opacity="0"/></linearGradient></defs></svg>
<div class="bt-wet-afterglow"></div>
<div class="bt-swell-sheet">
<svg class="bt-crest bt-crest-back" viewBox="0 0 1440 180" preserveAspectRatio="none"><path filter="url(#bt-edge-rough)" fill="url(#bt-back-grad)" d="M-40,118 C90,54 190,136 330,72 C460,18 560,126 710,58 C850,12 960,124 1110,64 C1240,14 1340,108 1480,48 L1480,180 L-40,180 Z"></path></svg>
</div>
<div class="bt-sheet">
<svg class="bt-crest bt-crest-front" viewBox="0 0 1440 180" preserveAspectRatio="none"><path filter="url(#bt-edge-rough)" fill="url(#bt-front-grad)" d="M-40,94 C110,148 230,36 380,88 C520,138 640,28 790,82 C930,136 1050,34 1200,86 C1320,128 1400,52 1480,78 L1480,180 L-40,180 Z"></path></svg>
<svg class="bt-crest bt-crest-foam" viewBox="0 0 1440 180" preserveAspectRatio="none"><g filter="url(#bt-foam-lace)"><path class="bt-foam-under" d="M-40,96 C110,150 230,38 380,90 C520,140 640,30 790,84 C930,138 1050,36 1200,88 C1320,130 1400,54 1480,80"></path><path class="bt-foam-main" d="M-40,92 C110,146 230,34 380,86 C520,136 640,26 790,80 C930,134 1050,32 1200,84 C1320,126 1400,50 1480,76"></path><path class="bt-foam-lace-line" d="M20,106 C155,152 255,58 410,104 C555,148 670,48 820,98 C960,146 1085,54 1235,102 C1345,136 1410,72 1460,92"></path><ellipse class="bt-spray" cx="156" cy="96" rx="22" ry="4.5"/><ellipse class="bt-spray" cx="274" cy="48" rx="14" ry="3.5"/><ellipse class="bt-spray" cx="445" cy="92" rx="26" ry="5"/><ellipse class="bt-spray" cx="618" cy="42" rx="18" ry="4"/><ellipse class="bt-spray" cx="765" cy="76" rx="24" ry="4.5"/><ellipse class="bt-spray" cx="955" cy="112" rx="20" ry="4"/><ellipse class="bt-spray" cx="1095" cy="48" rx="16" ry="3.5"/><ellipse class="bt-spray" cx="1295" cy="98" rx="24" ry="4.5"/></g></svg>
<div class="bt-flood-pigment"></div>
<div class="bt-caustic"></div>
<div class="bt-body"></div>
</div>
</div>

<!-- Entry desk surface -->
<section id="entry-desk" class="entry-desk" aria-label="Entry overview" hidden>
<div class="ed-inner">
<div id="entry-presence" class="ed-presence"></div>
<form id="entry-form" class="ed-card">
<div class="ed-input-wrap">
<textarea id="entry-text" rows="2" disabled placeholder="Write to a seat from its details."></textarea>
</div>
<div id="entry-note" class="cmd-note-row"></div>
<div class="ed-foot">
<div class="ed-foot-left">
<button type="button" id="entry-open-board-btn" class="btn-subtle sm"><span>Open board</span></button>
</div>
<button type="submit" id="entry-send-btn" class="btn-gold" disabled title="Write to a seat from its details."><span class="btn-ic" data-icon="send"></span><span>Open a seat</span></button>
</div>
</form>
<div id="entry-zero-bar" class="ed-zero-bar" hidden></div>
<div id="entry-doorways" class="ed-doorways"></div>
</div>
</section>

<!-- Top Canvas HUD Bar (Decision Inbox, Permission Inspector, & Board Controls) -->
<div class="canvas-top-bar">
<div class="canvas-top-left">
<div id="triage-dock" class="triage-dock" hidden></div>
<div id="perm-inspector" class="perm-inspector" hidden></div>
</div>
<div class="canvas-float-tr">
<div id="lens-switch" class="lens-switch is-single-edit" role="group" aria-label="Communication rules view">
<button type="button" id="lens-perm-btn" class="lens-btn is-edit-toggle" title="View communication rules (P)" aria-label="View communication rules" aria-pressed="false"><span class="btn-ic" data-icon="tool"></span></button>
</div>
<div class="canvas-meta" id="canvas-meta"></div>
<div class="canvas-controls">
<button type="button" id="ctrl-rules" class="ctrl-btn is-on" title="Show / hide rule edges (L)"><span class="btn-ic" data-icon="layers"></span></button>
<button type="button" id="ctrl-active-only" class="ctrl-btn" title="Highlight active and abnormal seats only"><span class="btn-ic" data-icon="filter"></span></button>
<button type="button" id="ctrl-smart-sort" class="ctrl-btn" title="Reorder seats by urgency (S)"><span class="btn-ic" data-icon="spark"></span></button>
<button type="button" id="ctrl-reset-pos" class="ctrl-btn" title="Reset layout positions" hidden><span class="btn-ic" data-icon="reset-pos"></span></button>
<button type="button" id="ctrl-clear-focus" class="ctrl-btn is-accent" title="Clear highlight and filter (Esc)" hidden><span class="btn-ic" data-icon="close"></span></button>
<button type="button" id="board-threads-btn" class="btn-subtle sm board-threads-btn" title="Message threads" aria-label="Message threads" aria-expanded="false"><span class="btn-ic" data-icon="threads"></span><span>Threads</span><span id="board-threads-badge" class="btd-pill-cnt" hidden></span></button>
<button type="button" id="new-seat-btn" class="btn-subtle sm" title="New seat"><span class="btn-ic" data-icon="plus"></span><span>New seat</span></button>
</div>
</div>
</div>

<!-- Interactive Pan/Zoom Board Viewport -->
<div id="territory-viewport" class="territory-viewport" aria-label="Board viewport: drag to pan, scroll to zoom" hidden>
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
<div id="constellation-view" class="constellation-view">
<div class="const-head">
<div class="const-title"><span class="btn-ic" data-icon="orbit"></span><h2>All lines</h2></div>
<div class="const-actions">
<button type="button" id="const-exit-btn" class="btn-glass sm" title="Back to active line (G)"><span class="btn-ic" data-icon="zoom-in"></span><kbd>G</kbd></button>
</div>
</div>
<div id="cosmos-viewport" class="cosmos-viewport" aria-label="All lines overview canvas">
<div id="cosmos-stage" class="cosmos-stage"></div>
<div id="cosmos-tooltip" class="canvas-tooltip" hidden></div>
</div>
</div>

<!-- Bottom-Left Canvas Tools -->
<div id="canvas-left-dock" class="canvas-left-dock">
<div id="canvas-tools" class="canvas-tools" aria-label="Canvas tools">
<span id="tool-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="tool-pan-btn" class="zh-btn is-on" title="Pan tool (H)"><span class="btn-ic" data-icon="hand"></span></button>
<button type="button" id="tool-select-btn" class="zh-btn" title="Box select tool (V)"><span class="btn-ic" data-icon="cursor"></span></button>
<button type="button" id="sel-count-badge" class="sel-badge" title="Clear selection (Esc)" hidden></button>
</div>
</div>

<!-- Bottom-Center Quick Jump Trigger -->
<button type="button" id="skydive-pill" class="skydive-pill" title="Jump to seat or switch line (⌘K)">
<span class="sk-dot"></span>
<span class="sk-label">Jump to @seat / line…</span>
<kbd class="sk-kbd">⌘K</kbd>
</button>

<!-- Bottom-Right MiniMap & Zoom HUD -->
<div id="canvas-minimap" class="canvas-minimap" aria-label="Canvas minimap"></div>
<div id="zoom-hud" class="zoom-hud" aria-label="Canvas zoom">
<button type="button" id="zoom-out-btn" class="zh-btn" title="Zoom out (-)"><span class="btn-ic" data-icon="zoom-out"></span></button>
<button type="button" id="zoom-pct-btn" class="zh-pct" title="Reset zoom to 100% (0)">100%</button>
<button type="button" id="zoom-in-btn" class="zh-btn" title="Zoom in (+)"><span class="btn-ic" data-icon="zoom-in"></span></button>
<span class="zh-sep"></span>
<button type="button" id="zoom-fit-btn" class="zh-btn" title="Fit to viewport (F)"><span class="btn-ic" data-icon="fit"></span></button>
<button type="button" id="zoom-map-btn" class="zh-btn is-on" title="Toggle minimap (M)"><span class="btn-ic" data-icon="map"></span></button>
<button type="button" id="zoom-const-btn" class="zh-btn" title="Toggle all lines overview (G)"><span class="btn-ic" data-icon="overview"></span></button>
</div>

<!-- Account Quota Rail -->
<div id="account-rail" class="account-rail" aria-label="Account quotas" hidden></div>
</section>

<!-- Docked Board Threads Drawer -->
<aside id="board-threads-drawer" class="board-threads-drawer" role="region" aria-label="Board threads" data-mobile-pane="list" hidden>
<div id="board-threads-resizer" class="btd-resizer" role="separator" aria-orientation="vertical" aria-label="Resize threads drawer" tabindex="0" title="Drag to resize threads drawer"></div>
<div class="btd-bar">
<div class="btd-bar-left">
<button type="button" id="board-threads-back" class="btn-subtle sm btd-back-btn" title="Back to thread list" aria-label="Back to thread list"><span>← Threads</span></button>
<div class="btd-heading"><span class="btn-ic" data-icon="threads"></span><h3>Threads</h3><span id="board-threads-count" class="badge-muted mono">0</span></div>
</div>
<div class="btd-bar-actions">
<button type="button" id="board-threads-expand" class="btn-subtle sm btd-expand-btn" title="Expand threads across board" aria-pressed="false"><span>Expand</span></button>
<button type="button" id="board-threads-close" class="btn-subtle sm btd-close-btn" title="Close threads and return to board (Esc)" aria-label="Back to board"><span class="btd-close-lbl">Back to board</span><span class="btn-ic" data-icon="close"></span></button>
</div>
</div>
<div class="btd-split">
<aside class="btd-list-pane">
<div id="tasks-filter-bar" class="tasks-filter-bar"><div class="tasks-search-wrap"><span class="btn-ic" data-icon="search"></span><input id="tasks-search" type="search" autocomplete="off" placeholder="Search threads, seats…" aria-label="Filter threads"></div><div id="tasks-status-pills" class="tasks-status-pills" role="tablist" aria-label="Thread status filters"></div></div>
<p id="tasks-coverage" class="cov-banner" hidden></p>
<ul id="tasks" class="tasks"></ul>
</aside>
<section class="thread btd-detail-pane">
<div id="thread-head" class="thread-headwrap"></div>
<div class="thread-stage">
<ol id="thread-body" class="timeline"></ol>
<div id="thread-jump-rail" class="tx-jump-rail" aria-label="Message timeline anchors" hidden></div>
</div>
<div id="btd-context-strip" class="btd-context-strip">
<div id="btd-people-row" class="btd-people-row"><span class="btd-sec-lbl">Participants</span><ul id="participants" class="people is-pills"></ul></div>
<details id="btd-refs-details" class="btd-refs-fold"><summary class="btd-refs-sum"><span>Causal links (refs)</span><span id="btd-refs-badge" class="badge-muted mono" hidden></span></summary><div class="btd-refs-body"><div id="rel-map" class="rel-map"></div><div class="btd-other-wrap"><h4 class="btd-sub-lbl">Other open</h4><ul id="rel-list" class="open-list"></ul></div></div></details>
</div>
<div id="composer" class="btd-guide-bar">
<select id="composer-to" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="composer-to-btn" class="ui-picker-btn is-composer" disabled hidden title="Write to a seat from its details." aria-haspopup="listbox" aria-expanded="false"><span class="btn-ic" data-icon="send"></span><span id="composer-to-label">…</span></button>
<p id="composer-guard" class="cmd-guard" hidden></p>
<div class="btd-guide-foot"><p id="composer-note" class="hint"></p><button type="button" id="composer-send" class="btn-gold sm" disabled hidden title="Write to a seat from its details."><span>Open details</span></button></div>
</div>
</section>
</div>
</aside>
</div>

<!-- Bottom Thread Timeline -->
<section id="timeline-dock" class="timeline-dock is-compact" aria-label="Thread timeline">
<div class="tl-head">
<div class="tl-head-left">
<span class="tl-title-ic" data-icon="timeline"></span>
<div id="tl-filters" class="tl-filters" role="tablist" aria-label="Timeline filters"></div>
<span id="tl-coverage" class="tl-cov" hidden></span>
</div>
<div class="tl-head-right">
<span id="tl-hint" class="tl-hint"></span>
<button type="button" id="tl-toggle-tall" class="btn-subtle sm" title="Switch to taller timeline" aria-pressed="false"><span>Taller</span></button>
<button type="button" id="tl-toggle-size" class="ic-btn sm" title="Expand timeline" aria-label="Expand timeline" aria-expanded="false"><span class="btn-ic" data-icon="chevron-up"></span></button>
</div>
</div>
<div id="tl-body" class="tl-body" hidden></div>
</section>
</div>

<div id="view-dev" class="room dev" hidden>
<section class="panel dev-prefs"><div class="dev-prefs-left"><h3>Session prefs</h3><span class="btn-ic dev-info-ic" data-icon="info" title="Stored in this tab session only; never modifies local config or rules"></span></div><button type="button" id="default-view-btn" class="btn-subtle sm">Default view: Board</button></section>
<section id="stats-panel" class="screen stats-panel" aria-label="Message delivery statistics"><div class="screen-head stats-head"><div class="stats-head-left"><h2>Stats</h2><span id="stats-scope" class="hint stats-scope"></span></div><div class="stats-actions"><div id="stats-windows" class="stats-windows" role="tablist" aria-label="Stats time window"><button type="button" class="btn-subtle sm stats-win-btn" data-stats-win="1h" role="tab" aria-selected="false">1h</button><button type="button" class="btn-subtle sm stats-win-btn is-on" data-stats-win="24h" role="tab" aria-selected="true">24h</button><button type="button" class="btn-subtle sm stats-win-btn" data-stats-win="7d" role="tab" aria-selected="false">7d</button></div><button id="stats-again" type="button" class="ic-btn sm" title="Refresh stats (log.stats)" aria-label="Refresh stats"><span class="btn-ic" data-icon="refresh"></span></button></div></div><div id="stats-body" class="stats-body"></div></section>
<section class="screen log-panel"><div class="screen-head"><h2>Run log</h2>
<form id="log-filter"><input name="seat" autocomplete="off" placeholder="seat" aria-label="seat"><input name="subject" autocomplete="off" placeholder="subject" aria-label="subject"><button type="submit" title="Filter logs" aria-label="Filter"><span class="btn-ic" data-icon="filter"></span></button></form></div>
<ul id="log" class="log"></ul><div id="message" class="message"></div></section>
<section class="screen rules-panel"><div class="screen-head"><h2>Rules</h2><div class="rules-actions"><span id="rules-verdict" class="rules-verdict" hidden></span><button type="button" id="rules-check-btn" class="ic-btn sm" title="Check rules (rules.check)"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="rules-edit-btn" class="ic-btn sm" title="Read and edit rules (rules.read / rules.write)"><span class="btn-ic" data-icon="edit"></span></button><button type="button" id="rules-save-btn" class="btn-gold sm" title="Write rules (rules.write)" hidden><span class="btn-ic" data-icon="save"></span></button><button type="button" id="rules-cancel-btn" class="ic-btn sm" title="Cancel edit" hidden><span class="btn-ic" data-icon="close"></span></button></div></div><div id="rules"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>Accounts</h3><div class="card-head-acts"><button id="account-add-btn" type="button" class="ic-btn sm" title="Add account (account.add)"><span class="btn-ic" data-icon="plus"></span></button><button id="accounts-again" type="button" class="ic-btn sm" title="Refresh accounts"><span class="btn-ic" data-icon="refresh"></span></button></div></div><form id="account-add-form" class="acct-add-bar" hidden><select id="acct-add-host" aria-label="host"><option value="claude-code">claude-code</option><option value="codex">codex</option><option value="dsh">dsh</option><option value="antigravity">antigravity</option></select><input id="acct-add-dir" type="text" placeholder="/path/to/config-dir" autocomplete="off" aria-label="config_dir"><button type="submit" class="btn-gold sm" title="Add account"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="acct-add-cancel" class="ic-btn sm" title="Cancel"><span class="btn-ic" data-icon="close"></span></button></form><div id="accounts"></div></section>
<section class="panel side-sec"><div class="card-head"><h3>Doctor</h3><button id="doctor-again" type="button" class="ic-btn sm" title="Re-run doctor"><span class="btn-ic" data-icon="refresh"></span></button></div><div id="doctor"></div></section>
<section id="hub-notices-panel" class="panel side-sec hub-notices-ops" aria-label="Hub notices history" hidden></section>
</div>
</main>

<!-- Cross-Line Quick Jump Palette (⌘K) -->
<div id="palette-backdrop" class="palette-backdrop" hidden></div>
<section id="cmd-palette" class="cmd-palette" role="dialog" aria-label="Quick jump to seat, thread, or line" hidden>
<form id="now-composer" class="pal-form">
<div class="pal-search-bar">
<span class="pal-search-ic" data-icon="search" aria-hidden="true"></span>
<input id="now-text" type="search" autocomplete="off" class="ov-search-input pal-search-input" placeholder="Jump to @seat, thread, or line across all lines…" aria-label="Search seats, threads, or lines">
<button type="button" id="pal-close-btn" class="ic-btn sm" title="Close (Esc)" aria-label="Close"><span class="btn-ic" data-icon="close"></span></button>
</div>
<div id="pal-results" class="pal-results" role="listbox" aria-label="Matching seats, threads, and lines"></div>
<div id="now-note-row" class="cmd-note-row" hidden><span id="now-note" class="cmd-note"></span></div>
<div class="pal-foot">
<div class="pal-tools">
<select id="pal-line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="pal-line-btn" class="ui-picker-btn is-pal" title="Switch current board line" aria-haspopup="listbox" aria-expanded="false"><span id="pal-line-dot" class="ui-picker-dot"></span><span id="pal-line-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
<button type="button" id="pal-use-line-btn" class="btn-subtle sm" title="Commands without a line in your terminal act on this one" disabled>Make default line</button>
</div>
<div class="pal-kbd-hints" aria-hidden="true">
<span class="pal-hint"><kbd>↑</kbd><kbd>↓</kbd> select</span>
<span class="pal-hint"><kbd>↵</kbd> open</span>
<span class="pal-hint"><kbd>Esc</kbd> close</span>
</div>
</div>
</form>
</section>

<!-- Status Receipt Toast -->
<div id="now-receipt" class="toast-receipt" hidden></div>

<!-- Slide-Over Seat Detail Drawer -->
<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="seat-drawer" class="seat-drawer" role="dialog" aria-label="Seat details" hidden>
<div class="drawer-head">
<div class="drawer-head-info">
<div class="drawer-title-row"><span id="drawer-host-ic" class="drawer-host-ic"></span><h2 id="drawer-seat-name"></h2><span id="drawer-seat-state" class="state-pill"></span></div>
<p id="drawer-seat-sub" class="hint mono"></p>
</div>
<div class="drawer-head-right">
<div id="drawer-actions" class="drawer-actions"></div>
<button type="button" id="drawer-close" class="ic-btn" title="Close (Esc)"><span class="btn-ic" data-icon="close"></span></button>
</div>
</div>
<div id="drawer-tabs" class="drawer-tabs" role="tablist" aria-label="Seat detail tabs">
<span id="drawer-tab-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="drawer-tab-overview" class="drawer-tab is-on" role="tab" aria-selected="true" title="Overview and queue"><span class="btn-ic" data-icon="layers"></span><span>Overview</span></button>
<button type="button" id="drawer-tab-transcript" class="drawer-tab" role="tab" aria-selected="false" title="Read-only transcript (seat.transcript.follow)"><span class="btn-ic" data-icon="transcript"></span><span>Transcript</span><span id="drawer-tx-badge" class="drawer-tab-cnt" hidden>0</span></button>
</div>
<div class="drawer-split">
<div id="drawer-overview-pane" class="drawer-pane drawer-pane-left">
<section id="drawer-describe-sec" class="drawer-sec drawer-describe-sec" hidden></section>
<section id="drawer-ephemeral-sec" class="drawer-ephemeral-sec" hidden></section>
<section id="drawer-question-sec" class="drawer-sec is-gold-sec" hidden></section>
<section id="drawer-health-sec" class="drawer-health" hidden></section>
<section id="drawer-bg-sec" class="drawer-sec is-sky-sec" hidden></section>
<section id="drawer-steps-sec" class="drawer-sec" hidden>
<div class="drawer-sec-head"><span class="drawer-subhead">Current steps</span></div>
<div id="drawer-steps" class="drawer-steps"></div>
</section>
<section id="drawer-stats-sec" class="drawer-sec drawer-stats-sec" hidden></section>
<div class="drawer-sec-head"><span class="drawer-subhead">Queue and delivery</span><span id="drawer-queue-cnt" class="badge-muted mono">0</span></div>
<ul id="drawer-queue" class="queue"></ul>
<section id="drawer-lost" class="drawer-sec" hidden></section>
<details class="drawer-meta-fold" open>
<summary class="drawer-subhead">State object fields</summary>
<dl id="drawer-detail" class="detail"></dl>
</details>
<ul id="drawer-sent-list" class="drawer-sent-list" aria-label="Messages sent from this page" hidden></ul>
</div>
<div id="drawer-transcript-pane" class="drawer-pane drawer-pane-right" hidden>
<section id="drawer-result-sec" class="drawer-result-sec" hidden></section>
<div class="tx-toolbar">
<div id="drawer-tx-filters" class="tx-filters">
<button type="button" class="tx-filter is-on" data-tx-filter="chat" title="Conversation turns"><span class="btn-ic" data-icon="chat"></span><span>Chat</span></button>
<button type="button" class="tx-filter" data-tx-filter="all" title="All entries"><span class="btn-ic" data-icon="layers"></span><span>All</span></button>
<button type="button" class="tx-filter" data-tx-filter="tools" title="Progress and tool calls only"><span class="btn-ic" data-icon="tool"></span><span>Tools</span></button>
</div>
<span id="drawer-tx-scope" class="badge-muted"><span class="btn-ic" data-icon="lock"></span><span>Read-only</span></span>
</div>
<div id="drawer-tx-broken" class="tx-notice is-warn" role="status" hidden></div>
<div id="drawer-tx-notice" class="tx-notice" hidden></div>
<div class="tx-stage">
<ul id="drawer-tx-list" class="tx-list"></ul>
<div id="drawer-tx-rail" class="tx-jump-rail" aria-label="Transcript turn anchors" hidden></div>
</div>
</div>
</div>
<form id="drawer-composer" class="drawer-composer">
<div id="drawer-compose-warn" class="drawer-compose-warn" role="alert" hidden></div>
<p id="drawer-compose-perm-note" class="drawer-compose-perm-note" hidden></p>
<div id="drawer-fanout-bar" class="drawer-compose-tray drawer-fanout-bar" aria-label="Additional recipients" hidden></div>
<div id="drawer-attach-tray" class="drawer-compose-tray" aria-label="Attached plain-text files" hidden></div>
<div id="drawer-ref-popover" class="drawer-ref-popover" role="listbox" aria-label="Seat and message references" hidden></div>
<input type="file" id="drawer-compose-file" multiple hidden>
<textarea id="drawer-compose-input" class="drawer-compose-input" rows="2" placeholder="Write a message to this seat…"></textarea>
<p id="drawer-compose-now-note" class="drawer-compose-now-note" hidden></p>
<p id="drawer-compose-hint" class="hint drawer-compose-hint" hidden></p>
<div class="drawer-compose-foot">
<div class="drawer-compose-left">
<button type="button" id="drawer-compose-attach" class="btn-subtle sm drawer-compose-attach-btn" title="Attach or paste plain-text files" hidden disabled><span class="btn-ic" data-icon="paperclip"></span><span>Attach</span></button>
<button type="button" id="drawer-compose-at" class="btn-subtle sm drawer-compose-attach-btn" title="Also send to other own seats on this line" hidden disabled><span class="btn-ic" data-icon="at"></span><span>Also to…</span></button>
<div id="drawer-compose-delivery" class="drawer-compose-delivery" role="radiogroup" aria-label="Delivery timing">
<label class="radio-inline"><input type="radio" id="drawer-compose-turn" name="drawer-compose-deliver" value="turn" checked><span>When this turn ends</span></label>
<label class="radio-inline"><input type="radio" id="drawer-compose-now" name="drawer-compose-deliver" value="now"><span>Now</span></label>
</div>
</div>
<button type="submit" id="drawer-compose-send" class="btn-gold sm"><span class="btn-ic" data-icon="send"></span><span>Send</span></button>
</div>
</form>
</aside>

<!-- 0034 Decision Inbox Confirmation Sheet -->
<div id="proposal-backdrop" class="drawer-backdrop" hidden></div>
<section id="proposal-sheet" class="proposal-sheet" aria-label="Proposals and device join confirmation" hidden></section>
<!-- 0048 External Link Confirmation Dialog -->
<div id="link-confirm-backdrop" class="drawer-backdrop link-confirm-backdrop" hidden></div>
<section id="link-confirm-sheet" class="link-confirm-sheet" role="dialog" aria-modal="true" aria-label="Open external link" hidden></section>
<!-- 0051 Declare / Remove Seat Dialog -->
<div id="seat-form-backdrop" class="drawer-backdrop seat-form-backdrop" hidden></div>
<section id="seat-form-sheet" class="seat-form-sheet" role="dialog" aria-modal="true" aria-label="Declare or remove seat" hidden></section>
<!-- 0057 Change Seat Session Dialog -->
<div id="seat-rebind-backdrop" class="drawer-backdrop seat-form-backdrop" hidden></div>
<section id="seat-rebind-sheet" class="seat-form-sheet" role="dialog" aria-modal="true" aria-label="Change seat session" hidden></section>
<!-- 0058 Line Name & Description Dialog -->
<div id="line-describe-backdrop" class="drawer-backdrop seat-form-backdrop" hidden></div>
<section id="line-describe-sheet" class="seat-form-sheet" role="dialog" aria-modal="true" aria-label="Line name and description" hidden></section>
<section id="overlay-shell" class="overlay-shell" aria-label="Desktop overlay" hidden></section>
<div id="morph-layer" class="morph-layer" aria-hidden="true"></div>
<div id="ui-menu" class="ui-menu" role="listbox" hidden></div>
<div id="avatar-popover" class="avatar-popover" role="dialog" aria-label="Seat avatar settings" hidden></div>
<div id="ui-tooltip" class="ui-tooltip" role="tooltip" hidden></div>
</body>
</html>
`;

// Board favicons (same-origin SVG, CSP img-src 'self').
export const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
<defs>
  <clipPath id="sq"><path d="M 1024 512 L 1023.86 621.47 L 1023.43 662.52 L 1022.71 693.28 L 1021.7 718.78 L 1020.41 740.92 L 1018.83 760.69 L 1016.95 778.63 L 1014.78 795.11 L 1012.32 810.39 L 1009.56 824.64 L 1006.51 838 L 1003.15 850.57 L 999.49 862.43 L 995.52 873.65 L 991.23 884.28 L 986.64 894.36 L 981.71 903.93 L 976.46 913.02 L 970.88 921.65 L 964.95 929.85 L 958.68 937.64 L 952.04 945.03 L 945.03 952.04 L 937.64 958.68 L 929.85 964.95 L 921.65 970.88 L 913.02 976.46 L 903.93 981.71 L 894.36 986.64 L 884.28 991.23 L 873.65 995.52 L 862.43 999.49 L 850.57 1003.15 L 838 1006.51 L 824.64 1009.56 L 810.39 1012.32 L 795.11 1014.78 L 778.63 1016.95 L 760.69 1018.83 L 740.92 1020.41 L 718.78 1021.7 L 693.28 1022.71 L 662.52 1023.43 L 621.47 1023.86 L 512 1024 L 402.53 1023.86 L 361.48 1023.43 L 330.72 1022.71 L 305.22 1021.7 L 283.08 1020.41 L 263.31 1018.83 L 245.37 1016.95 L 228.89 1014.78 L 213.61 1012.32 L 199.36 1009.56 L 186 1006.51 L 173.43 1003.15 L 161.57 999.49 L 150.35 995.52 L 139.72 991.23 L 129.64 986.64 L 120.07 981.71 L 110.98 976.46 L 102.35 970.88 L 94.15 964.95 L 86.36 958.68 L 78.97 952.04 L 71.96 945.03 L 65.32 937.64 L 59.05 929.85 L 53.12 921.65 L 47.54 913.02 L 42.29 903.93 L 37.36 894.36 L 32.77 884.28 L 28.48 873.65 L 24.51 862.43 L 20.85 850.57 L 17.49 838 L 14.44 824.64 L 11.68 810.39 L 9.22 795.11 L 7.05 778.63 L 5.17 760.69 L 3.59 740.92 L 2.3 718.78 L 1.29 693.28 L 0.57 662.52 L 0.14 621.47 L 0 512 L 0.14 402.53 L 0.57 361.48 L 1.29 330.72 L 2.3 305.22 L 3.59 283.08 L 5.17 263.31 L 7.05 245.37 L 9.22 228.89 L 11.68 213.61 L 14.44 199.36 L 17.49 186 L 20.85 173.43 L 24.51 161.57 L 28.48 150.35 L 32.77 139.72 L 37.36 129.64 L 42.29 120.07 L 47.54 110.98 L 53.12 102.35 L 59.05 94.15 L 65.32 86.36 L 71.96 78.97 L 78.97 71.96 L 86.36 65.32 L 94.15 59.05 L 102.35 53.12 L 110.98 47.54 L 120.07 42.29 L 129.64 37.36 L 139.72 32.77 L 150.35 28.48 L 161.57 24.51 L 173.43 20.85 L 186 17.49 L 199.36 14.44 L 213.61 11.68 L 228.89 9.22 L 245.37 7.05 L 263.31 5.17 L 283.08 3.59 L 305.22 2.3 L 330.72 1.29 L 361.48 0.57 L 402.53 0.14 L 512 0 L 621.47 0.14 L 662.52 0.57 L 693.28 1.29 L 718.78 2.3 L 740.92 3.59 L 760.69 5.17 L 778.63 7.05 L 795.11 9.22 L 810.39 11.68 L 824.64 14.44 L 838 17.49 L 850.57 20.85 L 862.43 24.51 L 873.65 28.48 L 884.28 32.77 L 894.36 37.36 L 903.93 42.29 L 913.02 47.54 L 921.65 53.12 L 929.85 59.05 L 937.64 65.32 L 945.03 71.96 L 952.04 78.97 L 958.68 86.36 L 964.95 94.15 L 970.88 102.35 L 976.46 110.98 L 981.71 120.07 L 986.64 129.64 L 991.23 139.72 L 995.52 150.35 L 999.49 161.57 L 1003.15 173.43 L 1006.51 186 L 1009.56 199.36 L 1012.32 213.61 L 1014.78 228.89 L 1016.95 245.37 L 1018.83 263.31 L 1020.41 283.08 L 1021.7 305.22 L 1022.71 330.72 L 1023.43 361.48 L 1023.86 402.53 Z"/></clipPath>
  <clipPath id="shellClip"><path d="M 959.58 -64.78 L 950.04 -58.41 L 940.62 -51.87 L 931.3 -45.18 L 922.11 -38.34 L 913.03 -31.35 L 904.08 -24.2 L 895.25 -16.91 L 886.55 -9.47 L 877.98 -1.89 L 869.54 5.83 L 861.24 13.68 L 853.07 21.68 L 845.05 29.81 L 837.16 38.07 L 829.42 46.45 L 821.82 54.97 L 814.37 63.61 L 807.07 72.37 L 799.92 81.24 L 792.92 90.24 L 786.08 99.34 L 779.4 108.56 L 772.88 117.89 L 766.51 127.32 L 760.31 136.85 L 754.28 146.48 L 748.4 156.21 L 742.7 166.04 L 737.16 175.95 L 731.8 185.95 L 726.6 196.04 L 721.58 206.21 L 716.73 216.46 L 712.06 226.79 L 707.57 237.19 L 703.25 247.66 L 699.11 258.2 L 695.15 268.8 L 691.37 279.46 L 687.78 290.19 L 684.36 300.96 L 681.13 311.79 L 678.09 322.67 L 675.23 333.59 L 672.55 344.56 L 670.06 355.56 L 667.76 366.61 L 665.64 377.68 L 663.72 388.78 L 661.98 399.92 L 660.43 411.07 L 659.07 422.25 L 657.9 433.44 L 656.91 444.65 L 656.12 455.86 L 655.52 467.09 L 655.1 478.32 L 654.88 489.55 L 654.85 500.78 L 655 512 L 655.34 523.21 L 655.88 534.42 L 656.6 545.61 L 657.51 556.78 L 658.61 567.93 L 659.89 579.05 L 661.36 590.15 L 663.02 601.22 L 664.87 612.25 L 666.9 623.25 L 669.11 634.2 L 671.51 645.12 L 674.09 655.98 L 676.85 666.8 L 679.79 677.57 L 682.92 688.28 L 686.22 698.93 L 689.7 709.52 L 693.36 720.05 L 697.19 730.51 L 701.2 740.9 L 705.38 751.22 L 709.73 761.46 L 714.25 771.62 L 718.94 781.71 L 723.8 791.7 L 728.83 801.61 L 734.02 811.43 L 739.37 821.16 L 744.88 830.79 L 750.56 840.33 L 756.39 849.76 L 762.38 859.09 L 768.52 868.31 L 774.81 877.43 L 781.26 886.44 L 787.85 895.33 L 794.59 904.1 L 801.48 912.76 L 808.5 921.3 L 815.67 929.71 L 822.97 938 L 830.42 946.16 L 837.99 954.2 L 845.7 962.1 L 853.53 969.86 L 861.5 977.49 L 869.58 984.98 L 877.79 992.33 L 886.12 999.54 L 894.57 1006.61 L 903.13 1013.53 L 911.8 1020.3 L 920.59 1026.92 L 929.48 1033.39 L 938.47 1039.71 L 947.57 1045.87 L 956.77 1051.87 L 966.06 1057.72 L 975.44 1063.4 L 1180 1140 L 1180 -116 Z"/></clipPath>
  <linearGradient id="gBase" x1="0.65" y1="0.72" x2="1.0" y2="1.0"><stop offset="0%" stop-color="#F4B14F"/><stop offset="100%" stop-color="#D48129"/></linearGradient>
  <linearGradient id="gD0" x1="0.08" y1="0.15" x2="0.92" y2="0.88"><stop offset="0%" stop-color="#E37D4C"/><stop offset="100%" stop-color="#B5522E"/></linearGradient>
  <linearGradient id="gD1" x1="0.1" y1="0.08" x2="0.88" y2="0.92"><stop offset="0%" stop-color="#BEA890"/><stop offset="100%" stop-color="#6B7482"/></linearGradient>
  <linearGradient id="gD2" x1="0.12" y1="0.12" x2="0.9" y2="0.88"><stop offset="0%" stop-color="#72859D"/><stop offset="100%" stop-color="#44546B"/></linearGradient>
  <linearGradient id="gD3" x1="0.15" y1="0.15" x2="0.88" y2="0.88"><stop offset="0%" stop-color="#4D5F78"/><stop offset="100%" stop-color="#313F54"/></linearGradient>
  <linearGradient id="gSiph" x1="0.80" y1="0.14" x2="0.96" y2="0.86"><stop offset="0%" stop-color="#FFF8E2"/><stop offset="50%" stop-color="#FAEAC0"/><stop offset="100%" stop-color="#EFCF85"/></linearGradient>
</defs>
  <g clip-path="url(#sq)">
    <rect width="1024" height="1024" fill="#1B1E24"/>
    <g clip-path="url(#shellClip)">
      <rect width="1024" height="1024" fill="url(#gBase)"/>
      <circle cx="1015" cy="472" r="448" fill="url(#gD0)"/><circle cx="1075" cy="268" r="402" fill="url(#gD1)"/><circle cx="1142" cy="172" r="326" fill="url(#gD2)"/><circle cx="1186" cy="78" r="246" fill="url(#gD3)"/>
      <path d="M 1092.98 85.03 L 1083.88 90.21 L 1074.91 95.58 L 1066.06 101.15 L 1057.33 106.9 L 1048.73 112.84 L 1040.27 118.96 L 1031.95 125.26 L 1023.76 131.74 L 1015.73 138.39 L 1007.84 145.21 L 1000.1 152.19 L 992.52 159.34 L 985.1 166.65 L 977.84 174.11 L 970.75 181.73 L 963.83 189.49 L 957.07 197.4 L 950.5 205.45 L 944.1 213.64 L 937.89 221.96 L 931.86 230.41 L 926.01 238.98 L 920.35 247.68 L 914.89 256.49 L 909.62 265.42 L 904.55 274.45 L 899.67 283.59 L 895 292.83 L 890.52 302.16 L 886.26 311.58 L 882.2 321.09 L 878.34 330.68 L 874.7 340.35 L 871.27 350.09 L 868.05 359.9 L 865.05 369.78 L 862.26 379.71 L 859.69 389.69 L 857.34 399.73 L 855.2 409.81 L 853.29 419.93 L 851.59 430.08 L 850.12 440.27 L 848.86 450.48 L 847.83 460.71 L 847.02 470.95 L 846.43 481.21 L 846.06 491.47 L 845.92 501.74 L 846 512 L 846.3 522.25 L 846.82 532.49 L 847.57 542.72 L 848.53 552.92 L 849.71 563.09 L 851.12 573.23 L 852.74 583.33 L 854.58 593.4 L 856.63 603.41 L 858.91 613.38 L 861.39 623.29 L 864.09 633.14 L 867 642.92 L 870.12 652.64 L 873.45 662.28 L 876.98 671.85 L 880.72 681.33 L 884.66 690.72 L 888.8 700.03 L 893.14 709.24 L 897.68 718.34 L 902.41 727.35 L 907.33 736.25 L 912.45 745.03 L 917.75 753.7 L 923.23 762.25 L 928.89 770.67 L 934.74 778.97 L 940.76 787.13 L 946.95 795.16 L 953.31 803.05 L 959.84 810.8 L 966.53 818.4 L 973.38 825.85 L 980.39 833.15 L 987.55 840.29 L 994.87 847.28 L 1002.33 854.1 L 1009.93 860.75 L 1017.67 867.24 L 1025.54 873.55 L 1033.55 879.69 L 1041.69 885.66 L 1049.95 891.44 L 1058.33 897.04 L 1066.82 902.46 L 1075.43 907.69 L 1084.14 912.73 L 1092.96 917.58 L 1101.88 922.23" fill="none" stroke="url(#gSiph)" stroke-width="25" stroke-linecap="butt"/>
    </g>
    <path d="M 1021 512 L 1020.86 620.83 L 1020.43 661.63 L 1019.72 692.22 L 1018.72 717.57 L 1017.43 739.58 L 1015.86 759.23 L 1013.99 777.06 L 1011.84 793.45 L 1009.39 808.64 L 1006.65 822.81 L 1003.61 836.09 L 1000.27 848.58 L 996.63 860.38 L 992.68 871.53 L 988.43 882.09 L 983.85 892.12 L 978.96 901.63 L 973.74 910.67 L 968.19 919.25 L 962.3 927.41 L 956.06 935.15 L 949.46 942.5 L 942.5 949.46 L 935.15 956.06 L 927.41 962.3 L 919.25 968.19 L 910.67 973.74 L 901.63 978.96 L 892.12 983.85 L 882.09 988.43 L 871.53 992.68 L 860.38 996.63 L 848.58 1000.27 L 836.09 1003.61 L 822.81 1006.65 L 808.64 1009.39 L 793.45 1011.84 L 777.06 1013.99 L 759.23 1015.86 L 739.58 1017.43 L 717.57 1018.72 L 692.22 1019.72 L 661.63 1020.43 L 620.83 1020.86 L 512 1021 L 403.17 1020.86 L 362.37 1020.43 L 331.78 1019.72 L 306.43 1018.72 L 284.42 1017.43 L 264.77 1015.86 L 246.94 1013.99 L 230.55 1011.84 L 215.36 1009.39 L 201.19 1006.65 L 187.91 1003.61 L 175.42 1000.27 L 163.62 996.63 L 152.47 992.68 L 141.91 988.43 L 131.88 983.85 L 122.37 978.96 L 113.33 973.74 L 104.75 968.19 L 96.59 962.3 L 88.85 956.06 L 81.5 949.46 L 74.54 942.5 L 67.94 935.15 L 61.7 927.41 L 55.81 919.25 L 50.26 910.67 L 45.04 901.63 L 40.15 892.12 L 35.57 882.09 L 31.32 871.53 L 27.37 860.38 L 23.73 848.58 L 20.39 836.09 L 17.35 822.81 L 14.61 808.64 L 12.16 793.45 L 10.01 777.06 L 8.14 759.23 L 6.57 739.58 L 5.28 717.57 L 4.28 692.22 L 3.57 661.63 L 3.14 620.83 L 3 512 L 3.14 403.17 L 3.57 362.37 L 4.28 331.78 L 5.28 306.43 L 6.57 284.42 L 8.14 264.77 L 10.01 246.94 L 12.16 230.55 L 14.61 215.36 L 17.35 201.19 L 20.39 187.91 L 23.73 175.42 L 27.37 163.62 L 31.32 152.47 L 35.57 141.91 L 40.15 131.88 L 45.04 122.37 L 50.26 113.33 L 55.81 104.75 L 61.7 96.59 L 67.94 88.85 L 74.54 81.5 L 81.5 74.54 L 88.85 67.94 L 96.59 61.7 L 104.75 55.81 L 113.33 50.26 L 122.37 45.04 L 131.88 40.15 L 141.91 35.57 L 152.47 31.32 L 163.62 27.37 L 175.42 23.73 L 187.91 20.39 L 201.19 17.35 L 215.36 14.61 L 230.55 12.16 L 246.94 10.01 L 264.77 8.14 L 284.42 6.57 L 306.43 5.28 L 331.78 4.28 L 362.37 3.57 L 403.17 3.14 L 512 3 L 620.83 3.14 L 661.63 3.57 L 692.22 4.28 L 717.57 5.28 L 739.58 6.57 L 759.23 8.14 L 777.06 10.01 L 793.45 12.16 L 808.64 14.61 L 822.81 17.35 L 836.09 20.39 L 848.58 23.73 L 860.38 27.37 L 871.53 31.32 L 882.09 35.57 L 892.12 40.15 L 901.63 45.04 L 910.67 50.26 L 919.25 55.81 L 927.41 61.7 L 935.15 67.94 L 942.5 74.54 L 949.46 81.5 L 956.06 88.85 L 962.3 96.59 L 968.19 104.75 L 973.74 113.33 L 978.96 122.37 L 983.85 131.88 L 988.43 141.91 L 992.68 152.47 L 996.63 163.62 L 1000.27 175.42 L 1003.61 187.91 L 1006.65 201.19 L 1009.39 215.36 L 1011.84 230.55 L 1013.99 246.94 L 1015.86 264.77 L 1017.43 284.42 L 1018.72 306.43 L 1019.72 331.78 L 1020.43 362.37 L 1020.86 403.17 Z" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="4"/>
  </g>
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
