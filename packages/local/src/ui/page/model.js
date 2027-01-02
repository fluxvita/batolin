// batolin ui's page: what each view shows, from the local protocol's results and events (4.13
// "看到什么"), as plain data: rows of strings the page then puts in as text. No DOM here, so the
// tests run it in Node.

import {
  describeReplyBlocked,
  describeSeatOpenExposure,
  resolveSeatSandbox,
} from "./capabilities.js";
import { contextReading } from "./graph.js";
import { getLanguage, ours } from "./i18n.js";
import { quoted } from "./text.js";
import { t as say } from "./words-chrome.js";
import { formatSeatClosedTooltip, parseSeatClosed } from "./work-hours.js";

/**
 * @typedef {{ message: Record<string, unknown>, stage: string, mode: string, until?: string | null }} Queued
 * @typedef {{ host: string, config_dir: string, default: boolean, hook: string,
 *   sessions: string }} AccountRow
 * @typedef {{ line: string, source: string, rules: Record<string, unknown> | null,
 *   defaulted: { path: string, written: boolean }[] }} RulesShown
 * @typedef {{ setTimeout(fn: () => void, ms: number): unknown, clearTimeout(h: unknown): void,
 *   setInterval(fn: () => void, ms: number): unknown,
 *   clearInterval(h: unknown): void }} RefreshTimers
 */

/** The run log events after which a seat's queue is fetched again (queue.list). */
export const QUEUE_EVENTS = new Set([
  "accepted",
  "handed",
  "confirmed",
  "unconfirmed",
  "failed",
  "expired",
  // The events cannot account for every change (handed then marked unconfirmed, hold and
  // queued back and forth, a turn ending): on these the queue is fetched again too (4.13).
  "state",
  "exited",
  "files",
]);

/** How often a shown queue is fetched again regardless (ms, initial value). */
export const QUEUE_REFRESH_MS = 30_000;

/**
 * Whether a log stream event means the shown queue should be fetched again: a `lost` (events
 * may have been missed), or a record of QUEUE_EVENTS for the seat shown (or for no seat).
 * @param {Record<string, unknown>} event a log.follow event: `{event: "log", record}`, or `lost`
 * @param {string | null} seat the seat whose queue is shown
 */
export function queueStale(event, seat) {
  if (event["event"] === "lost") return true;
  if (event["event"] !== "log") return false;
  const record = /** @type {Record<string, unknown> | undefined} */ (event["record"]);
  if (record === undefined || typeof record["type"] !== "string") return false;
  if (!QUEUE_EVENTS.has(record["type"])) return false;
  return record["seat"] === undefined || seat === null || record["seat"] === seat;
}

/**
 * The line list: line.list's rows, the current line marked, then changed by `line` events.
 * When a line carries a `title` (0058), pairs `"title" (<line>)` so fixed `<line>` stays visible.
 * @param {{ line: string, seats: number, sources: number, title?: string | null, about?: string | null, pending?: boolean, rules?: { state?: string } }[]} list
 * @param {string | null} current local.status's current_line (null: never set, `default` used)
 */
export function lineRows(list, current) {
  const shown = current ?? "default";
  const isZh = getLanguage() === "zh";
  return list.map((l) => {
    const title = typeof l.title === "string" && l.title.trim() !== "" ? l.title : null;
    const about = typeof l.about === "string" && l.about.trim() !== "" ? l.about : null;
    const pending = l.pending === true;
    const head = title !== null ? `${quoted(title)} (${l.line})` : l.line;
    const extra = l.line === shown ? say("model.currentSuffix") : "";
    const rules =
      l.rules?.state !== undefined && l.rules.state !== "ok"
        ? say("model.rulesPart", { status: l.rules.state })
        : "";
    const pendingText = pending
      ? isZh
        ? say("model.notOnHubYet")
        : ` ${say("model.notOnHubYet")}`
      : "";
    return {
      line: l.line,
      title,
      about,
      pending,
      current: l.line === shown,
      text: say("model.lineSummary", {
        line: head,
        extra: ours(extra),
        seats: l.seats,
        seatWord: ours(say("model.seatWord", { n: l.seats })),
        sources: l.sources,
        sourceWord: ours(say("model.sourceWord", { n: l.sources })),
        rules: ours(rules),
        pending: ours(pendingText),
      }),
    };
  });
}

/**
 * What a `line` or line-level `described` run log event changes: the line list to fetch again,
 * the current line to change. A current line not in the list is kept as it is (line use may name
 * a line with nothing yet).
 * @param {Record<string, unknown>} record
 * @returns {{ refetch: boolean, current?: string }}
 */
export function lineChange(record) {
  if (
    record["type"] === "described" &&
    typeof record["line"] === "string" &&
    record["seat"] === undefined
  ) {
    return { refetch: true };
  }
  if (record["type"] !== "line" || typeof record["line"] !== "string") return { refetch: false };
  if (record["action"] === "current") return { refetch: true, current: record["line"] };
  return { refetch: true };
}

/**
 * A line's state objects, kept by name from status.follow's events (4.14).
 * @returns {{ objects: Map<string, Record<string, unknown>>, unconfirmed: Set<string> | null }}
 */
export function statusView() {
  return { objects: new Map(), unconfirmed: null };
}

/**
 * Per-line monotonic watermark of live seat events (`status`, `gone`, and confirmed `seat.remove`
 * evictions). `status.get` snapshot replies never advance `seq` or `touched`, so concurrent
 * `status.get` answers never mistake an earlier snapshot reply for a live event (#1207).
 *
 * @typedef {{
 *   seq: number,
 *   touched: Map<string, number>,
 *   fetchSeq: number,
 *   appliedFetchSeq: number,
 * }} StatusLiveTracker
 */
export function createStatusLiveTracker() {
  return {
    seq: 0,
    /** @type {Map<string, number>} */
    touched: new Map(),
    fetchSeq: 0,
    appliedFetchSeq: 0,
  };
}

/**
 * Marks `seat` as mutated by a live event (`status`, `gone`, or confirmed `seat.remove`).
 * @param {StatusLiveTracker | null | undefined} tracker
 * @param {string} seat
 * @returns {number}
 */
export function markSeatLiveTouched(tracker, seat) {
  if (!tracker || seat === "") return 0;
  const next = ++tracker.seq;
  tracker.touched.set(seat, next);
  return next;
}

/**
 * Captures the live-event watermark and monotonic fetch order right before `status.get` is asked.
 * @param {StatusLiveTracker | null | undefined} tracker
 * @returns {{ startSeq: number, fetchId: number, tracker: StatusLiveTracker | null }}
 */
export function beginStatusFetch(tracker) {
  if (!tracker) return { startSeq: 0, fetchId: 0, tracker: null };
  return {
    startSeq: tracker.seq,
    fetchId: ++tracker.fetchSeq,
    tracker,
  };
}

/**
 * Applies one status.follow event: `state` sets an object by name, `gone` removes one. After
 * `lost` the stream sends every current value again, then `synced`, without `gone`: a name not
 * sent again by then is gone, so the names there at `lost` are unconfirmed until sent again,
 * and those still unconfirmed at `synced` are removed. Returns whether anything changed.
 * @param {ReturnType<typeof statusView>} view
 * @param {Record<string, unknown>} event
 * @param {StatusLiveTracker | null} [tracker]
 */
export function applyStatus(view, event, tracker = null) {
  if (event["event"] === "state") {
    const status = /** @type {Record<string, unknown> | undefined} */ (event["status"]);
    if (status === undefined || typeof status["seat"] !== "string") return false;
    view.objects.set(status["seat"], status);
    view.unconfirmed?.delete(status["seat"]);
    markSeatLiveTouched(tracker, status["seat"]);
    return true;
  }
  if (event["event"] === "gone" && typeof event["seat"] === "string") {
    view.unconfirmed?.delete(event["seat"]);
    markSeatLiveTouched(tracker, event["seat"]);
    return view.objects.delete(event["seat"]);
  }
  if (event["event"] === "lost") {
    view.unconfirmed = new Set(view.objects.keys());
    return false;
  }
  if (event["event"] === "synced" && view.unconfirmed !== null) {
    let changed = false;
    for (const name of view.unconfirmed) {
      if (view.objects.delete(name)) {
        markSeatLiveTouched(tracker, name);
        changed = true;
      }
    }
    view.unconfirmed = null;
    return changed;
  }
  return false;
}

/**
 * Reconciles `objects` in place with an authoritative `status.get` array:
 * - When `guard` is a `beginStatusFetch(tracker)` ticket, skips overwriting or resurrecting any
 *   seat whose live-event watermark in `tracker.touched` advanced past `ticket.startSeq` (covering
 *   both live `status` updates and live `gone` removals while `status.get` was in flight), while
 *   updating or removing seats untouched by live events even across multiple concurrent
 *   `status.get` calls (#729, #1182, #1207). Out-of-order stale snapshot replies (`fetchId` older
 *   than an already-applied fetch) are ignored.
 * - When `guard` is a `Set` (`knownBefore`) or omitted, deletes absent names from `knownBefore`
 *   (or all current names).
 * @param {Map<string, Record<string, unknown>>} objects
 * @param {readonly unknown[]} list
 * @param {ReadonlySet<string> | { startSeq: number, fetchId?: number, tracker: StatusLiveTracker | null }} [guard]
 */
export function reconcileStatusObjects(objects, list, guard) {
  const ticket =
    guard !== null && typeof guard === "object" && !(guard instanceof Set) && "startSeq" in guard
      ? guard
      : null;
  const tracker = ticket?.tracker ?? null;
  const startSeq = ticket?.startSeq ?? 0;
  const fetchId = typeof ticket?.fetchId === "number" ? ticket.fetchId : 0;

  if (tracker !== null && fetchId > 0) {
    if (fetchId < tracker.appliedFetchSeq) return;
    tracker.appliedFetchSeq = fetchId;
  }

  /** @param {string} name */
  const touchedLive = (name) => tracker !== null && (tracker.touched.get(name) ?? 0) > startSeq;

  /** @type {Set<string>} */
  const seen = new Set();
  for (const item of list) {
    if (item !== null && typeof item === "object") {
      const rec = /** @type {Record<string, unknown>} */ (item);
      if (typeof rec["seat"] === "string" && rec["seat"] !== "") {
        const seat = rec["seat"];
        seen.add(seat);
        if (!touchedLive(seat)) {
          objects.set(seat, rec);
        }
      }
    }
  }
  const candidates = guard instanceof Set ? [...guard] : [...objects.keys()];
  for (const name of candidates) {
    if (!seen.has(name) && !touchedLive(name)) objects.delete(name);
  }
}

/**
 * Immediately evicts a removed seat from both the active line's `status.objects` and the
 * cross-line `allLines` overview snapshot when `seat.remove` reports `stays === false`.
 * When `stays === true` (a live session continues running undeclared), the object is kept
 * until `status.get` / `status.follow` updates its launcher state.
 * @param {{
 *   line?: string | null,
 *   status?: { objects?: Map<string, Record<string, unknown>> },
 *   allLines?: Map<string, { objects?: Map<string, unknown>, live?: StatusLiveTracker }>,
 *   selectedNodes?: Set<string>,
 * }} page
 * @param {string} line
 * @param {string} seat
 * @param {boolean} [stays]
 */
export function evictRemovedSeat(page, line, seat, stays = false) {
  if (stays) return false;
  let removed = false;
  if (page.allLines instanceof Map) {
    const snap = page.allLines.get(line);
    if (snap !== undefined) {
      markSeatLiveTouched(snap.live, seat);
      removed = (snap.objects?.delete(seat) ?? false) || removed;
    }
  }
  if (page.line === line && page.status?.objects instanceof Map) {
    removed = page.status.objects.delete(seat) || removed;
  }
  if (page.line === line && page.selectedNodes instanceof Set) {
    page.selectedNodes.delete(seat);
    page.selectedNodes.delete(`src:${seat}`);
  }
  return removed;
}

/**
 * What is left of one limit; from 80 % used it says so (4.10; the queue's are no wake-ups).
 * @param {{ limit: string, left: number, max?: number }} u
 */
function usageLeft(u) {
  if (typeof u.max !== "number")
    return say("model.quotaLeftNoMax", { name: u.limit, left: u.left });
  const isZh = getLanguage() === "zh";
  const rawStep =
    u.max === 0 || (u.limit !== "line_day" && u.limit !== "seat_hour")
      ? ""
      : u.left <= 0
        ? say("model.usedUp")
        : u.max - u.left >= u.max * 0.8
          ? say("model.nearlyUsedUp")
          : "";
  const tag = rawStep === "" ? "" : isZh ? rawStep : ` ${rawStep}`;
  return say("model.quotaLeft", { name: u.limit, left: u.left, max: u.max, tag: ours(tag) });
}

/**
 * Formats an `open` command (`{ argv, env }`, spec §4.14) into a single shell line for display.
 * @param {unknown} raw
 * @returns {string | null}
 */
function formatOpenCommand(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const obj = /** @type {{ argv?: unknown, env?: unknown }} */ (raw);
  if (!Array.isArray(obj.argv) || obj.argv.length === 0) return null;
  const words = obj.argv.filter((w) => typeof w === "string");
  if (words.length !== obj.argv.length) return null;
  /** @param {string} w */
  const q = (w) => (/^[A-Za-z0-9._/:=-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`);
  /** @type {string[]} */
  const envParts = [];
  if (obj.env !== null && typeof obj.env === "object" && !Array.isArray(obj.env)) {
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (obj.env))) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string") {
        envParts.push(`${k}=${q(v)}`);
      }
    }
  }
  return [...envParts, ...words.map(q)].join(" ");
}

/**
 * One seat's or source's row: the cells, by heading, as text.
 * @param {Record<string, unknown>} o a state object (4.14)
 * @param {{
 *   line?: string | null,
 *   adapters?: readonly unknown[] | null,
 *   wildcardSeats?: readonly Record<string, unknown>[] | null,
 *   replyBlockedCause?: string | null,
 *   isForeign?: boolean,
 *   elsewhere?: boolean,
 * }} [opts]
 * @returns {{ name: string, kind: "seat" | "source", cells: [string, string][] }}
 */
export function seatRow(o, opts = {}) {
  const name = String(o["seat"]);
  const usage = /** @type {{ limit: string, left: number, max?: number }[]} */ (o["usage"] ?? []);
  const usageText = usage.map(usageLeft).join(", ") || "-";
  if (!("instance" in o)) {
    return {
      name,
      kind: "source",
      cells: [
        ["state", String(o["state"])],
        ["usage", usageText],
      ],
    };
  }
  const launcher = /** @type {{ code?: string } | null} */ (o["launcher"]);
  const mismatch = o["name_mismatch"];
  const sandbox = resolveSeatSandbox(o, opts);
  const rb = describeReplyBlocked(o["reply_blocked"], {
    cause: opts.replyBlockedCause ?? null,
    host: typeof o["host"] === "string" ? o["host"] : null,
    adapters: opts.adapters ?? null,
  });
  const openExp = describeSeatOpenExposure(o);
  const openLine = formatOpenCommand(o["open"]);
  const rawTitle = typeof o["title"] === "string" && o["title"] !== "" ? o["title"] : null;
  const rawAbout = typeof o["about"] === "string" && o["about"] !== "" ? o["about"] : null;
  const titleCell =
    rawTitle === null
      ? "-"
      : o["title_by"] === "session"
        ? say("model.writtenBySession", { value: quoted(rawTitle) })
        : quoted(rawTitle);
  const aboutCell =
    rawAbout === null
      ? "-"
      : o["about_by"] === "session"
        ? say("model.writtenBySession", { value: quoted(rawAbout) })
        : quoted(rawAbout);
  /** @type {[string, string][]} */
  const titleRows = rawTitle === null ? [] : [["title", titleCell]];
  /** @type {[string, string][]} */
  const aboutRows = rawAbout === null ? [] : [["about", aboutCell]];
  const closedInfo = parseSeatClosed(o["closed"]);
  const closedCell =
    closedInfo !== null
      ? formatSeatClosedTooltip(
          closedInfo,
          opts.isForeign === true,
          Date.now(),
          opts.elsewhere === true,
        )
      : null;
  /** @type {[string, string][]} */
  const cells = [
    ["state", String(o["state"])],
    ...(closedCell !== null ? [/** @type {[string, string]} */ (["hours", closedCell])] : []),
    ...titleRows,
    ...aboutRows,
    ["host", text(o["host"])],
    ...(sandbox !== null
      ? [
          /** @type {[string, string]} */ ([
            sandbox.isSandbox ? say("model.sandbox") : say("model.permissionMode"),
            sandbox.mode,
          ]),
        ]
      : []),
    ["session", text(o["session_name"] ?? o["session_id"])],
    ["account", text(o["account"])],
    ["running", o["instance"] === null ? "no" : "yes"],
    [say("model.waitingFor"), text(o["waiting_for"])],
    ...(() => {
      const ctxRead = contextReading(o);
      return ctxRead !== null
        ? [/** @type {[string, string]} */ (["context", ctxRead.detailLabel])]
        : [];
    })(),
    ...(openExp?.opensUnasked === true
      ? [/** @type {[string, string]} */ (["exposure", say("model.openNoAsk")])]
      : []),
    ...(rb !== null ? [/** @type {[string, string]} */ (["reply", rb.fullText])] : []),
    ["usage", usageText],
    [
      "queued",
      say("model.undeliveredUnconfirmed", {
        undelivered: Number(o["undelivered"] ?? 0),
        unconfirmed: Number(o["unconfirmed"] ?? 0),
      }),
    ],
    [
      "name",
      typeof mismatch === "string"
        ? say("model.sessionNamedOther", { actual: mismatch, expected: name })
        : "-",
    ],
    ["launcher", launcher?.code ?? "-"],
    ...(openLine !== null ? [/** @type {[string, string]} */ (["open", openLine])] : []),
  ];
  return {
    name,
    kind: "seat",
    cells,
  };
}

/** @param {unknown} v */
function text(v) {
  return v === null || v === undefined ? "-" : String(v);
}

/**
 * One run log record as a row.
 * @param {Record<string, unknown>} r a run log event (4.12)
 */
export function logRow(r) {
  const parts = [String(r["type"])];
  for (const k of ["line", "seat", "subject", "action", "reason", "mode", "file"]) {
    if (r[k] !== undefined && r[k] !== null) parts.push(`${k}=${String(r[k])}`);
  }
  const from = /** @type {{ kind?: string, name?: string } | undefined} */ (r["from"]);
  if (from?.name !== undefined) parts.push(`from=${from.name}`);
  return {
    ts: String(r["ts"] ?? ""),
    text: parts.join(" "),
    messageId: typeof r["message_id"] === "string" ? r["message_id"] : null,
  };
}

/**
 * The log.follow (and log.query) parameters for the filters: only those given.
 * @param {{ seat?: string, subject?: string }} f
 */
export function logParams(f) {
  /** @type {Record<string, string>} */
  const p = {};
  if (f.seat !== undefined && f.seat !== "") p["seat"] = f.seat;
  if (f.subject !== undefined && f.subject !== "") p["subject"] = f.subject;
  return p;
}

/**
 * A seat's queue as rows.
 * @param {Queued[]} list queue.list's result
 */
export function queueRows(list) {
  return list.map((q) => {
    const stageLabel = q.stage === "closed" ? say("model.waitingClosed") : q.stage;
    return {
      messageId: typeof q.message["id"] === "string" ? q.message["id"] : null,
      stage: q.stage,
      until: typeof q.until === "string" && q.until !== "" ? q.until : null,
      text: `${stageLabel} (${q.mode}) ${String(q.message["id"] ?? "")}${q.message["subject"] === undefined ? "" : ` on ${String(q.message["subject"])}`}`,
    };
  });
}

/**
 * doctor's checks by level, in that order.
 * @param {{ level: string, code: string, message: string }[]} checks
 */
export function doctorGroups(checks) {
  /** @type {Record<"error" | "warning" | "info", { code: string, message: string }[]>} */
  const groups = { error: [], warning: [], info: [] };
  for (const c of checks) {
    const level = c.level === "error" || c.level === "warning" ? c.level : "info";
    groups[level].push({ code: c.code, message: c.message });
  }
  return groups;
}

/**
 * account ls's rows by host, in the order they came.
 * @param {AccountRow[]} rows
 */
export function accountGroups(rows) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const a of rows) {
    const list = groups.get(a.host) ?? [];
    list.push(
      say("model.hostSummary", {
        host: a.config_dir || "-",
        account: ours(a.default ? say("model.defaultSuffix") : ""),
        hook: a.hook,
        sessions: a.sessions,
      }),
    );
    groups.set(a.host, list);
  }
  return groups;
}

/**
 * rules.show's result for the page: the rules as JSON text with the keys filled in by default
 * marked, and the keys left at their unwritten default listed.
 * @param {RulesShown} r
 */
export function rulesView(r) {
  const written = r.defaulted.filter((d) => d.written).map((d) => d.path);
  const unwritten = r.defaulted.filter((d) => !d.written).map((d) => d.path);
  return {
    heading: `${r.line}: ${r.source}`,
    json: r.rules === null ? say("model.noUsableRules") : markDefaults(r.rules, new Set(written)),
    unwritten: unwritten.map((p) => say("model.notWrittenDefault", { key: p })),
  };
}

/**
 * `value` as indented JSON, with `  (default)` after each line holding a value at one of
 * `paths` (JSON Pointers).
 * @param {unknown} value
 * @param {Set<string>} paths
 */
export function markDefaults(value, paths) {
  /** @type {string[]} */
  const lines = [];
  /**
   * @param {unknown} v
   * @param {string} pointer
   * @param {string} indent
   * @param {string} prefix
   * @param {string} suffix
   */
  const walk = (v, pointer, indent, prefix, suffix) => {
    const mark = paths.has(pointer) ? "  (default)" : "";
    if (v !== null && typeof v === "object") {
      const entries = Array.isArray(v)
        ? v.map((x, i) => /** @type {[string, unknown]} */ ([String(i), x]))
        : Object.entries(v);
      const [open, close] = Array.isArray(v) ? ["[", "]"] : ["{", "}"];
      if (entries.length === 0) {
        lines.push(`${indent}${prefix}${open}${close}${suffix}${mark}`);
        return;
      }
      lines.push(`${indent}${prefix}${open}${mark}`);
      entries.forEach(([k, x], i) => {
        const key = Array.isArray(v) ? "" : `${JSON.stringify(k)}: `;
        const esc = k.replaceAll("~", "~0").replaceAll("/", "~1");
        walk(x, `${pointer}/${esc}`, `${indent}  `, key, i < entries.length - 1 ? "," : "");
      });
      lines.push(`${indent}${close}${suffix}`);
      return;
    }
    lines.push(`${indent}${prefix}${JSON.stringify(v)}${suffix}${mark}`);
  };
  walk(value, "", "", "", "");
  return lines.join("\n");
}

/**
 * When a seat's queue is fetched: `soon()` (a run log event) fetches it once within `delayMs`,
 * however many come meanwhile; and every `everyMs` regardless.
 * @param {RefreshTimers} timers
 * @param {() => void} load
 * @param {{ delayMs?: number, everyMs?: number }} [o]
 */
export function refresher(timers, load, o = {}) {
  /** @type {unknown} */
  let pending = null;
  const every = timers.setInterval(load, o.everyMs ?? QUEUE_REFRESH_MS);
  return {
    soon() {
      if (pending !== null) return;
      pending = timers.setTimeout(() => {
        pending = null;
        load();
      }, o.delayMs ?? QUEUE_SOON_MS);
    },
    stop() {
      if (pending !== null) timers.clearTimeout(pending);
      pending = null;
      timers.clearInterval(every);
    },
  };
}

/** The delay that gathers a burst of run log events into one fetch of the queue (ms). */
export const QUEUE_SOON_MS = 300;

/**
 * Only the latest of overlapping requests counts: `begin(key)` gives a ticket, `current(ticket)`
 * says whether it is still the latest and its key (line and seat) still the one shown.
 */
export function latestOnly() {
  let n = 0;
  /** @type {string} */
  let key = "";
  return {
    /** @param {string} k */
    begin(k) {
      n++;
      key = k;
      return { n, k };
    },
    /** @param {{ n: number, k: string }} ticket @param {string} shown */
    current(ticket, shown) {
      return ticket.n === n && ticket.k === key && ticket.k === shown;
    },
  };
}
