// batolin ui's page assets (spec §4.13 & decision 0034): served under the random prefix without a
// credential, and holding none of batolin's data. The scripts and stylesheet live in page/ next to
// this module and are copied into dist/ on build. Nothing is read by the request's path: the
// server looks names up in this fixed map.

import { readFileSync } from "node:fs";
import type { Asset } from "./server.ts";

const SCRIPTS = [
  "app.js",
  "avatars.js",
  "board-edges.js",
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
  "hub-notices.js",
  "i18n.js",
  "icons.js",
  "inbox-sheet.js",
  "line-describe.js",
  "line-rail.js",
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
  "words-board.js",
  "words-chrome.js",
  "words-foryou.js",
  "words-seat.js",
  "work-hours.js",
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
<button type="button" id="brand-home-btn" class="brand" title="All lines overview (G)" data-i18n-title="shell.titleAllLinesG" aria-label="All lines overview" data-i18n-aria="shell.ariaAllLinesOverview"><img src="icon.svg" alt="" width="20" height="20"><h1>batolin</h1></button>
<span class="top-sep">/</span>
<select id="line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="line-picker-btn" class="line-picker-btn" title="Switch active line" data-i18n-title="shell.titleSwitchLine" aria-haspopup="listbox" aria-expanded="false"><span id="line-picker-dot" class="ui-picker-dot"></span><span id="line-picker-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
<div id="line-badges" class="line-badges" aria-label="Line summary" data-i18n-aria="shell.ariaLineSummary"></div>
</div>
<button type="button" id="entry-plus-btn" class="top-plus-btn" title="Entry view (⌘.)" data-i18n-title="shell.titleEntryView" aria-label="Entry view" data-i18n-aria="shell.ariaEntryView" aria-pressed="false"><span class="btn-ic" data-icon="plus"></span></button>
</div>
<nav aria-label="Views" data-i18n-aria="shell.ariaViews" class="views">
<span id="nav-slider" class="nav-slider" aria-hidden="true"></span>
<button type="button" data-view="now" class="selected" title="Board and seat topology" data-i18n-title="shell.titleBoardTopology"><span class="nav-ic" data-icon="canvas"></span><span data-i18n="shell.navBoard">Board</span></button>
<button type="button" data-view="dev" title="Logs, rules, accounts, and doctor" data-i18n-title="shell.titleOps"><span class="nav-ic" data-icon="ops"></span><span data-i18n="shell.navOps">Ops</span></button>
</nav>
<div class="top-right">
<button type="button" id="hub-notices-pill" class="needs-btn is-hub-notice-pill" title="Hub notices" data-i18n-title="shell.titleHubNotices" aria-expanded="false" hidden></button>
<button type="button" id="bg-pill" class="bg-pill-btn" title="Background tasks summary" data-i18n-title="shell.titleBgTasks" aria-expanded="false" hidden></button>
<button type="button" id="for-you-pill" class="needs-btn is-for-you-pill" title="Messages for you from your sessions" data-i18n-title="shell.titleForYou" aria-expanded="false" hidden></button>
<button type="button" id="needs-pill" class="needs-btn" title="Decision inbox and seats needing attention" data-i18n-title="shell.titleDecisionInbox" aria-expanded="false" hidden></button>
<button type="button" id="hours-btn" class="hdr-btn is-icon-only hours-btn is-calm" title="Work hours" data-i18n-title="shell.titleWorkHours" aria-label="Work hours" data-i18n-aria="shell.ariaWorkHours" aria-expanded="false" hidden></button>
<button type="button" id="history-toggle-btn" class="hdr-btn is-icon-only" title="Session activity" data-i18n-title="shell.titleSessionActivity" aria-label="Session activity" data-i18n-aria="shell.ariaSessionActivity" aria-expanded="false"><span class="btn-ic" data-icon="clock"></span></button>
<button type="button" id="notify-toggle-btn" class="hdr-btn is-icon-only" title="Notification settings" data-i18n-title="shell.titleNotifySettings" aria-label="Notification settings" data-i18n-aria="shell.ariaNotifySettings" aria-expanded="false"><span class="btn-ic" data-icon="bell"></span></button>
<button type="button" id="quiet-toggle-btn" class="hdr-btn is-icon-only" title="Quiet mode (P0 alerts only)" data-i18n-title="shell.titleQuietMode" aria-label="Quiet mode" data-i18n-aria="shell.ariaQuietMode" aria-pressed="false"><span class="btn-ic" data-icon="sleep"></span></button>
<button type="button" id="desk-toggle-btn" class="hdr-btn is-icon-only" title="Entry view (⌘.)" data-i18n-title="shell.titleEntryView" aria-label="Entry view" data-i18n-aria="shell.ariaEntryView" hidden><span class="btn-ic" data-icon="desk"></span><span id="desk-toggle-label" class="sr-only" data-i18n="shell.entry">Entry</span></button>
<button type="button" id="overview-toggle-btn" class="hdr-btn is-icon-only" title="All lines overview (G)" data-i18n-title="shell.titleAllLinesG" aria-label="All lines overview" data-i18n-aria="shell.ariaAllLinesOverview"><span class="btn-ic" data-icon="orbit"></span><span id="overview-toggle-label" class="sr-only" data-i18n="shell.allLines">All lines</span></button>
<button type="button" id="quick-dispatch-btn" class="hdr-btn is-gold-soft" title="Jump to seat or line (⌘K)" data-i18n-title="shell.titleJumpK" aria-label="Quick jump" data-i18n-aria="shell.ariaQuickJump"><span class="btn-ic" data-icon="search"></span><kbd>⌘K</kbd></button>
<span id="status" role="status" class="conn" title="Local process connection status" data-i18n-title="shell.titleConnection">…</span>
</div>
</header>
<div id="bg-popover" class="bg-popover" role="dialog" aria-label="Background tasks" data-i18n-aria="shell.ariaBgTasks" hidden></div>
<div id="history-popover" class="history-popover" role="dialog" aria-label="Session activity" data-i18n-aria="shell.ariaSessionActivity" hidden></div>
<div id="notify-popover" class="notify-popover" role="dialog" aria-label="Notification settings" data-i18n-aria="shell.ariaNotifySettings" hidden></div>
<div id="hours-popover" class="hours-popover" role="dialog" aria-label="Work hours" data-i18n-aria="shell.ariaWorkHours" hidden></div>
<div id="live-nudge-bar" class="live-nudge-bar" role="status" aria-live="polite" hidden></div>
<div id="desktop-notify-hint" class="desktop-notify-hint" role="region" aria-label="Desktop notifications" data-i18n-aria="shell.ariaDesktopNotify" hidden></div>

<main>
<div class="top-notes">
<div id="hub-notices" class="hub-notices" role="region" aria-label="Hub notices" data-i18n-aria="shell.ariaHubNotices" hidden></div>
<div id="line-about-bar" class="top-note line-about-bar" role="region" aria-label="Line description" data-i18n-aria="shell.ariaLineDescription" hidden></div>
<div id="ending-lines" class="top-note-list" role="status" hidden></div>
<div id="refused-names" class="top-note is-warn" role="status" hidden></div>
<div id="wakes-note" class="top-note is-warn" role="status" hidden></div>
</div>
<div id="view-now" class="workspace-shell">
<div class="board-stage-row">
<section id="canvas-stage" class="canvas-stage" aria-label="Board canvas" data-i18n-aria="shell.ariaBoardCanvas">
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
<section id="entry-desk" class="entry-desk" aria-label="Entry overview" data-i18n-aria="shell.ariaEntryOverview" hidden>
<div class="ed-inner">
<div id="entry-presence" class="ed-presence"></div>
<form id="entry-form" class="ed-card">
<div class="ed-input-wrap">
<textarea id="entry-text" rows="2" disabled placeholder="Write to a seat from its details." data-i18n-placeholder="shell.phWriteFromDetails"></textarea>
</div>
<div id="entry-note" class="cmd-note-row"></div>
<div class="ed-foot">
<div class="ed-foot-left">
<button type="button" id="entry-open-board-btn" class="btn-subtle sm"><span data-i18n="shell.openBoard">Open board</span></button>
</div>
<button type="submit" id="entry-send-btn" class="btn-gold" disabled title="Write to a seat from its details." data-i18n-title="shell.phWriteFromDetails"><span class="btn-ic" data-icon="send"></span><span data-i18n="shell.openSeat">Open a seat</span></button>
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
<div id="lens-switch" class="lens-switch is-single-edit" role="group" aria-label="Communication rules view" data-i18n-aria="shell.ariaCommRulesView">
<button type="button" id="lens-perm-btn" class="lens-btn is-edit-toggle" title="View communication rules (P)" data-i18n-title="shell.titleViewRules" aria-label="View communication rules" data-i18n-aria="shell.ariaViewCommRules" aria-pressed="false"><span class="btn-ic" data-icon="tool"></span></button>
</div>
<div class="canvas-meta" id="canvas-meta"></div>
<div class="canvas-controls">
<button type="button" id="ctrl-rules" class="ctrl-btn is-on" title="Show / hide rule edges (L)" data-i18n-title="shell.titleToggleRuleEdges"><span class="btn-ic" data-icon="layers"></span></button>
<button type="button" id="ctrl-active-only" class="ctrl-btn" title="Highlight active and abnormal seats only" data-i18n-title="shell.titleHighlightAbnormal"><span class="btn-ic" data-icon="filter"></span></button>
<button type="button" id="ctrl-smart-sort" class="ctrl-btn" title="Reorder seats by urgency (S)" data-i18n-title="shell.titleReorderUrgency"><span class="btn-ic" data-icon="spark"></span></button>
<button type="button" id="ctrl-reset-pos" class="ctrl-btn" title="Reset layout positions" data-i18n-title="shell.titleResetLayout" hidden><span class="btn-ic" data-icon="reset-pos"></span></button>
<button type="button" id="ctrl-clear-focus" class="ctrl-btn is-accent" title="Clear highlight and filter (Esc)" data-i18n-title="shell.titleClearHighlight" hidden><span class="btn-ic" data-icon="close"></span></button>
<button type="button" id="board-threads-btn" class="btn-subtle sm board-threads-btn" title="Message threads" data-i18n-title="shell.titleMessageThreads" aria-label="Message threads" data-i18n-aria="shell.ariaMessageThreads" aria-expanded="false"><span class="btn-ic" data-icon="threads"></span><span data-i18n="shell.navThreads">Threads</span><span id="board-threads-badge" class="btd-pill-cnt" hidden></span></button>
<button type="button" id="new-seat-btn" class="btn-subtle sm" title="New seat" data-i18n-title="shell.newSeat"><span class="btn-ic" data-icon="plus"></span><span data-i18n="shell.newSeat">New seat</span></button>
</div>
</div>
</div>

<!-- Full-Height Borderless Left Line-Relation Rail -->
<aside id="line-rail" class="line-rail" aria-label="Line relationships and quick switch" data-i18n-aria="shell.ariaLineRelationships" hidden></aside>
<div id="line-rail-popover" class="line-rail-popover" role="tooltip" hidden></div>
<div id="rail-scan-beam" class="rail-scan-beam" aria-hidden="true"></div>
<div id="spatial-flight-layer" class="spatial-flight-layer" aria-hidden="true" hidden></div>

<!-- Interactive Pan/Zoom Board Viewport -->
<div id="territory-viewport" class="territory-viewport" aria-label="Board viewport: drag to pan, scroll to zoom" data-i18n-aria="shell.ariaBoardViewport" hidden>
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
<div class="const-title"><span class="btn-ic" data-icon="orbit"></span><h2 data-i18n="shell.allLines">All lines</h2></div>
<div class="const-actions">
<button type="button" id="const-exit-btn" class="btn-glass sm" title="Back to active line (G)" data-i18n-title="shell.titleBackActiveLine"><span class="btn-ic" data-icon="zoom-in"></span><kbd>G</kbd></button>
</div>
</div>
<div id="cosmos-viewport" class="cosmos-viewport" aria-label="All lines overview canvas" data-i18n-aria="shell.ariaAllLinesCanvas">
<div id="cosmos-stage" class="cosmos-stage"></div>
<div id="cosmos-tooltip" class="canvas-tooltip" hidden></div>
</div>
</div>

<!-- Bottom-Left Canvas Tools -->
<div id="canvas-left-dock" class="canvas-left-dock">
<div id="canvas-tools" class="canvas-tools" aria-label="Canvas tools" data-i18n-aria="shell.ariaCanvasTools">
<span id="tool-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="tool-pan-btn" class="zh-btn is-on" title="Pan tool (H)" data-i18n-title="shell.titlePanTool"><span class="btn-ic" data-icon="hand"></span></button>
<button type="button" id="tool-select-btn" class="zh-btn" title="Box select tool (V)" data-i18n-title="shell.titleBoxSelect"><span class="btn-ic" data-icon="cursor"></span></button>
<button type="button" id="sel-count-badge" class="sel-badge" title="Clear selection (Esc)" data-i18n-title="shell.titleClearSelection" hidden></button>
</div>
<p id="board-rest-note" class="board-rest-note" role="note" hidden></p>
</div>

<!-- Bottom-Center Quick Jump Trigger -->
<button type="button" id="skydive-pill" class="skydive-pill" title="Jump to seat or switch line (⌘K)" data-i18n-title="shell.titleJumpSwitchK">
<span class="sk-dot"></span>
<span class="sk-label" data-i18n="shell.jumpToSeatOrLine">Jump to @seat / line…</span>
<kbd class="sk-kbd">⌘K</kbd>
</button>

<!-- Bottom-Right MiniMap & Zoom HUD -->
<div id="canvas-minimap" class="canvas-minimap" aria-label="Canvas minimap" data-i18n-aria="shell.ariaCanvasMinimap"></div>
<div id="zoom-hud" class="zoom-hud" aria-label="Canvas zoom" data-i18n-aria="shell.ariaCanvasZoom">
<button type="button" id="zoom-out-btn" class="zh-btn" title="Zoom out (-)" data-i18n-title="shell.titleZoomOut"><span class="btn-ic" data-icon="zoom-out"></span></button>
<button type="button" id="zoom-pct-btn" class="zh-pct" title="Reset zoom to 100% (0)" data-i18n-title="shell.titleResetZoom">100%</button>
<button type="button" id="zoom-in-btn" class="zh-btn" title="Zoom in (+)" data-i18n-title="shell.titleZoomIn"><span class="btn-ic" data-icon="zoom-in"></span></button>
<span class="zh-sep"></span>
<button type="button" id="zoom-fit-btn" class="zh-btn" title="Fit to viewport (F)" data-i18n-title="shell.titleFitViewport"><span class="btn-ic" data-icon="fit"></span></button>
<button type="button" id="zoom-map-btn" class="zh-btn is-on" title="Toggle minimap (M)" data-i18n-title="shell.titleToggleMinimap"><span class="btn-ic" data-icon="map"></span></button>
<button type="button" id="zoom-const-btn" class="zh-btn" title="Toggle all lines overview (G)" data-i18n-title="shell.titleToggleOverview"><span class="btn-ic" data-icon="overview"></span></button>
</div>

<!-- Account Quota Rail -->
<div id="account-rail" class="account-rail" aria-label="Account quotas" data-i18n-aria="shell.ariaAccountQuotas" hidden></div>
</section>

<!-- Docked Board Threads Drawer -->
<aside id="board-threads-drawer" class="board-threads-drawer" role="region" aria-label="Board threads" data-i18n-aria="shell.ariaBoardThreads" data-mobile-pane="list" hidden>
<div id="board-threads-resizer" class="btd-resizer" role="separator" aria-orientation="vertical" aria-label="Resize threads drawer" data-i18n-aria="shell.ariaResizeThreads" tabindex="0" title="Drag to resize threads drawer" data-i18n-title="shell.titleResizeThreads"></div>
<div class="btd-bar">
<div class="btd-bar-left">
<button type="button" id="board-threads-back" class="btn-subtle sm btd-back-btn" title="Back to thread list" data-i18n-title="shell.titleBackThreadList" aria-label="Back to thread list" data-i18n-aria="shell.titleBackThreadList"><span data-i18n="shell.backToThreads">← Threads</span></button>
<div class="btd-heading"><span class="btn-ic" data-icon="threads"></span><h3 data-i18n="shell.navThreads">Threads</h3><span id="board-threads-count" class="badge-muted mono">0</span></div>
</div>
<div class="btd-bar-actions">
<button type="button" id="board-threads-expand" class="btn-subtle sm btd-expand-btn" title="Expand threads across board" data-i18n-title="shell.titleExpandThreads" aria-pressed="false"><span data-i18n="shell.expand">Expand</span></button>
<button type="button" id="board-threads-close" class="btn-subtle sm btd-close-btn" title="Close threads and return to board (Esc)" data-i18n-title="shell.titleCloseThreads" aria-label="Back to board" data-i18n-aria="shell.backToBoard"><span class="btd-close-lbl" data-i18n="shell.backToBoard">Back to board</span><span class="btn-ic" data-icon="close"></span></button>
</div>
</div>
<div class="btd-split">
<aside class="btd-list-pane">
<div id="tasks-filter-bar" class="tasks-filter-bar"><div class="tasks-search-wrap"><span class="btn-ic" data-icon="search"></span><input id="tasks-search" type="search" autocomplete="off" placeholder="Search threads, seats…" data-i18n-placeholder="shell.phSearchThreads" aria-label="Filter threads" data-i18n-aria="shell.ariaFilterThreads"></div><div id="tasks-status-pills" class="tasks-status-pills" role="tablist" aria-label="Thread status filters" data-i18n-aria="shell.ariaThreadStatusFilters"></div></div>
<p id="tasks-coverage" class="cov-banner" hidden></p>
<ul id="tasks" class="tasks"></ul>
</aside>
<section class="thread btd-detail-pane">
<div id="thread-head" class="thread-headwrap"></div>
<div class="thread-stage">
<ol id="thread-body" class="timeline"></ol>
<div id="thread-jump-rail" class="tx-jump-rail" aria-label="Message timeline anchors" data-i18n-aria="shell.ariaMessageAnchors" hidden></div>
</div>
<div id="btd-context-strip" class="btd-context-strip">
<div id="btd-people-row" class="btd-people-row"><span class="btd-sec-lbl" data-i18n="shell.participants">Participants</span><ul id="participants" class="people is-pills"></ul></div>
<details id="btd-refs-details" class="btd-refs-fold"><summary class="btd-refs-sum"><span data-i18n="shell.causalLinks">Causal links (refs)</span><span id="btd-refs-badge" class="badge-muted mono" hidden></span></summary><div class="btd-refs-body"><div id="rel-map" class="rel-map"></div><div class="btd-other-wrap"><h4 class="btd-sub-lbl" data-i18n="shell.otherOpen">Other open</h4><ul id="rel-list" class="open-list"></ul></div></div></details>
</div>
<div id="composer" class="btd-guide-bar">
<select id="composer-to" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="composer-to-btn" class="ui-picker-btn is-composer" disabled hidden title="Write to a seat from its details." data-i18n-title="shell.phWriteFromDetails" aria-haspopup="listbox" aria-expanded="false"><span class="btn-ic" data-icon="send"></span><span id="composer-to-label">…</span></button>
<p id="composer-guard" class="cmd-guard" hidden></p>
<div class="btd-guide-foot"><p id="composer-note" class="hint"></p><button type="button" id="composer-send" class="btn-gold sm" disabled hidden title="Write to a seat from its details." data-i18n-title="shell.phWriteFromDetails"><span data-i18n="shell.openDetails">Open details</span></button></div>
</div>
</section>
</div>
</aside>
</div>

<!-- Bottom Thread Timeline -->
<section id="timeline-dock" class="timeline-dock is-compact" aria-label="Thread timeline" data-i18n-aria="shell.ariaThreadTimeline">
<div class="tl-head">
<div class="tl-head-left">
<span class="tl-title-ic" data-icon="timeline"></span>
<div id="tl-filters" class="tl-filters" role="tablist" aria-label="Timeline filters" data-i18n-aria="shell.ariaTimelineFilters"></div>
<span id="tl-coverage" class="tl-cov" hidden></span>
</div>
<div class="tl-head-right">
<span id="tl-hint" class="tl-hint"></span>
<button type="button" id="tl-toggle-tall" class="btn-subtle sm" title="Switch to taller timeline" data-i18n-title="shell.titleTallerTimeline" aria-pressed="false"><span data-i18n="shell.taller">Taller</span></button>
<button type="button" id="tl-toggle-size" class="ic-btn sm" title="Expand timeline" data-i18n-title="shell.titleExpandTimeline" aria-label="Expand timeline" data-i18n-aria="shell.ariaExpandTimeline" aria-expanded="false"><span class="btn-ic" data-icon="chevron-up"></span></button>
</div>
</div>
<div id="tl-body" class="tl-body" hidden></div>
</section>
</div>

<div id="view-dev" class="room dev" hidden>
<section class="panel dev-prefs"><div class="dev-prefs-left"><h3 data-i18n="shell.sessionPrefs">Session prefs</h3><span class="btn-ic dev-info-ic" data-icon="info" title="Stored in this tab session only; never modifies local config or rules" data-i18n-title="shell.titleSessionPrefsHint"></span></div><button type="button" id="default-view-btn" class="btn-subtle sm" data-i18n="shell.defaultViewBoard">Default view: Board</button></section>
<section id="stats-panel" class="screen stats-panel" aria-label="Message delivery statistics" data-i18n-aria="shell.ariaDeliveryStats"><div class="screen-head stats-head"><div class="stats-head-left"><h2 data-i18n="shell.stats">Stats</h2><span id="stats-scope" class="hint stats-scope"></span></div><div class="stats-actions"><div id="stats-windows" class="stats-windows" role="tablist" aria-label="Stats time window" data-i18n-aria="shell.ariaStatsWindow"><button type="button" class="btn-subtle sm stats-win-btn" data-stats-win="1h" role="tab" aria-selected="false">1h</button><button type="button" class="btn-subtle sm stats-win-btn is-on" data-stats-win="24h" role="tab" aria-selected="true">24h</button><button type="button" class="btn-subtle sm stats-win-btn" data-stats-win="7d" role="tab" aria-selected="false">7d</button></div><button id="stats-again" type="button" class="ic-btn sm" title="Refresh stats (log.stats)" data-i18n-title="shell.titleRefreshStats" aria-label="Refresh stats" data-i18n-aria="shell.ariaRefreshStats"><span class="btn-ic" data-icon="refresh"></span></button></div></div><div id="stats-body" class="stats-body"></div></section>
<section id="ops-hours-panel" class="screen hours-panel" aria-label="Work hours" data-i18n-aria="shell.ariaWorkHours" hidden></section>
<section class="screen log-panel"><div class="screen-head"><h2 data-i18n="shell.runLog">Run log</h2>
<form id="log-filter"><input name="seat" autocomplete="off" placeholder="seat" data-i18n-placeholder="shell.phSeat" aria-label="seat" data-i18n-aria="shell.phSeat"><input name="subject" autocomplete="off" placeholder="subject" data-i18n-placeholder="shell.phSubject" aria-label="subject" data-i18n-aria="shell.phSubject"><button type="submit" title="Filter logs" data-i18n-title="shell.titleFilterLogs" aria-label="Filter" data-i18n-aria="shell.ariaFilter"><span class="btn-ic" data-icon="filter"></span></button></form></div>
<ul id="log" class="log"></ul><div id="message" class="message"></div></section>
<section class="screen rules-panel"><div class="screen-head"><h2 data-i18n="shell.rules">Rules</h2><div class="rules-actions"><span id="rules-verdict" class="rules-verdict" hidden></span><button type="button" id="rules-check-btn" class="ic-btn sm" title="Check rules (rules.check)" data-i18n-title="shell.titleCheckRules"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="rules-edit-btn" class="ic-btn sm" title="Read and edit rules (rules.read / rules.write)" data-i18n-title="shell.titleEditRules"><span class="btn-ic" data-icon="edit"></span></button><button type="button" id="rules-save-btn" class="btn-gold sm" title="Write rules (rules.write)" data-i18n-title="shell.titleWriteRules" hidden><span class="btn-ic" data-icon="save"></span></button><button type="button" id="rules-cancel-btn" class="ic-btn sm" title="Cancel edit" data-i18n-title="shell.titleCancelEdit" hidden><span class="btn-ic" data-icon="close"></span></button></div></div><div id="rules"></div></section>
<section class="panel side-sec"><div class="card-head"><h3 data-i18n="shell.accounts">Accounts</h3><div class="card-head-acts"><button id="account-add-btn" type="button" class="ic-btn sm" title="Add account (account.add)" data-i18n-title="shell.titleAddAccountOp"><span class="btn-ic" data-icon="plus"></span></button><button id="accounts-again" type="button" class="ic-btn sm" title="Refresh accounts" data-i18n-title="shell.titleRefreshAccounts"><span class="btn-ic" data-icon="refresh"></span></button></div></div><form id="account-add-form" class="acct-add-bar" hidden><select id="acct-add-host" aria-label="host" data-i18n-aria="shell.ariaHost"><option value="claude-code">claude-code</option><option value="codex">codex</option><option value="dsh">dsh</option><option value="antigravity">antigravity</option></select><input id="acct-add-dir" type="text" placeholder="/path/to/config-dir" data-i18n-placeholder="shell.phConfigDir" autocomplete="off" aria-label="config_dir" data-i18n-aria="shell.ariaConfigDir"><button type="submit" class="btn-gold sm" title="Add account" data-i18n-title="shell.titleAddAccount"><span class="btn-ic" data-icon="check"></span></button><button type="button" id="acct-add-cancel" class="ic-btn sm" title="Cancel" data-i18n-title="shell.titleCancel"><span class="btn-ic" data-icon="close"></span></button></form><div id="accounts"></div></section>
<section class="panel side-sec"><div class="card-head"><h3 data-i18n="shell.doctor">Doctor</h3><button id="doctor-again" type="button" class="ic-btn sm" title="Re-run doctor" data-i18n-title="shell.titleRerunDoctor"><span class="btn-ic" data-icon="refresh"></span></button></div><div id="doctor"></div></section>
<section id="hub-notices-panel" class="panel side-sec hub-notices-ops" aria-label="Hub notices history" data-i18n-aria="shell.ariaHubNoticesHistory" hidden></section>
</div>
</main>

<!-- Cross-Line Quick Jump Palette (⌘K) -->
<div id="palette-backdrop" class="palette-backdrop" hidden></div>
<section id="cmd-palette" class="cmd-palette" role="dialog" aria-label="Quick jump to seat, thread, or line" data-i18n-aria="shell.ariaQuickJumpFull" hidden>
<form id="now-composer" class="pal-form">
<div class="pal-search-bar">
<span class="pal-search-ic" data-icon="search" aria-hidden="true"></span>
<input id="now-text" type="search" autocomplete="off" class="ov-search-input pal-search-input" placeholder="Jump to @seat, thread, or line across all lines…" data-i18n-placeholder="shell.phJumpAll" aria-label="Search seats, threads, or lines" data-i18n-aria="shell.ariaSearchAll">
<button type="button" id="pal-close-btn" class="ic-btn sm" title="Close (Esc)" data-i18n-title="shell.titleCloseEsc" aria-label="Close" data-i18n-aria="shell.ariaClose"><span class="btn-ic" data-icon="close"></span></button>
</div>
<div id="pal-results" class="pal-results" role="listbox" aria-label="Matching seats, threads, and lines" data-i18n-aria="shell.ariaMatchingAll"></div>
<div id="now-note-row" class="cmd-note-row" hidden><span id="now-note" class="cmd-note"></span></div>
<div class="pal-foot">
<div class="pal-tools">
<select id="pal-line-select" class="sr-only-sel" tabindex="-1" aria-hidden="true"></select>
<button type="button" id="pal-line-btn" class="ui-picker-btn is-pal" title="Switch current board line" data-i18n-title="shell.titleSwitchBoardLine" aria-haspopup="listbox" aria-expanded="false"><span id="pal-line-dot" class="ui-picker-dot"></span><span id="pal-line-label">…</span><span class="ui-picker-chev" data-icon="chevron-down"></span></button>
<button type="button" id="pal-use-line-btn" class="btn-subtle sm" title="Commands without a line in your terminal act on this one" data-i18n-title="shell.titleDefaultLineHint" data-i18n="shell.makeDefaultLine" disabled>Make default line</button>
</div>
<div class="pal-kbd-hints" aria-hidden="true">
<span class="pal-hint"><kbd>↑</kbd><kbd>↓</kbd> <span data-i18n="shell.kbdSelect">select</span></span>
<span class="pal-hint"><kbd>↵</kbd> <span data-i18n="shell.kbdOpen">open</span></span>
<span class="pal-hint"><kbd>Esc</kbd> <span data-i18n="shell.kbdClose">close</span></span>
</div>
</div>
</form>
</section>

<!-- Status Receipt Toast -->
<div id="now-receipt" class="toast-receipt" hidden></div>

<!-- Slide-Over Seat Detail Drawer -->
<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
<aside id="seat-drawer" class="seat-drawer" role="dialog" aria-label="Seat details" data-i18n-aria="shell.ariaSeatDetails" hidden>
<div class="drawer-head">
<div class="drawer-head-info">
<div class="drawer-title-row"><span id="drawer-host-ic" class="drawer-host-ic"></span><h2 id="drawer-seat-name"></h2><span id="drawer-seat-state" class="state-pill"></span></div>
<p id="drawer-seat-sub" class="hint mono"></p>
</div>
<div class="drawer-head-right">
<div id="drawer-actions" class="drawer-actions"></div>
<button type="button" id="drawer-close" class="ic-btn" title="Close (Esc)" data-i18n-title="shell.titleCloseEsc"><span class="btn-ic" data-icon="close"></span></button>
</div>
</div>
<div id="drawer-tabs" class="drawer-tabs" role="tablist" aria-label="Seat detail tabs" data-i18n-aria="shell.ariaSeatDetailTabs">
<span id="drawer-tab-slider" class="seg-slider" aria-hidden="true"></span>
<button type="button" id="drawer-tab-overview" class="drawer-tab is-on" role="tab" aria-selected="true" title="Overview and queue" data-i18n-title="shell.titleOverviewQueue"><span class="btn-ic" data-icon="layers"></span><span data-i18n="shell.overview">Overview</span></button>
<button type="button" id="drawer-tab-transcript" class="drawer-tab" role="tab" aria-selected="false" title="Read-only transcript (seat.transcript.follow)" data-i18n-title="shell.titleReadOnlyTx"><span class="btn-ic" data-icon="transcript"></span><span data-i18n="shell.transcript">Transcript</span><span id="drawer-tx-badge" class="drawer-tab-cnt" hidden>0</span></button>
</div>
<div class="drawer-split">
<div id="drawer-overview-pane" class="drawer-pane drawer-pane-left">
<section id="drawer-closed-sec" class="drawer-sec drawer-closed-sec" role="status" hidden></section>
<section id="drawer-describe-sec" class="drawer-sec drawer-describe-sec" hidden></section>
<section id="drawer-ephemeral-sec" class="drawer-ephemeral-sec" hidden></section>
<section id="drawer-question-sec" class="drawer-sec is-gold-sec" hidden></section>
<section id="drawer-health-sec" class="drawer-health" hidden></section>
<section id="drawer-bg-sec" class="drawer-sec is-sky-sec" hidden></section>
<section id="drawer-steps-sec" class="drawer-sec" hidden>
<div class="drawer-sec-head"><span class="drawer-subhead" data-i18n="shell.currentSteps">Current steps</span></div>
<div id="drawer-steps" class="drawer-steps"></div>
</section>
<section id="drawer-stats-sec" class="drawer-sec drawer-stats-sec" hidden></section>
<div class="drawer-sec-head"><span class="drawer-subhead" data-i18n="shell.queueAndDelivery">Queue and delivery</span><span id="drawer-queue-cnt" class="badge-muted mono">0</span></div>
<ul id="drawer-queue" class="queue"></ul>
<section id="drawer-lost" class="drawer-sec" hidden></section>
<details class="drawer-meta-fold" open>
<summary class="drawer-subhead" data-i18n="shell.stateObjectFields">State object fields</summary>
<dl id="drawer-detail" class="detail"></dl>
</details>
<ul id="drawer-sent-list" class="drawer-sent-list" aria-label="Messages sent from this page" data-i18n-aria="shell.ariaSentFromPage" hidden></ul>
</div>
<div id="drawer-transcript-pane" class="drawer-pane drawer-pane-right" hidden>
<section id="drawer-result-sec" class="drawer-result-sec" hidden></section>
<div class="tx-toolbar">
<div id="drawer-tx-filters" class="tx-filters">
<button type="button" class="tx-filter is-on" data-tx-filter="chat" title="Conversation turns" data-i18n-title="shell.titleTxChat"><span class="btn-ic" data-icon="chat"></span><span data-i18n="shell.txChat">Chat</span></button>
<button type="button" class="tx-filter" data-tx-filter="all" title="All entries" data-i18n-title="shell.titleTxAll"><span class="btn-ic" data-icon="layers"></span><span data-i18n="shell.txAll">All</span></button>
<button type="button" class="tx-filter" data-tx-filter="tools" title="Progress and tool calls only" data-i18n-title="shell.titleTxTools"><span class="btn-ic" data-icon="tool"></span><span data-i18n="shell.txTools">Tools</span></button>
</div>
<span id="drawer-tx-scope" class="badge-muted"><span class="btn-ic" data-icon="lock"></span><span data-i18n="shell.readOnly">Read-only</span></span>
</div>
<div id="drawer-tx-broken" class="tx-notice is-warn" role="status" hidden></div>
<div id="drawer-tx-notice" class="tx-notice" hidden></div>
<div class="tx-stage">
<ul id="drawer-tx-list" class="tx-list"></ul>
<div id="drawer-tx-rail" class="tx-jump-rail" aria-label="Transcript turn anchors" data-i18n-aria="shell.ariaTranscriptAnchors" hidden></div>
</div>
</div>
</div>
<form id="drawer-composer" class="drawer-composer">
<div id="drawer-compose-warn" class="drawer-compose-warn" role="alert" hidden></div>
<p id="drawer-compose-perm-note" class="drawer-compose-perm-note" hidden></p>
<div id="drawer-fanout-bar" class="drawer-compose-tray drawer-fanout-bar" aria-label="Additional recipients" data-i18n-aria="shell.ariaAdditionalRecipients" hidden></div>
<div id="drawer-attach-tray" class="drawer-compose-tray" aria-label="Attached plain-text files" data-i18n-aria="shell.ariaAttachedFiles" hidden></div>
<div id="drawer-ref-popover" class="drawer-ref-popover" role="listbox" aria-label="Seat and message references" data-i18n-aria="shell.ariaSeatMessageRefs" hidden></div>
<input type="file" id="drawer-compose-file" multiple hidden>
<textarea id="drawer-compose-input" class="drawer-compose-input" rows="2" placeholder="Write a message to this seat…" data-i18n-placeholder="shell.phWriteSeat"></textarea>
<p id="drawer-compose-now-note" class="drawer-compose-now-note" hidden></p>
<p id="drawer-compose-hint" class="hint drawer-compose-hint" hidden></p>
<div class="drawer-compose-foot">
<div class="drawer-compose-left">
<button type="button" id="drawer-compose-attach" class="btn-subtle sm drawer-compose-attach-btn" title="Attach or paste plain-text files" data-i18n-title="shell.titleAttachText" hidden disabled><span class="btn-ic" data-icon="paperclip"></span><span data-i18n="shell.attach">Attach</span></button>
<button type="button" id="drawer-compose-at" class="btn-subtle sm drawer-compose-attach-btn" title="Also send to other own seats on this line" data-i18n-title="shell.titleAlsoTo" hidden disabled><span class="btn-ic" data-icon="at"></span><span data-i18n="shell.alsoTo">Also to…</span></button>
<div id="drawer-compose-delivery" class="drawer-compose-delivery" role="radiogroup" aria-label="Delivery timing" data-i18n-aria="shell.ariaDeliveryTiming">
<label class="radio-inline"><input type="radio" id="drawer-compose-turn" name="drawer-compose-deliver" value="turn" checked><span data-i18n="shell.whenTurnEnds">When this turn ends</span></label>
<label class="radio-inline"><input type="radio" id="drawer-compose-now" name="drawer-compose-deliver" value="now"><span data-i18n="shell.deliverNow">Now</span></label>
</div>
</div>
<button type="submit" id="drawer-compose-send" class="btn-gold sm"><span class="btn-ic" data-icon="send"></span><span data-i18n="shell.send">Send</span></button>
</div>
</form>
</aside>

<!-- 0034 Decision Inbox Confirmation Sheet -->
<div id="proposal-backdrop" class="drawer-backdrop" hidden></div>
<section id="proposal-sheet" class="proposal-sheet" aria-label="Proposals and device join confirmation" data-i18n-aria="shell.ariaProposalsConfirm" hidden></section>
<!-- 0048 External Link Confirmation Dialog -->
<div id="link-confirm-backdrop" class="drawer-backdrop link-confirm-backdrop" hidden></div>
<section id="link-confirm-sheet" class="link-confirm-sheet" role="dialog" aria-modal="true" aria-label="Open external link" data-i18n-aria="shell.ariaOpenExternalLink" hidden></section>
<!-- 0051 Declare / Remove Seat Dialog -->
<div id="seat-form-backdrop" class="drawer-backdrop seat-form-backdrop" hidden></div>
<section id="seat-form-sheet" class="seat-form-sheet" role="dialog" aria-modal="true" aria-label="Declare or remove seat" data-i18n-aria="shell.ariaDeclareOrRemoveSeat" hidden></section>
<!-- 0057 Change Seat Session Dialog -->
<div id="seat-rebind-backdrop" class="drawer-backdrop seat-form-backdrop" hidden></div>
<section id="seat-rebind-sheet" class="seat-form-sheet" role="dialog" aria-modal="true" aria-label="Change seat session" data-i18n-aria="shell.ariaChangeSeatSession" hidden></section>
<!-- 0058 Line Name & Description Dialog -->
<div id="line-describe-backdrop" class="drawer-backdrop seat-form-backdrop" hidden></div>
<section id="line-describe-sheet" class="seat-form-sheet" role="dialog" aria-modal="true" aria-label="Line name and description" data-i18n-aria="shell.ariaLineNameAndDesc" hidden></section>
<section id="overlay-shell" class="overlay-shell" aria-label="Desktop overlay" data-i18n-aria="shell.ariaDesktopOverlay" hidden></section>
<div id="morph-layer" class="morph-layer" aria-hidden="true"></div>
<div id="ui-menu" class="ui-menu" role="listbox" hidden></div>
<div id="avatar-popover" class="avatar-popover" role="dialog" aria-label="Seat avatar settings" data-i18n-aria="shell.ariaAvatarSettings" hidden></div>
<div id="ui-tooltip" class="ui-tooltip" role="tooltip" hidden></div>
</body>
</html>
`;

// Board favicons (same-origin SVG, CSP img-src 'self').
export const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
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
