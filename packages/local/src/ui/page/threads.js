// batolin ui's page: the line's messages as work (the collaboration room). A task is a thread:
// a message nobody replied to starts one (no `reply_to`, or one we have not seen), and every
// message replying into it (4.6 `reply_to`, followed up) belongs to it. Threads relate to each
// other in two ways people need to see:
//
//   - spawned: a thread's first message names a message of another thread in `refs` (the
//     orchestrator splitting a task hands each part out with a ref to the task);
//   - shared: two threads both busy with the same seat right now (one agent, two jobs: they
//     interleave, and one waits on the other).
//
// Plain data, no DOM: the tests run it in Node; collab.js draws it.

/**
 * @typedef {{ id: string, ts: string, subject: string, from: { kind?: string, name?: string },
 *   reply_to: string | null, refs: string[], body: string }} Envelope
 * @typedef {"needs_you" | "active" | "waiting" | "done"} ThreadStatus
 * @typedef {{ id: string, title: string, opener: string, openerKind: string,
 *   messages: Envelope[], participants: string[], assignees: string[], status: ThreadStatus,
 *   updated: string, parent: string | null, children: string[] }} Thread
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

/** A thread's title: the first non-empty line of its first message, without a leading `#`. @param {string} body */
export function titleOf(body) {
  const line = body.split("\n").find((l) => l.trim() !== "") ?? "(no text)";
  const t = line.replace(/^#+\s*/, "").trim();
  return t.length > 90 ? `${t.slice(0, 89)}…` : t;
}

/**
 * Builds the threads.
 * @param {Iterable<Envelope>} messages every message seen on the line
 * @param {Map<string, Record<string, unknown>>} states the seats' state objects, by name
 * @returns {Map<string, Thread>}
 */
export function buildThreads(messages, states) {
  /** @type {Map<string, Envelope>} */
  const byId = new Map();
  for (const m of messages) byId.set(m.id, m);

  /** @param {Envelope} m */
  const rootOf = (m) => {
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
    const root = rootOf(m);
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
        status: "waiting",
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
  }

  // Each seat works on the thread of the last message it was sent.
  const current = currentWork(sorted, threadOf);
  // Children first: a parent is active while any part is open. Spawns nest a few levels at most.
  for (let pass = 0; pass < 3; pass++) {
    for (const t of threads.values()) t.status = statusOf(t, states, current, threads);
  }
  return threads;
}

/**
 * The thread each seat is on now: the one of the last message addressed to it.
 * @param {Envelope[]} sorted @param {Map<string, string>} threadOf
 */
export function currentWork(sorted, threadOf) {
  /** @type {Map<string, string>} */
  const current = new Map();
  for (const m of sorted) {
    const to = recipient(m.subject);
    if (to?.kind === "seat") current.set(to.name, /** @type {string} */ (threadOf.get(m.id)));
  }
  return current;
}

/**
 * @param {Thread} t
 * @param {Map<string, Record<string, unknown>>} states
 * @param {Map<string, string>} current
 * @param {Map<string, Thread>} threads
 * @returns {ThreadStatus}
 */
function statusOf(t, states, current, threads) {
  const last = t.messages[t.messages.length - 1];
  const lastTo = last === undefined ? null : recipient(last.subject);
  // A question to a person that nobody has answered yet.
  if (lastTo?.kind === "person" && /[？?]\s*$/.test(last?.body.trim() ?? "")) return "needs_you";
  const mine = t.assignees.filter((s) => current.get(s) === t.id);
  if (mine.some((s) => states.get(s)?.["state"] === "blocked")) return "needs_you";
  if (
    mine.some(
      (s) => states.get(s)?.["state"] === "working" || states.get(s)?.["state"] === "running",
    )
  ) {
    return "active";
  }
  if (t.children.some((c) => (threads.get(c)?.status ?? "done") !== "done")) return "active";
  // Answered back to whoever opened it (or reported to a person), nobody still on it: done.
  const from = last === undefined ? "" : senderName(last);
  if ((lastTo?.name === t.opener || lastTo?.kind === "person") && from !== t.opener) return "done";
  return "waiting";
}

/**
 * The threads related to `id`: its parent, its children, and the open threads sharing a seat
 * with it right now.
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

/** The order of the task list: what needs you first, then what moves, then the rest, newest first. */
export function threadOrder(/** @type {Thread} */ a, /** @type {Thread} */ b) {
  const rank = { needs_you: 0, active: 1, waiting: 2, done: 3 };
  return rank[a.status] - rank[b.status] || b.updated.localeCompare(a.updated);
}

/** The words for a status. */
export const STATUS_TEXT = {
  needs_you: "等你处理",
  active: "进行中",
  waiting: "等待中",
  done: "已完成",
};

/** A time as `HH:MM`. @param {string} ts */
export function clock(ts) {
  const m = /T(\d\d:\d\d)/.exec(ts);
  return m?.[1] ?? ts;
}
