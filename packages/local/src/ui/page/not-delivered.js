// What was not delivered, for the person (specification 4.13, #731): the messages to and from a
// seat that never got there, in its details; and the seats of a line whose name the hub refused
// (5.0), at the top of that line. The sessions are told of both by batolin; the person was not.
// All of it from the run log (log.query by type, 4.14), of the last 24 hours.

import { formatRejectedReason } from "./capabilities.js";
import { clip, formatTranscriptTime } from "./graph.js";
import { getLanguage, ours } from "./i18n.js";
import { quoted, textElement, visible } from "./text.js";
import { t as say } from "./words-chrome.js";

const DAY_MS = 24 * 3_600_000;
/** The rows shown; of more, how many. */
const SHOWN = 5;
/** The most log entries looked at, and messages read for them (guardrails). */
const RECORDS_MAX = 200;
const MESSAGES_MAX = 60;
/** The seats asked whether what they could not take was given up. */
const QUEUES_MAX = 8;
/** The messages kept once read: what a message says does not change. */
const KEPT_MAX = 500;
/** Several entries at once are one question. */
const SOON_MS = 500;
/** A name on the wire (4.3): what is not one is never put in a command. */
const NAME = /^[a-z0-9_-]{1,64}$/;

/** The run log's types that say a message did not get there. */
const LOST_TYPES = ["rejected", "expired", "not_sent", "failed"];

/** @typedef {Record<string, unknown>} Rec */
/**
 * @typedef {{
 *   ts: string, side: "to" | "from", other: string, body: string, reason: string, dropped?: boolean,
 * }} LostRow
 */

/** @param {unknown} v @returns {string} */
const str = (v) => (typeof v === "string" ? v : "");

/** A seat a record is about: its own `seat`, or the one its subject names. @param {Rec} r */
function recipientOf(r) {
  if (str(r["seat"]) !== "") return str(r["seat"]);
  const s = str(r["subject"]);
  return s.startsWith("seat.") ? s.slice(5) : "";
}

/** Who a message is from, in words. @param {Rec} from */
function senderText(from) {
  const name = str(from["name"]);
  if (from["kind"] === "person") return say("lost.you");
  return from["kind"] === "seat" ? `@${name}` : name;
}

/**
 * The rows of `seat`: what did not get to it, and what it sent that did not get there. A `failed`
 * entry is one attempt: it counts only where the message was given up (`givenUp`: by queue.list).
 * @param {{
 *   seat: string, records: Rec[], messages: Map<string, Rec>, givenUp: Set<string>,
 * }} o `records` newest first; `givenUp`: `<recipient>\0<message id>`
 * @returns {LostRow[]}
 */
export function lostRows(o) {
  /** @type {LostRow[]} */
  const out = [];
  const seen = new Set();
  for (const r of o.records) {
    const type = str(r["type"]);
    const id = str(r["message_id"]);
    // Without a message: refused as it was sent, and its sender told there and then.
    if (id === "" || !LOST_TYPES.includes(type)) continue;
    const to = recipientOf(r);
    if (type === "failed" && !o.givenUp.has(`${to}\0${id}`)) continue;
    const m = o.messages.get(id);
    const from = /** @type {Rec} */ (m?.["from"] ?? r["from"] ?? {});
    // batolin's own notices: nobody waits for them.
    if (from["kind"] === "system") continue;
    const key = `${id}\0${to}`;
    if (seen.has(key)) continue;
    const isTo = to === o.seat;
    const isFrom = from["kind"] === "seat" && from["name"] === o.seat;
    if (!isTo && !isFrom) continue;
    seen.add(key);
    const why = str(r["reason"]);
    const isDropped = type === "expired" && why.trim().toLowerCase() === "dropped";
    const hasParts =
      (Array.isArray(m?.["parts"]) && m["parts"].length > 0) ||
      (typeof m?.["parts_count"] === "number" && m["parts_count"] > 0);
    out.push({
      ts: str(r["ts"]),
      side: isTo ? "to" : "from",
      other: isTo ? senderText(from) : to === "" ? str(r["subject"]) : `@${to}`,
      body: str(m?.["body"]).trim().split("\n", 1)[0] ?? "",
      reason:
        type === "failed" ? say("lost.couldNotPut") : formatRejectedReason(why, { type, hasParts }),
      ...(isDropped ? { dropped: true } : {}),
    });
  }
  return out;
}

/**
 * The block in a seat's details; hidden while there is nothing in it.
 * @param {HTMLElement} box @param {string} seat @param {LostRow[]} rows
 */
function renderLost(box, seat, rows) {
  const lang = getLanguage();
  const said = JSON.stringify([lang, seat, rows]);
  if (box.dataset["said"] === said) return;
  box.dataset["said"] = said;
  box.hidden = rows.length === 0;
  /** @type {HTMLElement[]} */
  const out = [];
  if (rows.length > 0) {
    /**
     * @param {string} heading
     * @param {LostRow[]} group
     * @param {boolean} omitReason
     */
    const appendGroup = (heading, group, omitReason) => {
      if (group.length === 0) return;
      out.push(textElement(document, "div", heading, { className: "drawer-subhead" }));
      const shown = group.slice(0, SHOWN);
      for (const side of /** @type {const} */ (["to", "from"])) {
        const of = shown.filter((r) => r.side === side);
        if (of.length === 0) continue;
        const head = side === "to" ? say("lost.toThisSeat") : say("lost.fromThisSeat");
        out.push(textElement(document, "div", head, { className: "hint" }));
        const list = document.createElement("ul");
        list.className = "lost-list";
        for (const r of of) {
          const whoVal = r.other === say("lost.you") ? ours(r.other) : r.other;
          const who =
            r.other === ""
              ? ""
              : ` · ${say(side === "to" ? "lost.fromWho" : "lost.toWho", { who: whoVal })}`;
          const what = r.body === "" ? "" : ` · ${quoted(clip(r.body, 72))}`;
          const whyPart = omitReason ? "" : ` · ${r.reason}`;
          const text = `${formatTranscriptTime(r.ts)}${who}${what}${whyPart}`;
          list.append(textElement(document, "li", text));
        }
        out.push(list);
      }
      if (group.length > SHOWN) {
        const count = group.length - SHOWN;
        const moreText = NAME.test(seat)
          ? say("lost.andMoreWithLog", { count, seat })
          : say("lost.andMore", { count });
        out.push(textElement(document, "p", moreText));
      }
    };

    // Messages taken out of a queue by the person (#966) are never grouped under "Not delivered".
    const notDelivered = rows.filter((r) => !r.dropped);
    const takenOut = rows.filter((r) => r.dropped === true);
    appendGroup(say("lost.headingNotDelivered"), notDelivered, false);
    appendGroup(say("lost.headingTakenOut"), takenOut, true);
  }
  box.replaceChildren(...out);
}

/**
 * Keeps the block of the open details.
 * @param {{
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   box: HTMLElement,
 *   open: () => { line: string | null, seat: string | null },
 *   now?: () => number,
 * }} deps
 */
export function createLostBlock(deps) {
  const now = deps.now ?? Date.now;
  let asked = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let soon = null;
  /** The messages read already, by line and id. */
  /** @type {Map<string, Rec>} */
  const kept = new Map();

  /** Reads what was not delivered to and from the seat whose details are open. */
  async function refresh() {
    const mine = ++asked;
    const { line, seat } = deps.open();
    if (line === null || seat === null) return;
    const still = () => {
      const o = deps.open();
      return mine === asked && o.line === line && o.seat === seat;
    };
    const from = new Date(now() - DAY_MS).toISOString();
    // Its own asked for by themselves: another seat's, however many, do not push them out.
    const params = { types: LOST_TYPES, from, limit: RECORDS_MAX };
    const answers = await Promise.all([
      deps.ask("log.query", { ...params, seat }, line),
      deps.ask("log.query", params, line),
    ]);
    if (!still() || !answers.some((r) => r.ok)) return;
    const [own, all] = answers.map((r) =>
      (r.ok && Array.isArray(r.result?.events) ? r.result.events : []).filter(
        (/** @type {Rec} */ e) =>
          LOST_TYPES.includes(str(e["type"])) && str(e["message_id"]) !== "",
      ),
    );
    /** @type {Rec[]} */
    const records = [
      ...own,
      // Of the others', not those known to be sent by somebody else.
      ...all.filter((/** @type {Rec} */ e) => {
        const by = /** @type {Rec | undefined} */ (e["from"]);
        return by === undefined || (by["kind"] === "seat" && by["name"] === seat);
      }),
    ].sort((a, b) => (str(a["ts"]) < str(b["ts"]) ? 1 : str(a["ts"]) > str(b["ts"]) ? -1 : 0));
    const keyOf = (/** @type {string} */ id) => `${line}\0${id}`;
    const wanted = [...new Set([...own, ...records].map((e) => str(e["message_id"])))];
    const ids = wanted.filter((id) => !kept.has(keyOf(id))).slice(0, MESSAGES_MAX);
    const unsure = [
      ...new Set(records.filter((e) => e["type"] === "failed").map(recipientOf)),
    ].slice(0, QUEUES_MAX);
    /** @type {Map<string, Rec>} */
    const messages = new Map();
    /** @type {Set<string>} */
    const givenUp = new Set();
    await Promise.all([
      ...ids.map(async (id) => {
        const m = await deps.ask("msg.get", { message_id: id }, line);
        if (m.ok && m.result !== null && typeof m.result === "object")
          kept.set(keyOf(id), m.result);
      }),
      ...unsure.map(async (to) => {
        const q = await deps.ask("queue.list", { seat: to }, line);
        for (const x of q.ok && Array.isArray(q.result) ? q.result : []) {
          if (x?.stage === "failed") givenUp.add(`${to}\0${str(x.message?.id)}`);
        }
      }),
    ]);
    for (const id of wanted) {
      const m = kept.get(keyOf(id));
      if (m !== undefined) messages.set(id, m);
    }
    for (const k of kept.keys()) {
      if (kept.size <= KEPT_MAX) break;
      kept.delete(k);
    }
    if (still()) renderLost(deps.box, seat, lostRows({ seat, records, messages, givenUp }));
  }

  return {
    refresh,
    /** Other details are open, or none: nothing of the seat before is shown. */
    changed() {
      renderLost(deps.box, "", []);
      void refresh();
    },
    /** @param {string} line @param {Rec} record a run log record, just come */
    onRecord(line, record) {
      const o = deps.open();
      if (o.seat === null || o.line !== line || !LOST_TYPES.includes(str(record["type"]))) return;
      if (soon !== null) return;
      soon = setTimeout(() => {
        soon = null;
        void refresh();
      }, SOON_MS);
    },
  };
}

// ---- a seat whose name the hub refused (5.0) ----

/** The run log's types that say how a name stands: refused, or its seat's again. */
const NAME_TYPES = ["registration", "claimed"];

/** @typedef {{ line: string, seat: string, code: string, device: string }} Refused */

/**
 * The seats of `line` the hub refused, that are none here any more: by the last `registration`
 * entry of each, unless it was claimed since. One declared stays a seat here, with why it is not
 * started: not said twice.
 * @param {string} line @param {Rec[]} records newest first
 * @param {(seat: string) => boolean} isHere @param {number} now
 * @returns {Refused[]}
 */
export function refusedSeats(line, records, isHere, now) {
  /** @type {Refused[]} */
  const out = [];
  const seen = new Set();
  for (const r of records) {
    const seat = str(r["seat"]);
    if (!NAME_TYPES.includes(str(r["type"])) || r["line"] !== line || seen.has(seat)) continue;
    seen.add(seat);
    if (r["type"] !== "registration") continue;
    const code = str(r["reason"]);
    if (r["action"] !== "register" || (code !== "name_taken" && code !== "not_allowed")) continue;
    if (!(now - Date.parse(str(r["ts"])) < DAY_MS)) continue;
    if (!NAME.test(seat) || !NAME.test(line) || isHere(seat)) continue;
    out.push({ line, seat, code, device: str(r["device"]) });
  }
  return out;
}

/**
 * Whether a state object is of a seat on this computer: one of the same name on another carries
 * its `device_name`, and it is the one that has the name when the hub refused it here.
 * @param {Rec | undefined} o @param {string | null} localDevice
 */
export function isSeatHere(o, localDevice) {
  if (o === undefined) return false;
  const device = str(o["device_name"]);
  // One of another computer that the hub cannot say now has a reason in its place.
  return device === "" ? !("remote_reason" in o) : device === localDevice;
}

/** Where a seat is that is not on this computer, when it is not said which computer has it. */
export const ANOTHER_COMPUTER = "another computer";

/** Localized label for an unnamed remote computer. */
export function anotherComputerLabel() {
  return say("lost.anotherComputer");
}

/**
 * Whether a seat is on a computer that is not named: another person's (6.2), or one of one's own
 * that cannot be said now. What changes a seat is not offered there: it is refused (#1100).
 * @param {Rec | null | undefined} o
 */
export const isElsewhereUnnamed = (o) =>
  o !== null && o !== undefined && str(o["device_name"]) === "" && "remote_reason" in o;

/** What is said of one, at the top of its line and in its open details. @param {Refused} r */
export function refusedText(r) {
  const why =
    r.device !== ""
      ? say("lost.refusedYourComputer", { device: quoted(r.device) })
      : say("lost.refusedHubCode", { code: visible(r.code) });
  return say("lost.refusedSeat", { seat: r.seat, why: ours(why), line: r.line });
}

/**
 * Keeps what is said of them at the top of the line shown.
 * @param {{
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   box: HTMLElement,
 *   line: () => string | null,
 *   isHere: (seat: string) => boolean,
 *   now?: () => number,
 * }} deps
 */
export function createRefusedNote(deps) {
  const now = deps.now ?? Date.now;
  /** @type {string | null} */
  let of = null;
  /** @type {Rec[]} newest first */
  let records = [];
  let asked = 0;

  const refused = () => (of === null ? [] : refusedSeats(of, records, deps.isHere, now()));

  /** Shown again when the seats or the time changed what there is to say. */
  function draw() {
    const texts = of === deps.line() ? refused().map(refusedText) : [];
    const said = texts.join("\n");
    if (deps.box.dataset["said"] === said) return;
    deps.box.dataset["said"] = said;
    deps.box.hidden = texts.length === 0;
    deps.box.replaceChildren(...texts.map((x) => textElement(document, "p", x)));
  }

  return {
    draw,
    /** Another line is shown, or the page is connected again. */
    async refresh() {
      const line = deps.line();
      const mine = ++asked;
      if (of !== line) records = [];
      of = line;
      draw();
      if (line === null) return;
      const from = new Date(now() - DAY_MS).toISOString();
      const r = await deps.ask("log.query", { types: NAME_TYPES, from, limit: RECORDS_MAX }, line);
      if (mine !== asked || line !== deps.line() || !r.ok) return;
      records = Array.isArray(r.result?.events) ? r.result.events : [];
      draw();
    },
    /** @param {string} line @param {Rec} record a run log record, just come */
    onRecord(line, record) {
      if (line !== of || !NAME_TYPES.includes(str(record["type"]))) return;
      records = [record, ...records];
      draw();
    },
    /** What to say of a seat that is gone, or null: not known to be refused. @param {string} seat */
    whyGone(seat) {
      const r = refused().find((x) => x.seat === seat);
      return r === undefined ? null : refusedText(r);
    },
  };
}

/**
 * Whether a run log record may have changed how many messages could not be put into its seat's
 * session (`failed_deliveries`): no event of the state object says so.
 * @param {Rec} record @param {Rec | undefined} object the seat's state object
 */
export function failedCountStale(record, object) {
  if (object === undefined) return false;
  if (record["type"] === "failed") return true;
  const had = Number(object["failed_deliveries"] ?? 0) > 0;
  return had && ["confirmed", "expired", "rejected", "handed"].includes(str(record["type"]));
}
