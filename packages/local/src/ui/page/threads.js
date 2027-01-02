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
  floorSubHundredPercent,
  isForeignSeat,
  isSeat,
  isSeatOnThisComputer,
  normalizePriority,
  seatQuestion,
} from "./graph.js";
import { getLanguage, ours } from "./i18n.js";
import { t as say } from "./words-foryou.js";

export { isForeignSeat, isSeatOnThisComputer };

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
 *   parts?: unknown[], parts_count?: number, also_to?: string[], delivery?: string }} Envelope
 * @typedef {"needs_you" | "active" | "quiet" | "done"} ThreadStatus
 * @typedef {{ id: string, title: string, opener: string, openerKind: string,
 *   messages: Envelope[], participants: string[], assignees: string[], alsoTo?: string[],
 *   status: ThreadStatus, needsReason: string | null, needsSource?: "seat" | "message" | null,
 *   explicitDone: boolean, closedManually: boolean, updated: string, parent: string | null,
 *   children: string[] }} Thread
 * @typedef {{ totalDevices: number, visibleDevices: number, remoteDevices: string[],
 *   localDevice: string, partial: boolean }} DeviceCoverage
 */

/** Who a message is addressed to: `seat.<name>` and `person.<name>` subjects. @param {string} subject */
export function recipient(subject) {
  const m = /^(seat|person)\.(.+)$/.exec(subject);
  return m === null ? null : { kind: /** @type {"seat" | "person"} */ (m[1]), name: m[2] ?? "" };
}

/**
 * Extracts normalized `also_to` seat names from a message envelope, dropping non-strings, blanks,
 * duplicates, and the message's own `seat.<name>` recipient (0059, #837).
 * @param {Partial<Envelope> | Record<string, unknown> | null | undefined} msg
 * @returns {string[]}
 */
export function extractAlsoTo(msg) {
  if (msg === null || msg === undefined || typeof msg !== "object") return [];
  const raw = /** @type {Record<string, unknown>} */ (msg)["also_to"];
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const subj = /** @type {Record<string, unknown>} */ (msg)["subject"];
  const to = typeof subj === "string" ? recipient(subj) : null;
  const selfSeat = to?.kind === "seat" ? to.name : null;
  /** @type {string[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (clean === "" || clean === selfSeat || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Returns the other recipient seat names for a multi-recipient thread (`thread.alsoTo`, or
 * extracted from its opening message when `thread.alsoTo` was not precomputed).
 * @param {Pick<Thread, "messages" | "alsoTo">} thread
 * @returns {string[]}
 */
export function threadAlsoTo(thread) {
  if (Array.isArray(thread.alsoTo)) return thread.alsoTo;
  return extractAlsoTo(thread.messages[0]);
}

/**
 * Returns the primary `seat.<name>` recipient of a thread's opening message (falling back to its
 * first assignee when no `seat.*` subject is present).
 * @param {Pick<Thread, "messages" | "assignees">} thread
 * @returns {string | null}
 */
export function threadPrimarySeat(thread) {
  const first = thread.messages[0];
  if (first !== undefined && typeof first.subject === "string") {
    const to = recipient(first.subject);
    if (to?.kind === "seat" && to.name !== "") return to.name;
  }
  return thread.assignees[0] ?? null;
}

/**
 * Formats a concise `"also to @…"` note and full tooltip text for a list of co-recipient seats.
 * Returns `null` when no other seats exist.
 * @param {readonly string[] | null | undefined} seats
 * @returns {{ short: string, full: string, seats: string[] } | null}
 */
export function formatAlsoToNote(seats) {
  if (!Array.isArray(seats) || seats.length === 0) return null;
  /** @type {string[]} */
  const list = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const raw of seats) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim();
    if (clean === "" || seen.has(clean)) continue;
    seen.add(clean);
    list.push(clean);
  }
  if (list.length === 0) return null;
  const sep = getLanguage() === "zh" ? "、" : ", ";
  const full = say("threads.alsoTo", { seats: list.map((s) => `@${s}`).join(sep) });
  const short =
    list.length <= 2
      ? full
      : say("threads.alsoToMore", {
          first: list[0] ?? "",
          second: list[1] ?? "",
          count: list.length - 2,
        });
  return { short, full, seats: list };
}

/**
 * Extracts the target seat of a `$sys.notice.<seat>` or `$sys.seat.<seat>` system subject.
 * @param {unknown} subject
 * @returns {{ channel: "notice" | "seat", name: string } | null}
 */
export function systemSubjectSeat(subject) {
  if (typeof subject !== "string") return null;
  const m = /^\$sys\.(notice|seat)\.(.+)$/.exec(subject);
  return m === null || m[2] === undefined || m[2] === ""
    ? null
    : { channel: /** @type {"notice" | "seat"} */ (m[1]), name: m[2] };
}

/**
 * Returns true for synthesized seat-state broadcasts (`$sys.seat.<seat>`) and routine session
 * seat-claim notices (`$sys.notice.<seat>` `"this session is now/again seat ..."`).
 * These system notifications are session plumbing rather than work threads.
 * @param {Envelope} m
 */
export function isRoutineSystemNotice(m) {
  const sys = systemSubjectSeat(m.subject);
  if (sys === null) return false;
  if (sys.channel === "seat") return true;
  if (m.from?.kind !== "system" && m.origin !== "system") return false;
  const body = typeof m.body === "string" ? m.body.trim() : "";
  return /^this session is (?:now|again) seat \S+ on line \S+\b/.test(body);
}

/**
 * Returns true when a thread consists exclusively of `$sys.*` system notices (no `seat.*`,
 * `person.*`, or `t.*` task messages). Non-routine system notices (e.g. delivery or rule
 * refusals) remain inspectable in Threads while staying out of the task timeline and island
 * task progress counts.
 * @param {Thread} thread
 */
export function isSystemNoticeThread(thread) {
  return (
    thread.messages.length > 0 &&
    thread.messages.every((m) => typeof m.subject === "string" && m.subject.startsWith("$sys."))
  );
}

/** The sender's name, whatever kind. @param {Envelope} m */
export function senderName(m) {
  if (m.from?.kind === "system") return "batolin";
  if (m.from?.kind === "person") return say("threads.you");
  return String(m.from?.name ?? "?");
}

/**
 * Returns the validated envelope `kind` (or 0055 `mark`) if trusted (`session` or `person` origin).
 * `external` and `system` messages never carry trusted workflow kinds.
 * @param {Envelope & { mark?: unknown }} m
 * @returns {EnvelopeKind | null}
 */
export function effectiveKind(m) {
  if (m.origin === "external" || m.origin === "system") return null;
  if (m.from?.kind === "source" || m.from?.kind === "system") return null;
  const raw = typeof m.kind === "string" ? m.kind : typeof m.mark === "string" ? m.mark : null;
  if (raw === null || !VALID_KINDS.has(raw)) return null;
  return /** @type {EnvelopeKind} */ (raw);
}

/**
 * A thread's title: the first non-empty line of its first message, without a leading `#`; falls
 * back to its first structured part / attachment count when `body` is empty (0059).
 * @param {string} body
 * @param {unknown} [parts]
 * @param {unknown} [partsCount]
 */
export function titleOf(body, parts, partsCount) {
  const firstLine = body.split("\n").find((l) => l.trim() !== "");
  if (firstLine !== undefined) {
    const t = firstLine.replace(/^#+\s*/, "").trim();
    if (t !== "") return t.length > 90 ? `${t.slice(0, 89)}…` : t;
  }
  if (Array.isArray(parts) && parts.length > 0) {
    const first = /** @type {Record<string, unknown> | null} */ (parts[0] ?? null);
    if (first !== null && typeof first === "object") {
      if (first["kind"] === "file" && typeof first["name"] === "string" && first["name"] !== "") {
        return parts.length > 1
          ? say("threads.titleFileMore", { name: first["name"], count: parts.length - 1 })
          : say("threads.titleFile", { name: first["name"] });
      }
      if (first["kind"] === "quote") {
        const from = /** @type {Record<string, unknown> | undefined} */ (first["from"]);
        const who =
          from?.["kind"] === "seat" && typeof from["name"] === "string"
            ? `@${from["name"]}`
            : from?.["kind"] === "source" && typeof from["name"] === "string"
              ? ours(say("threads.quoteFromSource", { name: from["name"] }))
              : ours(say("threads.quoteEarlierMessage"));
        return parts.length > 1
          ? say("threads.titleQuoteMore", { who, count: parts.length - 1 })
          : say("threads.titleQuote", { who });
      }
    }
  }
  if (typeof partsCount === "number" && Number.isFinite(partsCount) && partsCount > 0) {
    const n = Math.floor(partsCount);
    return say("threads.titlePartsCount", { count: n });
  }
  return say("threads.noText");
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
 * @typedef {{
 *   waitingIds: ReadonlySet<string>,
 *   resolvedIds: ReadonlySet<string>,
 * }} ForYouThreadState
 */

/**
 * Builds causal threads with honest 4-state classification.
 *
 * @param {Iterable<Envelope>} messages every message seen on the line
 * @param {Map<string, Record<string, unknown>>} states the seats' state objects, by name
 * @param {{ closedIds?: ReadonlySet<string>, forYou?: ForYouThreadState | null, me?: string, localDevice?: string | null }} [opts]
 * @returns {Map<string, Thread>}
 */
export function buildThreads(messages, states, opts = {}) {
  const closedIds = opts.closedIds ?? new Set();
  const forYou = opts.forYou ?? null;
  const me = typeof opts.me === "string" ? opts.me : "";
  const localDevice = typeof opts.localDevice === "string" ? opts.localDevice : null;
  const list = Array.isArray(messages) ? messages : [...messages];
  /** @type {Set<string>} */
  const referencedIds = new Set();
  for (const m of list) {
    if (typeof m.reply_to === "string" && m.reply_to !== "") referencedIds.add(m.reply_to);
    if (Array.isArray(m.refs)) {
      for (const r of m.refs) {
        if (typeof r === "string" && r !== "") referencedIds.add(r);
      }
    }
  }
  /** @type {Map<string, Envelope>} */
  const byId = new Map();
  for (const m of list) {
    if (isRoutineSystemNotice(m) && !referencedIds.has(m.id)) continue;
    byId.set(m.id, m);
  }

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
        title: titleOf(root.body, root.parts, root.parts_count),
        opener: senderName(root),
        openerKind: String(root.from?.kind ?? "seat"),
        messages: [],
        participants: [],
        assignees: [],
        alsoTo: extractAlsoTo(root),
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
    const sysTarget = systemSubjectSeat(m.subject);
    const to =
      recipient(m.subject) ??
      (sysTarget !== null ? { kind: /** @type {const} */ ("seat"), name: sysTarget.name } : null);
    const toLabel = to?.kind === "person" ? say("threads.you") : to?.name;
    for (const n of [from, toLabel]) {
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
    if (t.explicitDone || isSystemNoticeThread(t)) continue;
    for (const seat of t.assignees) latestOpenBySeat.set(seat, t.id);
    if (messageNeedsReason(t, forYou) !== null) {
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
      const next = classifyThread(
        t,
        states,
        threads,
        latestOpenBySeat,
        seatsWithMessageNeeds,
        forYou,
        me,
        localDevice,
      );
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
 * When decision 0055 `"For you"` state is provided (`forYou`), `"For you"` is authoritative for
 * seat-to-person messages: answered or `"No answer needed"` messages wait nowhere; read-but-unanswered
 * questions continue waiting.
 * @param {Thread} t
 * @param {ForYouThreadState | null} [forYou]
 * @returns {string | null}
 */
function messageNeedsReason(t, forYou = null) {
  if ((forYou?.waitingIds.size ?? 0) > 0 && forYou !== null) {
    for (let i = t.messages.length - 1; i >= 0; i--) {
      const m = t.messages[i];
      if (m !== undefined && forYou.waitingIds.has(m.id)) {
        return say("threads.needsQuestion");
      }
    }
  }
  const last = /** @type {(Envelope & { mark?: unknown }) | undefined} */ (
    t.messages[t.messages.length - 1]
  );
  if (last === undefined) return null;
  const lastTo = recipient(last.subject);
  if (lastTo?.kind === "person" && last.from?.kind === "seat") {
    if (forYou?.resolvedIds.has(last.id)) {
      return null;
    }
    if ("mark" in last && last.mark !== "question") {
      return null;
    }
  }
  const kind = effectiveKind(last);
  if (kind === "question" || kind === "review") {
    // Decision 0042 / 0055: a `question` mark asks its recipient to answer; questions between seats
    // (`subject: "seat.*"`) wait on that seat rather than the person.
    if (kind === "question" && lastTo?.kind !== "person") {
      return null;
    }
    return kind === "question" ? say("threads.needsQuestion") : say("threads.needsReview");
  }
  if (lastTo?.kind === "person" && last.from?.kind !== "person" && kind !== "progress") {
    return say("threads.needsReply");
  }
  return null;
}

/**
 * @param {Thread} t
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Map<string, Thread>} threads
 * @param {Map<string, string>} latestOpenBySeat
 * @param {ReadonlySet<string>} seatsWithMessageNeeds
 * @param {ForYouThreadState | null} [forYou]
 * @param {string} [me]
 * @param {string | null} [localDevice]
 * @returns {{ status: ThreadStatus, reason: string | null, source: "seat" | "message" | null }}
 */
function classifyThread(
  t,
  states,
  threads,
  latestOpenBySeat,
  seatsWithMessageNeeds,
  forYou = null,
  me = "",
  localDevice = null,
) {
  // 1. Explicit done (valid kind=done or manual close) wins unconditionally.
  if (t.explicitDone) return { status: "done", reason: null, source: null };
  // System notices keep @<seat> attribution for display in Threads, never take seat status away
  // from real tasks.
  if (isSystemNoticeThread(t)) return { status: "quiet", reason: null, source: null };

  // 2. Latest message explicitly asks/requests review, or is an unlabeled direct message to person
  //    (explicit `kind=progress` updates to person are informational, NEVER a hard blocker).
  const msgReason = messageNeedsReason(t, forYou);
  if (msgReason !== null) {
    return { status: "needs_you", reason: msgReason, source: "message" };
  }

  // 3. Hard seat blockers on this thread (blocked permission/question, failed, start_failed).
  //    Skip collaborator seats (their host prompt waits on their owner, not this user) and skip
  //    attributing a blocked seat to an unrelated dispatch thread when that seat already has its
  //    own open message-level question/person thread.
  for (const seat of t.assignees) {
    const o = states.get(seat);
    if (o === undefined || isForeignSeat(o, me, localDevice) || !isAbnormalState(o["state"])) {
      continue;
    }
    if (latestOpenBySeat.get(seat) !== t.id) continue;
    if (o["state"] === "blocked" && seatsWithMessageNeeds.has(seat)) continue;
    const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
    if (o["state"] === "blocked") {
      return {
        status: "needs_you",
        reason:
          attention?.kind === "question"
            ? say("threads.seatAsked", { seat })
            : say("threads.seatWaiting", { seat }),
        source: "seat",
      };
    }
    return { status: "needs_you", reason: say("threads.seatFailed", { seat }), source: "seat" };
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
  get needs_you() {
    return say("threads.statusNeedsYou");
  },
  get active() {
    return say("threads.statusActive");
  },
  get quiet() {
    return say("threads.statusQuiet");
  },
  get done() {
    return say("threads.statusDone");
  },
};

/** Display labels for trusted envelope kinds. */
export const KIND_TEXT = {
  get progress() {
    return say("threads.kindProgress");
  },
  get question() {
    return say("threads.kindQuestion");
  },
  get review() {
    return say("threads.kindReview");
  },
  get done() {
    return say("threads.kindDone");
  },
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
 * Extracts seat quota level (`ok | near | at`) strictly from `signals.quota_level` (spec 4.7 / 4.14).
 * Returns `null` when `"unknown"` or unreported.
 * @param {Record<string, unknown>} o
 * @returns {"ok" | "near" | "at" | null}
 */
export function quotaLevel(o) {
  const signals = /** @type {{ quota_level?: unknown } | undefined} */ (o["signals"]);
  const raw = signals?.quota_level;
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
  if (tool !== null && steps !== null) return say("threads.activityToolStep", { tool, steps });
  if (tool !== null) return say("threads.activityTool", { tool });
  if (steps !== null) return say("threads.activityStep", { steps });
  return null;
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
 * Only waiting questions from `"For you"` count toward the title/top badge (spec §4.13, 0055).
 * @param {AttentionItem[]} items
 * @param {{ proposals: DecisionProposal[], joins: DecisionJoin[] }} inbox
 * @param {number} otherLineCount
 * @param {number} workingCount
 * @param {number} [forYouQuestions]
 */
export function classifyWebAlertState(
  items,
  inbox,
  otherLineCount,
  workingCount,
  forYouQuestions = 0,
) {
  const govCount = inbox.proposals.length + inbox.joins.length;
  const fyQuestions = Number.isFinite(forYouQuestions)
    ? Math.max(0, Math.floor(forYouQuestions))
    : 0;
  const total = items.length + govCount + otherLineCount + fyQuestions;
  const hasAlert =
    items.some(
      (it) =>
        it.priority === "P0" ||
        it.kind === "failed" ||
        it.kind === "quota" ||
        it.kind === "permission",
    ) || inbox.proposals.some((p) => p.kind === "hub.handover");
  if (total > 0 && hasAlert) {
    return {
      tone: /** @type {"alert"} */ ("alert"),
      favicon: "icon-alert.svg",
      title: say("threads.tabTitleAlert", { count: total }),
      total,
    };
  }
  if (total > 0) {
    return {
      tone: /** @type {"question"} */ ("question"),
      favicon: "icon-question.svg",
      title: say("threads.tabTitlePending", { count: total }),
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
    (isQ
      ? say("threads.seatAskedQuestion", {}, "en")
      : say("threads.waitingHostApproval", {}, "en"));
  return `seat:${seat}:${isQ ? "question" : "permission"}:${String(sq?.toolUseId ?? att?.since ?? rawDetail)}`;
}

/**
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Map<string, Thread>} threads
 * @param {string} localDevice
 * @param {Map<string, "P0" | "P1" | "P2">} [priorityOverrides]
 * @param {readonly Record<string, unknown>[]} [localAccounts]
 * @param {{ skipPersonMessages?: boolean, me?: string }} [opts]
 * @returns {AttentionItem[]}
 */
export function attentionItems(
  states,
  threads,
  localDevice,
  priorityOverrides = new Map(),
  localAccounts = [],
  opts = {},
) {
  const me = typeof opts.me === "string" ? opts.me : "";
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
            (t.needsSource === "message" && t.id.endsWith(`_${id}`)) ||
            t.messages.some(
              (m) => m.id === id || (t.needsSource === "message" && m.id.endsWith(`_${id}`)),
            ),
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
    if (isForeignSeat(o, me, localDevice)) continue;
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
        (isQ ? say("threads.seatAskedQuestion") : say("threads.waitingHostApproval"));
      const key = seatAttentionKey(seat, o);
      const priority = deriveDecisionPriority(
        {
          kind: isQ ? "question" : "permission",
          priority: sq?.priority,
          ...(typeof sq?.title === "string" ? { title: sq.title } : {}),
          detail: rawDetail,
        },
        priorityOverrides.get(key) ?? null,
      );
      items.push({
        key,
        kind: isQ ? "question" : "permission",
        priority,
        badge: isIdeAsk
          ? say("threads.badgeIdeQuestion")
          : isQ
            ? say("threads.badgeNeedsAnswer")
            : sq?.tool
              ? say("threads.badgeApprovalTool", { tool: sq.tool })
              : say("threads.badgeHostApproval"),
        title: `${seat} · ${where}`,
        detail: `${toolPrefix}${rawDetail}`,
        where,
        seat,
        ...(sq !== null ? { question: sq } : {}),
        ...(th !== undefined ? { threadId: th.id } : {}),
        actionLabel:
          (sq?.optionItems.length ?? 0) > 0
            ? say("threads.actionDecide")
            : isIdeAsk
              ? say("threads.actionAnswerInIde")
              : isQ
                ? say("threads.actionReply")
                : say("threads.actionOpenHost"),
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
        badge: st === "start_failed" ? say("threads.badgeStartFailed") : say("threads.badgeFailed"),
        title: `${seat} · ${where}`,
        detail: String(o["waiting_for"] ?? say("threads.detailStoppedError")),
        where,
        seat,
        actionLabel: say("threads.actionClearState"),
        actionType: "clear",
      });
    }
    if (quotaLevel(o) === "at") {
      const key = `quota:${seat}`;
      const resolved = resolveSeatAccount(o, localAccounts);
      const acctDisplay =
        resolved.label !== "unknown"
          ? resolved.label
          : resolved.host !== "unknown"
            ? resolved.host
            : "-";
      items.push({
        key,
        kind: "quota",
        priority: deriveDecisionPriority({ kind: "quota" }, priorityOverrides.get(key) ?? null),
        badge: say("threads.badgeQuotaReached"),
        title: `${seat} · ${acctDisplay}`,
        detail: say("threads.detailQuotaReached"),
        where,
        seat,
        actionLabel: say("threads.actionViewAccounts"),
        actionType: "accounts",
      });
    }
  }

  // Unread / unanswered message-level threads waiting on person. When decision 0055 `For you` is
  // active (`skipPersonMessages`), skip ONLY seat-authored messages to `person.*` (which live in
  // `person.inbox`); preserve `source` -> `person.*` messages (e.g. scripts/alerts) and any other
  // message-level needs that `person.inbox` does not index.
  const isCoveredByForYou = (/** @type {Thread} */ t) => {
    if (!opts.skipPersonMessages) return false;
    const last = t.messages[t.messages.length - 1];
    return (
      last !== undefined && last.from?.kind === "seat" && recipient(last.subject)?.kind === "person"
    );
  };
  const needsThreads = [...threads.values()]
    .filter(
      (t) =>
        t.status === "needs_you" &&
        (t.needsSource === "message" ||
          (t.needsSource === undefined && messageNeedsReason(t) !== null)) &&
        !coveredThreads.has(t.id) &&
        !isCoveredByForYou(t),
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
      badge: th.needsReason ?? say("threads.statusNeedsYou"),
      title: `${from} · ${th.title}`,
      detail: snippet,
      where: localDevice,
      threadId: th.id,
      actionLabel: say("threads.actionOpenThread"),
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
      reason: say("threads.guardWaitingApproval", { seat: targetName, device }),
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
      reason: say("threads.guardSeatFailed", { seat: targetName, state }),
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
      ? say("threads.guardWaitingAnswer", { seat: targetName })
      : bypassingHub && hubName !== null
        ? say("threads.guardBypassHub", { seat: targetName, hub: hubName })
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

/** Maximum URL length accepted for clickable links (spec §4.13 "链接", decision 0048). */
export const MAX_SAFE_LINK_LENGTH = 2048;

/**
 * Validates and canonicalizes a single untrusted URL string per spec §4.13 "链接" (decision 0048):
 *   - `https:` scheme only
 *   - at most 2048 characters (both raw input and canonical ASCII href)
 *   - no username or password (including bare `@` authority)
 *   - no ASCII control characters or whitespace
 *   - dotted public hostname only: rejects single-label hosts, IPv4/IPv6 literals,
 *     `localhost`, `*.localhost`, `*.local`, and `*.internal` (with or without trailing dot)
 *   - returns canonical ASCII punycode `host` and `url`
 *
 * @param {unknown} raw
 * @returns {{ url: string, host: string } | null}
 */
export function parseSafeLinkUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SAFE_LINK_LENGTH) {
    return null;
  }
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return null;
  }
  if (/\s/.test(raw)) return null;
  if (!/^https:\/\//i.test(raw)) return null;
  if (/^https:\/\/[^/?#]*@/i.test(raw)) return null;

  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.username !== "" || u.password !== "") return null;
  if (u.href.length > MAX_SAFE_LINK_LENGTH) return null;

  const rawHost = u.hostname.toLowerCase();
  if (
    rawHost === "" ||
    rawHost.includes("[") ||
    rawHost.includes("]") ||
    rawHost.includes(":") ||
    rawHost.startsWith(".") ||
    rawHost.includes("..")
  ) {
    return null;
  }

  const stripped = rawHost.endsWith(".") ? rawHost.slice(0, -1) : rawHost;
  if (stripped === "" || stripped.endsWith(".") || !stripped.includes(".")) {
    return null;
  }

  const labels = stripped.split(".");
  const lastLabel = labels[labels.length - 1] ?? "";
  if (/^\d+(?:\.\d+){1,3}$/.test(stripped) || /^(?:\d+|0x[0-9a-f]+)$/i.test(lastLabel)) {
    return null;
  }
  if (
    stripped === "localhost" ||
    stripped.endsWith(".localhost") ||
    stripped.endsWith(".local") ||
    stripped.endsWith(".internal")
  ) {
    return null;
  }

  return { url: u.href, host: rawHost };
}

/**
 * Extracts safe clickable https:// links offline (zero network calls) per spec §4.13 "链接".
 *
 * @typedef {{ url: string, host: string, provider: string, label: string }} ParsedLink
 * @param {string} text
 * @returns {ParsedLink[]}
 */
export function parseLinks(text) {
  const re = /https:\/\/[^\s<>()[\]"']+/gi;
  /** @type {ParsedLink[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const match of text.matchAll(re)) {
    const raw = match[0].replace(/[.,;:!?。，；：！？）)]+$/, "");
    const safe = parseSafeLinkUrl(raw);
    if (safe === null || seen.has(safe.url)) continue;
    seen.add(safe.url);
    const u = new URL(safe.url);
    const host = safe.host;
    const strippedHost = host.endsWith(".") ? host.slice(0, -1) : host;
    const segs = u.pathname.split("/").filter((s) => s !== "");
    let provider = strippedHost.replace(/^www\./, "");
    let label = segs.slice(0, 3).join("/") || host;

    if (strippedHost === "github.com" && segs.length >= 2) {
      provider = "GitHub";
      const repo = `${segs[0]}/${segs[1]}`;
      if ((segs[2] === "pull" || segs[2] === "issues") && segs[3] !== undefined) {
        label = `${repo} #${segs[3]}`;
      } else {
        label = repo;
      }
    } else if (strippedHost.includes("gitlab") && segs.length >= 2) {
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
    } else if (strippedHost.includes("feishu.cn") || strippedHost.includes("larkoffice.com")) {
      provider = say("threads.linkFeishu");
      const kindMap = {
        docx: say("threads.linkDoc"),
        wiki: say("threads.linkWiki"),
        base: say("threads.linkBase"),
        sheets: say("threads.linkSheet"),
        slides: say("threads.linkSlides"),
      };
      const k = segs[0] ?? "";
      const kLabel = kindMap[/** @type {keyof typeof kindMap} */ (k)] ?? say("threads.linkGeneric");
      label = `${kLabel} ${(segs[1] ?? "").slice(0, 12)}`;
    } else if (strippedHost === "figma.com" || strippedHost.endsWith(".figma.com")) {
      provider = "Figma";
      const rawSeg = segs[2] ?? segs[1] ?? say("threads.linkDesign");
      let decoded = rawSeg;
      try {
        decoded = decodeURIComponent(rawSeg);
      } catch {
        // Keep raw segment if percent-encoding is malformed.
      }
      label = decoded.slice(0, 28);
    } else if (strippedHost === "linear.app") {
      provider = "Linear";
      const iss = segs.find((s) => /^[A-Z]+-\d+$/.test(s));
      label = iss ?? segs.slice(0, 2).join("/");
    } else if (label.length > 32) {
      label = `${label.slice(0, 31)}…`;
    }
    out.push({ url: safe.url, host, provider, label });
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
  if (mins < 1) return say("threads.agoJustNow");
  if (mins < 60) return say("threads.agoMinutes", { count: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return say("threads.agoHours", { count: hrs });
  return say("threads.agoDays", { count: Math.floor(hrs / 24) });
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
 * Only reports measured utilization percentages when supplied by `local.status.accounts[].quota`
 * or `local.status.remote_accounts[].quota` (`state === "known"` with `windows[].used_percent`);
 * never fabricates numbers or host paths.
 *
 * @typedef {{ id: string, label: string, accountPath: string | null, host: string,
 *   level: "ok" | "near" | "at", usedPct: number | null, sub: string, observedLabel: string,
 *   detail: string, seats: string[] }} AccountPool
 */

/** @param {unknown} v @returns {string | null} */
function trimText(v) {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/**
 * Formats an ISO quota observation/limit timestamp into an absolute local wall-clock time
 * (`HH:MM` on the same calendar day; `MM-DD HH:MM` or `YYYY-MM-DD HH:MM` across days)
 * so cached views never drift stale on a relative label like "just now".
 * @param {string | null | undefined} iso
 * @param {number} [nowMs]
 */
export function formatQuotaObservedAt(iso, nowMs = Date.now()) {
  if (typeof iso !== "string" || iso.trim() === "") return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const ref = new Date(nowMs);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (
    d.getFullYear() === ref.getFullYear() &&
    d.getMonth() === ref.getMonth() &&
    d.getDate() === ref.getDate()
  ) {
    return hm;
  }
  if (d.getFullYear() === ref.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

/**
 * Formats an ISO quota reset timestamp into a concise relative countdown (`resets in 2h15m`),
 * or `"from before reset"` when `resets_at` is already in the past.
 * @param {string | null | undefined} iso
 * @param {number} [nowMs]
 */
export function formatQuotaResetShort(iso, nowMs = Date.now()) {
  if (typeof iso !== "string" || iso.trim() === "") return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffMs = ms - nowMs;
  if (diffMs <= 0) return say("threads.quotaBeforeReset");
  const diffMin = Math.ceil(diffMs / 60_000);
  if (diffMin < 60) return say("threads.quotaResetsMin", { mins: diffMin });
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hrs < 48) {
    return mins > 0
      ? say("threads.quotaResetsHrMin", { hours: hrs, mins })
      : say("threads.quotaResetsHr", { hours: hrs });
  }
  return say("threads.quotaResetsDay", { days: Math.round(hrs / 24) });
}

/**
 * Maps a seat-only `quota_level` (when no account percentage is known) into plain words.
 * Returns `"unreported"` only when `quota_level` is `"unknown"` or absent.
 * @param {"ok" | "near" | "at" | null} sigLvl
 */
function quotaLevelWords(sigLvl) {
  if (sigLvl === "at") return say("threads.quotaReached");
  if (sigLvl === "near") return say("threads.quotaNearLimit");
  if (sigLvl === "ok") return say("threads.quotaOk");
  return say("threads.quotaUnreported");
}

/** @param {string} sub */
function quotaWordRank(sub) {
  if (sub === say("threads.quotaReached")) return 3;
  if (sub === say("threads.quotaNearLimit")) return 2;
  if (sub === say("threads.quotaOk")) return 1;
  return 0;
}

/**
 * Normalizes one 4.14 `AccountQuota` object from `local.status.accounts[].quota` or
 * `remote_accounts[].quota`. Takes the local process's `level` as-is (never overrides it
 * from rounded display values) and never displays `100%` for raw values `< 100`.
 *
 * @typedef {{ group: string | null, name: string, rawUsedPercent: number, usedPercent: number, resetsAt: string | null }} QuotaWindowInfo
 * @typedef {{
 *   state: "known" | "limited" | "unknown",
 *   level: "ok" | "near" | "at",
 *   usedPct: number | null,
 *   windows: QuotaWindowInfo[],
 *   observedAt: string | null,
 *   observedLabel: string,
 *   summary: string,
 *   detail: string,
 *   reason: string | null,
 * }} NormalizedAccountQuota
 * @param {unknown} raw
 * @param {number} [nowMs]
 * @returns {NormalizedAccountQuota | null}
 */
export function normalizeAccountQuota(raw, nowMs = Date.now()) {
  if (raw === null || typeof raw !== "object") return null;
  const q = /** @type {Record<string, unknown>} */ (raw);
  const st = q["state"];
  if (st === "limited") {
    const since = typeof q["since"] === "string" && q["since"].trim() !== "" ? q["since"] : null;
    const observedLabel = formatQuotaObservedAt(since, nowMs);
    return {
      state: "limited",
      level: "at",
      usedPct: null,
      windows: [],
      observedAt: since,
      observedLabel,
      summary: say("threads.quotaLimited"),
      detail: observedLabel
        ? say("threads.quotaRateLimitedSince", { time: observedLabel })
        : say("threads.quotaRateLimited"),
      reason: null,
    };
  }
  if (st === "known" && Array.isArray(q["windows"])) {
    /** @type {QuotaWindowInfo[]} */
    const windows = [];
    for (const rw of q["windows"]) {
      if (rw === null || typeof rw !== "object") continue;
      const w = /** @type {Record<string, unknown>} */ (rw);
      const used = w["used_percent"];
      if (typeof used !== "number" || !Number.isFinite(used)) continue;
      const clamped = Math.max(0, Math.min(100, used));
      // Never round a sub-100 reading (e.g. 99.6) up to 100%.
      const displayPercent = floorSubHundredPercent(clamped);
      windows.push({
        group: typeof w["group"] === "string" && w["group"] !== "" ? w["group"] : null,
        name:
          typeof w["name"] === "string" && w["name"] !== ""
            ? w["name"]
            : say("threads.quotaWindowDefault"),
        rawUsedPercent: clamped,
        usedPercent: displayPercent,
        resetsAt: typeof w["resets_at"] === "string" ? w["resets_at"] : null,
      });
    }
    if (windows.length > 0) {
      const sorted = [...windows].sort((a, b) => b.rawUsedPercent - a.rawUsedPercent);
      const peak = /** @type {QuotaWindowInfo} */ (sorted[0]);
      const rawLvl = q["level"];
      // Trust the local process's reported level as-is; only derive from raw (unrounded) peak if absent.
      const level =
        rawLvl === "ok" || rawLvl === "near" || rawLvl === "at"
          ? rawLvl
          : peak.rawUsedPercent >= 100
            ? "at"
            : peak.rawUsedPercent > 80
              ? "near"
              : "ok";
      const observedAt =
        typeof q["observed_at"] === "string" && q["observed_at"].trim() !== ""
          ? q["observed_at"]
          : null;
      const observedLabel = formatQuotaObservedAt(observedAt, nowMs);
      const detailParts = sorted.slice(0, 3).map((w) => {
        const wName = w.group ? `${w.group}/${w.name}` : w.name;
        const rst = formatQuotaResetShort(w.resetsAt, nowMs);
        return `${wName} ${w.usedPercent}%${rst ? ` (${rst})` : ""}`;
      });
      if (observedLabel !== "") detailParts.push(say("threads.quotaAsOf", { time: observedLabel }));
      return {
        state: "known",
        level,
        usedPct: peak.usedPercent,
        windows: sorted,
        observedAt,
        observedLabel,
        summary: `${peak.usedPercent}%`,
        detail: detailParts.join(" · "),
        reason: null,
      };
    }
  }
  const reason = typeof q["reason"] === "string" ? q["reason"] : null;
  return {
    state: "unknown",
    level: "ok",
    usedPct: null,
    windows: [],
    observedAt: null,
    observedLabel: "",
    summary: say("threads.quotaUnreported"),
    detail: reason
      ? say("threads.quotaUnreportedReason", { reason })
      : say("threads.quotaUnreportedTitle"),
    reason,
  };
}

/**
 * Matches a seat or account row against `local.status.accounts[]` (and `remote_accounts[]`, spec 4.14),
 * returning the matched account record so callers can read both `account_label` / `config_dir` and `quota`.
 * Never guesses an account for a seat whose account identity is unknown.
 * @param {string} host
 * @param {string | null} acct
 * @param {string | null} accountRef
 * @param {readonly Record<string, unknown>[] | undefined} localAccounts
 * @param {{ allowSingleLogin?: boolean, deviceName?: string | null, accountLabel?: string | null }} [opts]
 * @returns {Record<string, unknown> | null}
 */
export function matchLocalAccountRecord(host, acct, accountRef, localAccounts, opts = {}) {
  if (!Array.isArray(localAccounts) || localAccounts.length === 0) return null;
  const norm = (/** @type {unknown} */ v) => (typeof v === "string" ? v.trim() : "");
  const h = norm(host);
  const a = norm(acct);
  const lbl = norm(opts.accountLabel);
  const ref = norm(accountRef);
  const dev = norm(opts.deviceName);
  /** @param {readonly Record<string, unknown>[]} cands */
  const pickDevice = (cands) => {
    if (cands.length <= 1) return cands[0];
    if (dev !== "") {
      const exactDev = cands.find((x) => norm(x["device_name"]) === dev);
      if (exactDev !== undefined) return exactDev;
    }
    return cands.find((x) => norm(x["device_name"]) === "") ?? cands[0];
  };
  /** @type {Record<string, unknown> | undefined} */
  let found;
  if (ref !== "") {
    // When account_ref is present, never fall back to matching by account_label or config_dir,
    // which could silently borrow another account (e.g. same label on another computer).
    return pickDevice(localAccounts.filter((x) => norm(x["account_ref"]) === ref)) ?? null;
  }
  if (a !== "" && a !== "unknown") {
    found = pickDevice(
      localAccounts.filter(
        (x) =>
          norm(x["host"]) === h &&
          (norm(x["config_dir"]) === a ||
            norm(x["account_label"]) === a ||
            norm(x["account_ref"]) === a),
      ),
    );
  }
  if (found === undefined && lbl !== "" && lbl !== "unknown" && lbl !== a) {
    found = pickDevice(
      localAccounts.filter(
        (x) =>
          norm(x["host"]) === h &&
          (norm(x["account_label"]) === lbl || norm(x["config_dir"]) === lbl),
      ),
    );
  }
  if (found === undefined && opts.allowSingleLogin === true && h !== "" && a === "") {
    const singleMatches = localAccounts.filter(
      (x) => norm(x["host"]) === h && norm(x["config_dir"]) === "" && norm(x["device_name"]) === "",
    );
    if (singleMatches.length === 1) found = singleMatches[0];
  }
  return found ?? null;
}

/**
 * Matches a seat or account row against `local.status.accounts[]` (and `remote_accounts[]`, spec 4.14).
 * Never guesses an account for a seat whose account identity is unknown.
 * @param {string} host
 * @param {string | null} acct
 * @param {string | null} accountRef
 * @param {readonly Record<string, unknown>[] | undefined} localAccounts
 * @param {number} [nowMs]
 * @param {{ allowSingleLogin?: boolean, deviceName?: string | null, accountLabel?: string | null }} [opts]
 * @returns {NormalizedAccountQuota | null}
 */
export function matchLocalAccountQuota(
  host,
  acct,
  accountRef,
  localAccounts,
  nowMs = Date.now(),
  opts = {},
) {
  const found = matchLocalAccountRecord(host, acct, accountRef, localAccounts, opts);
  return found !== null ? normalizeAccountQuota(found["quota"], nowMs) : null;
}

/**
 * Resolves a seat's host, display label, optional local path, grouping key, and matched
 * `local.status.accounts[]` / `remote_accounts[]` record.
 * - Local accounts prefer `account_label` over raw `account` path (preserving `accountPath`).
 * - Remote accounts (`remote_accounts[]` carrying `device_name`) format as
 *   `<account_label> · <device_name>` (e.g. `"work · laptop"`), degrading gracefully if one side
 *   is missing.
 * - When `account_ref` is present but matches nothing, never borrows a same-named account.
 * @param {Record<string, unknown>} o
 * @param {readonly Record<string, unknown>[]} localAccounts
 */
function resolveSeatAccount(o, localAccounts) {
  const rawHost = trimText(o["host"]);
  const rawPath = trimText(o["account"]);
  const rawLabel = trimText(o["account_label"]);
  const acctRef = trimText(o["account_ref"]);
  const seatDev = trimText(o["device_name"]);
  const matchedRec = matchLocalAccountRecord(rawHost ?? "", rawPath, acctRef, localAccounts, {
    deviceName: seatDev,
    accountLabel: rawLabel,
  });
  const recHost = trimText(matchedRec?.["host"]);
  const recLabel = trimText(matchedRec?.["account_label"]);
  const recPath = trimText(matchedRec?.["config_dir"]);
  const recDev = trimText(matchedRec?.["device_name"]);
  const host = rawHost ?? recHost ?? "unknown";
  const baseLabel = rawLabel ?? recLabel;
  let label;
  if (recDev !== null) {
    if (baseLabel !== null) {
      label = baseLabel === recDev ? baseLabel : `${baseLabel} · ${recDev}`;
    } else {
      label = recDev;
    }
  } else {
    label = baseLabel ?? rawPath ?? "unknown";
  }
  const preferredLabel = recDev !== null ? label : baseLabel;
  const accountPath = rawPath ?? recPath ?? null;
  const key = `${host}|${acctRef ?? rawPath ?? label}`;
  return {
    host,
    label,
    preferredLabel,
    accountPath,
    rawPath,
    rawLabel,
    acctRef,
    key,
    matchedRec,
  };
}

/**
 * @param {Iterable<Record<string, unknown>>} objects
 * @param {string} me current operator user name
 * @param {readonly Record<string, unknown>[]} [localAccounts]
 * @param {number} [nowMs]
 * @param {string | null} [localDevice]
 * @returns {AccountPool[]}
 */
export function accountQuotaPools(
  objects,
  me,
  localAccounts = [],
  nowMs = Date.now(),
  localDevice = null,
) {
  /** @type {Map<string, AccountPool>} */
  const pools = new Map();
  const levelRank = { ok: 0, near: 1, at: 2 };
  for (const o of objects) {
    if (!isSeat(o)) continue;
    // Never reveal or aggregate foreign or unknown off-computer seats' accounts (§6.2, #1100).
    if (!isOwnSeat(o, me, localDevice)) continue;
    const { host, label, preferredLabel, accountPath, key, matchedRec } = resolveSeatAccount(
      o,
      localAccounts,
    );
    const matched = matchedRec !== null ? normalizeAccountQuota(matchedRec["quota"], nowMs) : null;
    const sigLvl = quotaLevel(o);
    const hasMeasured =
      matched !== null && (matched.state === "known" || matched.state === "limited");
    const lvl = hasMeasured ? matched.level : (sigLvl ?? "ok");
    const pct = matched !== null && matched.state === "known" ? matched.usedPct : null;
    const sub = hasMeasured ? matched.summary : quotaLevelWords(sigLvl);
    const observedLabel = hasMeasured ? matched.observedLabel : "";
    const detail = hasMeasured
      ? matched.detail
      : sigLvl === "at"
        ? say("threads.quotaReachedLevelOnly")
        : sigLvl === "near"
          ? say("threads.quotaNearLevelOnly")
          : sigLvl === "ok"
            ? say("threads.quotaWithinLevelOnly")
            : (matched?.detail ?? say("threads.quotaUnreportedTitle"));
    let pool = pools.get(key);
    if (pool === undefined) {
      pool = {
        id: key,
        label,
        accountPath,
        host,
        level: lvl,
        usedPct: pct,
        sub,
        observedLabel,
        detail,
        seats: [],
      };
      pools.set(key, pool);
    } else {
      if (pool.accountPath === null && accountPath !== null) pool.accountPath = accountPath;
      if (
        preferredLabel !== null &&
        (pool.label === "unknown" || (pool.accountPath !== null && pool.label === pool.accountPath))
      ) {
        pool.label = preferredLabel;
      }
    }
    pool.seats.push(String(o["seat"]));
    if (levelRank[lvl] > levelRank[pool.level]) pool.level = lvl;
    if (pct !== null && (pool.usedPct === null || pct > pool.usedPct)) {
      pool.usedPct = pct;
      pool.sub = sub;
      pool.observedLabel = observedLabel;
      pool.detail = detail;
    } else if (
      pool.usedPct === null &&
      sub === say("threads.quotaLimited") &&
      pool.sub !== say("threads.quotaLimited")
    ) {
      pool.sub = sub;
      pool.observedLabel = observedLabel;
      pool.detail = detail;
    } else if (
      pool.usedPct === null &&
      pool.sub !== say("threads.quotaLimited") &&
      quotaWordRank(sub) > quotaWordRank(pool.sub)
    ) {
      pool.sub = sub;
      pool.detail = detail;
    }
  }
  return [...pools.values()].sort(
    (a, b) => levelRank[b.level] - levelRank[a.level] || a.label.localeCompare(b.label),
  );
}

/**
 * Matches a seat or source name against a §4.15 `match` name list (`(string | { prefix: string })[]`).
 * Non-array or malformed values match nothing (never `*`).
 * @param {unknown} rawMatch
 * @param {string} name
 * @returns {boolean}
 */
export function matchesRuleNameList(rawMatch, name) {
  if (!Array.isArray(rawMatch) || name === "") return false;
  for (const item of rawMatch) {
    if (typeof item === "string") {
      if (item === name) return true;
    } else if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const exact = /** @type {{ exact?: unknown }} */ (item).exact;
      if (typeof exact === "string" && exact === name) return true;
      const prefix = /** @type {{ prefix?: unknown }} */ (item).prefix;
      if (typeof prefix === "string" && prefix !== "" && name.startsWith(prefix)) return true;
    }
  }
  return false;
}

/**
 * Formats a §4.15 `match` name list into a compact label (`"alice-desk"`, `"sam-*"`).
 * @param {unknown} rawMatch
 * @returns {string}
 */
function formatRuleNameList(rawMatch) {
  if (!Array.isArray(rawMatch) || rawMatch.length === 0) return "";
  /** @type {string[]} */
  const parts = [];
  for (const item of rawMatch) {
    if (typeof item === "string" && item !== "") {
      parts.push(item);
    } else if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const prefix = /** @type {{ prefix?: unknown }} */ (item).prefix;
      if (typeof prefix === "string" && prefix !== "") parts.push(`${prefix}*`);
    }
  }
  return parts.join(", ");
}

/**
 * Resolves the user identifier a seat state object belongs to (spec §4.13, §4.14 `user`).
 * Neither `user: null` nor an absent `user` (from an older local process) may be taken for `me`
 * unless the seat is on this computer.
 * @param {Record<string, unknown> | null | undefined} seatObj
 * @param {string} me
 * @param {string | null | undefined} [localDevice]
 * @returns {string}
 */
export function resolveSeatUser(seatObj, me, localDevice = null) {
  if (seatObj === null || seatObj === undefined) return `\0unknown`;
  const u = seatObj["user"];
  if (typeof u === "string" && u !== "") return u;
  if (isSeatOnThisComputer(seatObj, localDevice)) return me;
  return `\0unknown:${String(seatObj["seat"] ?? "")}`;
}

/**
 * Whether `seatObj` belongs to `me` (`user === me`, or lacking a `user` string while residing on
 * this computer).
 * @param {Record<string, unknown> | null | undefined} seatObj
 * @param {string} me
 * @param {string | null | undefined} [localDevice]
 * @returns {boolean}
 */
export function isOwnSeat(seatObj, me, localDevice = null) {
  if (typeof me === "string" && me !== "") {
    return resolveSeatUser(seatObj, me, localDevice) === me;
  }
  return isSeatOnThisComputer(seatObj, localDevice);
}

/**
 * Resolves the line owner's user identifier for §4.15 rules, where omitting `user` in `open`
 * means the line's owner (not the viewer) and explicit `user` values in `grants` / `open` always
 * name collaborators.
 *
 * @typedef {{ owner?: string | null, role?: "owner" | "collaborator" | "unknown", localDevice?: string | null }} RuleContextOptions
 * @param {Record<string, unknown> | null} rules
 * @param {readonly Record<string, unknown>[]} seats
 * @param {string} me
 * @param {RuleContextOptions} [opts]
 * @returns {string}
 */
export function resolveLineOwner(rules, seats, me, opts = {}) {
  const localDev = opts.localDevice ?? null;
  if (typeof opts.owner === "string" && opts.owner !== "") return opts.owner;
  if (opts.role === "owner" && me !== "") return me;

  /** @type {Set<string>} */
  const collaboratorUsers = new Set();
  if (Array.isArray(rules?.["grants"])) {
    for (const g of rules["grants"]) {
      const u = /** @type {{ user?: unknown } | null | undefined} */ (g)?.user;
      if (typeof u === "string" && u !== "") collaboratorUsers.add(u);
    }
  }
  const rawOpen = Array.isArray(rules?.["open"])
    ? /** @type {Record<string, unknown>[]} */ (rules["open"])
    : [];
  for (const op of rawOpen) {
    const fUser = /** @type {{ user?: unknown } | null | undefined} */ (op?.["from"])?.user;
    const tUser = /** @type {{ user?: unknown } | null | undefined} */ (op?.["to"])?.user;
    if (typeof fUser === "string" && fUser !== "") collaboratorUsers.add(fUser);
    if (typeof tUser === "string" && tUser !== "") collaboratorUsers.add(tUser);
  }

  const isEligibleOwner = (/** @type {string} */ u) =>
    u !== "" &&
    !u.startsWith("\0") &&
    !collaboratorUsers.has(u) &&
    !(opts.role === "collaborator" && u === me);

  // 1. An omitted-`user` side in `open` names the owner's seats directly.
  for (const op of rawOpen) {
    const f = /** @type {{ user?: unknown, match?: unknown } | null | undefined} */ (op?.["from"]);
    const t = /** @type {{ user?: unknown } & { match?: unknown } | null | undefined} */ (
      op?.["to"]
    );
    for (const side of [f, t]) {
      if (side === null || side === undefined) continue;
      if (side.user !== undefined && side.user !== null) continue;
      for (const s of seats) {
        if (!matchesRuleNameList(side.match, String(s["seat"] ?? ""))) continue;
        const u = resolveSeatUser(s, me, localDev);
        if (isEligibleOwner(u)) return u;
      }
    }
  }

  // 2. `star.hub` is an owner-only rule key (§6.2).
  const starHub = /** @type {{ hub?: unknown } | null | undefined} */ (rules?.["star"])?.hub;
  if (typeof starHub === "string" && starHub !== "") {
    const hubSeat = seats.find((s) => String(s["seat"] ?? "") === starHub);
    if (hubSeat !== undefined) {
      const u = resolveSeatUser(hubSeat, me, localDev);
      if (isEligibleOwner(u)) return u;
    }
  }

  // 3. Any seat user on the line that is not a declared collaborator.
  /** @type {string[]} */
  const candidates = [];
  for (const s of seats) {
    const u = resolveSeatUser(s, me, localDev);
    if (isEligibleOwner(u) && !candidates.includes(u)) candidates.push(u);
  }
  if (!collaboratorUsers.has(me) && opts.role !== "collaborator") {
    if (candidates.includes(me) || candidates.length === 0) return me;
  }
  if (candidates.length === 1 && candidates[0] !== undefined) return candidates[0];
  if (collaboratorUsers.has(me) || opts.role === "collaborator") return "owner";
  return me;
}

/**
 * Extracts explicit cross-user `open` gate bridges declared in rules (spec §4.15, §6.2).
 * With no `open` entries in the rules, nothing may cross between people (§6.2) and no gate is drawn.
 *
 * @typedef {{ id: string, fromUser: string, toUser: string, fromMatch: string, toMatch: string,
 *   fromSeats: string[], toSeats: string[], maxDeliver: string, seats: string[] }} OpenGate
 * @param {Record<string, unknown> | null} rules
 * @param {Iterable<Record<string, unknown>>} objects
 * @param {string} me
 * @param {RuleContextOptions} [opts]
 * @returns {OpenGate[]}
 */
export function openGates(rules, objects, me, opts = {}) {
  const seats = [...objects].filter(isSeat);
  const localDev = opts.localDevice ?? null;
  /** @type {Map<string, string[]>} */
  const byUser = new Map();
  for (const s of seats) {
    const u = resolveSeatUser(s, me, localDev);
    const list = byUser.get(u) ?? [];
    list.push(String(s["seat"]));
    byUser.set(u, list);
  }
  if (byUser.size <= 1) return [];

  const lineOwner = resolveLineOwner(rules, seats, me, opts);

  /** @type {OpenGate[]} */
  const out = [];
  const rawOpen = rules?.["open"];
  if (!Array.isArray(rawOpen)) return out;

  for (let i = 0; i < rawOpen.length; i++) {
    const item = /** @type {Record<string, unknown> | undefined} */ (rawOpen[i]);
    if (item === undefined || item === null) continue;
    const fromObj = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (item["from"]);
    const toObj = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (item["to"]);
    if (fromObj === undefined || fromObj === null || toObj === undefined || toObj === null) {
      continue;
    }
    if (!Array.isArray(fromObj.match) || !Array.isArray(toObj.match)) continue;
    const fromUser =
      typeof fromObj.user === "string" && fromObj.user !== "" ? fromObj.user : lineOwner;
    const toUser = typeof toObj.user === "string" && toObj.user !== "" ? toObj.user : lineOwner;
    if (fromUser === toUser) continue;

    const rawDeliver = item["deliver"];
    const maxDeliver =
      rawDeliver === "now" ||
      rawDeliver === "turn" ||
      rawDeliver === "passive" ||
      rawDeliver === "hold"
        ? rawDeliver
        : rawDeliver === undefined
          ? "passive"
          : null;
    if (maxDeliver === null) continue;

    const fromSeats = (byUser.get(fromUser) ?? []).filter((n) =>
      matchesRuleNameList(fromObj.match, n),
    );
    const toSeats = (byUser.get(toUser) ?? []).filter((n) => matchesRuleNameList(toObj.match, n));
    const foreignKey =
      fromUser === me ? toUser : toUser === me ? fromUser : `${fromUser}-${toUser}`;
    const coveredSeats =
      fromUser === me
        ? toSeats
        : toUser === me
          ? fromSeats
          : [...new Set([...fromSeats, ...toSeats])];

    out.push({
      id: `gate-${i}-${foreignKey}`,
      fromUser,
      toUser,
      fromMatch: formatRuleNameList(fromObj.match),
      toMatch: formatRuleNameList(toObj.match),
      fromSeats,
      toSeats,
      maxDeliver,
      seats: coveredSeats,
    });
  }
  return out;
}

/**
 * Computes the impact along a root thread's `refs` subtree.
 * Distinguishes owned working seats from foreign collaborator seats.
 *
 * @typedef {{ rootId: string, threadIds: string[], workingSeats: string[], blockedSeats: string[],
 *   foreignSeats: string[] }} SubtreeImpact
 * @param {string} rootId
 * @param {Map<string, Thread>} threads
 * @param {Map<string, Record<string, unknown>>} states
 * @param {string} me
 * @param {string | null} [localDevice]
 * @returns {SubtreeImpact}
 */
export function subtreeImpact(rootId, threads, states, me, localDevice = null) {
  const root = threads.get(rootId);
  if (root === undefined) {
    return {
      rootId,
      threadIds: [],
      workingSeats: [],
      blockedSeats: [],
      foreignSeats: [],
    };
  }
  const tree = [root, ...descendants(threads, rootId).map((d) => d.thread)];
  const threadIds = tree.map((t) => t.id);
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
      if (!isOwnSeat(o, me, localDevice)) {
        foreign.add(name);
        continue;
      }
      if (isWorkingState(o["state"])) working.add(name);
      else if (isAbnormalState(o["state"])) blocked.add(name);
    }
  }
  return {
    rootId,
    threadIds,
    workingSeats: [...working],
    blockedSeats: [...blocked],
    foreignSeats: [...foreign],
  };
}

/** Two seats that have not written to each other for this long: the lines between them go. */
export const QUIET_PAIR_MS = 10 * 60_000;

/** The person's place on the board (graph.js). */
const PERSON = "__person__";

/** The two of a pair, whichever wrote. @param {string} a @param {string} b */
const pairOf = (a, b) => [a, b].sort().join("\n");

/**
 * The lines of who wrote to whom, one for each direction, by physical boundary (`same_device`,
 * `cross_device`, `cross_user`): seats, sources, and the person whose page it is.
 *
 * `quietMs`: null while the line is to be seen; else for how long the pair, in both directions,
 * has had no message for QUIET_PAIR_MS. A pair stays while something between them waits: a message
 * not delivered, a question not answered, a Thread that goes on or needs the person; and while its
 * Thread is highlighted. The times are the messages' own, not those the page heard of them.
 *
 * In the order of each direction's first message, so that a line keeps its place beside the other
 * way's whatever order the messages are fetched in.
 *
 * @typedef {{ id: string, from: string, to: string, boundary: "same_device" | "cross_device" | "cross_user",
 *   conditional: boolean, condId: string | null, waitCount: number, live: boolean,
 *   highlighted: boolean, count: number, threadId: string, last: number, quietMs: number | null }} CausalFlowEdge
 * @param {Iterable<Record<string, unknown>>} messages
 * @param {Map<string, Thread>} threads
 * @param {string | null} highlightThreadId
 * @param {Map<string, Record<string, unknown>>} states
 * @param {string} me
 * @param {string} localDevice
 * @param {{ now?: number, sent?: Iterable<{ from: string, to: string, ts: number }> }} [o] `sent`:
 *   messages just told of, whose text is not fetched yet
 * @returns {CausalFlowEdge[]}
 */
export function activeFlowEdges(
  messages,
  threads,
  highlightThreadId,
  states,
  me,
  localDevice,
  o = {},
) {
  const now = o.now ?? Date.now();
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
  const userOf = (name) =>
    name === PERSON ? me : resolveSeatUser(states.get(name), me, localDevice);
  /** @param {string} name */
  const devOf = (name) => {
    const d = states.get(name)?.["device_name"];
    return typeof d === "string" && d !== "" ? d : localDevice;
  };

  /** @type {Map<string, CausalFlowEdge & { first: number }>} */
  const edges = new Map();
  /** @type {Map<string, { last: number, waits: boolean }>} */
  const pairs = new Map();
  /** @type {Set<string>} */
  const answered = new Set();
  /** @type {Map<string, { at: number, pair: { last: number, waits: boolean } }[]>} by recipient */
  const inbox = new Map();
  /** @type {{ id: string, pair: { last: number, waits: boolean } }[]} */
  const questions = [];

  /** @param {string} from @param {string} to @param {number} at @param {string} tid */
  const add = (from, to, at, tid) => {
    const key = `${from}->${to}`;
    const pair = pairs.get(pairOf(from, to)) ?? { last: Number.NEGATIVE_INFINITY, waits: false };
    pairs.set(pairOf(from, to), pair);
    if (at > pair.last) pair.last = at;
    let e = edges.get(key);
    if (e === undefined) {
      const u1 = userOf(from);
      const u2 = userOf(to);
      e = {
        id: key,
        from,
        to,
        boundary:
          u1 !== u2 ? "cross_user" : devOf(from) !== devOf(to) ? "cross_device" : "same_device",
        conditional: false,
        condId: null,
        waitCount: 0,
        live: false,
        highlighted: false,
        count: 0,
        threadId: tid,
        first: at,
        last: at,
        quietMs: null,
      };
      edges.set(key, e);
    }
    e.count++;
    e.first = Math.min(e.first, at);
    e.last = Math.max(e.last, at);
    return { e, pair };
  };

  for (const raw of messages) {
    const stage = raw["stage"] ?? raw["delivery"];
    if (stage === "cancelled") continue;
    const id = String(raw["id"] ?? "");
    if (typeof raw["reply_to"] === "string") answered.add(raw["reply_to"]);
    const to = recipient(String(raw["subject"] ?? ""));
    if (to === null || to.kind !== "seat" || !states.has(to.name)) continue;
    const from = placeOf(raw["from"]);
    if (from === null || from === to.name || (from !== PERSON && !states.has(from))) continue;

    const tid = msgToThread.get(id) ?? id;
    const th = threads.get(tid);
    const at = Date.parse(String(raw["ts"])) || 0;
    const { e, pair } = add(from, to.name, at, tid);
    const goesOn = th?.status === "active" || th?.status === "needs_you";
    const stTo = states.get(to.name)?.["state"];
    if (
      goesOn ||
      isWorkingState(stTo) ||
      isAbnormalState(stTo) ||
      isWorkingState(states.get(from)?.["state"])
    ) {
      e.live = true;
    }
    if (hiThreads?.has(tid) === true) e.highlighted = true;
    if (goesOn || e.highlighted) pair.waits = true;
    if (raw["mark"] === "question") questions.push({ id, pair });
    const box = inbox.get(to.name) ?? [];
    box.push({ at, pair });
    inbox.set(to.name, box);
  }
  for (const s of o.sent ?? []) {
    if ((s.from === PERSON || states.has(s.from)) && states.has(s.to) && s.from !== s.to) {
      add(s.from, s.to, s.ts, "");
    }
  }

  for (const q of questions) if (!answered.has(q.id)) q.pair.waits = true;
  // A seat says how many messages wait for it, not which: the last ones.
  for (const [seat, box] of inbox) {
    const n = Number(states.get(seat)?.["undelivered"] ?? 0);
    if (!(n > 0)) continue;
    for (const m of box.sort((a, b) => b.at - a.at).slice(0, n)) m.pair.waits = true;
  }
  return [...edges.values()]
    .sort((a, b) => a.first - b.first || (a.id < b.id ? -1 : 1))
    .map(({ first: _first, ...e }) => {
      const pair = pairs.get(pairOf(e.from, e.to));
      if (pair === undefined || pair.waits) return e;
      const quiet = now - pair.last - QUIET_PAIR_MS;
      return { ...e, last: pair.last, quietMs: quiet >= 0 ? quiet : null };
    });
}

/**
 * Who sent it, by the name of their place on the board: a seat, a source, or the person; null for
 * any other (batolin itself), who has none. A person in this computer's records is always the one
 * whose page this is: a person writes to their own seats only, and the relay holds them to it (4.3,
 * 5.10). Their `user` is no help: null on a line only here (0042).
 * @param {unknown} from
 */
export function placeOf(from) {
  if (from === null || typeof from !== "object") return null;
  const f = /** @type {Record<string, unknown>} */ (from);
  if (f["kind"] === "person") return PERSON;
  const named = f["kind"] === "seat" || f["kind"] === "source";
  return named && typeof f["name"] === "string" && f["name"] !== "" ? f["name"] : null;
}

/**
 * When the next of these lines is to go, for the board to be drawn again then; null: none.
 * @param {Iterable<{ last?: number, quietMs?: number | null }>} edges
 * @param {number} now
 */
export function nextQuietAt(edges, now) {
  let next = Number.POSITIVE_INFINITY;
  for (const e of edges) {
    if (e.last === undefined || e.quietMs !== null) continue;
    const at = e.last + QUIET_PAIR_MS;
    if (at > now) next = Math.min(next, at);
  }
  return next === Number.POSITIVE_INFINITY ? null : next;
}

/**
 * Builds Layer-2 timeline tree summary for a root task, including fan-out rollup,
 * external anchor source, blocked seats, and chronological interactive event chips.
 *
 * @typedef {{ id: string, threadId: string, seat: string, label: string,
 *   status: "done" | "blocked" | "working" | "quiet" | "cancelled",
 *   ts: string }} TimelineChip
 * @typedef {{ root: Thread, anchorSource: string | null, totalChildren: number, doneChildren: number,
 *   blockedSeats: string[], alsoTo: string[], events: TimelineChip[] }} TaskTreeSummary
 * @param {string} rootId
 * @param {Map<string, Thread>} threads
 * @param {Map<string, Record<string, unknown>>} states
 * @returns {TaskTreeSummary | null}
 */
export function taskTreeSummary(rootId, threads, states) {
  const root = threads.get(rootId);
  if (root === undefined) return null;
  const desc = descendants(threads, rootId).map((d) => d.thread);
  if (desc.length === 0 && isSystemNoticeThread(root)) return null;
  const all = [root, ...desc];

  const anchorSource =
    root.openerKind === "source"
      ? root.opener
      : (root.messages.find((m) => m.from?.kind === "source")?.from?.name ?? null);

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
    const cancelled =
      /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (first))["stage"] ===
      "cancelled";

    /** @type {TimelineChip["status"]} */
    let status = "quiet";
    if (cancelled) status = "cancelled";
    else if (th.status === "done") status = "done";
    else if (th.status === "needs_you") status = "blocked";
    else if (th.status === "active") status = "working";

    events.push({
      id: first.id,
      threadId: th.id,
      seat: seatName,
      label: seatName,
      status,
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
    alsoTo: threadAlsoTo(root),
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

/** Matches a §4.3 subject pattern (such as `"seat.*"`, `"seat.beta"`, `">"`) against `seat.<to>`. @param {string} pat @param {string} toSeat */
function matchesSeatSubjectPattern(pat, toSeat) {
  const subj = `seat.${toSeat}`;
  if (pat === ">" || pat === "seat.>" || pat === "seat.*") return true;
  if (pat === subj) return true;
  const parts = pat.split(".");
  const subjParts = ["seat", toSeat];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg === ">") return true;
    if (i >= subjParts.length) return false;
    if (seg !== "*" && seg !== subjParts[i]) return false;
  }
  return parts.length === subjParts.length;
}

/** Numeric rank of Batolin deliver tier (hold < passive < turn < now). @param {string | null} d */
function deliverRank(d) {
  if (d === "hold") return 1;
  if (d === "passive") return 2;
  if (d === "turn") return 3;
  if (d === "now") return 4;
  return 0;
}

/**
 * Evaluates full real-time Permission & Governance reachability for a given actor (`"__person__"` or seat name).
 * Strictly honors Batolin's §4.15 `star.hub`, `seats`, `grants`, `open` (unidirectional, omitted `user` = line owner,
 * `match` = list of exact names and `{prefix}`), and §6.2 cross-user zero-trust default isolation.
 *
 * @typedef {{
 *   target: string,
 *   effect: "allow" | "deny" | "isolated",
 *   maxDeliver: "hold" | "passive" | "turn" | "now" | null,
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
 */

/**
 * Matches a seat name against a Batolin `NameEntry` (`string`, `{ exact }`, `{ prefix }`, or wildcard).
 * @param {unknown} entry
 * @param {string} seatName
 */
export function matchesRulesNameEntry(entry, seatName) {
  if (typeof entry === "string") {
    if (entry === "*") return true;
    if (entry.endsWith("*")) return seatName.startsWith(entry.slice(0, -1));
    return entry === seatName;
  }
  if (entry !== null && typeof entry === "object") {
    const o = /** @type {{ exact?: unknown, prefix?: unknown }} */ (entry);
    if (typeof o.exact === "string") return o.exact === seatName;
    if (typeof o.prefix === "string") return seatName.startsWith(o.prefix);
  }
  return false;
}

/**
 * @param {Record<string, unknown> | null} rules
 * @param {Map<string, Record<string, unknown>>} states
 * @param {string} me
 * @param {string} actor `"__person__"` for human operator or a seat name
 * @param {RuleContextOptions} [opts]
 * @returns {PermissionMatrix}
 */
export function evaluatePermissions(rules, states, me, actor, opts = {}) {
  const isPerson = actor === "__person__";
  const localDev = opts.localDevice ?? null;
  const allSeats = [...states.values()].filter(isSeat);
  const lineOwner = resolveLineOwner(rules, allSeats, me, opts);
  const star = /** @type {{ hub?: unknown } | undefined} */ (rules?.["star"]);
  const hubName = typeof star?.hub === "string" && star.hub !== "" ? star.hub : null;
  const userOf = (/** @type {Record<string, unknown> | undefined} */ o) =>
    resolveSeatUser(o, me, localDev);
  const actorObj = isPerson ? undefined : states.get(actor);
  const actorUser = isPerson ? me : userOf(actorObj);

  const rawSeats = Array.isArray(rules?.["seats"])
    ? /** @type {Record<string, unknown>[]} */ (rules["seats"])
    : [];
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
  const hasLegacySeatGrants = rawGrants.some(
    (g) =>
      typeof g?.["user"] !== "string" &&
      (typeof g?.["seat"] === "string" || typeof g?.["from"] === "string"),
  );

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

  /**
   * Evaluates §4.15 publish lists (`seats[]` for the owner's seats, `grants[]` by `user` for collaborators)
   * on `from` publishing to `seat.<to>`. Returns `"deny"` if explicitly denied, `"not_allowed"` if excluded
   * by an explicit `publish.allow` list, or `"ok"` otherwise.
   * @param {string} from
   * @param {string} fromUser
   * @param {string} to
   * @returns {{ status: "ok" | "deny" | "not_allowed", source: string }}
   */
  const checkSenderPublishRules = (from, fromUser, to) => {
    if (fromUser === lineOwner) {
      const matched = rawSeats.filter((r) => matchesRuleNameList(r["match"], from));
      if (matched.length === 0) return { status: "ok", source: "" };
      /** @type {string[]} */
      const allows = [];
      let hasExplicitAllow = false;
      for (const r of matched) {
        const pub = /** @type {{ allow?: unknown, deny?: unknown } | null | undefined} */ (
          r["publish"]
        );
        if (pub === null || pub === undefined || typeof pub !== "object") continue;
        if (Array.isArray(pub.deny)) {
          if (pub.deny.some((p) => typeof p === "string" && matchesSeatSubjectPattern(p, to))) {
            return { status: "deny", source: "seats.publish.deny" };
          }
        }
        if (Array.isArray(pub.allow)) {
          hasExplicitAllow = true;
          for (const p of pub.allow) {
            if (typeof p === "string") allows.push(p);
          }
        }
      }
      if (hasExplicitAllow && !allows.some((p) => matchesSeatSubjectPattern(p, to))) {
        return { status: "not_allowed", source: "seats.publish.allow" };
      }
      return { status: "ok", source: hasExplicitAllow ? "seats.publish.allow" : "" };
    }

    const collabGrant = rawGrants.find((g) => g?.["user"] === fromUser);
    if (collabGrant === undefined) return { status: "ok", source: "" };
    const pub = /** @type {{ allow?: unknown, deny?: unknown } | null | undefined} */ (
      collabGrant["publish"]
    );
    if (pub === null || pub === undefined || typeof pub !== "object" || Array.isArray(pub)) {
      return { status: "ok", source: "" };
    }
    if (
      Array.isArray(pub.deny) &&
      pub.deny.some((p) => typeof p === "string" && matchesSeatSubjectPattern(p, to))
    ) {
      return { status: "deny", source: "grants.publish.deny" };
    }
    if (
      Array.isArray(pub.allow) &&
      !pub.allow.some((p) => typeof p === "string" && matchesSeatSubjectPattern(p, to))
    ) {
      return { status: "not_allowed", source: "grants.publish.allow" };
    }
    return { status: "ok", source: Array.isArray(pub.allow) ? "grants.publish.allow" : "" };
  };

  /**
   * Computes recipient rule cap (`caps` on `seats[]` or `grants[]`) for `seat.<to>`, if any.
   * @param {string} to
   * @param {string} toUser
   * @param {"hold" | "passive" | "turn" | "now"} base
   * @returns {"hold" | "passive" | "turn" | "now"}
   */
  const applyRecipientCaps = (to, toUser, base) => {
    let cur = base;
    const entries =
      toUser === lineOwner
        ? rawSeats.filter((r) => matchesRuleNameList(r["match"], to))
        : rawGrants.filter((g) => g?.["user"] === toUser);
    for (const r of entries) {
      const caps = r?.["caps"];
      if (caps === null || caps === undefined || typeof caps !== "object" || Array.isArray(caps)) {
        continue;
      }
      for (const [pat, mode] of Object.entries(/** @type {Record<string, unknown>} */ (caps))) {
        if (
          (mode === "hold" || mode === "passive" || mode === "turn" || mode === "now") &&
          matchesSeatSubjectPattern(pat, to) &&
          deliverRank(mode) < deliverRank(cur)
        ) {
          cur = mode;
        }
      }
    }
    return cur;
  };

  /** Evaluates directed permission `from -> to`. @param {string} from @param {string} to @returns {PermissionRelation} */
  const evalPair = (from, to) => {
    const toObj = states.get(to);
    const toUser = userOf(toObj);
    const fromUser = from === "__person__" ? me : userOf(states.get(from));
    const boundary = fromUser === toUser ? "same_user" : "cross_user";
    const canManage = checksManage(from, to);

    // 1. Explicit deny always wins (§4.15 `seats[].publish` / `grants[].publish` + legacy `deny`/`grants`)
    if (from !== "__person__") {
      for (const d of rawDenies) {
        if (d["from"] === from && typeof d["to"] === "string" && matchSeatPattern(d["to"], to)) {
          return {
            target: to,
            effect: "deny",
            maxDeliver: null,
            canManage,
            boundary,
            ruleSource: "rules.deny",
            bypassWarning: false,
          };
        }
      }
      for (const g of rawGrants) {
        if (typeof g["user"] === "string") continue;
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
            ruleSource: "grants.deny",
            bypassWarning: false,
          };
        }
      }
      const pubCheck = checkSenderPublishRules(from, fromUser, to);
      if (pubCheck.status === "deny") {
        return {
          target: to,
          effect: "deny",
          maxDeliver: null,
          canManage,
          boundary,
          ruleSource: pubCheck.source,
          bypassWarning: false,
        };
      }
      if (pubCheck.status === "not_allowed" && boundary === "same_user") {
        return {
          target: to,
          effect: "isolated",
          maxDeliver: null,
          canManage,
          boundary,
          ruleSource: say("threads.permNotListedIn", { source: pubCheck.source }),
          bypassWarning: false,
        };
      }
    }

    // 2. Cross-user boundary: STRICT zero-trust isolation unless matched by explicit unidirectional `rules.open`!
    if (boundary === "cross_user") {
      if (from === "__person__") {
        return {
          target: to,
          effect: "isolated",
          maxDeliver: null,
          canManage: false,
          boundary,
          ruleSource: say("threads.permCrossUserIsolatedHub"),
          bypassWarning: false,
        };
      }
      const senderPub = checkSenderPublishRules(from, fromUser, to);
      if (senderPub.status === "not_allowed") {
        return {
          target: to,
          effect: "isolated",
          maxDeliver: null,
          canManage: false,
          boundary,
          ruleSource: say("threads.permNotListedIn", { source: senderPub.source }),
          bypassWarning: false,
        };
      }
      if (fromUser === lineOwner && hubName !== null && from !== hubName) {
        return {
          target: to,
          effect: "isolated",
          maxDeliver: null,
          canManage: false,
          boundary,
          ruleSource: say("threads.permStarIsolated", { hub: hubName }),
          bypassWarning: false,
        };
      }
      /** @type {"hold" | "passive" | "turn" | "now" | null} */
      let bestDeliver = null;
      for (const op of rawOpen) {
        const f = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (op["from"]);
        const t = /** @type {{ user?: unknown, match?: unknown } | undefined} */ (op["to"]);
        if (f === undefined || f === null || t === undefined || t === null) continue;
        const fUser = typeof f.user === "string" && f.user !== "" ? f.user : lineOwner;
        const tUser = typeof t.user === "string" && t.user !== "" ? t.user : lineOwner;
        if (fUser !== fromUser || tUser !== toUser) continue;
        if (!matchesRuleNameList(f.match, from) || !matchesRuleNameList(t.match, to)) continue;
        const rawDeliv = op["deliver"];
        const deliv =
          rawDeliv === "now" || rawDeliv === "turn" || rawDeliv === "passive" || rawDeliv === "hold"
            ? rawDeliv
            : rawDeliv === undefined
              ? "passive"
              : null;
        if (deliv === null) continue;
        if (deliverRank(deliv) > deliverRank(bestDeliver)) bestDeliver = deliv;
      }
      if (bestDeliver !== null) {
        const capped = applyRecipientCaps(to, toUser, bestDeliver);
        return {
          target: to,
          effect: "allow",
          maxDeliver: capped,
          canManage: false,
          boundary,
          ruleSource: say("threads.permOpenGate", { max: capped }),
          bypassWarning: false,
        };
      }
      return {
        target: to,
        effect: "isolated",
        maxDeliver: null,
        canManage: false,
        boundary,
        ruleSource: say("threads.permCrossUserDefault"),
        bypassWarning: false,
      };
    }

    // 3. Human operator (`__person__`) to own seats
    if (from === "__person__") {
      const ownerHasHub = fromUser === lineOwner && hubName !== null;
      const bypass = ownerHasHub && to !== hubName;
      return {
        target: to,
        effect: "allow",
        maxDeliver: applyRecipientCaps(to, toUser, "now"),
        canManage: true,
        boundary,
        ruleSource:
          bypass && hubName !== null
            ? say("threads.permDirectBypassHub", { hub: hubName })
            : say("threads.permDirectRoute"),
        bypassWarning: bypass,
      };
    }

    // 4. Star Hub topology rules (applies to the line owner's seats only, §6.2)
    if (fromUser === lineOwner && hubName !== null) {
      if (from === hubName) {
        return {
          target: to,
          effect: "allow",
          maxDeliver: applyRecipientCaps(to, toUser, "now"),
          canManage,
          boundary,
          ruleSource: canManage ? say("threads.permStarHubManage") : "star.hub",
          bypassWarning: false,
        };
      }
      if (to === hubName) {
        return {
          target: to,
          effect: "allow",
          maxDeliver: applyRecipientCaps(to, toUser, "turn"),
          canManage,
          boundary,
          ruleSource: say("threads.permStarHubReturn"),
          bypassWarning: false,
        };
      }
      return {
        target: to,
        effect: "isolated",
        maxDeliver: null,
        canManage,
        boundary,
        ruleSource: say("threads.permStarIsolated", { hub: hubName }),
        bypassWarning: false,
      };
    }

    // 5. Legacy per-seat `grants` compatibility (`{ seat, publish: [...] }`)
    if (hasLegacySeatGrants) {
      for (const g of rawGrants) {
        if (typeof g["user"] === "string") continue;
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
            ruleSource: say("threads.permGrantsPublish", { deliver: deliv }),
            bypassWarning: false,
          };
        }
      }
      return {
        target: to,
        effect: "isolated",
        maxDeliver: null,
        canManage,
        boundary,
        ruleSource: say("threads.permNoGrant"),
        bypassWarning: false,
      };
    }

    // 6. §4.15 default same-user publish allow (`seat.*` permitted when not restricted by `star` or `publish`)
    const pubCheck = checkSenderPublishRules(from, fromUser, to);
    const maxDeliv = applyRecipientCaps(to, toUser, "turn");
    return {
      target: to,
      effect: "allow",
      maxDeliver: maxDeliv,
      canManage,
      boundary,
      ruleSource: pubCheck.source || say("threads.permDefaultSameUser"),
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
 * @param {"hold" | "passive" | "turn" | "now"} deliver
 * @param {RuleContextOptions} [opts]
 * @returns {{ verdict: "allow" | "warn" | "deny", headline: string, detail: string, ruleSource: string }}
 */
export function dryRunDispatch(rules, states, me, fromActor, toSeat, deliver, opts = {}) {
  const mat = evaluatePermissions(rules, states, me, fromActor, opts);
  const rel = mat.outgoing.get(toSeat);
  const fromLabel = fromActor === "__person__" ? say("threads.dryRunYou") : `@${fromActor}`;
  if (rel === undefined) {
    return {
      verdict: "deny",
      headline: say("threads.dryRunNotFound"),
      detail: say("threads.dryRunNotOnLine", { seat: toSeat }),
      ruleSource: "state",
    };
  }
  if (rel.effect === "deny") {
    return {
      verdict: "deny",
      headline: say("threads.dryRunDenied", { from: fromLabel, seat: toSeat }),
      detail: say("threads.dryRunDeniedDetail", { source: rel.ruleSource }),
      ruleSource: rel.ruleSource,
    };
  }
  if (rel.effect === "isolated") {
    return {
      verdict: "deny",
      headline: say("threads.dryRunIsolated", { from: fromLabel, seat: toSeat }),
      detail: say("threads.dryRunIsolatedDetail", { source: rel.ruleSource }),
      ruleSource: rel.ruleSource,
    };
  }
  if (deliverRank(deliver) > deliverRank(rel.maxDeliver)) {
    const max = String(rel.maxDeliver);
    return {
      verdict: "deny",
      headline: say("threads.dryRunBlockedMax", { max }),
      detail: say("threads.dryRunBlockedMaxDetail", {
        deliver,
        max,
        source: rel.ruleSource,
      }),
      ruleSource: rel.ruleSource,
    };
  }
  if (rel.bypassWarning || deliver === "now") {
    return {
      verdict: "warn",
      headline: say("threads.dryRunWarn", { deliver, seat: toSeat }),
      detail: rel.bypassWarning
        ? say("threads.dryRunWarnBypass", { source: rel.ruleSource })
        : say("threads.dryRunWarnNow", { seat: toSeat }),
      ruleSource: rel.ruleSource,
    };
  }
  return {
    verdict: "allow",
    headline: say("threads.dryRunAllowed", { from: fromLabel, seat: toSeat, deliver }),
    detail: rel.canManage
      ? say("threads.dryRunAllowedDetailManage", { source: rel.ruleSource })
      : say("threads.dryRunAllowedDetail", { source: rel.ruleSource }),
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
 *   accountPath?: string,
 *   sub: string,
 *   local?: boolean,
 *   host?: string,
 *   usedPct?: number,
 *   observedLabel?: string,
 *   quotaDetail?: string,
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
 * @param {readonly Record<string, unknown>[]} [localAccounts]
 * @param {number} [nowMs]
 * @returns {{ devices: SharedResourceNode[], quotas: SharedResourceNode[] }}
 */
export function sharedResourceGraph(
  lineSnapshots,
  localDevice,
  me,
  localAccounts = [],
  nowMs = Date.now(),
) {
  /** @type {Map<string, { name: string, local: boolean, perLine: Map<string, { seats: number, working: number, blocked: number }> }>} */
  const devMap = new Map();
  /** @type {Map<string, { label: string, accountPath: string | null, host: string, usedPct: number | null, sub: string, observedLabel: string, quotaDetail: string, level: "ok" | "near" | "at", perLine: Map<string, { seats: number, working: number, blocked: number }> }>} */
  const quotaMap = new Map();

  for (const snap of lineSnapshots) {
    for (const o of snap.objects.values()) {
      if (!isSeat(o)) continue;
      if (!isOwnSeat(o, me, localDevice)) continue; // Strict §6.2: never expose collaborator or unknown remote hardware/credentials!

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

      // Account quota pool aggregation (percentages strictly from local.status accounts/remote_accounts)
      const resolved = resolveSeatAccount(o, localAccounts);
      if (resolved.rawPath !== null || resolved.rawLabel !== null || resolved.acctRef !== null) {
        const { host, label, preferredLabel, accountPath, key: qKey, matchedRec } = resolved;
        const matched =
          matchedRec !== null ? normalizeAccountQuota(matchedRec["quota"], nowMs) : null;
        const sigLvl = quotaLevel(o);
        const hasMeasured =
          matched !== null && (matched.state === "known" || matched.state === "limited");
        const level = hasMeasured ? matched.level : (sigLvl ?? "ok");
        const usedPct = matched !== null && matched.state === "known" ? matched.usedPct : null;
        const sub = hasMeasured ? matched.summary : quotaLevelWords(sigLvl);
        const observedLabel = hasMeasured ? matched.observedLabel : "";
        const quotaDetail = hasMeasured
          ? matched.detail
          : sigLvl === "at"
            ? say("threads.quotaReachedLevelOnly")
            : sigLvl === "near"
              ? say("threads.quotaNearLevelOnly")
              : sigLvl === "ok"
                ? say("threads.quotaWithinLevelOnly")
                : (matched?.detail ?? say("threads.quotaUnreportedTitle"));
        let qEntry = quotaMap.get(qKey);
        if (qEntry === undefined) {
          qEntry = {
            label,
            accountPath,
            host,
            usedPct,
            sub,
            observedLabel,
            quotaDetail,
            level,
            perLine: new Map(),
          };
          quotaMap.set(qKey, qEntry);
        } else {
          if (qEntry.accountPath === null && accountPath !== null) qEntry.accountPath = accountPath;
          if (
            preferredLabel !== null &&
            (qEntry.label === "unknown" ||
              (qEntry.accountPath !== null && qEntry.label === qEntry.accountPath))
          ) {
            qEntry.label = preferredLabel;
          }
          if (usedPct !== null && (qEntry.usedPct === null || usedPct > qEntry.usedPct)) {
            qEntry.usedPct = usedPct;
            qEntry.sub = sub;
            qEntry.observedLabel = observedLabel;
            qEntry.quotaDetail = quotaDetail;
          } else if (
            qEntry.usedPct === null &&
            sub === say("threads.quotaLimited") &&
            qEntry.sub !== say("threads.quotaLimited")
          ) {
            qEntry.sub = sub;
            qEntry.observedLabel = observedLabel;
            qEntry.quotaDetail = quotaDetail;
          } else if (
            qEntry.usedPct === null &&
            qEntry.sub !== say("threads.quotaLimited") &&
            quotaWordRank(sub) > quotaWordRank(qEntry.sub)
          ) {
            qEntry.sub = sub;
            qEntry.quotaDetail = quotaDetail;
          }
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
        sub: d.local ? say("threads.deviceLocal") : say("threads.deviceRelay"),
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
        ...(q.accountPath !== null && q.accountPath !== "" ? { accountPath: q.accountPath } : {}),
        sub: q.sub,
        host: q.host,
        ...(q.usedPct !== null ? { usedPct: q.usedPct } : {}),
        ...(q.observedLabel !== "" ? { observedLabel: q.observedLabel } : {}),
        ...(q.quotaDetail !== "" ? { quotaDetail: q.quotaDetail } : {}),
        level: q.level,
        lines,
        totalSeats,
        contended: q.level !== "ok" || lines.length >= 2,
      };
    })
    .sort((a, b) => (b.usedPct ?? -1) - (a.usedPct ?? -1));

  return { devices, quotas };
}

/**
 * Parses a server timestamp into Unix milliseconds.
 * `proposals.list` sends Unix ms integers; `proposal.show` sends Unix seconds (`exp`);
 * legacy/demo fixtures may send ISO strings.
 * @param {unknown} value
 * @param {"ms" | "s"} [numericUnit]
 * @returns {number | null}
 */
export function parseTimestampMs(value, numericUnit = "ms") {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return numericUnit === "s" ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Formats a Unix millisecond timestamp as `HH:MM` (UTC-free local display) for expiry badges.
 * @param {number | null | undefined} ms
 * @returns {string}
 */
export function formatExpiryShort(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * List-level entry for a pending proposal (0034 `proposals.list` / `board.follow` `inbox`).
 * Full proposal page (`title`, `widens`, `lines`) and `content_sha256` are fetched exclusively
 * via `proposal.show` when opening the confirmation sheet.
 *
 * @typedef {{
 *   proposal_id: string,
 *   kind: string,
 *   title: string,
 *   created: string,
 *   created_ms: number | null,
 *   expires_at: string | null,
 *   expires_at_ms: number | null,
 *   may_confirm: boolean,
 * }} DecisionProposal
 *
 * List-level entry for a pending device join (0034 `joins.list` / `board.follow` `inbox`).
 * Verification codes come exclusively from `join.claim` -> `proposal.show`.
 *
 * @typedef {{
 *   index: number,
 *   device_name: string,
 *   address: string,
 *   created: string,
 *   rejoin: boolean,
 * }} DecisionJoin
 *
 * @typedef {{ rev: number | null, proposals: DecisionProposal[], joins: DecisionJoin[] }} DecisionInbox
 */

/**
 * Normalizes a 0034 decision inbox payload (`board.follow` inbox event or `proposals.list` +
 * `joins.list`) into non-expired sorted proposals (soonest expiry first per spec §4.13) and joins.
 * `proposals.list` emits `created` and `expires_at` as Unix milliseconds (`confirming.ts`).
 * @param {unknown} raw
 * @param {number} [nowMs]
 * @returns {DecisionInbox}
 */
export function normalizeDecisionInbox(raw, nowMs = Date.now()) {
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
      const expiresAtMs = parseTimestampMs(p["expires_at"], "ms");
      // Spec §5.10: hub does not push expiry; device drops expired entries locally by expires_at.
      if (expiresAtMs !== null && expiresAtMs <= nowMs) continue;
      const createdMs = parseTimestampMs(p["created"], "ms");
      const kind = typeof p["kind"] === "string" ? p["kind"] : "proposal";
      proposals.push({
        proposal_id: id,
        kind,
        // What it does, in words; its kind and id where that was not to be had.
        title:
          typeof p["title"] === "string" && p["title"] !== ""
            ? p["title"]
            : `${kind} (${id.slice(0, 8)})`,
        created:
          createdMs !== null
            ? new Date(createdMs).toISOString()
            : typeof p["created"] === "string"
              ? p["created"]
              : "",
        created_ms: createdMs,
        expires_at: expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null,
        expires_at_ms: expiresAtMs,
        may_confirm: Boolean(p["may_confirm"]),
      });
    }
  }
  // Spec §4.13: confirmable proposals first, then soonest expiry, then creation order.
  proposals.sort((a, b) => {
    const mc = Number(b.may_confirm) - Number(a.may_confirm);
    if (mc !== 0) return mc;
    if (a.expires_at_ms !== null && b.expires_at_ms !== null) {
      if (a.expires_at_ms !== b.expires_at_ms) return a.expires_at_ms - b.expires_at_ms;
    } else if (a.expires_at_ms !== null) {
      return -1;
    } else if (b.expires_at_ms !== null) {
      return 1;
    }
    if (a.created_ms !== null && b.created_ms !== null && a.created_ms !== b.created_ms) {
      return a.created_ms - b.created_ms;
    }
    return cmpStr(a.created, b.created) || cmpStr(a.proposal_id, b.proposal_id);
  });

  /** @type {DecisionJoin[]} */
  const joins = [];
  if (Array.isArray(obj["joins"])) {
    for (const item of obj["joins"]) {
      if (item === null || typeof item !== "object") continue;
      const j = /** @type {Record<string, unknown>} */ (item);
      const idx = typeof j["index"] === "number" ? j["index"] : -1;
      if (idx < 0) continue;
      const jCreatedMs = parseTimestampMs(j["created"], "ms");
      joins.push({
        index: idx,
        device_name: typeof j["device_name"] === "string" ? j["device_name"] : `device-${idx}`,
        address: typeof j["address"] === "string" ? j["address"] : "",
        created:
          jCreatedMs !== null
            ? new Date(jCreatedMs).toISOString()
            : typeof j["created"] === "string"
              ? j["created"]
              : "",
        rejoin: Boolean(j["rejoin"]),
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
        kind: typeof w["kind"] === "string" && w["kind"] !== "" ? w["kind"] : "unknown",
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
        kind: typeof w["kind"] === "string" && w["kind"] !== "" ? w["kind"] : "unknown",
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
        deviceName: null,
      });
    }
  }

  return out;
}

/**
 * Maps each computer (`device_name`) on the line to the active wildcard prefixes it holds (#814).
 *
 * `local.status` gives `wildcard_seats` for this computer and `remote_wildcard_seats` as
 * `[{ line, prefix }]` without `device_name` (§4.14). Because a prefix is held by one computer,
 * a remote seat on the line whose name matches the prefix identifies which computer holds it via
 * that seat's `device_name`; where no remote seat matches a remote prefix yet, nothing is marked.
 *
 * @param {readonly WildcardPool[]} pools
 * @param {Iterable<Record<string, unknown>>} [objects]
 * @param {{ localDevice?: string | null, me?: string | null }} [opts]
 * @returns {Map<string, string[]>}
 */
export function wildcardPrefixesByDevice(pools, objects = [], opts = {}) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  const localDev =
    typeof opts.localDevice === "string" && opts.localDevice !== "" ? opts.localDevice : null;
  const me = typeof opts.me === "string" && opts.me !== "" ? opts.me : null;

  /**
   * @param {string} device
   * @param {string} prefix
   */
  const addPrefix = (device, prefix) => {
    const list = out.get(device);
    if (list === undefined) {
      out.set(device, [prefix]);
    } else if (!list.includes(prefix)) {
      list.push(prefix);
    }
  };

  /** @type {WildcardPool[]} */
  const activePools = [];
  for (const w of pools) {
    if (w.prefix === "" || w.hold === "refused") continue;
    activePools.push(w);
    if (!w.remote) {
      const dev = typeof w.deviceName === "string" && w.deviceName !== "" ? w.deviceName : localDev;
      if (dev !== null) addPrefix(dev, w.prefix);
    }
  }

  if (!activePools.some((w) => w.remote)) return out;

  /** @type {{ seat: string, deviceName: string }[]} */
  const remoteSeats = [];
  for (const o of objects) {
    if (o === null || typeof o !== "object" || !("instance" in o)) continue;
    const seat = typeof o["seat"] === "string" ? o["seat"] : "";
    if (!isValidSeatName(seat)) continue;
    if (me !== null && !isOwnSeat(o, me, localDev)) continue;
    const dev = typeof o["device_name"] === "string" ? o["device_name"] : "";
    if (dev === "" || (localDev !== null && dev === localDev)) continue;
    remoteSeats.push({ seat, deviceName: dev });
  }
  remoteSeats.sort((a, b) => a.seat.localeCompare(b.seat));

  for (const w of activePools) {
    if (!w.remote) continue;
    const hit = remoteSeats.find((rs) => findMatchingWildcard(activePools, rs.seat)?.pool === w);
    if (hit !== undefined) addPrefix(hit.deviceName, w.prefix);
  }

  return out;
}

/**
 * Formats a plain-language tooltip explaining what `· *` means on a computer box (#814).
 * @param {readonly string[]} prefixes
 * @returns {string}
 */
export function formatWildcardTagTitle(prefixes) {
  const items = prefixes.filter((p) => typeof p === "string" && p !== "").map((p) => `${p}…`);
  if (items.length === 0) {
    return say("threads.wildcardTagGeneric");
  }
  const sep = getLanguage() === "zh" ? "、" : ", ";
  const list =
    items.length === 1
      ? (items[0] ?? "")
      : items.length === 2
        ? say("threads.listOrTwo", { first: items[0] ?? "", second: items[1] ?? "" })
        : say("threads.listOrMany", {
            head: items.slice(0, -1).join(sep),
            last: items[items.length - 1] ?? "",
          });
  return say("threads.wildcardTagNamed", { prefixes: list });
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
          ...th.messages.map((m) => {
            const also = Array.isArray(m.also_to) ? m.also_to.join(" ") : "";
            const partWords = Array.isArray(m.parts)
              ? m.parts
                  .map((p) => {
                    if (p === null || typeof p !== "object") return "";
                    const rec = /** @type {Record<string, unknown>} */ (p);
                    return `${typeof rec["name"] === "string" ? rec["name"] : ""} ${typeof rec["text"] === "string" ? rec["text"] : ""}`;
                  })
                  .join(" ")
              : "";
            return `${m.body} ${also} ${partWords}`;
          }),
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
