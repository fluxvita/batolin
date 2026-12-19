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

import { context, isSeat, seatQuestion } from "./graph.js";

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
 *   needsReason: string | null, explicitDone: boolean, closedManually: boolean,
 *   updated: string, parent: string | null, children: string[] }} Thread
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
  const sorted = [...byId.values()].sort((a, b) => a.ts.localeCompare(b.ts));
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

  // Map each abnormal seat to the single latest non-done thread it participates in so we do not
  // falsely blame older quiet threads when a seat blocks on a newer job.
  /** @type {Map<string, string>} */
  const latestOpenBySeat = new Map();
  const byUpdated = [...threads.values()].sort((a, b) => a.updated.localeCompare(b.updated));
  for (const t of byUpdated) {
    if (t.explicitDone) continue;
    for (const seat of t.assignees) latestOpenBySeat.set(seat, t.id);
  }

  // Compute statuses bottom-up (3 passes cover nested spawns without parent auto-close).
  for (let pass = 0; pass < 3; pass++) {
    for (const t of threads.values()) {
      const next = classifyThread(t, states, threads, latestOpenBySeat);
      t.status = next.status;
      t.needsReason = next.reason;
    }
  }
  return threads;
}

/**
 * @param {Thread} t
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Map<string, Thread>} threads
 * @param {Map<string, string>} latestOpenBySeat
 * @returns {{ status: ThreadStatus, reason: string | null }}
 */
function classifyThread(t, states, threads, latestOpenBySeat) {
  // 1. Explicit done (valid kind=done or manual close) wins unconditionally.
  if (t.explicitDone) return { status: "done", reason: null };

  // 2. Hard seat blockers on this thread (blocked permission/question, failed, start_failed).
  for (const seat of t.assignees) {
    const o = states.get(seat);
    if (o === undefined || !isAbnormalState(o["state"])) continue;
    if (latestOpenBySeat.get(seat) !== t.id) continue;
    const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
    if (o["state"] === "blocked") {
      return {
        status: "needs_you",
        reason: attention?.kind === "question" ? `${seat} 提问` : `${seat} 等批准`,
      };
    }
    return { status: "needs_you", reason: `${seat} 失败` };
  }

  // 3. Latest message explicitly asks/requests review, or is an unlabeled direct message to person
  //    (explicit `kind=progress` updates to person are informational, NEVER a hard blocker).
  const last = t.messages[t.messages.length - 1];
  if (last !== undefined) {
    const lastTo = recipient(last.subject);
    const kind = effectiveKind(last);
    if (kind === "question" || kind === "review") {
      return { status: "needs_you", reason: kind === "question" ? "显式提问" : "等待审阅" };
    }
    if (lastTo?.kind === "person" && last.from?.kind !== "person" && kind !== "progress") {
      return { status: "needs_you", reason: "待你回复" };
    }
  }

  // 4. Active: any assignee seat is working/running (on its latest open thread) or a child is active/needs_you.
  for (const seat of t.assignees) {
    const o = states.get(seat);
    if (o !== undefined && isWorkingState(o["state"]) && latestOpenBySeat.get(seat) === t.id) {
      return { status: "active", reason: null };
    }
  }
  const childMoving = t.children.some((cid) => {
    const c = threads.get(cid);
    return c !== undefined && (c.status === "active" || c.status === "needs_you");
  });
  if (childMoving) return { status: "active", reason: null };

  // 5. Quiet: neither blocked, nor working, nor explicitly done. Parents never auto-close.
  return { status: "quiet", reason: null };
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
  return rank[a.status] - rank[b.status] || b.updated.localeCompare(a.updated);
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
      .sort((a, b) => String(a.messages[0]?.ts).localeCompare(String(b.messages[0]?.ts)));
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
    for (const x of all) if (x.updated.localeCompare(updated) > 0) updated = x.updated;
    rows.push({ thread: t, parts, count, seats, busy, waitingOn, updated });
  }
  const rank = { needs_you: 0, active: 1, quiet: 2, done: 3 };
  return rows.sort(
    (a, b) => rank[a.thread.status] - rank[b.thread.status] || b.updated.localeCompare(a.updated),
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
 *   badge: string,
 *   title: string,
 *   detail: string,
 *   where: string,
 *   seat?: string,
 *   threadId?: string,
 *   actionLabel: string,
 *   actionType: "attach" | "reply" | "clear" | "accounts" | "thread",
 * }} AttentionItem
 *
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Map<string, Thread>} threads
 * @param {string} localDevice
 * @returns {AttentionItem[]}
 */
export function attentionItems(states, threads, localDevice) {
  /** @type {AttentionItem[]} */
  const items = [];
  /** @type {Set<string>} */
  const coveredThreads = new Set();

  // Helper: find the latest open thread referencing a seat.
  /** @param {string} seat */
  const threadForSeat = (seat) => {
    const open = [...threads.values()]
      .filter(
        (t) => t.status !== "done" && (t.assignees.includes(seat) || t.participants.includes(seat)),
      )
      .sort((a, b) => b.updated.localeCompare(a.updated));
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
      const th = threadForSeat(seat);
      if (th !== undefined) coveredThreads.add(th.id);
      const toolPrefix = sq?.tool ? `[${sq.tool}] ` : "";
      const rawDetail =
        sq?.text ??
        (typeof o["waiting_for"] === "string" && o["waiting_for"] !== ""
          ? o["waiting_for"]
          : null) ??
        (isQ ? "席位向你提问" : "等待在宿主中批准命令");
      items.push({
        key: `seat:${seat}:${isQ ? "question" : "permission"}:${String(sq?.toolUseId ?? att?.since ?? rawDetail)}`,
        kind: isQ ? "question" : "permission",
        badge: isQ ? "等你回答" : sq?.tool ? `需批准 · ${sq.tool}` : "需宿主批准",
        title: `${seat} · ${where}`,
        detail: `${toolPrefix}${rawDetail}`,
        where,
        seat,
        ...(th !== undefined ? { threadId: th.id } : {}),
        actionLabel: isQ ? "去回复" : "进入宿主",
        actionType: isQ ? "reply" : "attach",
      });
    } else if (st === "failed" || st === "start_failed") {
      items.push({
        key: `seat:${seat}:failed:${String(st)}`,
        kind: "failed",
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
      items.push({
        key: `quota:${seat}`,
        kind: "quota",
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

  // Unread / unanswered threads waiting on person (not already represented by a blocked seat).
  const needsThreads = [...threads.values()]
    .filter((t) => t.status === "needs_you" && !coveredThreads.has(t.id))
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
    items.push({
      key: `thread:${th.id}:${last?.id ?? ""}`,
      kind: "person_msg",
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
  return items.sort((a, b) => order[a.kind] - order[b.kind] || a.title.localeCompare(b.title));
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
    .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));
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
      a.device.localeCompare(b.device) ||
      String(a.prefix ?? "").localeCompare(String(b.prefix ?? "")),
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
      String(a.user ?? "").localeCompare(String(b.user ?? "")) ||
      a.device.localeCompare(b.device),
  );

  /** @type {DieTile[]} */
  const tiles = [];
  for (const g of orderedGroups) {
    g.seats.sort(
      (a, b) => seatRank(a) - seatRank(b) || String(a["seat"]).localeCompare(String(b["seat"])),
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
 * Zero-egress offline link parser for structured link chips inside the composer.
 * Recognizes GitHub, GitLab, Feishu/Lark, Figma, Linear, and generic HTTP/HTTPS links
 * without making any external network request (preserves strict `connect-src 'self'` CSP).
 *
 * @typedef {{ url: string, host: string, provider: string, label: string }} ParsedLink
 * @param {string} text
 * @returns {ParsedLink[]}
 */
export function parseLinks(text) {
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

    if (host === "github.com" && segs.length >= 2) {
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

  events.sort((a, b) => a.ts.localeCompare(b.ts));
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
      b.created.localeCompare(a.created),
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
