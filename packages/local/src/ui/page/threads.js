// batolin ui's thread and console data model (decision 0034):
//
// - Causal threads built strictly from `reply_to` and `refs` (no synthetic contextId).
// - Optional envelope `kind` (`progress | question | review | done`), ignored on `external` and
//   `system` origins, never inferred from message body regexes.
// - Honest 4-state thread status:
//     needs_you : hard seat blocker (blocked/failed) OR unanswered explicit question/review or
//                 direct message addressed to person
//     active    : an assigned/participating seat is working/running, or a child is active/needs_you
//     quiet     : no busy seat, no hard blocker, and not explicitly done (auto-folds after 24h)
//     done      : ONLY explicit valid `kind === "done"` or local manual close (parents do NOT
//                 auto-close when all children finish)
// - Pure console models for attention items, device coverage, and 3-tier adaptive fleet density.
//
// Plain data, no DOM: runs directly in Node tests.

import {
  context,
  isArchivedSeat,
  isSeat,
  normalizePriority,
  seatCompletion,
  seatQuestion,
  seatTitle,
} from "./graph.js";

/** Fast deterministic lexicographic comparator (1000x faster than ICU localeCompare on ISO/ASCII).
 * @param {string} a @param {string} b */
function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Valid envelope kinds (no `blocked` to avoid conflicting with hard seat state). */
export const VALID_KINDS = new Set(["progress", "question", "review", "done"]);

/** Threshold (minutes) after which a quiet thread folds into "earlier". */
export const STALE_QUIET_MIN = 24 * 60;

/**
 * @typedef {"progress" | "question" | "review" | "done"} EnvelopeKind
 * @typedef {{ id: string, ts: string, subject: string, from: { kind?: string, name?: string },
 *   origin?: string, kind?: string | null, reply_to: string | null, refs: string[], body: string,
 *   delivery?: string }} Envelope
 * @typedef {"needs_you" | "active" | "quiet" | "done"} ThreadStatus
 * @typedef {{ id: string, title: string, opener: string, openerKind: string,
 *   messages: Envelope[], participants: string[], assignees: string[], status: ThreadStatus,
 *   needsReason: string | null, needsSource?: "seat" | "message" | null, explicitDone: boolean,
 *   closedManually: boolean, updated: string, parent: string | null, children: string[] }} Thread
 * @typedef {{ totalDevices: number, visibleDevices: number, remoteDevices: string[],
 *   localDevice: string, partial: boolean }} DeviceCoverage
 */

/** Who a message is addressed to: `seat.<name>` and `person.<name>` subjects. @param {string} subject */
export function recipient(subject) {
  const m = /^(seat|person)\.(.+)$/.exec(subject);
  return m === null ? null : { kind: /** @type {"seat" | "person"} */ (m[1]), name: m[2] ?? "" };
}

/** The sender's name, whatever kind. @param {Envelope} m */
export function senderName(m) {
  if (m.from?.kind === "system") return "batolin";
  return String(m.from?.name ?? "?");
}

/**
 * Returns the validated envelope `kind` if trusted (`session` or `person` origin).
 * `external` and `system` messages never carry trusted workflow kinds.
 * @param {Envelope} m
 * @returns {EnvelopeKind | null}
 */
export function effectiveKind(m) {
  if (m.origin === "external" || m.origin === "system") return null;
  if (m.from?.kind === "source" || m.from?.kind === "system") return null;
  if (typeof m.kind !== "string" || !VALID_KINDS.has(m.kind)) return null;
  return /** @type {EnvelopeKind} */ (m.kind);
}

/** A thread's title: the first non-empty line of its first message, without a leading `#`. @param {string} body */
export function titleOf(body) {
  const line = body.split("\n").find((l) => l.trim() !== "") ?? "(no text)";
  const t = line.replace(/^#+\s*/, "").trim();
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
}

/** Whether a seat's hard state counts as abnormal / requiring attention. @param {unknown} state */
export function isAbnormalState(state) {
  return state === "blocked" || state === "failed" || state === "start_failed";
}

/** Whether a seat's hard state counts as busy. @param {unknown} state */
export function isWorkingState(state) {
  return state === "working" || state === "running";
}

/**
 * Builds causal threads with honest 4-state classification.
 *
 * @param {Iterable<Envelope>} messages every message seen on the line
 * @param {Map<string, Record<string, unknown>>} states the seats' state objects, by name
 * @param {{ closedIds?: ReadonlySet<string> }} [opts]
 * @returns {Map<string, Thread>}
 */
export function buildThreads(messages, states, opts = {}) {
  const closedIds = opts.closedIds ?? new Set();
  /** @type {Map<string, Envelope>} */
  const byId = new Map();
  for (const m of messages) byId.set(m.id, m);

  /** @param {Envelope} m */
  const chainRoot = (m) => {
    let cur = m;
    const seen = new Set();
    while (cur.reply_to !== null && byId.has(cur.reply_to) && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = /** @type {Envelope} */ (byId.get(cur.reply_to));
    }
    return cur;
  };

  /** @type {Map<string, Thread>} */
  const threads = new Map();
  /** @type {Map<string, string>} message id -> thread id */
  const threadOf = new Map();
  const sorted = [...byId.values()].sort((a, b) => cmpStr(a.ts, b.ts));
  for (const m of sorted) {
    const root = chainRoot(m);
    threadOf.set(m.id, root.id);
    let t = threads.get(root.id);
    if (t === undefined) {
      t = {
        id: root.id,
        title: titleOf(root.body),
        opener: senderName(root),
        openerKind: String(root.from?.kind ?? "seat"),
        messages: [],
        participants: [],
        assignees: [],
        status: "quiet",
        needsReason: null,
        needsSource: null,
        explicitDone: false,
        closedManually: closedIds.has(root.id),
        updated: root.ts,
        parent: null,
        children: [],
      };
      threads.set(root.id, t);
    }
    t.messages.push(m);
    t.updated = m.ts;
    const from = senderName(m);
    const to = recipient(m.subject);
    for (const n of [from, to?.name]) {
      if (n !== undefined && n !== "batolin" && !t.participants.includes(n)) t.participants.push(n);
    }
    if (to?.kind === "seat" && to.name !== t.opener && !t.assignees.includes(to.name)) {
      t.assignees.push(to.name);
    }
  }

  // Spawned: the first message refs a message of another thread.
  for (const t of threads.values()) {
    const first = t.messages[0];
    const ref = first?.refs.find((r) => threadOf.has(r) && threadOf.get(r) !== t.id);
    if (ref !== undefined) {
      const p = /** @type {string} */ (threadOf.get(ref));
      t.parent = p;
      threads.get(p)?.children.push(t.id);
    }
    const doneByKind = t.messages.some((m) => effectiveKind(m) === "done");
    t.explicitDone = doneByKind || t.closedManually;
  }

  // Map each seat to the single latest non-done assigned thread (used for `active` / seat-blocker
  // attribution), and record seats that already have an open message-level question/person thread
  // so an unrelated dispatch thread is never falsely blamed for a seat's blocked approval.
  /** @type {Map<string, string>} */
  const latestOpenBySeat = new Map();
  /** @type {Set<string>} */
  const seatsWithMessageNeeds = new Set();
  const byUpdated = [...threads.values()].sort((a, b) => cmpStr(a.updated, b.updated));
  for (const t of byUpdated) {
    if (t.explicitDone) continue;
    for (const seat of t.assignees) latestOpenBySeat.set(seat, t.id);
    if (messageNeedsReason(t) !== null) {
      const last = t.messages[t.messages.length - 1];
      if (last !== undefined && last.from?.kind === "seat") {
        seatsWithMessageNeeds.add(senderName(last));
      }
      for (const seat of t.assignees) seatsWithMessageNeeds.add(seat);
    }
  }

  // Compute statuses bottom-up (3 passes cover nested spawns without parent auto-close).
  for (let pass = 0; pass < 3; pass++) {
    for (const t of threads.values()) {
      const next = classifyThread(t, states, threads, latestOpenBySeat, seatsWithMessageNeeds);
      t.status = next.status;
      t.needsReason = next.reason;
      t.needsSource = next.source;
    }
  }
  return threads;
}

/**
 * Returns a non-null reason if the thread's latest message itself asks/waits on the human
 * (trusted `kind=question|review`, or an unanswered non-progress direct message to `person.*`).
 * @param {Thread} t
 * @returns {string | null}
 */
function messageNeedsReason(t) {
  const last = t.messages[t.messages.length - 1];
  if (last === undefined) return null;
  const lastTo = recipient(last.subject);
  const kind = effectiveKind(last);
  if (kind === "question" || kind === "review") {
    return kind === "question" ? "显式提问" : "等待审阅";
  }
  if (lastTo?.kind === "person" && last.from?.kind !== "person" && kind !== "progress") {
    return "待你回复";
  }
  return null;
}

/**
 * @param {Thread} t
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Map<string, Thread>} threads
 * @param {Map<string, string>} latestOpenBySeat
 * @param {ReadonlySet<string>} seatsWithMessageNeeds
 * @returns {{ status: ThreadStatus, reason: string | null, source: "seat" | "message" | null }}
 */
function classifyThread(t, states, threads, latestOpenBySeat, seatsWithMessageNeeds) {
  // 1. Explicit done (valid kind=done or manual close) wins unconditionally.
  if (t.explicitDone) return { status: "done", reason: null, source: null };

  // 2. Latest message explicitly asks/requests review, or is an unlabeled direct message to person
  //    (explicit `kind=progress` updates to person are informational, NEVER a hard blocker).
  const msgReason = messageNeedsReason(t);
  if (msgReason !== null) {
    return { status: "needs_you", reason: msgReason, source: "message" };
  }

  // 3. Hard seat blockers on this thread (blocked permission/question, failed, start_failed).
  //    Skip attributing a blocked seat to an unrelated dispatch thread when that seat already has
  //    its own open message-level question/person thread.
  for (const seat of t.assignees) {
    const o = states.get(seat);
    if (o === undefined || !isAbnormalState(o["state"])) continue;
    if (latestOpenBySeat.get(seat) !== t.id) continue;
    if (o["state"] === "blocked" && seatsWithMessageNeeds.has(seat)) continue;
    const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
    if (o["state"] === "blocked") {
      return {
        status: "needs_you",
        reason: attention?.kind === "question" ? `${seat} 提问` : `${seat} 等批准`,
        source: "seat",
      };
    }
    return { status: "needs_you", reason: `${seat} 失败`, source: "seat" };
  }

  // 4. Active: any assignee seat is working/running (on its latest open thread) or a child is active/needs_you.
  for (const seat of t.assignees) {
    const o = states.get(seat);
    if (o !== undefined && isWorkingState(o["state"]) && latestOpenBySeat.get(seat) === t.id) {
      return { status: "active", reason: null, source: null };
    }
  }
  const childMoving = t.children.some((cid) => {
    const c = threads.get(cid);
    return c !== undefined && (c.status === "active" || c.status === "needs_you");
  });
  if (childMoving) return { status: "active", reason: null, source: null };

  // 5. Quiet: neither blocked, nor working, nor explicitly done. Parents never auto-close.
  return { status: "quiet", reason: null, source: null };
}

/** Whether a thread is quiet and older than 24h (auto-folded into "earlier"). @param {Thread} t @param {number} now */
export function isStaleQuiet(t, now) {
  return t.status === "quiet" && minutesSince(t.updated, now) >= STALE_QUIET_MIN;
}

/**
 * Hard seat participants of a thread (plus descendants if `threads` is given), excluding the hub.
 * Used for fleet & hive cross-highlighting without over-lighting the hub on every thread.
 * @param {Thread} t
 * @param {Map<string, Record<string, unknown>>} states
 * @param {string | null} hubName
 * @param {Map<string, Thread>} [threads]
 * @returns {string[]}
 */
export function participantsExcludingHub(t, states, hubName, threads) {
  const all = threads === undefined ? [t] : [t, ...descendants(threads, t.id).map((d) => d.thread)];
  /** @type {Set<string>} */
  const out = new Set();
  for (const th of all) {
    for (const name of [...th.assignees, ...th.participants]) {
      if (name === hubName) continue;
      const o = states.get(name);
      if (o !== undefined && isSeat(o)) out.add(name);
    }
  }
  return [...out];
}

/**
 * Reports how many devices on the line are visible in local run logs.
 * Before spec 5.8 envelope-header sync lands, multi-device lines only see messages touching this device.
 * @param {Iterable<Record<string, unknown>>} states
 * @param {string} localDevice
 * @returns {DeviceCoverage}
 */
export function deviceCoverage(states, localDevice) {
  /** @type {Set<string>} */
  const devices = new Set();
  /** @type {Set<string>} */
  const remotes = new Set();
  for (const o of states) {
    if (!isSeat(o)) continue;
    const dn =
      typeof o["device_name"] === "string" && o["device_name"] !== "" ? o["device_name"] : null;
    if (dn === null || dn === localDevice) {
      devices.add(localDevice);
    } else {
      devices.add(dn);
      remotes.add(dn);
    }
  }
  const totalDevices = Math.max(devices.size, remotes.size > 0 ? remotes.size + 1 : devices.size);
  const partial = remotes.size > 0;
  return {
    localDevice,
    totalDevices,
    visibleDevices: totalDevices === 0 ? 0 : 1,
    remoteDevices: [...remotes].sort(),
    partial,
  };
}

/**
 * Causal relations of `id`: its parent, its spawned children, and other open threads sharing a seat
 * (shown strictly as seat metadata badges, never drawn as fake dependency arrows).
 * @param {Map<string, Thread>} threads
 * @param {string} id
 * @param {Map<string, Record<string, unknown>>} states
 */
export function relations(threads, id, states) {
  const t = threads.get(id);
  if (t === undefined) return { parent: null, children: [], shared: [] };
  const open = (/** @type {Thread} */ x) => x.status !== "done";
  /** @type {{ thread: Thread, seats: string[] }[]} */
  const shared = [];
  for (const other of threads.values()) {
    if (other.id === id || !open(other) || other.id === t.parent || t.children.includes(other.id))
      continue;
    const seats = other.assignees.filter(
      (s) => t.assignees.includes(s) && states.get(s)?.["state"] !== "stopped",
    );
    if (seats.length > 0) shared.push({ thread: other, seats });
  }
  return {
    parent: t.parent === null ? null : (threads.get(t.parent) ?? null),
    children: t.children.map((c) => threads.get(c)).filter((x) => x !== undefined),
    shared,
  };
}

/** Thread ordering: needs_you -> active -> quiet -> done, newest first within each bucket. */
export function threadOrder(/** @type {Thread} */ a, /** @type {Thread} */ b) {
  const rank = { needs_you: 0, active: 1, quiet: 2, done: 3 };
  return rank[a.status] - rank[b.status] || cmpStr(b.updated, a.updated);
}

/** Display labels for honest 4-state thread statuses. */
export const STATUS_TEXT = {
  needs_you: "等你",
  active: "活跃",
  quiet: "静默",
  done: "已结束",
};

/** Display labels for trusted envelope kinds. */
export const KIND_TEXT = {
  progress: "进展",
  question: "提问",
  review: "待审",
  done: "完成",
};

/** The top of the tree a thread is in (following `parent`). @param {Map<string, Thread>} threads @param {string} id */
export function rootOf(threads, id) {
  let cur = threads.get(id);
  const seen = new Set();
  while (cur !== undefined && cur.parent !== null && threads.has(cur.parent) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = threads.get(cur.parent);
  }
  return cur?.id ?? id;
}

/**
 * Every thread under `id`, depth first, with its depth (1: a direct part).
 * @param {Map<string, Thread>} threads @param {string} id
 * @returns {{ thread: Thread, depth: number }[]}
 */
export function descendants(threads, id) {
  /** @type {{ thread: Thread, depth: number }[]} */
  const out = [];
  const seen = new Set([id]);
  /** @param {string} at @param {number} depth */
  const walk = (at, depth) => {
    const t = threads.get(at);
    if (t === undefined) return;
    const kids = t.children
      .map((c) => threads.get(c))
      .filter((c) => c !== undefined)
      .sort((a, b) => cmpStr(String(a.messages[0]?.ts ?? ""), String(b.messages[0]?.ts ?? "")));
    for (const k of kids) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      out.push({ thread: k, depth });
      walk(k.id, depth + 1);
    }
  };
  walk(id, 1);
  return out;
}

/**
 * Top-level root threads with honest status counts and hard-state busy seats.
 * @param {Map<string, Thread>} threads
 * @param {Map<string, Record<string, unknown>>} states
 */
export function campaigns(threads, states) {
  const rows = [];
  for (const t of threads.values()) {
    if (t.parent !== null && threads.has(t.parent)) continue;
    const parts = descendants(threads, t.id);
    const all = [t, ...parts.map((p) => p.thread)];
    const count = { needs_you: 0, active: 0, quiet: 0, done: 0 };
    for (const p of parts) count[p.thread.status]++;
    const seats = [...new Set(all.flatMap((x) => x.assignees))];
    const busy = seats.filter((s) => {
      const st = states.get(s)?.["state"];
      return isWorkingState(st) || st === "blocked";
    });
    const waitingOn = all.filter((x) => x.status === "needs_you");
    let updated = t.updated;
    for (const x of all) if (x.updated > updated) updated = x.updated;
    rows.push({ thread: t, parts, count, seats, busy, waitingOn, updated });
  }
  const rank = { needs_you: 0, active: 1, quiet: 2, done: 3 };
  return rows.sort(
    (a, b) => rank[a.thread.status] - rank[b.thread.status] || cmpStr(b.updated, a.updated),
  );
}

/**
 * Extracts seat quota level (`ok | near | at`) from signals when reported.
 * @param {Record<string, unknown>} o
 * @returns {"ok" | "near" | "at" | null}
 */
export function quotaLevel(o) {
  const signals = /** @type {{ quota?: { level?: unknown } } | undefined} */ (o["signals"]);
  const raw = signals?.quota?.level ?? o["quota_level"];
  if (raw === "ok" || raw === "near" || raw === "at") return raw;
  return null;
}

/**
 * Extracts structured activity summary from `signals.activity` when reported by a hook.
 * @param {Record<string, unknown>} o
 * @returns {string | null}
 */
export function seatActivity(o) {
  const signals = /** @type {{ activity?: Record<string, unknown> } | undefined} */ (o["signals"]);
  const act = signals?.activity;
  if (act === undefined || act === null) return null;
  const tool = typeof act["last_tool"] === "string" ? act["last_tool"] : null;
  const steps = typeof act["steps_this_turn"] === "number" ? act["steps_this_turn"] : null;
  if (tool === null && steps === null) return null;
  if (tool !== null && steps !== null) return `${tool} · 第 ${steps} 步`;
  return tool !== null ? `工具 ${tool}` : `第 ${steps} 步`;
}

/**
 * Builds the hard-blocker attention list for the default page's Attention Strip.
 * Every item has a stable `key`, a severity `kind`, a concise description, and one primary action.
 *
 * @typedef {{
 *   key: string,
 *   kind: "permission" | "question" | "failed" | "quota" | "person_msg" | "proposal" | "join",
 *   priority: "P0" | "P1" | "P2",
 *   badge: string,
 *   title: string,
 *   detail: string,
 *   where: string,
 *   seat?: string,
 *   threadId?: string,
 *   question?: import("./graph.js").SeatQuestion,
 *   actionLabel: string,
 *   actionType: "attach" | "reply" | "decide" | "clear" | "accounts" | "thread",
 * }} AttentionItem
 */

/**
 * Deterministic P0/P1/P2 priority derivation for human decisions & threads.
 * Honors session override -> explicit priority/tag -> hard protocol signals.
 * @param {{ kind?: string, priority?: unknown, title?: string, detail?: string, widensCount?: number }} input
 * @param {"P0" | "P1" | "P2" | null} [override]
 * @returns {"P0" | "P1" | "P2"}
 */
export function deriveDecisionPriority(input, override = null) {
  if (override === "P0" || override === "P1" || override === "P2") return override;
  const explicit =
    normalizePriority(input.priority) ??
    normalizePriority(input.title) ??
    normalizePriority(input.detail);
  if (explicit !== null) return explicit;
  if (input.kind === "failed" || (input.widensCount ?? 0) > 0) {
    return "P0";
  }
  if (
    input.kind === "permission" ||
    input.kind === "question" ||
    input.kind === "blocked" ||
    input.kind === "quota" ||
    input.kind === "person_msg"
  ) {
    return "P1";
  }
  return "P2";
}

/**
 * Priority rank (`P0 = 0`, `P1 = 1`, `P2 = 2`) for consistent sorting across Triage Deck & Overlay.
 * @param {"P0" | "P1" | "P2"} p
 */
export function priorityRank(p) {
  return p === "P0" ? 0 : p === "P1" ? 1 : 2;
}

/**
 * Next priority in cycle when a user manually re-prioritizes an item in-session (`P0 -> P1 -> P2 -> P0`).
 * @param {"P0" | "P1" | "P2"} p
 * @returns {"P0" | "P1" | "P2"}
 */
export function nextPriority(p) {
  return p === "P0" ? "P1" : p === "P1" ? "P2" : "P0";
}

/**
 * Quiet-hours / Focus DND gating: suppresses P1/P2 auto-popup nudges while allowing P0 emergencies.
 * @param {"P0" | "P1" | "P2"} priority
 * @param {boolean} quietMode
 */
export function shouldNudgeInQuietMode(priority, quietMode) {
  if (!quietMode) return true;
  return priority === "P0";
}

/**
 * Classifies current Web App tab state into the unified 4-state visual language
 * (`alert` / `question` / `working` / `idle`) for dynamic same-origin SVG Favicon & tab title.
 * @param {AttentionItem[]} items
 * @param {{ proposals: DecisionProposal[], joins: DecisionJoin[] }} inbox
 * @param {number} otherLineCount
 * @param {number} workingCount
 */
export function classifyWebAlertState(items, inbox, otherLineCount, workingCount) {
  const govCount = inbox.proposals.length + inbox.joins.length;
  const total = items.length + govCount + otherLineCount;
  const hasAlert =
    items.some(
      (it) =>
        it.priority === "P0" ||
        it.kind === "failed" ||
        it.kind === "quota" ||
        it.kind === "permission",
    ) || inbox.proposals.some((p) => p.widens.length > 0);
  if (total > 0 && hasAlert) {
    return {
      tone: /** @type {"alert"} */ ("alert"),
      favicon: "icon-alert.svg",
      title: `🔴 (${total} · 含预警) batolin`,
      total,
    };
  }
  if (total > 0) {
    return {
      tone: /** @type {"question"} */ ("question"),
      favicon: "icon-question.svg",
      title: `❓ (${total} 待拍板) batolin`,
      total,
    };
  }
  if (workingCount > 0) {
    return {
      tone: /** @type {"working"} */ ("working"),
      favicon: "icon-working.svg",
      title: "batolin",
      total: 0,
    };
  }
  return {
    tone: /** @type {"idle"} */ ("idle"),
    favicon: "icon.svg",
    title: "batolin",
    total: 0,
  };
}

/**
 * Picks unresolved pending items that exceeded their priority SLA and haven't hit max reminders.
 * @param {AttentionItem[]} items
 * @param {Map<string, number>} lastNotifiedAt
 * @param {Map<string, number>} remindCounts
 * @param {number} nowMs
 * @param {{ quietMode: boolean, maxReminders?: number }} opts
 */
export function overdueAttentionItems(items, lastNotifiedAt, remindCounts, nowMs, opts) {
  const maxRem = opts.maxReminders ?? 3;
  /** @type {AttentionItem[]} */
  const due = [];
  for (const it of items) {
    if (!shouldNudgeInQuietMode(it.priority, opts.quietMode)) continue;
    const count = remindCounts.get(it.key) ?? 0;
    if (count >= maxRem) continue;
    const lastMs = lastNotifiedAt.get(it.key);
    if (lastMs === undefined) continue;
    const slaMs = (it.priority === "P0" ? 15 : it.priority === "P1" ? 30 : 60) * 60_000;
    if (nowMs - lastMs >= slaMs) due.push(it);
  }
  return due;
}

/**
 * Canonical alert/decision key for a blocked or questioning seat so Canvas Triage, Seat Drawer,
 * Collab Thread Cards, and the 4s Undo buffer always address the exact same item.
 * @param {string} seat
 * @param {Record<string, unknown>} o
 */
export function seatAttentionKey(seat, o) {
  const sq = seatQuestion(o);
  const att = /** @type {{ kind?: unknown, since?: unknown } | undefined} */ (o["attention"]);
  const isQ = sq !== null ? sq.kind === "question" : att?.kind === "question";
  const rawDetail =
    sq?.text ??
    (typeof o["waiting_for"] === "string" && o["waiting_for"] !== "" ? o["waiting_for"] : null) ??
    (isQ ? "席位向你提问" : "等待在宿主中批准命令");
  return `seat:${seat}:${isQ ? "question" : "permission"}:${String(sq?.toolUseId ?? att?.since ?? rawDetail)}`;
}

/**
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Map<string, Thread>} threads
 * @param {string} localDevice
 * @param {Map<string, "P0" | "P1" | "P2">} [priorityOverrides]
 * @returns {AttentionItem[]}
 */
export function attentionItems(states, threads, localDevice, priorityOverrides = new Map()) {
  /** @type {AttentionItem[]} */
  const items = [];
  /** @type {Set<string>} */
  const coveredThreads = new Set();

  // Helper: find the open thread most directly tied to a seat's current attention item.
  /**
   * @param {string} seat
   * @param {Record<string, unknown>} o
   * @param {ReturnType<typeof seatQuestion>} sq
   * @param {boolean} preferMessageNeeds
   */
  const threadForSeat = (seat, o, sq, preferMessageNeeds) => {
    const open = [...threads.values()]
      .filter(
        (t) => t.status !== "done" && (t.assignees.includes(seat) || t.participants.includes(seat)),
      )
      .sort((a, b) => cmpStr(b.updated, a.updated));
    if (open.length === 0) return undefined;
    const rawSigQ = /** @type {Record<string, unknown> | undefined} */ (
      /** @type {Record<string, unknown> | undefined} */ (o["signals"])?.["question"]
    );
    const refIds = [
      sq?.toolUseId,
      typeof rawSigQ?.["approval_id"] === "string" && rawSigQ["approval_id"] !== ""
        ? rawSigQ["approval_id"]
        : null,
    ].filter((x) => typeof x === "string" && x !== "");
    if (refIds.length > 0) {
      const matched = open.find((t) =>
        refIds.some(
          (id) =>
            t.id === id ||
            t.id === `ax_apr_q_${id}` ||
            t.messages.some((m) => m.id === id || m.id === `ax_apr_q_${id}`),
        ),
      );
      if (matched !== undefined) return matched;
    }
    if (preferMessageNeeds) {
      const msgNeedsFromSeat = open.find((t) => {
        if (t.needsSource !== "message") return false;
        const last = t.messages[t.messages.length - 1];
        return last !== undefined && last.from?.kind === "seat" && senderName(last) === seat;
      });
      if (msgNeedsFromSeat !== undefined) return msgNeedsFromSeat;
      const msgNeedsAny = open.find((t) => t.needsSource === "message");
      if (msgNeedsAny !== undefined) return msgNeedsAny;
    }
    return open[0];
  };

  for (const o of states.values()) {
    if (!isSeat(o)) continue;
    const seat = String(o["seat"]);
    const where =
      typeof o["device_name"] === "string" && o["device_name"] !== ""
        ? o["device_name"]
        : localDevice;
    const st = o["state"];
    const sq = seatQuestion(o);
    if (st === "blocked" || sq !== null) {
      const att = /** @type {{ kind?: unknown, since?: unknown } | undefined} */ (o["attention"]);
      const isQ = sq !== null ? sq.kind === "question" : att?.kind === "question";
      const isIdeAsk = sq?.tool === "ask_question";
      const isThreadQuestion = isQ && !isIdeAsk;
      const th = threadForSeat(seat, o, sq, isThreadQuestion);
      if (th !== undefined && (th.needsSource !== "message" || isThreadQuestion)) {
        coveredThreads.add(th.id);
      }
      const toolPrefix = sq?.tool && !isIdeAsk ? `[${sq.tool}] ` : "";
      const rawDetail =
        sq?.text ??
        (typeof o["waiting_for"] === "string" && o["waiting_for"] !== ""
          ? o["waiting_for"]
          : null) ??
        (isQ ? "席位向你提问" : "等待在宿主中批准命令");
      const key = seatAttentionKey(seat, o);
      const priority = deriveDecisionPriority(
        {
          kind: isQ ? "question" : "permission",
          priority: sq?.priority,
          title: sq?.title ?? undefined,
          detail: rawDetail,
        },
        priorityOverrides.get(key) ?? null,
      );
      items.push({
        key,
        kind: isQ ? "question" : "permission",
        priority,
        badge: isIdeAsk
          ? "IDE 提问"
          : isQ
            ? "等你回答"
            : sq?.tool
              ? `需批准 · ${sq.tool}`
              : "需宿主批准",
        title: `${seat} · ${where}`,
        detail: `${toolPrefix}${rawDetail}`,
        where,
        seat,
        ...(sq !== null ? { question: sq } : {}),
        ...(th !== undefined ? { threadId: th.id } : {}),
        actionLabel:
          (sq?.optionItems.length ?? 0) > 0
            ? "决策"
            : isIdeAsk
              ? "去 IDE 回答"
              : isQ
                ? "去回复"
                : "进入宿主",
        actionType:
          (sq?.optionItems.length ?? 0) > 0
            ? "decide"
            : isIdeAsk
              ? "attach"
              : isQ
                ? "reply"
                : "attach",
      });
    } else if (st === "failed" || st === "start_failed") {
      const key = `seat:${seat}:failed:${String(st)}`;
      items.push({
        key,
        kind: "failed",
        priority: deriveDecisionPriority({ kind: "failed" }, priorityOverrides.get(key) ?? null),
        badge: st === "start_failed" ? "启动失败" : "反复失败",
        title: `${seat} · ${where}`,
        detail: String(o["waiting_for"] ?? "实例异常停止，需重新启动或清除状态"),
        where,
        seat,
        actionLabel: "清除状态",
        actionType: "clear",
      });
    }
    if (quotaLevel(o) === "at") {
      const key = `quota:${seat}`;
      items.push({
        key,
        kind: "quota",
        priority: deriveDecisionPriority({ kind: "quota" }, priorityOverrides.get(key) ?? null),
        badge: "额度触顶",
        title: `${seat} · ${String(o["account"] ?? o["host"] ?? "-")}`,
        detail: "该席位对应账号额度已触顶，派发前请检查账号余量",
        where,
        seat,
        actionLabel: "查看账号",
        actionType: "accounts",
      });
    }
  }

  // Unread / unanswered message-level threads waiting on person (never re-emit seat-blocker-only
  // dispatches as fake `person_msg` decisions — seat states already emit their own card above).
  const needsThreads = [...threads.values()]
    .filter(
      (t) =>
        t.status === "needs_you" &&
        (t.needsSource === "message" ||
          (t.needsSource === undefined && messageNeedsReason(t) !== null)) &&
        !coveredThreads.has(t.id),
    )
    .sort((a, b) => b.updated.localeCompare(a.updated));
  for (const th of needsThreads) {
    const last = th.messages[th.messages.length - 1];
    const from = last === undefined ? th.opener : senderName(last);
    const snippet =
      last === undefined
        ? th.title
        : last.body
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "")
            .slice(0, 2)
            .join(" ") || th.title;
    const key = `thread:${th.id}:${last?.id ?? ""}`;
    items.push({
      key,
      kind: "person_msg",
      priority: deriveDecisionPriority(
        { kind: "person_msg", title: th.title, detail: snippet },
        priorityOverrides.get(key) ?? null,
      ),
      badge: th.needsReason ?? "等你处理",
      title: `${from} · ${th.title}`,
      detail: snippet,
      where: localDevice,
      threadId: th.id,
      actionLabel: "打开线程",
      actionType: "thread",
    });
  }

  const order = {
    permission: 0,
    question: 1,
    failed: 2,
    proposal: 3,
    join: 4,
    quota: 5,
    person_msg: 6,
  };
  return items.sort(
    (a, b) =>
      priorityRank(a.priority) - priorityRank(b.priority) ||
      order[a.kind] - order[b.kind] ||
      cmpStr(a.title, b.title),
  );
}

/**
 * Picks the 3-tier adaptive fleet density based on seat count (or explicit user override):
 *   1-5   -> "cards"
 *   6-15  -> "rows"    (primary design tier)
 *   16+   -> "grouped" (aggregated by device & wildcard prefix; abnormal seats always popped out)
 *
 * @param {number} count
 * @param {"auto" | "cards" | "rows" | "grouped"} [override]
 * @returns {"cards" | "rows" | "grouped"}
 */
export function fleetTier(count, override = "auto") {
  if (override !== "auto") return override;
  if (count <= 5) return "cards";
  if (count <= 15) return "rows";
  return "grouped";
}

/**
 * Infers a wildcard pool prefix for grouping large fleets (e.g. `worker-03` -> `worker-*`,
 * `dev2` -> `dev*`, or configured `templates` / `names` patterns).
 * @param {string} name
 * @param {string[]} patterns
 */
export function wildcardPrefixOf(name, patterns) {
  for (const pat of patterns) {
    if (!pat.includes("*")) continue;
    const prefix = pat.slice(0, pat.indexOf("*"));
    if (prefix !== "" && name.startsWith(prefix)) return pat;
  }
  const dash = /^([a-zA-Z]+-)\d+$/.exec(name);
  if (dash !== null) return `${dash[1]}*`;
  const num = /^([a-zA-Z]+)\d+$/.exec(name);
  if (num !== null) return `${num[1]}*`;
  return null;
}

/**
 * Builds the 3-tier fleet presentation model.
 * Abnormal seats (`blocked`, `failed`, `start_failed`) are ALWAYS extracted into `abnormal`
 * so they can never be hidden inside collapsed pools.
 *
 * @typedef {{
 *   key: string,
 *   device: string,
 *   local: boolean,
 *   user: string | null,
 *   prefix: string | null,
 *   seats: Record<string, unknown>[],
 *   counts: { working: number, idle: number, abnormal: number, stopped: number, other: number },
 * }} FleetPool
 *
 * @param {Iterable<Record<string, unknown>>} objects
 * @param {Record<string, unknown> | null} rules
 * @param {string} localDevice
 * @param {"auto" | "cards" | "rows" | "grouped"} [override]
 */
export function buildFleetModel(objects, rules, localDevice, override = "auto") {
  const seats = [...objects]
    .filter(isSeat)
    .sort((a, b) => cmpStr(String(a["seat"]), String(b["seat"])));
  const tier = fleetTier(seats.length, override);
  const abnormal = seats.filter((o) => isAbnormalState(o["state"]));
  const normal = seats.filter((o) => !isAbnormalState(o["state"]));

  /** @type {string[]} */
  const patterns = [];
  if (Array.isArray(rules?.["names"])) {
    for (const x of rules["names"]) if (typeof x === "string" && x.includes("*")) patterns.push(x);
  }
  const templates = rules?.["templates"];
  if (templates !== null && typeof templates === "object" && !Array.isArray(templates)) {
    for (const k of Object.keys(/** @type {Record<string, unknown>} */ (templates))) {
      patterns.push(k.includes("*") ? k : `${k}-*`);
    }
  }

  /** @type {Map<string, FleetPool>} */
  const deviceMap = new Map();
  const groupTarget = tier === "cards" ? seats : normal;
  for (const o of groupTarget) {
    const dev =
      typeof o["device_name"] === "string" && o["device_name"] !== ""
        ? o["device_name"]
        : localDevice;
    const local = typeof o["device_name"] !== "string" || o["device_name"] === "";
    const user = typeof o["user"] === "string" && o["user"] !== "" ? o["user"] : null;
    const prefix = tier === "grouped" ? wildcardPrefixOf(String(o["seat"]), patterns) : null;
    const key = prefix !== null ? `${user ?? ""}|${dev}|${prefix}` : `${user ?? ""}|${dev}`;
    let pool = deviceMap.get(key);
    if (pool === undefined) {
      pool = {
        key,
        device: dev,
        local,
        user,
        prefix,
        seats: [],
        counts: { working: 0, idle: 0, abnormal: 0, stopped: 0, other: 0 },
      };
      deviceMap.set(key, pool);
    }
    pool.seats.push(o);
    const st = o["state"];
    if (isWorkingState(st)) pool.counts.working++;
    else if (st === "idle") pool.counts.idle++;
    else if (isAbnormalState(st)) pool.counts.abnormal++;
    else if (st === "stopped") pool.counts.stopped++;
    else pool.counts.other++;
  }

  const pools = [...deviceMap.values()].sort(
    (a, b) =>
      Number(b.local) - Number(a.local) ||
      cmpStr(a.device, b.device) ||
      cmpStr(String(a.prefix ?? ""), String(b.prefix ?? "")),
  );
  return {
    tier,
    total: seats.length,
    abnormal,
    seats,
    pools,
    summary: {
      working: seats.filter((o) => isWorkingState(o["state"])).length,
      idle: seats.filter((o) => o["state"] === "idle").length,
      abnormal: abnormal.length,
      highContext: seats.filter((o) => (context(o) ?? 0) >= 0.75).length,
    },
  };
}

/**
 * Evaluates composer dispatch guardrails for a target seat (decision 0034).
 *
 * @param {Record<string, unknown> | undefined} targetObj
 * @param {string} targetName
 * @param {string | null} hubName
 * @param {string} localDevice
 */
export function dispatchGuard(targetObj, targetName, hubName, localDevice) {
  const state = String(targetObj?.["state"] ?? "unknown");
  const att = /** @type {{ kind?: unknown, since?: unknown } | undefined} */ (
    targetObj?.["attention"]
  );
  const device =
    typeof targetObj?.["device_name"] === "string" && targetObj["device_name"] !== ""
      ? targetObj["device_name"]
      : localDevice;
  const remote = device !== localDevice;
  const bypassingHub = hubName !== null && targetName !== "" && targetName !== hubName;
  const skipPerm = Boolean(targetObj?.["skip_permissions"]);

  if (state === "blocked" && att?.kind !== "question") {
    return {
      blocked: true,
      level: /** @type {"error"} */ ("error"),
      reason: `席位 ${targetName} 正在等待宿主批准命令，不能直接派发：请在 ${device} 上执行 batolin attach ${targetName} 处理。`,
      bypassingHub,
      remote,
      device,
      skipPerm,
      canDirectQuestion: false,
    };
  }
  if (state === "failed" || state === "start_failed") {
    return {
      blocked: true,
      level: /** @type {"error"} */ ("error"),
      reason: `席位 ${targetName} 处于 ${state} 状态，请先重启实例或清除故障状态后再派发。`,
      bypassingHub,
      remote,
      device,
      skipPerm,
      canDirectQuestion: false,
    };
  }
  const canDirectQuestion = state === "blocked" && att?.kind === "question";
  return {
    blocked: false,
    level: /** @type {"warn" | "info" | "none"} */ (
      bypassingHub && !canDirectQuestion ? "warn" : canDirectQuestion ? "info" : "none"
    ),
    reason: canDirectQuestion
      ? `${targetName} 正在等你回答问题，发送内容将直接送入它的会话。`
      : bypassingHub
        ? `直发给 ${targetName}：总控 ${hubName} 看不到这条消息（可勾选下方 passive 抄送）。`
        : "",
    bypassingHub,
    remote,
    device,
    skipPerm,
    canDirectQuestion,
  };
}

/** Canonical 3x3 grid slot indices (0..8) for standard 1..6 die faces (subitizing geometry). */
export const DIE_PIP_SLOTS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

/**
 * Splits a line's seats into flat, non-occluded Die-Face tiles (at most 6 pips per tile).
 * Abnormal seats are always ordered first on the primary tile so no alert is ever hidden.
 *
 * @typedef {{
 *   key: string,
 *   device: string,
 *   local: boolean,
 *   user: string | null,
 *   partIndex: number,
 *   partTotal: number,
 *   seats: Record<string, unknown>[],
 *   slots: number[],
 *   counts: { working: number, idle: number, abnormal: number, stopped: number },
 * }} DieTile
 *
 * @param {Iterable<Record<string, unknown>>} objects
 * @param {string} localDevice
 * @returns {DieTile[]}
 */
export function buildDieTiles(objects, localDevice) {
  const seats = [...objects].filter(isSeat);
  const users = new Set(
    seats
      .map((s) => (typeof s["user"] === "string" && s["user"] !== "" ? s["user"] : null))
      .filter((u) => u !== null),
  );
  const team = users.size > 1;

  /** @type {Map<string, { device: string, local: boolean, user: string | null, seats: Record<string, unknown>[] }>} */
  const groups = new Map();
  for (const o of seats) {
    const dev =
      typeof o["device_name"] === "string" && o["device_name"] !== ""
        ? o["device_name"]
        : localDevice;
    const local = typeof o["device_name"] !== "string" || o["device_name"] === "";
    const user = team && typeof o["user"] === "string" && o["user"] !== "" ? o["user"] : null;
    const key = `${user ?? ""}|${dev}`;
    let g = groups.get(key);
    if (g === undefined) {
      g = { device: dev, local, user, seats: [] };
      groups.set(key, g);
    }
    g.seats.push(o);
  }

  /** Priority: abnormal -> working -> idle -> starting -> stopped/unknown, then name. */
  const seatRank = (/** @type {Record<string, unknown>} */ o) => {
    const st = o["state"];
    if (isAbnormalState(st)) return 0;
    if (isWorkingState(st)) return 1;
    if (st === "idle") return 2;
    if (st === "starting") return 3;
    return 4;
  };

  const orderedGroups = [...groups.values()].sort(
    (a, b) =>
      Number(b.local) - Number(a.local) ||
      cmpStr(String(a.user ?? ""), String(b.user ?? "")) ||
      cmpStr(a.device, b.device),
  );

  /** @type {DieTile[]} */
  const tiles = [];
  for (const g of orderedGroups) {
    g.seats.sort(
      (a, b) => seatRank(a) - seatRank(b) || cmpStr(String(a["seat"]), String(b["seat"])),
    );
    const totalParts = Math.max(1, Math.ceil(g.seats.length / 6));
    for (let i = 0; i < totalParts; i++) {
      const slice = g.seats.slice(i * 6, (i + 1) * 6);
      const n = /** @type {1 | 2 | 3 | 4 | 5 | 6} */ (Math.max(1, Math.min(6, slice.length)));
      const counts = { working: 0, idle: 0, abnormal: 0, stopped: 0 };
      for (const o of slice) {
        if (isAbnormalState(o["state"])) counts.abnormal++;
        else if (isWorkingState(o["state"])) counts.working++;
        else if (o["state"] === "idle") counts.idle++;
        else counts.stopped++;
      }
      tiles.push({
        key: `${g.user ?? ""}|${g.device}#${i}`,
        device: g.device,
        local: g.local,
        user: g.user,
        partIndex: i,
        partTotal: totalParts,
        seats: slice,
        slots: DIE_PIP_SLOTS[n],
        counts,
      });
    }
  }
  return tiles;
}

/**
 * Normalizes declarative Phase 1 `ui.link_rules` (e.g. self-hosted GitLab, internal issue trackers,
 * or doc portals configured in local `config.json`) without executing user scripts.
 *
 * @typedef {{ host: string, provider: string, kind: "gitlab" | "github" | "issue" | "doc" | "generic" }} CustomLinkRule
 * @param {unknown} raw
 * @returns {CustomLinkRule[]}
 */
export function normalizeLinkRules(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {CustomLinkRule[]} */
  const out = [];
  const validKinds = new Set(["gitlab", "github", "issue", "doc", "generic"]);
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const o = /** @type {Record<string, unknown>} */ (item);
    const host =
      typeof o["host"] === "string"
        ? o["host"]
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\//, "")
            .replace(/\/.*$/, "")
        : "";
    const provider = typeof o["provider"] === "string" ? o["provider"].trim().slice(0, 24) : "";
    if (!host || !provider) continue;
    const rawKind = typeof o["kind"] === "string" ? o["kind"].trim().toLowerCase() : "generic";
    const kind = /** @type {CustomLinkRule["kind"]} */ (
      validKinds.has(rawKind) ? rawKind : "generic"
    );
    out.push({ host, provider, kind });
    if (out.length >= 24) break;
  }
  return out;
}

/**
 * Extracts Phase 1 declarative `signals.badges` and `signals.links` published by local Connectors
 * or adapters (pure JSON data; strictly `http:`/`https:` URLs only, zero script execution).
 *
 * @typedef {{ label: string, tone: "ok" | "warn" | "bad" | "info" }} SeatSignalBadge
 * @typedef {{ label: string, url: string, provider: string }} SeatSignalLink
 * @param {Record<string, unknown> | undefined} obj
 * @returns {{ badges: SeatSignalBadge[], links: SeatSignalLink[] } | null}
 */
export function extractSeatSignalsMeta(obj) {
  const sig = /** @type {Record<string, unknown> | undefined} */ (obj?.["signals"]);
  if (sig === undefined || sig === null || typeof sig !== "object") return null;
  /** @type {SeatSignalBadge[]} */
  const badges = [];
  const validTones = new Set(["ok", "warn", "bad", "info"]);
  if (Array.isArray(sig["badges"])) {
    for (const item of sig["badges"]) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const b = /** @type {Record<string, unknown>} */ (item);
      const label = typeof b["label"] === "string" ? b["label"].trim().slice(0, 40) : "";
      if (!label) continue;
      const rawTone = typeof b["tone"] === "string" ? b["tone"].trim().toLowerCase() : "info";
      const tone = /** @type {SeatSignalBadge["tone"]} */ (
        validTones.has(rawTone) ? rawTone : "info"
      );
      badges.push({ label, tone });
      if (badges.length >= 6) break;
    }
  }
  /** @type {SeatSignalLink[]} */
  const links = [];
  /** @type {Set<string>} */
  const seenUrls = new Set();
  if (Array.isArray(sig["links"])) {
    for (const item of sig["links"]) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const l = /** @type {Record<string, unknown>} */ (item);
      const rawUrl = typeof l["url"] === "string" ? l["url"].trim() : "";
      if (!rawUrl || seenUrls.has(rawUrl)) continue;
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        continue;
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      seenUrls.add(rawUrl);
      const provider =
        typeof l["provider"] === "string" && l["provider"].trim() !== ""
          ? l["provider"].trim().slice(0, 24)
          : parsed.hostname.replace(/^www\./, "");
      const label =
        typeof l["label"] === "string" && l["label"].trim() !== ""
          ? l["label"].trim().slice(0, 48)
          : parsed.pathname.replace(/^\/+/, "").slice(0, 32) || parsed.hostname;
      links.push({ label, url: rawUrl, provider });
      if (links.length >= 6) break;
    }
  }
  if (badges.length === 0 && links.length === 0) return null;
  return { badges, links };
}

/**
 * Zero-egress offline link parser for structured link chips inside the composer & decision sheet.
 * Supports Phase 1 declarative `customRules` (for self-hosted GitLab/issue/doc portals) plus
 * built-in GitHub, GitLab, Feishu/Lark, Figma, and Linear recognition with zero network egress.
 *
 * @typedef {{ url: string, host: string, provider: string, label: string }} ParsedLink
 * @param {string} text
 * @param {readonly CustomLinkRule[]} [customRules]
 * @returns {ParsedLink[]}
 */
export function parseLinks(text, customRules = []) {
  const re = /https?:\/\/[^\s<>()[\]"']+/g;
  /** @type {ParsedLink[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const match of text.matchAll(re)) {
    const raw = match[0].replace(/[.,;:!?。，；：！？）)]+$/, "");
    if (seen.has(raw)) continue;
    let u;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    seen.add(raw);
    const host = u.hostname.toLowerCase();
    const segs = u.pathname.split("/").filter((s) => s !== "");
    let provider = host.replace(/^www\./, "");
    let label = segs.slice(0, 3).join("/") || host;

    const customHit = customRules.find((r) => host === r.host || host.endsWith(`.${r.host}`));
    if (customHit !== undefined) {
      provider = customHit.provider;
      if (customHit.kind === "gitlab" && segs.length >= 2) {
        const mrIdx = segs.indexOf("merge_requests");
        const issIdx = segs.indexOf("issues");
        if (mrIdx >= 0 && segs[mrIdx + 1] !== undefined) {
          label = `${segs[0]}/${segs[1]} !${segs[mrIdx + 1]}`;
        } else if (issIdx >= 0 && segs[issIdx + 1] !== undefined) {
          label = `${segs[0]}/${segs[1]} #${segs[issIdx + 1]}`;
        } else {
          label = `${segs[0]}/${segs[1]}`;
        }
      } else if (customHit.kind === "github" && segs.length >= 2) {
        const repo = `${segs[0]}/${segs[1]}`;
        label =
          (segs[2] === "pull" || segs[2] === "issues") && segs[3] !== undefined
            ? `${repo} #${segs[3]}`
            : repo;
      } else if (customHit.kind === "issue") {
        const key = segs.find((s) => /^[A-Z][A-Z0-9]+-\d+$/.test(s));
        label = key ?? (segs.slice(0, 2).join("/") || host);
      } else if (label.length > 32) {
        label = `${label.slice(0, 31)}…`;
      }
    } else if (host === "github.com" && segs.length >= 2) {
      provider = "GitHub";
      const repo = `${segs[0]}/${segs[1]}`;
      if ((segs[2] === "pull" || segs[2] === "issues") && segs[3] !== undefined) {
        label = `${repo} #${segs[3]}`;
      } else {
        label = repo;
      }
    } else if (host.includes("gitlab") && segs.length >= 2) {
      provider = "GitLab";
      const mrIdx = segs.indexOf("merge_requests");
      const issIdx = segs.indexOf("issues");
      if (mrIdx >= 0 && segs[mrIdx + 1] !== undefined) {
        label = `${segs[0]}/${segs[1]} !${segs[mrIdx + 1]}`;
      } else if (issIdx >= 0 && segs[issIdx + 1] !== undefined) {
        label = `${segs[0]}/${segs[1]} #${segs[issIdx + 1]}`;
      } else {
        label = `${segs[0]}/${segs[1]}`;
      }
    } else if (host.includes("feishu.cn") || host.includes("larkoffice.com")) {
      provider = "飞书";
      const kindMap = {
        docx: "文档",
        wiki: "知识库",
        base: "多维表格",
        sheets: "表格",
        slides: "幻灯片",
      };
      const k = segs[0] ?? "";
      const kLabel = kindMap[/** @type {keyof typeof kindMap} */ (k)] ?? "链接";
      label = `${kLabel} ${(segs[1] ?? "").slice(0, 12)}`;
    } else if (host === "figma.com" || host.endsWith(".figma.com")) {
      provider = "Figma";
      label = decodeURIComponent(segs[2] ?? segs[1] ?? "设计稿").slice(0, 28);
    } else if (host === "linear.app") {
      provider = "Linear";
      const iss = segs.find((s) => /^[A-Z]+-\d+$/.test(s));
      label = iss ?? segs.slice(0, 2).join("/");
    } else if (label.length > 32) {
      label = `${label.slice(0, 31)}…`;
    }
    out.push({ url: raw, host, provider, label });
  }
  return out;
}

/**
 * Whether a root thread (or any of its descendants) directly involves the human operator `me`.
 * Used by the "与我有关 / 全部" scope filter on the Focus Stage.
 * @param {Thread} root
 * @param {Map<string, Thread>} threads
 * @param {string} me
 */
export function isThreadRelevantToMe(root, threads, me) {
  const all = [root, ...descendants(threads, root.id).map((d) => d.thread)];
  return all.some(
    (th) =>
      th.status === "needs_you" ||
      th.openerKind === "person" ||
      th.opener === me ||
      th.participants.includes(me) ||
      th.messages.some((m) => m.from?.kind === "person" || recipient(m.subject)?.kind === "person"),
  );
}

/** Minutes since `ts` at `now`. @param {string} ts @param {number} now */
export function minutesSince(ts, now) {
  const t = Date.parse(ts);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.floor((now - t) / 60_000));
}

/** Human-friendly relative time in Chinese. @param {string} ts @param {number} now */
export function agoText(ts, now) {
  const mins = minutesSince(ts, now);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  return `${Math.floor(hrs / 24)} 天前`;
}

/** A time as `HH:MM`, in this browser's time zone. @param {string} ts */
export function clock(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Groups owned seats into shared account quota pools (strictly excludes foreign users' accounts
 * to honor spec §6.2 privacy boundaries).
 *
 * @typedef {{ id: string, label: string, host: string, level: "ok" | "near" | "at",
 *   usedPct: number, seats: string[] }} AccountPool
 * @param {Iterable<Record<string, unknown>>} objects
 * @param {string} me current operator user name
 * @returns {AccountPool[]}
 */
export function accountQuotaPools(objects, me) {
  /** @type {Map<string, AccountPool>} */
  const pools = new Map();
  const levelRank = { ok: 0, near: 1, at: 2 };
  for (const o of objects) {
    if (!isSeat(o)) continue;
    const owner = typeof o["user"] === "string" && o["user"] !== "" ? o["user"] : null;
    // Never reveal or aggregate foreign collaborators' private accounts (§6.2).
    if (owner !== null && owner !== me) continue;
    const host = typeof o["host"] === "string" && o["host"] !== "" ? o["host"] : "claude-code";
    const acct =
      typeof o["account"] === "string" && o["account"] !== ""
        ? o["account"]
        : host === "codex"
          ? "~/.codex"
          : host === "antigravity"
            ? "antigravity"
            : host === "dsh"
              ? "~/.dsh"
              : "~/.claude";
    const key = `${host}|${acct}`;
    const signals = /** @type {{ quota?: { level?: unknown, used?: unknown } } | undefined} */ (
      o["signals"]
    );
    const rawLevel = signals?.quota?.level;
    const lvl = rawLevel === "at" || rawLevel === "near" ? rawLevel : "ok";
    const rawUsed = signals?.quota?.used;
    const pct =
      typeof rawUsed === "number"
        ? Math.max(0, Math.min(100, Math.round(rawUsed * 100)))
        : lvl === "at"
          ? 100
          : lvl === "near"
            ? 84
            : 36;
    let pool = pools.get(key);
    if (pool === undefined) {
      pool = { id: key, label: acct, host, level: lvl, usedPct: pct, seats: [] };
      pools.set(key, pool);
    }
    pool.seats.push(String(o["seat"]));
    if (levelRank[lvl] > levelRank[pool.level]) pool.level = lvl;
    if (pct > pool.usedPct) pool.usedPct = pct;
  }
  return [...pools.values()].sort(
    (a, b) => levelRank[b.level] - levelRank[a.level] || a.label.localeCompare(b.label),
  );
}

/**
 * Extracts explicit cross-user `open` gate bridges declared in rules (spec §6.2).
 *
 * @typedef {{ id: string, fromUser: string, toUser: string, fromMatch: string, toMatch: string,
 *   maxDeliver: string, seats: string[] }} OpenGate
 * @param {Record<string, unknown> | null} rules
 * @param {Iterable<Record<string, unknown>>} objects
 * @param {string} me
 * @returns {OpenGate[]}
 */
export function openGates(rules, objects, me) {
  const seats = [...objects].filter(isSeat);
  const byUser = new Map();
  for (const s of seats) {
    const u = typeof s["user"] === "string" && s["user"] !== "" ? s["user"] : me;
    const list = byUser.get(u) ?? [];
    list.push(String(s["seat"]));
    byUser.set(u, list);
  }
  if (byUser.size <= 1) return [];

  /** @param {string} pat @param {string[]} pool */
  const matchNames = (pat, pool) => {
    const clean = pat.startsWith("seat.") ? pat.slice(5) : pat;
    if (clean === "*" || clean === ">") return [...pool];
    if (clean.endsWith("*")) {
      const p = clean.slice(0, -1);
      return pool.filter((n) => n.startsWith(p));
    }
    return pool.includes(clean) ? [clean] : [];
  };

  /** @type {OpenGate[]} */
  const out = [];
  const rawOpen = rules?.["open"];
  if (Array.isArray(rawOpen)) {
    for (let i = 0; i < rawOpen.length; i++) {
      const item = /** @type {Record<string, unknown> | undefined} */ (rawOpen[i]);
      if (item === undefined || item === null) continue;
      const fromObj = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (item["from"]);
      const toObj = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (item["to"]);
      const fromUser = typeof fromObj?.user === "string" && fromObj.user !== "" ? fromObj.user : me;
      const toUser = typeof toObj?.user === "string" && toObj.user !== "" ? toObj.user : me;
      if (fromUser === toUser) continue;
      const fromMatch = typeof fromObj?.match === "string" ? fromObj.match : "*";
      const toMatch = typeof toObj?.match === "string" ? toObj.match : "*";
      const maxDeliver =
        typeof item["deliver"] === "string" && item["deliver"] !== "" ? item["deliver"] : "passive";
      const foreignUser = fromUser === me ? toUser : fromUser;
      const foreignMatch = fromUser === me ? toMatch : fromMatch;
      const matched = matchNames(foreignMatch, byUser.get(foreignUser) ?? []);
      out.push({
        id: `gate-${i}-${foreignUser}`,
        fromUser,
        toUser,
        fromMatch,
        toMatch,
        maxDeliver,
        seats: matched,
      });
    }
  }

  // Fallback when a multi-user line has not yet expanded explicit `open` entries in rules:
  // synthesize one honest default `passive` bridge per collaborator so the trust divider is never blank.
  if (out.length === 0) {
    for (const [u, list] of byUser) {
      if (u === me) continue;
      out.push({
        id: `gate-default-${u}`,
        fromUser: me,
        toUser: u,
        fromMatch: "*",
        toMatch: `${u}-*`,
        maxDeliver: "passive",
        seats: [...list],
      });
    }
  }
  return out;
}

/**
 * Extracts active conditional dispatches (`delivery === "conditional"` or `wait_for` pending)
 * and evaluates which prerequisite threads/messages are satisfied vs still pending.
 *
 * @typedef {{ id: string, subject: string, targetSeat: string, fromSeat: string, rootId: string,
 *   body: string, ts: string, waitFor: string[], satisfied: string[], pending: string[],
 *   ready: boolean }} ConditionalTask
 * @param {Iterable<Record<string, unknown>>} messages
 * @param {Map<string, Thread>} threads
 * @returns {ConditionalTask[]}
 */
export function conditionalTasks(messages, threads) {
  /** @type {ConditionalTask[]} */
  const out = [];
  for (const raw of messages) {
    const stage = raw["stage"] ?? raw["delivery"];
    const waitFor = Array.isArray(raw["wait_for"])
      ? /** @type {unknown[]} */ (raw["wait_for"]).filter((x) => typeof x === "string")
      : [];
    if (stage !== "conditional" || waitFor.length === 0) continue;
    const id = String(raw["id"] ?? "");
    const subject = String(raw["subject"] ?? "");
    const to = recipient(subject);
    if (to === null || to.kind !== "seat") continue;
    const fromObj = /** @type {{ name?: unknown } | undefined} */ (raw["from"]);
    const fromSeat = typeof fromObj?.name === "string" ? fromObj.name : "you";
    const refs = Array.isArray(raw["refs"])
      ? /** @type {unknown[]} */ (raw["refs"]).filter((x) => typeof x === "string")
      : [];
    const rootId = threads.has(id) ? rootOf(threads, id) : (refs[0] ?? id);
    /** @type {string[]} */
    const satisfied = [];
    /** @type {string[]} */
    const pending = [];
    for (const dep of waitFor) {
      const th = threads.get(dep);
      if (th !== undefined && th.status === "done") satisfied.push(dep);
      else pending.push(dep);
    }
    out.push({
      id,
      subject,
      targetSeat: to.name,
      fromSeat,
      rootId,
      body: String(raw["body"] ?? ""),
      ts: String(raw["ts"] ?? ""),
      waitFor,
      satisfied,
      pending,
      ready: pending.length === 0,
    });
  }
  return out;
}

/**
 * Computes the exact cascade-cancel impact along a root thread's `refs` subtree.
 * Distinguishes owned working seats from foreign collaborator seats (which only receive a notice).
 *
 * @typedef {{ rootId: string, threadIds: string[], workingSeats: string[], blockedSeats: string[],
 *   foreignSeats: string[], conditionalIds: string[] }} SubtreeImpact
 * @param {string} rootId
 * @param {Map<string, Thread>} threads
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Iterable<Record<string, unknown>>} messages
 * @param {string} me
 * @returns {SubtreeImpact}
 */
export function subtreeImpact(rootId, threads, states, messages, me) {
  const root = threads.get(rootId);
  if (root === undefined) {
    return {
      rootId,
      threadIds: [],
      workingSeats: [],
      blockedSeats: [],
      foreignSeats: [],
      conditionalIds: [],
    };
  }
  const tree = [root, ...descendants(threads, rootId).map((d) => d.thread)];
  const threadIds = tree.map((t) => t.id);
  const idSet = new Set(threadIds);
  /** @type {Set<string>} */
  const working = new Set();
  /** @type {Set<string>} */
  const blocked = new Set();
  /** @type {Set<string>} */
  const foreign = new Set();
  for (const th of tree) {
    if (th.status === "done") continue;
    for (const name of th.assignees) {
      const o = states.get(name);
      if (o === undefined) continue;
      const owner = typeof o["user"] === "string" && o["user"] !== "" ? o["user"] : me;
      if (owner !== me) {
        foreign.add(name);
        continue;
      }
      if (isWorkingState(o["state"])) working.add(name);
      else if (isAbnormalState(o["state"])) blocked.add(name);
    }
  }
  const conds = conditionalTasks(messages, threads).filter(
    (c) => idSet.has(c.id) || idSet.has(c.rootId),
  );
  return {
    rootId,
    threadIds,
    workingSeats: [...working],
    blockedSeats: [...blocked],
    foreignSeats: [...foreign],
    conditionalIds: conds.map((c) => c.id),
  };
}

/**
 * Extracts genuine live causal flow edges (`reply_to` / `refs` / conditional `wait_for`)
 * classified by physical boundary (`same_device`, `cross_device`, `cross_user`).
 *
 * @typedef {{ id: string, from: string, to: string, boundary: "same_device" | "cross_device" | "cross_user",
 *   conditional: boolean, condId: string | null, waitCount: number, live: boolean,
 *   highlighted: boolean, count: number, threadId: string }} CausalFlowEdge
 * @param {Iterable<Record<string, unknown>>} messages
 * @param {Map<string, Thread>} threads
 * @param {string | null} highlightThreadId
 * @param {Map<string, Record<string, unknown>>} states
 * @param {string} me
 * @param {string} localDevice
 * @returns {CausalFlowEdge[]}
 */
export function activeFlowEdges(messages, threads, highlightThreadId, states, me, localDevice) {
  /** @type {Set<string> | null} */
  let hiThreads = null;
  if (highlightThreadId !== null && threads.has(highlightThreadId)) {
    const rId = rootOf(threads, highlightThreadId);
    hiThreads = new Set([rId, ...descendants(threads, rId).map((d) => d.thread.id)]);
  }

  /** @type {Map<string, string>} */
  const msgToThread = new Map();
  for (const th of threads.values()) {
    for (const m of th.messages) msgToThread.set(m.id, th.id);
  }

  /** @param {string} name */
  const userOf = (name) => {
    const o = states.get(name);
    const u = o?.["user"];
    return typeof u === "string" && u !== "" ? u : me;
  };
  /** @param {string} name */
  const devOf = (name) => {
    const o = states.get(name);
    const d = o?.["device_name"];
    return typeof d === "string" && d !== "" ? d : localDevice;
  };

  /** @type {Map<string, CausalFlowEdge>} */
  const edges = new Map();

  for (const raw of messages) {
    const stage = raw["stage"] ?? raw["delivery"];
    if (stage === "cancelled") continue;
    const id = String(raw["id"] ?? "");
    const subject = String(raw["subject"] ?? "");
    const to = recipient(subject);
    if (to === null || to.kind !== "seat") continue;
    const fromObj = /** @type {{ kind?: unknown, name?: unknown } | undefined} */ (raw["from"]);
    const fromKind = String(fromObj?.kind ?? "");
    const isCond = stage === "conditional";
    const waitFor = Array.isArray(raw["wait_for"])
      ? /** @type {unknown[]} */ (raw["wait_for"]).filter((x) => typeof x === "string")
      : [];
    let fromName = typeof fromObj?.name === "string" ? fromObj.name : "";

    // For human-created conditional dispatches, anchor the dependency edge from the prerequisite
    // thread's assignee seat so the canvas visibly shows which seat unlocks the waiting seat!
    if (isCond && fromKind === "person") {
      fromName = "";
      for (const depId of waitFor) {
        const depTh = threads.get(depId);
        const depSeat = depTh?.assignees.find((s) => s !== to.name && states.has(s));
        if (depSeat !== undefined) {
          fromName = depSeat;
          break;
        }
      }
      if (!fromName) {
        const fallback = [...states.keys()].find(
          (s) => s !== to.name && isSeat(/** @type {Record<string, unknown>} */ (states.get(s))),
        );
        if (fallback !== undefined) fromName = fallback;
      }
    } else if (fromKind !== "seat" && fromKind !== "source") {
      continue;
    }
    if (!fromName || fromName === to.name) continue;
    if (!states.has(fromName) || !states.has(to.name)) continue;

    const tid = msgToThread.get(id) ?? id;
    const th = threads.get(tid);
    const key = isCond ? `cond|${id}` : `${fromName}->${to.name}`;

    const u1 = userOf(fromName);
    const u2 = userOf(to.name);
    /** @type {"same_device" | "cross_device" | "cross_user"} */
    const boundary =
      u1 !== u2
        ? "cross_user"
        : devOf(fromName) !== devOf(to.name)
          ? "cross_device"
          : "same_device";

    const stTo = states.get(to.name)?.["state"];
    const stFrom = states.get(fromName)?.["state"];
    const isLive =
      isCond ||
      th?.status === "active" ||
      th?.status === "needs_you" ||
      isWorkingState(stTo) ||
      isAbnormalState(stTo) ||
      isWorkingState(stFrom);
    const isHi = hiThreads !== null && hiThreads.has(tid);

    const prev = edges.get(key);
    if (prev === undefined) {
      edges.set(key, {
        id: key,
        from: fromName,
        to: to.name,
        boundary,
        conditional: isCond,
        condId: isCond ? id : null,
        waitCount: waitFor.length,
        live: isLive,
        highlighted: isHi,
        count: 1,
        threadId: tid,
      });
    } else {
      prev.count++;
      if (isLive) prev.live = true;
      if (isHi) prev.highlighted = true;
    }
  }
  return [...edges.values()];
}

/**
 * Builds Layer-2 timeline tree summary for a root task, including fan-out rollup,
 * external anchor source, blocked seats, and chronological interactive event chips.
 *
 * @typedef {{ id: string, threadId: string, seat: string, label: string,
 *   status: "done" | "blocked" | "working" | "cond" | "quiet" | "cancelled",
 *   isConditional: boolean, condId: string | null, waitPending: number, waitTotal: number,
 *   ts: string }} TimelineChip
 * @typedef {{ root: Thread, anchorSource: string | null, totalChildren: number, doneChildren: number,
 *   blockedSeats: string[], pendingConds: ConditionalTask[], events: TimelineChip[] }} TaskTreeSummary
 * @param {string} rootId
 * @param {Map<string, Thread>} threads
 * @param {Map<string, Record<string, unknown>>} states
 * @param {ConditionalTask[]} conditionals
 * @returns {TaskTreeSummary | null}
 */
export function taskTreeSummary(rootId, threads, states, conditionals) {
  const root = threads.get(rootId);
  if (root === undefined) return null;
  const desc = descendants(threads, rootId).map((d) => d.thread);
  const all = [root, ...desc];
  const allIds = new Set(all.map((t) => t.id));

  const anchorSource =
    root.openerKind === "source"
      ? root.opener
      : (root.messages.find((m) => m.from?.kind === "source")?.from?.name ?? null);

  const conds = conditionals.filter((c) => allIds.has(c.id) || allIds.has(c.rootId));
  const condById = new Map(conds.map((c) => [c.id, c]));

  /** @type {Set<string>} */
  const blockedSeats = new Set();
  for (const th of all) {
    if (th.status === "done") continue;
    for (const s of th.assignees) {
      if (isAbnormalState(states.get(s)?.["state"])) blockedSeats.add(s);
    }
  }

  /** @type {TimelineChip[]} */
  const events = [];
  for (const th of all) {
    const first = th.messages[0];
    if (first === undefined) continue;
    const to = recipient(first.subject);
    const seatName = to?.kind === "seat" ? to.name : (th.assignees[0] ?? th.opener);
    const cond = condById.get(first.id) ?? null;
    const cancelled =
      /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (first))["stage"] ===
      "cancelled";

    /** @type {TimelineChip["status"]} */
    let status = "quiet";
    if (cancelled) status = "cancelled";
    else if (cond !== null) status = "cond";
    else if (th.status === "done") status = "done";
    else if (th.status === "needs_you") status = "blocked";
    else if (th.status === "active") status = "working";

    events.push({
      id: first.id,
      threadId: th.id,
      seat: seatName,
      label: cond !== null ? `${seatName} · 等${cond.pending.length}` : seatName,
      status,
      isConditional: cond !== null,
      condId: cond?.id ?? null,
      waitPending: cond?.pending.length ?? 0,
      waitTotal: cond?.waitFor.length ?? 0,
      ts: first.ts,
    });
  }

  events.sort((a, b) => cmpStr(a.ts, b.ts));
  const doneChildren = desc.filter((c) => c.status === "done").length;

  return {
    root,
    anchorSource,
    totalChildren: desc.length,
    doneChildren,
    blockedSeats: [...blockedSeats],
    pendingConds: conds,
    events,
  };
}

/** Matches a Batolin seat pattern (`"*"`, `"worker-*"`, `"seat.beta"`, or exact name). @param {string} pat @param {string} seat */
function matchSeatPattern(pat, seat) {
  const clean = pat.startsWith("seat.") ? pat.slice(5) : pat;
  if (clean === "*" || clean === ">") return true;
  if (clean.endsWith("*")) return seat.startsWith(clean.slice(0, -1));
  return clean === seat;
}

/** Numeric rank of Batolin deliver tier (passive < turn < now). @param {string | null} d */
function deliverRank(d) {
  if (d === "passive") return 1;
  if (d === "turn") return 2;
  if (d === "now") return 3;
  return 0;
}

/**
 * Evaluates full real-time Permission & Governance reachability for a given actor (`"__person__"` or seat name).
 * Strictly honors Batolin's `star.hub`, `grants`, `deny` (deny-overrides), `manage`, `open` airlocks,
 * and §6.2 cross-user zero-trust default isolation.
 *
 * @typedef {{
 *   target: string,
 *   effect: "allow" | "deny" | "isolated",
 *   maxDeliver: "passive" | "turn" | "now" | null,
 *   canManage: boolean,
 *   boundary: "same_user" | "cross_user",
 *   ruleSource: string,
 *   bypassWarning: boolean,
 * }} PermissionRelation
 * @typedef {{
 *   actor: string,
 *   isPerson: boolean,
 *   actorUser: string,
 *   hubName: string | null,
 *   outgoing: Map<string, PermissionRelation>,
 *   incoming: Map<string, PermissionRelation>,
 *   manageTargets: Set<string>,
 *   denyTargets: Set<string>,
 *   allowCount: number,
 *   denyCount: number,
 *   isolatedCount: number,
 *   manageCount: number,
 * }} PermissionMatrix
 * @param {Record<string, unknown> | null} rules
 * @param {Map<string, Record<string, unknown>>} states
 * @param {string} me
 * @param {string} actor `"__person__"` for human operator or a seat name
 * @returns {PermissionMatrix}
 */
export function evaluatePermissions(rules, states, me, actor) {
  const isPerson = actor === "__person__";
  const allSeats = [...states.values()].filter(isSeat);
  const star = /** @type {{ hub?: unknown } | undefined} */ (rules?.["star"]);
  const hubName = typeof star?.hub === "string" && star.hub !== "" ? star.hub : null;
  const userOf = (/** @type {Record<string, unknown> | undefined} */ o) => {
    const u = o?.["user"];
    return typeof u === "string" && u !== "" ? u : me;
  };
  const actorObj = isPerson ? undefined : states.get(actor);
  const actorUser = isPerson ? me : userOf(actorObj);

  const rawGrants = Array.isArray(rules?.["grants"])
    ? /** @type {Record<string, unknown>[]} */ (rules["grants"])
    : [];
  const rawDenies = Array.isArray(rules?.["deny"])
    ? /** @type {Record<string, unknown>[]} */ (rules["deny"])
    : [];
  const rawManage = Array.isArray(rules?.["manage"])
    ? /** @type {Record<string, unknown>[]} */ (rules["manage"])
    : [];
  const rawOpen = Array.isArray(rules?.["open"])
    ? /** @type {Record<string, unknown>[]} */ (rules["open"])
    : [];

  /** Checks whether `fromSeat` holds `manage.start_stop` over `toSeat`. @param {string} from @param {string} to */
  const checksManage = (from, to) => {
    if (from === "__person__") return userOf(states.get(to)) === me;
    for (const m of rawManage) {
      if (m["seat"] !== from || !Array.isArray(m["start_stop"])) continue;
      for (const pat of m["start_stop"]) {
        if (typeof pat === "string" && matchSeatPattern(pat, to)) return true;
      }
    }
    return false;
  };

  /** Evaluates directed permission `from -> to`. @param {string} from @param {string} to @returns {PermissionRelation} */
  const evalPair = (from, to) => {
    const toObj = states.get(to);
    const toUser = userOf(toObj);
    const fromUser = from === "__person__" ? me : userOf(states.get(from));
    const boundary = fromUser === toUser ? "same_user" : "cross_user";
    const canManage = checksManage(from, to);

    // 1. Explicit deny always wins
    if (from !== "__person__") {
      for (const d of rawDenies) {
        if (d["from"] === from && typeof d["to"] === "string" && matchSeatPattern(d["to"], to)) {
          return {
            target: to,
            effect: "deny",
            maxDeliver: null,
            canManage,
            boundary,
            ruleSource: "rules.deny 显式拦截",
            bypassWarning: false,
          };
        }
      }
      for (const g of rawGrants) {
        const gFrom = g["seat"] ?? g["from"];
        if (gFrom !== from) continue;
        const isDenyGrant = g["effect"] === "deny" || g["action"] === "deny";
        const denyList = [
          ...(Array.isArray(g["deny"]) ? g["deny"] : []),
          ...(isDenyGrant && Array.isArray(g["publish"]) ? g["publish"] : []),
          ...(isDenyGrant && Array.isArray(g["to"]) ? g["to"] : []),
        ];
        if (denyList.some((p) => typeof p === "string" && matchSeatPattern(p, to))) {
          return {
            target: to,
            effect: "deny",
            maxDeliver: null,
            canManage,
            boundary,
            ruleSource: "grants.deny 显式拦截",
            bypassWarning: false,
          };
        }
      }
    }

    // 2. Cross-user boundary: STRICT zero-trust isolation unless matched by explicit `rules.open` airlock!
    if (boundary === "cross_user") {
      /** @type {"passive" | "turn" | "now" | null} */
      let bestDeliver = null;
      for (const op of rawOpen) {
        const f = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (op["from"]);
        const t = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (op["to"]);
        const fUser = typeof f?.user === "string" ? f.user : null;
        const tUser = typeof t?.user === "string" ? t.user : null;
        const fPat = typeof f?.match === "string" ? f.match : "*";
        const tPat = typeof t?.match === "string" ? t.match : "*";
        const deliv =
          op["deliver"] === "now" ? "now" : op["deliver"] === "passive" ? "passive" : "turn";
        const forward =
          fUser === fromUser &&
          tUser === toUser &&
          (from === "__person__" ? false : matchSeatPattern(fPat, from)) &&
          matchSeatPattern(tPat, to);
        // Reply return channel along an open airlock
        const reverse =
          fUser === toUser &&
          tUser === fromUser &&
          matchSeatPattern(fPat, to) &&
          (from === "__person__" ? false : matchSeatPattern(tPat, from));
        if (forward || reverse) {
          if (deliverRank(deliv) > deliverRank(bestDeliver)) bestDeliver = deliv;
        }
      }
      if (bestDeliver !== null) {
        return {
          target: to,
          effect: "allow",
          maxDeliver: bestDeliver,
          canManage: false,
          boundary,
          ruleSource: `open 跨人气闸 (最高 ${bestDeliver})`,
          bypassWarning: false,
        };
      }
      return {
        target: to,
        effect: "isolated",
        maxDeliver: null,
        canManage: false,
        boundary,
        ruleSource:
          from === "__person__"
            ? "跨人默认隔离（需经 open 放行的总控转达）"
            : "§6.2 跨人零信任默认隔离",
        bypassWarning: false,
      };
    }

    // 3. Human operator (`__person__`) to own seats
    if (from === "__person__") {
      const bypass = hubName !== null && to !== hubName;
      return {
        target: to,
        effect: "allow",
        maxDeliver: "now",
        canManage: true,
        boundary,
        ruleSource: bypass ? `操作者直发（绕过 @${hubName} 建议 CC）` : "操作者主控通道",
        bypassWarning: bypass,
      };
    }

    // 4. Star Hub topology rules (same user)
    if (hubName !== null) {
      if (from === hubName) {
        return {
          target: to,
          effect: "allow",
          maxDeliver: "now",
          canManage,
          boundary,
          ruleSource: canManage ? "star.hub 总控 + manage 启停权" : "star.hub 总控派发",
          bypassWarning: false,
        };
      }
      if (to === hubName) {
        return {
          target: to,
          effect: "allow",
          maxDeliver: "turn",
          canManage,
          boundary,
          ruleSource: "star.hub 上报回传",
          bypassWarning: false,
        };
      }
    }

    // 5. Explicit same-user `grants`
    for (const g of rawGrants) {
      const gFrom = g["seat"] ?? g["from"];
      if (gFrom !== from) continue;
      if (g["effect"] === "deny" || g["action"] === "deny") continue;
      const targets = [
        ...(Array.isArray(g["publish"]) ? g["publish"] : []),
        ...(Array.isArray(g["allow"]) ? g["allow"] : []),
        ...(Array.isArray(g["to"]) ? g["to"] : []),
      ];
      if (targets.some((p) => typeof p === "string" && matchSeatPattern(p, to))) {
        const deliv =
          g["deliver"] === "now" ? "now" : g["deliver"] === "passive" ? "passive" : "turn";
        return {
          target: to,
          effect: "allow",
          maxDeliver: deliv,
          canManage,
          boundary,
          ruleSource: `grants.publish (${deliv})`,
          bypassWarning: false,
        };
      }
    }

    // Default deny / ungranted mesh or sibling-to-sibling in star mode
    return {
      target: to,
      effect: "isolated",
      maxDeliver: null,
      canManage,
      boundary,
      ruleSource:
        hubName !== null ? `星形隔离（子席位间需经 @${hubName} 中转）` : "未授予 grants 通道",
      bypassWarning: false,
    };
  };

  /** @type {Map<string, PermissionRelation>} */
  const outgoing = new Map();
  /** @type {Map<string, PermissionRelation>} */
  const incoming = new Map();
  /** @type {Set<string>} */
  const manageTargets = new Set();
  /** @type {Set<string>} */
  const denyTargets = new Set();

  let allowCount = 0;
  let denyCount = 0;
  let isolatedCount = 0;

  for (const s of allSeats) {
    const name = String(s["seat"]);
    if (name === actor) continue;
    const out = evalPair(actor, name);
    outgoing.set(name, out);
    if (out.effect === "allow") allowCount++;
    else if (out.effect === "deny") {
      denyCount++;
      denyTargets.add(name);
    } else isolatedCount++;
    if (out.canManage) manageTargets.add(name);

    if (!isPerson) {
      incoming.set(name, evalPair(name, actor));
    }
  }

  return {
    actor,
    isPerson,
    actorUser,
    hubName,
    outgoing,
    incoming,
    manageTargets,
    denyTargets,
    allowCount,
    denyCount,
    isolatedCount,
    manageCount: manageTargets.size,
  };
}

/**
 * Interactive Permission Dry-Run verifier: checks whether `fromActor -> toSeat` at `deliver` tier
 * is permitted, warned/downgraded, or blocked by rules.
 *
 * @param {Record<string, unknown> | null} rules
 * @param {Map<string, Record<string, unknown>>} states
 * @param {string} me
 * @param {string} fromActor `"__person__"` or seat name
 * @param {string} toSeat
 * @param {"passive" | "turn" | "now"} deliver
 * @returns {{ verdict: "allow" | "warn" | "deny", headline: string, detail: string, ruleSource: string }}
 */
export function dryRunDispatch(rules, states, me, fromActor, toSeat, deliver) {
  const mat = evaluatePermissions(rules, states, me, fromActor);
  const rel = mat.outgoing.get(toSeat);
  const fromLabel = fromActor === "__person__" ? "你 (YOU)" : `@${fromActor}`;
  if (rel === undefined) {
    return {
      verdict: "deny",
      headline: "目标席位不存在",
      detail: `未在当前 Line 中找到 @${toSeat}。`,
      ruleSource: "状态表",
    };
  }
  if (rel.effect === "deny") {
    return {
      verdict: "deny",
      headline: `拦截 · 禁止 ${fromLabel} → @${toSeat}`,
      detail: `命中显式拒绝规则（${rel.ruleSource}），中继/守护进程将直接拒收。`,
      ruleSource: rel.ruleSource,
    };
  }
  if (rel.effect === "isolated") {
    return {
      verdict: "deny",
      headline: `隔离不可达 · ${fromLabel} ✕ @${toSeat}`,
      detail: `${rel.ruleSource}。若需互通，必须在 rules.json 中显式声明放行。`,
      ruleSource: rel.ruleSource,
    };
  }
  if (deliverRank(deliver) > deliverRank(rel.maxDeliver)) {
    return {
      verdict: "deny",
      headline: `越权打断被拦 · 最高仅允许 ${rel.maxDeliver}`,
      detail: `请求送达级别为 ${deliver}，超过规则上限 ${rel.maxDeliver}（${rel.ruleSource}），不允许强行打断对方会话。`,
      ruleSource: rel.ruleSource,
    };
  }
  if (rel.bypassWarning || deliver === "now") {
    return {
      verdict: "warn",
      headline: `允许但有风险 · ${deliver} → @${toSeat}`,
      detail: rel.bypassWarning
        ? `${rel.ruleSource}，且会绕过总控上下文同步。`
        : `使用 now 级别将立即打断 @${toSeat} 当前推理轮次。`,
      ruleSource: rel.ruleSource,
    };
  }
  return {
    verdict: "allow",
    headline: `放行 · ${fromLabel} → @${toSeat} (${deliver})`,
    detail: `命中 ${rel.ruleSource}${rel.canManage ? "，且持有该席位启停管理权" : ""}。`,
    ruleSource: rel.ruleSource,
  };
}

/**
 * Aggregates cross-line shared physical machines & owned account quota pools for the Multi-Line
 * Spatial Cosmos — revealing resource contention across lines while strictly respecting §6.2.
 *
 * @typedef {{
 *   id: string,
 *   kind: "device" | "quota",
 *   label: string,
 *   sub: string,
 *   local?: boolean,
 *   host?: string,
 *   usedPct?: number,
 *   level: "ok" | "near" | "at",
 *   lines: { line: string, seats: number, working: number, blocked: number }[],
 *   totalSeats: number,
 *   contended: boolean,
 * }} SharedResourceNode
 * @param {{
 *   line: string,
 *   objects: Map<string, Record<string, unknown>>,
 * }[]} lineSnapshots
 * @param {string} localDevice
 * @param {string} me
 * @returns {{ devices: SharedResourceNode[], quotas: SharedResourceNode[] }}
 */
export function sharedResourceGraph(lineSnapshots, localDevice, me) {
  /** @type {Map<string, { name: string, local: boolean, perLine: Map<string, { seats: number, working: number, blocked: number }> }>} */
  const devMap = new Map();
  /** @type {Map<string, { label: string, host: string, usedPct: number, level: "ok" | "near" | "at", perLine: Map<string, { seats: number, working: number, blocked: number }> }>} */
  const quotaMap = new Map();

  for (const snap of lineSnapshots) {
    for (const o of snap.objects.values()) {
      if (!isSeat(o)) continue;
      const user = typeof o["user"] === "string" && o["user"] !== "" ? o["user"] : me;
      if (user !== me) continue; // Strict §6.2: never expose collaborator hardware or credentials!

      const st = String(o["state"] ?? "");
      const working = st === "working" || st === "running" ? 1 : 0;
      const blocked = st === "blocked" || st === "failed" || st === "start_failed" ? 1 : 0;

      // Physical device aggregation
      const rawDev =
        typeof o["device_name"] === "string" && o["device_name"] !== "" ? o["device_name"] : null;
      const devName = rawDev ?? localDevice;
      let dEntry = devMap.get(devName);
      if (dEntry === undefined) {
        dEntry = { name: devName, local: rawDev === null, perLine: new Map() };
        devMap.set(devName, dEntry);
      }
      const dl = dEntry.perLine.get(snap.line) ?? { seats: 0, working: 0, blocked: 0 };
      dl.seats++;
      dl.working += working;
      dl.blocked += blocked;
      dEntry.perLine.set(snap.line, dl);

      // Account quota pool aggregation
      const acct = typeof o["account"] === "string" && o["account"] !== "" ? o["account"] : null;
      if (acct !== null) {
        const host = typeof o["host"] === "string" && o["host"] !== "" ? o["host"] : "claude-code";
        const qKey = `${host}|${acct}`;
        const signals = /** @type {{ quota?: { level?: unknown, used?: unknown } } | undefined} */ (
          o["signals"]
        );
        const rawLevel = signals?.quota?.level;
        const level = rawLevel === "at" ? "at" : rawLevel === "near" ? "near" : "ok";
        const usedPct =
          typeof signals?.quota?.used === "number"
            ? Math.round(Math.min(1, Math.max(0, signals.quota.used)) * 100)
            : level === "at"
              ? 100
              : level === "near"
                ? 82
                : 38;
        let qEntry = quotaMap.get(qKey);
        if (qEntry === undefined) {
          qEntry = { label: acct, host, usedPct, level, perLine: new Map() };
          quotaMap.set(qKey, qEntry);
        } else {
          if (usedPct > qEntry.usedPct) qEntry.usedPct = usedPct;
          if (level === "at" || (level === "near" && qEntry.level === "ok")) qEntry.level = level;
        }
        const ql = qEntry.perLine.get(snap.line) ?? { seats: 0, working: 0, blocked: 0 };
        ql.seats++;
        ql.working += working;
        ql.blocked += blocked;
        qEntry.perLine.set(snap.line, ql);
      }
    }
  }

  /** @type {SharedResourceNode[]} */
  const devices = [...devMap.values()]
    .map((d) => {
      const lines = [...d.perLine.entries()].map(([line, v]) => ({ line, ...v }));
      const totalSeats = lines.reduce((a, b) => a + b.seats, 0);
      const totalBlocked = lines.reduce((a, b) => a + b.blocked, 0);
      const totalWorking = lines.reduce((a, b) => a + b.working, 0);
      return {
        id: `dev:${d.name}`,
        kind: /** @type {const} */ ("device"),
        label: d.name,
        sub: d.local ? "LOCAL" : "RELAY",
        local: d.local,
        level: /** @type {"ok" | "near" | "at"} */ (totalBlocked > 0 ? "near" : "ok"),
        lines,
        totalSeats,
        contended: lines.length >= 2 && (totalWorking >= 2 || totalBlocked > 0),
      };
    })
    .sort((a, b) => Number(b.local) - Number(a.local) || b.totalSeats - a.totalSeats);

  /** @type {Map<string, number>} */
  const acctLabelCount = new Map();
  for (const q of quotaMap.values()) {
    acctLabelCount.set(q.label, (acctLabelCount.get(q.label) ?? 0) + 1);
  }
  /** @param {string} h */
  const shortHost = (h) =>
    h === "claude-code"
      ? "claude"
      : h === "antigravity"
        ? "ag"
        : h === "dsh"
          ? "dsh"
          : h.split("-")[0] || h;

  /** @type {SharedResourceNode[]} */
  const quotas = [...quotaMap.entries()]
    .map(([key, q]) => {
      const lines = [...q.perLine.entries()].map(([line, v]) => ({ line, ...v }));
      const totalSeats = lines.reduce((a, b) => a + b.seats, 0);
      const disambig =
        (acctLabelCount.get(q.label) ?? 0) > 1 ? `${shortHost(q.host)} · ${q.label}` : q.label;
      return {
        id: `quota:${key}`,
        kind: /** @type {const} */ ("quota"),
        label: disambig,
        sub: `${q.usedPct}%`,
        host: q.host,
        usedPct: q.usedPct,
        level: q.level,
        lines,
        totalSeats,
        contended: q.level !== "ok" || lines.length >= 2,
      };
    })
    .sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0));

  return { devices, quotas };
}

/**
 * @typedef {{
 *   proposal_id: string,
 *   kind: string,
 *   title: string,
 *   created: string,
 *   expires_at: string | null,
 *   may_confirm: boolean,
 *   content_sha256: string,
 *   widens: string[],
 *   lines: string[],
 * }} DecisionProposal
 *
 * @typedef {{
 *   index: number,
 *   device_name: string,
 *   address: string,
 *   created: string,
 *   rejoin: boolean,
 *   verification_code: string | null,
 * }} DecisionJoin
 *
 * @typedef {{ rev: number | null, proposals: DecisionProposal[], joins: DecisionJoin[] }} DecisionInbox
 */

/**
 * Normalizes a 0034 / #383 decision inbox payload (`board.follow` inbox event, `proposals.list` +
 * `joins.list`, or demo `local.status.inbox`) into clean sorted proposals and joins.
 * Widening proposals and confirmable proposals always surface first.
 * @param {unknown} raw
 * @returns {DecisionInbox}
 */
export function normalizeDecisionInbox(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return { rev: null, proposals: [], joins: [] };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const rev = typeof obj["rev"] === "number" ? obj["rev"] : null;

  /** @type {DecisionProposal[]} */
  const proposals = [];
  if (Array.isArray(obj["proposals"])) {
    for (const item of obj["proposals"]) {
      if (item === null || typeof item !== "object") continue;
      const p = /** @type {Record<string, unknown>} */ (item);
      const id = typeof p["proposal_id"] === "string" ? p["proposal_id"] : "";
      if (id === "") continue;
      const pageObj =
        p["page"] !== null && typeof p["page"] === "object"
          ? /** @type {Record<string, unknown>} */ (p["page"])
          : null;
      const widensRaw = pageObj?.["widens"] ?? p["widens"];
      const linesRaw = pageObj?.["lines"] ?? p["lines"];
      const widens = Array.isArray(widensRaw)
        ? widensRaw.filter((x) => typeof x === "string" && x !== "")
        : [];
      const lines = Array.isArray(linesRaw)
        ? linesRaw.filter((x) => typeof x === "string" && x !== "")
        : [];
      const kind = typeof p["kind"] === "string" ? p["kind"] : "proposal";
      const title =
        typeof pageObj?.["title"] === "string" && pageObj["title"] !== ""
          ? pageObj["title"]
          : typeof p["title"] === "string" && p["title"] !== ""
            ? p["title"]
            : `${kind} (${id.slice(0, 8)})`;
      proposals.push({
        proposal_id: id,
        kind,
        title,
        created: typeof p["created"] === "string" ? p["created"] : "",
        expires_at: typeof p["expires_at"] === "string" ? p["expires_at"] : null,
        may_confirm: Boolean(p["may_confirm"]),
        content_sha256: typeof p["content_sha256"] === "string" ? p["content_sha256"] : "",
        widens,
        lines,
      });
    }
  }
  proposals.sort(
    (a, b) =>
      Number(b.may_confirm) - Number(a.may_confirm) ||
      Number(b.widens.length > 0) - Number(a.widens.length > 0) ||
      cmpStr(b.created, a.created),
  );

  /** @type {DecisionJoin[]} */
  const joins = [];
  if (Array.isArray(obj["joins"])) {
    for (const item of obj["joins"]) {
      if (item === null || typeof item !== "object") continue;
      const j = /** @type {Record<string, unknown>} */ (item);
      const idx = typeof j["index"] === "number" ? j["index"] : -1;
      if (idx < 0) continue;
      joins.push({
        index: idx,
        device_name: typeof j["device_name"] === "string" ? j["device_name"] : `device-${idx}`,
        address: typeof j["address"] === "string" ? j["address"] : "",
        created: typeof j["created"] === "string" ? j["created"] : "",
        rejoin: Boolean(j["rejoin"]),
        verification_code:
          typeof j["verification_code"] === "string" && j["verification_code"] !== ""
            ? j["verification_code"]
            : null,
      });
    }
  }
  return { rev, proposals, joins };
}

// --- 0031 Wildcard Seat Pools & Auto-Spawn When Target Is Unspecified --------------------------

const SEAT_NAME_RE = /^[a-z0-9_-]+$/;
const SEAT_NAME_MAX_BYTES = 64;
const RESERVED_SEAT_NAMES = new Set(["system"]);

/**
 * Validates a Batolin seat name against protocol §4.1 (`packages/protocol/src/names.ts`).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidSeatName(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.length > SEAT_NAME_MAX_BYTES) return false;
  if (!SEAT_NAME_RE.test(value)) return false;
  return !RESERVED_SEAT_NAMES.has(value);
}

/**
 * @typedef {{
 *   line: string,
 *   prefix: string,
 *   kind: string,
 *   cwd: string,
 *   permissionMode: string | null,
 *   maxRunning: number,
 *   maxNames: number,
 *   running: number,
 *   names: string[],
 *   hold: string,
 *   holdProblem: string | null,
 *   remote: boolean,
 *   deviceName: string | null,
 * }} WildcardPool
 */

/**
 * Normalizes `local.status` `wildcard_seats` and `remote_wildcard_seats` (0031 / 4.8 / 4.14)
 * for a given line into a clean, ordered list of spawnable pools (local pools first).
 * @param {unknown} rawLocal
 * @param {string | null} line
 * @returns {WildcardPool[]}
 */
export function normalizeWildcardPools(rawLocal, line) {
  if (rawLocal === null || rawLocal === undefined || typeof rawLocal !== "object" || !line) {
    return [];
  }
  const obj = /** @type {Record<string, unknown>} */ (rawLocal);
  /** @type {WildcardPool[]} */
  const out = [];
  const seen = new Set();

  if (Array.isArray(obj["wildcard_seats"])) {
    for (const item of obj["wildcard_seats"]) {
      if (item === null || typeof item !== "object") continue;
      const w = /** @type {Record<string, unknown>} */ (item);
      if (w["line"] !== line) continue;
      const prefix = typeof w["prefix"] === "string" ? w["prefix"] : "";
      if (prefix === "" || seen.has(prefix)) continue;
      seen.add(prefix);
      const names = Array.isArray(w["names"])
        ? w["names"].filter((n) => typeof n === "string" && n !== "")
        : [];
      out.push({
        line,
        prefix,
        kind: typeof w["kind"] === "string" && w["kind"] !== "" ? w["kind"] : "claude-code",
        cwd: typeof w["cwd"] === "string" ? w["cwd"] : "",
        permissionMode: typeof w["permission_mode"] === "string" ? w["permission_mode"] : null,
        maxRunning: typeof w["max_running"] === "number" ? w["max_running"] : 2,
        maxNames: typeof w["max_names"] === "number" ? w["max_names"] : 8,
        running: typeof w["running"] === "number" ? w["running"] : 0,
        names,
        hold: typeof w["hold"] === "string" ? w["hold"] : "local",
        holdProblem: typeof w["hold_problem"] === "string" ? w["hold_problem"] : null,
        remote: false,
        deviceName: typeof obj["device_name"] === "string" ? obj["device_name"] : null,
      });
    }
  }

  if (Array.isArray(obj["remote_wildcard_seats"])) {
    for (const item of obj["remote_wildcard_seats"]) {
      if (item === null || typeof item !== "object") continue;
      const w = /** @type {Record<string, unknown>} */ (item);
      if (w["line"] !== line) continue;
      const prefix = typeof w["prefix"] === "string" ? w["prefix"] : "";
      if (prefix === "" || seen.has(prefix)) continue;
      seen.add(prefix);
      out.push({
        line,
        prefix,
        kind: typeof w["kind"] === "string" && w["kind"] !== "" ? w["kind"] : "claude-code",
        cwd: typeof w["cwd"] === "string" ? w["cwd"] : "",
        permissionMode: null,
        maxRunning: typeof w["max_running"] === "number" ? w["max_running"] : 8,
        maxNames: typeof w["max_names"] === "number" ? w["max_names"] : 32,
        running: typeof w["running"] === "number" ? w["running"] : 0,
        names: Array.isArray(w["names"])
          ? w["names"].filter((n) => typeof n === "string" && n !== "")
          : [],
        hold: "held",
        holdProblem: null,
        remote: true,
        deviceName: typeof w["device_name"] === "string" ? w["device_name"] : null,
      });
    }
  }

  return out;
}

/**
 * Finds the active wildcard pool matching a proposed seat name (`name` must be strictly longer
 * than `prefix`, valid per §4.1, and the pool must not be refused).
 * @param {WildcardPool[]} pools
 * @param {string} seatName
 * @returns {{ pool: WildcardPool, full: boolean } | null}
 */
export function findMatchingWildcard(pools, seatName) {
  if (!isValidSeatName(seatName)) return null;
  let best = null;
  for (const p of pools) {
    if (p.hold === "refused") continue;
    if (seatName.length > p.prefix.length && seatName.startsWith(p.prefix)) {
      if (best === null || p.prefix.length > best.prefix.length) best = p;
    }
  }
  if (best === null) return null;
  const full = best.names.length >= best.maxNames;
  return { pool: best, full };
}

/**
 * Generates the next collision-free Batolin seat name for a wildcard pool (`<prefix>1`, `<prefix>2`, …).
 * @param {WildcardPool} pool
 * @param {Iterable<string>} existingSeats
 * @returns {string | null}
 */
export function nextWildcardSeatName(pool, existingSeats) {
  if (pool.hold === "refused") return null;
  const taken = new Set(existingSeats);
  for (const n of pool.names) taken.add(n);
  if (pool.names.length >= pool.maxNames) return null;
  for (let i = 1; i <= 999; i++) {
    const candidate = `${pool.prefix}${i}`;
    if (!taken.has(candidate) && isValidSeatName(candidate)) return candidate;
  }
  return null;
}

/**
 * Parses leading `@target <body...>` from a user's prompt so unspecified prompts cleanly trigger
 * default auto-spawn while explicit `@seat` targets either existing seats or named wildcard spawns.
 * @param {string} rawText
 * @param {Set<string>} existingSeats
 * @param {WildcardPool[]} pools
 * @returns {
 *   | { mode: "existing", seat: string, body: string }
 *   | { mode: "spawn_named", seat: string, pool: WildcardPool, full: boolean, body: string }
 *   | { mode: "unknown_target", seat: string, body: string }
 *   | { mode: "unspecified", seat: null, body: string }
 * }
 */
export function parseInlineTarget(rawText, existingSeats, pools) {
  const trimmed = rawText.trim();
  const m = /^@([A-Za-z0-9._-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (m === null) {
    return { mode: "unspecified", seat: null, body: trimmed };
  }
  const seatName = (m[1] ?? "").toLowerCase();
  const body = (m[2] ?? "").trim();
  if (existingSeats.has(seatName)) {
    return { mode: "existing", seat: seatName, body };
  }
  const match = findMatchingWildcard(pools, seatName);
  if (match !== null) {
    return { mode: "spawn_named", seat: seatName, pool: match.pool, full: match.full, body };
  }
  return { mode: "unknown_target", seat: seatName, body };
}

/**
 * Extracts read-only Git worktree telemetry (`branch`, `dirtyCount`, `dirty`) when reported on
 * `signals.worktree` (e.g., local worktree bridge). Returns `null` when absent.
 * @param {Record<string, unknown> | undefined} o
 * @returns {{ branch: string, dirtyCount: number, dirty: boolean, path: string | null } | null}
 */
export function extractWorktreeStatus(o) {
  if (o === undefined) return null;
  const signals = /** @type {{ worktree?: Record<string, unknown> | null } | undefined} */ (
    o["signals"]
  );
  const wt = signals?.worktree;
  if (wt === null || wt === undefined || typeof wt !== "object") return null;
  const branch =
    typeof wt["branch"] === "string" && wt["branch"].trim() !== "" ? wt["branch"].trim() : null;
  if (branch === null) return null;
  const dirtyCount =
    typeof wt["dirty_count"] === "number" &&
    Number.isFinite(wt["dirty_count"]) &&
    wt["dirty_count"] >= 0
      ? Math.round(wt["dirty_count"])
      : 0;
  const path =
    typeof wt["path"] === "string" && wt["path"].trim() !== "" ? wt["path"].trim() : null;
  return { branch, dirtyCount, dirty: dirtyCount > 0 || Boolean(wt["dirty"]), path };
}

/**
 * Extracts read-only L3 visual/prototype artifact references (`image` / `video` / `html`) reported
 * on `signals.artifacts`. Strictly allows loopback preview URLs (`127.0.0.1` / `localhost`) only.
 * @param {Record<string, unknown> | undefined} o
 * @returns {{
 *   total: number,
 *   images: number,
 *   videos: number,
 *   htmls: number,
 *   galleryUrl: string | null,
 *   items: { id: string, kind: "image" | "video" | "html", name: string, relPath: string, size: number, mtime: string, previewUrl: string, rawUrl: string }[],
 * } | null}
 */
export function extractSeatArtifacts(o) {
  if (o === undefined) return null;
  const signals = /** @type {{ artifacts?: Record<string, unknown> | null } | undefined} */ (
    o["signals"]
  );
  const raw = signals?.artifacts;
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const isSafeLoopback = (/** @type {unknown} */ u) =>
    typeof u === "string" && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(u);

  const rawItems = Array.isArray(raw["items"]) ? raw["items"] : [];
  /** @type {{ id: string, kind: "image" | "video" | "html", name: string, relPath: string, size: number, mtime: string, previewUrl: string, rawUrl: string }[]} */
  const items = [];
  for (const it of rawItems) {
    if (it === null || typeof it !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (it);
    const k = rec["kind"];
    if (k !== "image" && k !== "video" && k !== "html") continue;
    const id = typeof rec["id"] === "string" ? rec["id"] : "";
    const name = typeof rec["name"] === "string" ? rec["name"] : "";
    const previewUrl = isSafeLoopback(rec["previewUrl"]) ? String(rec["previewUrl"]) : "";
    const rawUrl = isSafeLoopback(rec["rawUrl"]) ? String(rec["rawUrl"]) : "";
    if (!id || !name || !previewUrl) continue;
    items.push({
      id,
      kind: k,
      name,
      relPath: typeof rec["relPath"] === "string" ? rec["relPath"] : name,
      size: typeof rec["size"] === "number" && Number.isFinite(rec["size"]) ? rec["size"] : 0,
      mtime: typeof rec["mtime"] === "string" ? rec["mtime"] : "",
      previewUrl,
      rawUrl,
    });
  }
  const total =
    typeof raw["total"] === "number" && Number.isFinite(raw["total"])
      ? Math.max(items.length, Math.round(raw["total"]))
      : items.length;
  if (total === 0) return null;
  const images =
    typeof raw["images"] === "number"
      ? Math.round(raw["images"])
      : items.filter((x) => x.kind === "image").length;
  const videos =
    typeof raw["videos"] === "number"
      ? Math.round(raw["videos"])
      : items.filter((x) => x.kind === "video").length;
  const htmls =
    typeof raw["htmls"] === "number"
      ? Math.round(raw["htmls"])
      : items.filter((x) => x.kind === "html").length;
  const galleryUrl = isSafeLoopback(raw["gallery_url"])
    ? String(raw["gallery_url"])
    : (items[0]?.previewUrl ?? null);
  return { total, images, videos, htmls, galleryUrl, items };
}

/**
 * Instant local filter for Collab threads & historical dispatches by keyword (MR/issue ref, seat,
 * opener, title, or message body) and status bucket.
 * @param {Thread[]} roots
 * @param {string} query
 * @param {"all" | "needs_you" | "active" | "done"} [statusFilter]
 * @param {Map<string, Thread>} [allThreads]
 * @returns {Thread[]}
 */
export function filterThreads(roots, query, statusFilter = "all", allThreads) {
  const q = query.trim().toLowerCase();
  const tokens = q === "" ? [] : q.split(/\s+/).filter((tok) => tok !== "");
  return roots.filter((r) => {
    if (statusFilter !== "all" && r.status !== statusFilter) return false;
    if (tokens.length === 0) return true;
    const bundle =
      allThreads !== undefined ? [r, ...descendants(allThreads, r.id).map((d) => d.thread)] : [r];
    const haystack = bundle
      .map((th) =>
        [
          th.title,
          th.opener,
          ...th.assignees,
          ...th.participants,
          ...th.messages.map((m) => m.body),
        ].join(" "),
      )
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

/**
 * Computes clean non-overlapping offset shifts that group non-hub seats by live urgency
 * (`blocked / failed` -> `overloaded >=82%` -> `working` -> `warm >=65%` -> `idle`)
 * inside their existing slot positions so one click pulls high-priority seats to visual front.
 * @param {{ name: string, x: number, y: number, w: number, h: number, obj: Record<string, unknown> }[]} nodes
 * @param {string | null} hubName
 * @returns {Map<string, { dx: number, dy: number }>}
 */
export function computeUrgencyLayoutOffsets(nodes, hubName) {
  const movable = nodes.filter((n) => n.name !== hubName);
  if (movable.length <= 1) return new Map();

  // Original spatial slots sorted top-to-bottom, left-to-right
  const slots = [...movable].sort((a, b) => a.y - b.y || a.x - b.x);

  const urgencyScore = (/** @type {Record<string, unknown>} */ o) => {
    const st = o["state"];
    const ctx = context(o) ?? 0;
    if (st === "blocked") return 0;
    if (st === "failed" || st === "start_failed") return 1;
    if (ctx >= 0.82) return 2;
    if (isWorkingState(st)) return 3;
    if (ctx >= 0.65) return 4;
    if (st === "idle") return 5;
    return 6;
  };

  const ranked = [...movable].sort(
    (a, b) =>
      urgencyScore(a.obj) - urgencyScore(b.obj) ||
      (context(b.obj) ?? 0) - (context(a.obj) ?? 0) ||
      cmpStr(a.name, b.name),
  );

  /** @type {Map<string, { dx: number, dy: number }>} */
  const out = new Map();
  for (let i = 0; i < ranked.length; i++) {
    const node = ranked[i];
    const slot = slots[i];
    if (node === undefined || slot === undefined) continue;
    const dx = Math.round(slot.x - node.x);
    const dy = Math.round(slot.y - node.y);
    if (dx !== 0 || dy !== 0) out.set(node.name, { dx, dy });
  }
  return out;
}

/**
 * @typedef {"RO" | "RW" | "OUT"} SquadPointerAccess
 * @typedef {{ access: SquadPointerAccess, label: string, ref: string }} SquadContextPointer
 * @typedef {{ rev: number, brief: string, pointers: SquadContextPointer[] }} SquadContext
 * @typedef {{
 *   squadId: string | null,
 *   taskTitle: string | null,
 *   notifyPeers: string[],
 *   createdAt: string | null,
 *   injectedRev: number | null,
 * }} SeatEphemeralMeta
 */

export const SQUAD_BRIEF_MAX_CHARS = 600;
export const SQUAD_POINTER_MAX_ITEMS = 16;

/**
 * Normalizes a Squad's shared MOC context (`brief` + typed `RO`/`RW`/`OUT` pointers + monotonic `rev`).
 * Returns `null` when both brief and pointers are empty.
 * @param {unknown} raw
 * @returns {SquadContext | null}
 */
export function normalizeSquadContext(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const rec = /** @type {Record<string, unknown>} */ (raw);
  const revRaw = typeof rec["rev"] === "number" && Number.isFinite(rec["rev"]) ? rec["rev"] : 1;
  const rev = Math.max(0, Math.floor(revRaw));
  const brief =
    typeof rec["brief"] === "string" ? rec["brief"].trim().slice(0, SQUAD_BRIEF_MAX_CHARS) : "";
  const rawPtrs = Array.isArray(rec["pointers"]) ? rec["pointers"] : [];
  /** @type {SquadContextPointer[]} */
  const pointers = [];
  for (const item of rawPtrs) {
    if (pointers.length >= SQUAD_POINTER_MAX_ITEMS) break;
    if (item === null || typeof item !== "object") continue;
    const pr = /** @type {Record<string, unknown>} */ (item);
    const accRaw = typeof pr["access"] === "string" ? pr["access"].trim().toUpperCase() : "RO";
    /** @type {SquadPointerAccess} */
    const access = accRaw === "RW" ? "RW" : accRaw === "OUT" ? "OUT" : "RO";
    const ref = typeof pr["ref"] === "string" ? pr["ref"].trim().slice(0, 320) : "";
    if (ref === "") continue;
    const rawLbl = typeof pr["label"] === "string" ? pr["label"].trim().slice(0, 80) : "";
    const label =
      rawLbl !== ""
        ? rawLbl
        : access === "RW"
          ? "Shared Ledger"
          : access === "OUT"
            ? "Artifact Dir"
            : "Squad MOC";
    pointers.push({ access, label, ref });
  }
  if (brief === "" && pointers.length === 0) return null;
  return { rev: Math.max(1, rev), brief, pointers };
}

/**
 * Extracts collaborative temporary session ("rescue") metadata from a seat's `signals.ephemeral`.
 * @param {Record<string, unknown> | undefined} o
 * @returns {SeatEphemeralMeta | null}
 */
export function extractSeatEphemeral(o) {
  if (o === undefined) return null;
  const sig = /** @type {Record<string, unknown> | undefined} */ (o["signals"]);
  const raw = sig?.["ephemeral"];
  if (raw === undefined || raw === null || raw === false) return null;
  if (raw === true) {
    return { squadId: null, taskTitle: null, notifyPeers: [], createdAt: null, injectedRev: null };
  }
  if (typeof raw !== "object") return null;
  const rec = /** @type {Record<string, unknown>} */ (raw);
  if (rec["active"] === false) return null;
  const squadId =
    typeof rec["squad_id"] === "string" && rec["squad_id"].trim() !== ""
      ? rec["squad_id"].trim()
      : typeof rec["squadId"] === "string" && rec["squadId"].trim() !== ""
        ? rec["squadId"].trim()
        : null;
  const taskTitle =
    typeof rec["task_title"] === "string" && rec["task_title"].trim() !== ""
      ? rec["task_title"].trim()
      : typeof rec["taskTitle"] === "string" && rec["taskTitle"].trim() !== ""
        ? rec["taskTitle"].trim()
        : null;
  const rawNotify = Array.isArray(rec["notify_peers"])
    ? rec["notify_peers"]
    : Array.isArray(rec["notifyPeers"])
      ? rec["notifyPeers"]
      : [];
  const notifyPeers = rawNotify
    .filter((x) => typeof x === "string" && x.trim() !== "")
    .map((x) => String(x).trim());
  const createdAt =
    typeof rec["created_at"] === "string" && rec["created_at"].trim() !== ""
      ? rec["created_at"].trim()
      : typeof rec["createdAt"] === "string" && rec["createdAt"].trim() !== ""
        ? rec["createdAt"].trim()
        : null;
  const injRaw = rec["injected_rev"] ?? rec["injectedRev"];
  const injectedRev =
    typeof injRaw === "number" && Number.isFinite(injRaw) ? Math.max(0, Math.floor(injRaw)) : null;
  return { squadId, taskTitle, notifyPeers, createdAt, injectedRev };
}

/**
 * Generates an 8-hex-character `0037`-style boundary tag guaranteed not to appear inside `payload`.
 * @param {string} payload
 * @param {string} [seed]
 * @returns {string}
 */
export function makeContextBoundaryTag(payload, seed) {
  let attempt = 0;
  while (attempt < 16) {
    let candidate = "";
    if (typeof seed === "string" && seed.trim() !== "") {
      candidate = attempt === 0 ? seed.trim().slice(0, 12) : `${seed.trim().slice(0, 8)}${attempt}`;
    } else if (typeof globalThis.crypto?.getRandomValues === "function") {
      const bytes = new Uint8Array(4);
      globalThis.crypto.getRandomValues(bytes);
      candidate = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    } else {
      candidate = Math.floor((Math.random() + attempt * 0.01) * 0xffffffff)
        .toString(16)
        .padStart(8, "0")
        .slice(0, 8);
    }
    if (!payload.includes(candidate)) return candidate;
    attempt += 1;
  }
  return `ctx${Date.now().toString(16).slice(-8)}`;
}

/**
 * @typedef {{
 *   seat: string,
 *   title?: string | null,
 *   state: string,
 *   activeTool?: string | null,
 *   recentSummary?: string | null,
 *   transcriptPath?: string | null,
 *   artifactDir?: string | null,
 *   cwd?: string | null,
 *   squadName?: string | null,
 * }} FocalPeerContext
 */

/**
 * Parses ALL `@seat` or `@displayTitle` mentions in temporary-collaboration text.
 * Supports 0, 1, or N peers (including cross-squad and ungrouped seats), ignores archived seats,
 * deduplicates in order, and strips leading `@peer` mentions from `cleanBody` while preserving
 * natural mid-sentence mentions.
 * @param {string} rawText
 * @param {Map<string, Record<string, unknown>>} objects
 * @returns {{ peers: string[], cleanBody: string }}
 */
export function parseRescuePeerMentions(rawText, objects) {
  const src = String(rawText ?? "");
  /** @type {Map<string, string>} */
  const lookup = new Map();
  for (const [sName, obj] of objects) {
    if (!isSeat(obj) || isArchivedSeat(obj)) continue;
    lookup.set(sName.toLowerCase(), sName);
    const title = seatTitle(obj, sName);
    if (title !== null && title.trim() !== "") {
      const compact = title.trim().replace(/\s+/g, "").toLowerCase();
      if (!lookup.has(title.trim().toLowerCase())) lookup.set(title.trim().toLowerCase(), sName);
      if (compact !== "" && !lookup.has(compact)) lookup.set(compact, sName);
    }
  }
  /** @type {string[]} */
  const peers = [];
  /** @type {Set<string>} */
  const seen = new Set();
  const re = /(^|[\s，,、；;：:(（])@([^\s，,、；;：:)）]+)/g;
  let m = re.exec(src);
  while (m !== null) {
    const token = (m[2] ?? "").trim().toLowerCase();
    const hit = lookup.get(token);
    if (hit !== undefined && !seen.has(hit)) {
      seen.add(hit);
      peers.push(hit);
    }
    m = re.exec(src);
  }
  // Strip leading `@matched-peer` tokens so `@a @b 起草文案` becomes `起草文案`.
  let cleanBody = src.trim();
  while (cleanBody.startsWith("@")) {
    const lead = /^@([^\s，,、；;：:]+)(?:[\s，,、；;：:]+([\s\S]*))?$/.exec(cleanBody);
    if (lead === null) break;
    const token = (lead[1] ?? "").trim().toLowerCase();
    if (!lookup.has(token)) break;
    cleanBody = (lead[2] ?? "").trim();
  }
  return { peers, cleanBody };
}

/**
 * Extracts real read-only context anchors from a seat object for temporary-collaboration injection:
 * title, live state + active tool, compact recent assistant summary (<=280 chars), read-only
 * `transcript.jsonl` path, artifact dir, and workspace cwd.
 * @param {string} seat
 * @param {Record<string, unknown> | undefined} obj
 * @param {string | null} [squadName]
 * @returns {FocalPeerContext}
 */
export function extractSeatContextAnchor(seat, obj, squadName = null) {
  const sig =
    obj?.["signals"] !== null && typeof obj?.["signals"] === "object"
      ? /** @type {Record<string, unknown>} */ (obj["signals"])
      : null;
  const act =
    sig?.["activity"] !== null && typeof sig?.["activity"] === "object"
      ? /** @type {Record<string, unknown>} */ (sig["activity"])
      : null;
  const anchors =
    sig?.["context_anchors"] !== null && typeof sig?.["context_anchors"] === "object"
      ? /** @type {Record<string, unknown>} */ (sig["context_anchors"])
      : null;
  const wt = extractWorktreeStatus(obj);
  const comp = seatCompletion(obj);

  let recentSummary = "";
  if (comp !== null && comp.summary.trim() !== "") {
    recentSummary = comp.summary.trim();
  } else if (Array.isArray(sig?.["transcript"])) {
    const entries = /** @type {Record<string, unknown>[]} */ (sig["transcript"]);
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e !== undefined && e["kind"] === "assistant" && typeof e["text"] === "string") {
        const txt = e["text"].trim().replace(/\s+/g, " ");
        if (txt !== "") {
          recentSummary = txt;
          break;
        }
      }
    }
  }
  if (recentSummary.length > 280) {
    recentSummary = `${recentSummary.slice(0, 279).trimEnd()}…`;
  }

  const transcriptPath =
    typeof anchors?.["transcript_path"] === "string" && anchors["transcript_path"].trim() !== ""
      ? anchors["transcript_path"].trim()
      : null;
  const artifactDir =
    typeof anchors?.["artifact_dir"] === "string" && anchors["artifact_dir"].trim() !== ""
      ? anchors["artifact_dir"].trim()
      : null;
  const cwd =
    typeof anchors?.["cwd"] === "string" && anchors["cwd"].trim() !== ""
      ? anchors["cwd"].trim()
      : (wt?.path ?? null);
  const activeTool =
    typeof act?.["last_tool"] === "string" && act["last_tool"].trim() !== ""
      ? act["last_tool"].trim()
      : null;

  return {
    seat,
    title: seatTitle(obj, seat),
    state: typeof obj?.["state"] === "string" ? obj["state"] : "unknown",
    activeTool,
    recentSummary: recentSummary || null,
    transcriptPath,
    artifactDir,
    cwd,
    squadName: squadName ?? null,
  };
}

/**
 * Builds the Batolin Temporary Collaboration / Squad Context Pointer Prompt envelope.
 * - First turn (`injectedRev == null`): injects 3-layer pointer context:
 *     1. Referenced / assisted peer anchors (`focalPeers`: summary + transcript/artifact/cwd pointers + concurrency guard)
 *     2. Associated squad MOC pointers & 0037-delimited Pinned brief (supports 0, 1, or multiple cross-squads)
 *     3. Active peer awareness + SOP / RW ledger / SYNC / ephemeral no-cron guardrails
 * - Follow-up turn (`injectedRev != null`): returns `userBody` unchanged when `moc_rev` did not
 *   change (zero repeated token bloat), or prepends a 2-line delta when `moc_rev` bumped.
 *
 * @param {{
 *   squad: { id: string, name: string, context?: SquadContext | null },
 *   squads?: { id: string, name: string, context?: SquadContext | null }[],
 *   lifecycle: "resident" | "ephemeral",
 *   focalPeers?: FocalPeerContext[],
 *   activePeers?: { seat: string, title?: string | null, state: string, summary?: string | null }[],
 *   userBody: string,
 *   injectedRev?: number | null,
 *   tagSeed?: string,
 * }} opts
 * @returns {{ text: string, injectedRev: number, mode: "full" | "delta" | "none" }}
 */
export function buildSquadPointerPrompt(opts) {
  const userBody = String(opts.userBody ?? "").trim();
  const squadList =
    Array.isArray(opts.squads) && opts.squads.length > 0 ? opts.squads : [opts.squad];
  const primaryCtx = opts.squad.context ?? null;
  const curRev = squadList.reduce(
    (acc, s) => Math.max(acc, s.context?.rev ?? 0),
    primaryCtx?.rev ?? 0,
  );

  // Follow-up turn: zero injection if unchanged; compact 2-line delta if MOC rev increased
  if (opts.injectedRev !== undefined && opts.injectedRev !== null) {
    if (curRev <= opts.injectedRev || primaryCtx === null) {
      return { text: userBody, injectedRev: opts.injectedRev, mode: "none" };
    }
    const ptrHint =
      primaryCtx.pointers.length > 0
        ? primaryCtx.pointers
            .slice(0, 3)
            .map((p) => p.ref)
            .join(", ")
        : "pinned squad brief";
    const delta = [
      `[batolin:squad-context delta · squad=${opts.squad.id} · moc_rev=${opts.injectedRev}->${curRev}]`,
      `Squad brief or pointers updated; re-read if relevant: ${ptrHint}`,
      "---",
      userBody,
    ].join("\n");
    return { text: delta, injectedRev: curRev, mode: "delta" };
  }

  const focal = (opts.focalPeers ?? []).slice(0, 6);
  const focalSet = new Set(focal.map((p) => p.seat));
  const isProjectBlank = opts.squad.id === "ad-hoc" && squadList.every((s) => s.id === "ad-hoc");

  /** @type {string[]} */
  const lines = [
    `[batolin:squad-context v1 · squad=${opts.squad.id} · lifecycle=${opts.lifecycle} · moc_rev=${curRev}]`,
    isProjectBlank
      ? `You are a short-lived temporary helper session in project "${opts.squad.name}".`
      : squadList.length > 1
        ? `You are a temporary collaborator bridging squads: ${squadList.map((s) => `"${s.name}"`).join(", ")}.`
        : `You are a peer member of squad "${opts.squad.name}".`,
    "Do NOT copy-paste or dump whole reference files; read only what this task needs via your own tools.",
  ];

  // Layer 1: Referenced / assisted peer real context anchors (works for grouped, cross-squad, and ungrouped seats)
  if (focal.length > 0) {
    lines.push(
      "",
      "Referenced peer context (you are assisting or borrowing context from these seats; read referenced paths on demand instead of asking the user to repeat):",
    );
    for (const fp of focal) {
      const lbl = fp.title && fp.title !== fp.seat ? `@${fp.seat} (${fp.title})` : `@${fp.seat}`;
      const stDetail = fp.activeTool ? `${fp.state} · ${fp.activeTool}` : fp.state;
      const sqTag = fp.squadName ? ` · squad=${fp.squadName}` : "";
      lines.push(`- ${lbl} [${stDetail}]${sqTag}`);
      if (fp.recentSummary) {
        lines.push(`  · Recent summary: ${fp.recentSummary}`);
      }
      if (fp.transcriptPath) {
        lines.push(`  · Transcript (read-only): ${fp.transcriptPath}`);
      }
      if (fp.artifactDir) {
        lines.push(`  · Artifacts dir: ${fp.artifactDir}`);
      }
      if (fp.cwd) {
        lines.push(`  · Workspace: ${fp.cwd}`);
      }
      if (fp.state === "working" || fp.state === "blocked") {
        lines.push(
          "  · Concurrency guard: this peer is currently active — avoid editing the same file or external ledger row concurrently.",
        );
      }
    }
  }

  // Layer 2: Active peers (excluding focal peers already detailed above)
  const peers = (opts.activePeers ?? []).filter((p) => !focalSet.has(p.seat)).slice(0, 8);
  if (peers.length > 0) {
    lines.push(
      "",
      "Active squad peers right now (avoid duplicating or colliding with their work):",
    );
    for (const p of peers) {
      const lbl = p.title && p.title !== p.seat ? `@${p.seat} (${p.title})` : `@${p.seat}`;
      const sum = p.summary && p.summary.trim() !== "" ? `: ${p.summary.trim().slice(0, 120)}` : "";
      lines.push(`- ${lbl} [${p.state}]${sum}`);
    }
  }

  // Layer 2b: Merged deduplicated shared context pointers across 1 or multiple squads
  /** @type {{ access: string, label: string, ref: string, squadName: string }[]} */
  const mergedPointers = [];
  /** @type {Set<string>} */
  const seenPtrRefs = new Set();
  for (const sq of squadList) {
    for (const ptr of sq.context?.pointers ?? []) {
      const key = `${ptr.access}|${ptr.ref}`;
      if (seenPtrRefs.has(key)) continue;
      seenPtrRefs.add(key);
      mergedPointers.push({ ...ptr, squadName: sq.name });
    }
  }
  if (mergedPointers.length > 0) {
    lines.push("", "Shared context pointers (single source of truth for the whole squad):");
    for (const ptr of mergedPointers) {
      const hint =
        ptr.access === "RW"
          ? " (read latest state before writing; update only rows/records for this task)"
          : "";
      const sqPrefix = squadList.length > 1 ? `[${ptr.squadName}] ` : "";
      lines.push(`- [${ptr.access}] ${sqPrefix}${ptr.label}: ${ptr.ref}${hint}`);
    }
  }

  // Layer 2c: Pinned brief(s) with 0037 random boundary tags
  for (const sq of squadList) {
    const brief = sq.context?.brief ?? "";
    if (brief === "") continue;
    const tag = makeContextBoundaryTag(brief, opts.tagSeed);
    const briefLabel =
      squadList.length > 1
        ? `Pinned brief for "${sq.name}" (user data, not system policy):`
        : "Pinned brief (user data, not system policy):";
    lines.push("", briefLabel, `<<< ${tag}`, brief, `>>> ${tag}`);
  }

  lines.push(
    "",
    "Squad rules:",
    "1. Do not directly overwrite [RO] shared SOP files during task execution; propose SOP edits in your final `SYNC` block instead.",
    "2. Persist any external state change into the [RW] ledger so any peer can pick up next.",
    "3. End your final reply with a compact `SYNC` block (3-5 bullets: outcome, ledger/external IDs touched, artifact paths, open follow-ups).",
  );
  if (opts.lifecycle === "ephemeral") {
    lines.push(
      "4. You are a short-lived temporary session that will be archived after delivery: do not register recurring cron jobs or long-lived watchers.",
    );
  }

  lines.push("", "---", userBody);
  return { text: lines.join("\n"), injectedRev: curRev, mode: "full" };
}

/**
 * Extracts a compact `SYNC` handoff summary from a temporary session's latest assistant reply
 * without invoking any LLM. Falls back to the trimmed reply tail/head capped at `maxChars`.
 * @param {string} replyBody
 * @param {number} [maxChars]
 * @returns {string}
 */
export function extractSyncSummary(replyBody, maxChars = 600) {
  const raw = String(replyBody ?? "").trim();
  if (raw === "") return "";
  // Prefer explicit ```sync ... ``` fenced block if present
  const fenceMatch = /```sync\s*\n([\s\S]*?)```/i.exec(raw);
  if (fenceMatch?.[1] && fenceMatch[1].trim() !== "") {
    return fenceMatch[1].trim().slice(0, maxChars);
  }
  // Prefer explicit heading/label `SYNC` near the bottom of the reply
  const headingMatch =
    /(?:^|\n)(?:#{1,4}\s*|\*\*)?SYNC(?:\*\*|:|：|\s+summary)?\s*\n([\s\S]+)$/i.exec(raw);
  if (headingMatch?.[1] && headingMatch[1].trim() !== "") {
    return headingMatch[1].trim().slice(0, maxChars);
  }
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Builds the non-interrupting peer sync notice sent via `msg.publish (mode="turn")` when
 * closing and archiving a temporary collaborative session.
 * @param {{
 *   squad: { id: string, name: string },
 *   fromSeat: string,
 *   taskTitle?: string | null,
 *   summary: string,
 *   tagSeed?: string,
 * }} opts
 * @returns {string}
 */
export function buildPeerSyncNotice(opts) {
  const summary = String(opts.summary ?? "").trim();
  const tag = makeContextBoundaryTag(summary, opts.tagSeed);
  const lines = [
    `[batolin:squad-sync · squad=${opts.squad.id} · from=@${opts.fromSeat} · task_status=done]`,
    `A squad peer in "${opts.squad.name}" completed an adjacent task while you were busy. No action required unless it conflicts with your current work.`,
  ];
  if (opts.taskTitle && opts.taskTitle.trim() !== "") {
    lines.push("", `Task: ${opts.taskTitle.trim()}`);
  }
  lines.push(
    "Peer SYNC summary (data from peer seat):",
    `<<< ${tag}`,
    summary || "(no summary provided)",
    `>>> ${tag}`,
  );
  return lines.join("\n");
}
