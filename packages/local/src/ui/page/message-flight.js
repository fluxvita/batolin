// A message seen going from one seat to the other on the board, as it happens (issue #624; drawn
// from batolin's own run log, 4.14, and from nothing a session wrote):
//   - `accepted`: a bead goes from the sender's card to the recipient's: sent.
//   - `handed`: a ripple on the recipient's card: delivered (given to the host, not read). It may be
//     minutes later, for a session in a turn. One that comes while the bead is on its way is shown
//     when the bead lands.
// Only what the page is told live: the stream (a `log.follow` of its own, the page's own has the
// filters of the run log) is open only while the board is seen, and gives nothing of before. What
// the records do not say is not guessed: a Thread's recipients, a message between other computers.
//
// What it is drawn with is given to it (canvas-shared.js), so this is tested without a page.

/** What goes from one card to another within this time is one bead, with a number. */
export const GATHER_MS = 160;
/** The most beads on their way at once; what comes on top is not drawn. */
export const MAX_FLIGHTS = 8;
/** The most cards that ripple at once. */
export const MAX_RIPPLES = 12;
/**
 * An `accepted` record older than this is of a message that waited elsewhere, for the hub to be
 * reached again, say: it was not sent just now. Its `ts` is the sender's clock, so there is room for
 * two computers' clocks to differ.
 */
const OLD_MS = 60_000;
/** For how long a card counts as rippling. */
export const RIPPLE_MS = 700;

/** The person's place on the board (graph.js). */
const PERSON = "__person__";

/**
 * @typedef {{
 *   from: string, to: string, urgent: boolean, count: number,
 *   ids: string[], delivered: boolean,
 * }} Flight
 */

/** @param {unknown} v */
const text = (v) => (typeof v === "string" && v !== "" ? v : null);

/** @param {Record<string, unknown>} record: treated as urgent, not only marked so (4.6). */
const isUrgent = (record) => record["urgent"] === true && record["urgent_ignored"] !== true;

/**
 * Who sent it, as the board names them: a seat, a source, or the person whose page this is; null
 * for any other (batolin itself, another person), who has no card.
 * @param {unknown} from @param {string} me
 */
function sender(from, me) {
  if (from === null || typeof from !== "object") return null;
  const f = /** @type {Record<string, unknown>} */ (from);
  if (f["kind"] === "seat" || f["kind"] === "source") return text(f["name"]);
  return f["kind"] === "person" && me !== "" && (f["user"] ?? f["name"]) === me ? PERSON : null;
}

/** The seat a message is for; null for a Thread, or a person. @param {unknown} subject */
function recipient(subject) {
  const s = text(subject);
  return s?.startsWith("seat.") ? text(s.slice(5)) : null;
}

/**
 * The line whose messages are to be seen now, or null: the one on the board, while it is seen.
 * @param {{ connected: boolean, line: string | null, view: string, entryMode: boolean, constellationMode: boolean }} page
 * @param {boolean} hidden the document's
 */
export function flightLine(page, hidden) {
  const seen =
    page.connected && !hidden && page.view === "now" && !page.entryMode && !page.constellationMode;
  return seen ? page.line : null;
}

/**
 * @param {{
 *   follow: (line: string) => number | null,
 *   unfollow: (id: number) => void,
 *   me: () => string,
 *   fly: (f: { from: string, to: string, urgent: boolean, count: number }, onLanded: () => void) => void,
 *   ripple: (seat: string, urgent: boolean) => void,
 *   clear: () => void,
 *   later?: (fn: () => void, ms: number) => unknown,
 *   now?: () => number,
 * }} deps `follow` opens the line's stream and gives its id; `fly` calls `onLanded` once, also when
 *   it has nothing to draw.
 */
export function createMessageFlights(deps) {
  const later = deps.later ?? ((fn, ms) => setTimeout(fn, ms));
  const now = deps.now ?? Date.now;
  /** @type {string | null} */
  let line = null;
  /** @type {number | null} */
  let stream = null;
  /** What was begun before the last change of line, or before the board was hidden, is dropped. */
  let round = 0;
  /** @type {Map<string, Flight>} by pair: gathering, not on their way yet */
  const gathering = new Map();
  /** @type {Map<string, Flight>} by message, until it has landed */
  const flightOf = new Map();
  let flying = 0;
  /** @type {Map<string, boolean>} by seat: whether one of its messages is urgent */
  const toRipple = new Map();
  let rippling = 0;

  /** @param {() => void} fn @param {number} ms */
  const soon = (fn, ms) => {
    const mine = round;
    later(() => {
      if (mine === round) fn();
    }, ms);
  };

  /** @param {string} seat @param {boolean} urgent */
  function ripple(seat, urgent) {
    if (rippling >= MAX_RIPPLES) return;
    rippling += 1;
    soon(() => {
      rippling -= 1;
    }, RIPPLE_MS);
    deps.ripple(seat, urgent);
  }

  /** @param {Flight} f */
  function landed(f) {
    for (const id of f.ids) flightOf.delete(id);
    if (f.delivered) ripple(f.to, f.urgent);
  }

  /** @param {Flight} f */
  function launch(f) {
    if (flying >= MAX_FLIGHTS) return landed(f);
    flying += 1;
    const mine = round;
    deps.fly({ from: f.from, to: f.to, urgent: f.urgent, count: f.count }, () => {
      if (mine !== round) return;
      flying -= 1;
      landed(f);
    });
  }

  /** @param {Record<string, unknown>} record */
  function accepted(record) {
    const from = sender(record["from"], deps.me());
    const to = recipient(record["subject"]);
    if (from === null || to === null || from === to) return;
    if (now() - Date.parse(String(record["ts"])) > OLD_MS) return;
    const pair = `${from}\n${to}`;
    let f = gathering.get(pair);
    if (f === undefined) {
      f = { from, to, urgent: false, count: 0, ids: [], delivered: false };
      const begun = f;
      gathering.set(pair, begun);
      soon(() => {
        gathering.delete(pair);
        launch(begun);
      }, GATHER_MS);
    }
    f.count += 1;
    f.urgent ||= isUrgent(record);
    const id = text(record["message_id"]);
    if (id !== null) {
      f.ids.push(id);
      flightOf.set(id, f);
    }
  }

  /** @param {Record<string, unknown>} record */
  function handed(record) {
    const seat = text(record["seat"]);
    if (seat === null) return;
    const f = flightOf.get(text(record["message_id"]) ?? "");
    if (f !== undefined && f.to === seat) {
      f.delivered = true;
      return;
    }
    // A batch is a record for each message: one ripple.
    if (!toRipple.has(seat)) {
      soon(() => {
        const urgent = toRipple.get(seat) === true;
        toRipple.delete(seat);
        ripple(seat, urgent);
      }, GATHER_MS);
    }
    toRipple.set(seat, toRipple.get(seat) === true || isUrgent(record));
  }

  function reset() {
    round += 1;
    gathering.clear();
    flightOf.clear();
    toRipple.clear();
    flying = 0;
    rippling = 0;
    deps.clear();
  }

  return {
    /** Follows `next` and nothing else (null: nothing). @param {string | null} next */
    sync(next) {
      if (next === line) return;
      if (stream !== null) deps.unfollow(stream);
      if (line !== null) reset();
      stream = next === null ? null : deps.follow(next);
      // Not opened (no connection just now): tried again at the next call.
      line = stream === null ? null : next;
    },
    /** The connection is gone, and its streams with it. */
    disconnected() {
      if (line !== null) reset();
      stream = null;
      line = null;
    },
    /** Whether the pushed `m` is this stream's. @param {Record<string, unknown>} m */
    push(m) {
      if (stream === null || m["id"] !== stream) return false;
      const ev = /** @type {Record<string, unknown> | null | undefined} */ (m["event"]);
      const record = /** @type {Record<string, unknown> | null | undefined} */ (ev?.["record"]);
      // Ended: not opened again by itself, but with the next change of line, view or connection.
      if (m["type"] === "ended") stream = null;
      else if (m["type"] === "event" && ev?.["event"] === "log" && record) {
        if (record["type"] === "accepted") accepted(record);
        else if (record["type"] === "handed") handed(record);
      }
      return true;
    },
  };
}
