// batolin ui's static topology model (decision 0034):
//
// Strictly STATIC configuration & diagnostics — never mixes live message traffic glow onto the
// topology canvas (live message chains belong exclusively to the thread canvas).
//
// Two genuine shapes:
//   - "star": `rules.star.hub` is configured -> orchestrator hub on top, inbound sources feeding
//     into it, static bus dropping to people/devices/seats.
//   - "mesh": no `star.hub` -> NO fake empty hub bus! Devices and seats lay out cleanly with
//     static rule links (allow / deny / manage / source subscriptions) and wildcard prefix badges.
//
// Plain data and plain numbers here, no DOM, so tests run it directly in Node; app.js draws it.

import { isSeatOpenUnasked } from "./capabilities.js";
import { quoted, visible } from "./text.js";

/** Seat node size and gaps (px, in SVG units). */
export const NODE_W = 196;
export const NODE_H = 74;
export const GAP = 14;
export const FRAME_PAD = 16;
export const FRAME_HEAD = 38;
export const BAND_PAD = 14;
export const BAND_HEAD = 46;
export const HUB_W = 272;
export const HUB_H = 92;
export const SOURCE_W = 164;
export const SOURCE_H = 38;
const PAD = 28;
const BLOCK_GAP = 26;
/** How much wider than the stage a one-row layout may be before it wraps instead. */
const FIT_STRETCH = 1.3;

/**
 * @typedef {Record<string, unknown>} StateObject a state object (4.14)
 * @typedef {{ name: string, local: boolean, user: string | null, key: string,
 *   seats: StateObject[], prefixes: string[] }} Device
 * @typedef {{ user: string | null, devices: Device[] }} Person
 * @typedef {{ from: string, to: string, kind: "allow" | "deny" | "manage" | "subscribe",
 *   label: string, used: boolean }} StaticRuleEdge
 * @typedef {{ mode: "star" | "mesh",
 *   hub: { name: string, obj: StateObject | null, device: string | null } | null,
 *   team: boolean, people: Person[], sources: StateObject[], managers: Set<string>,
 *   staticEdges: StaticRuleEdge[], seats: number }} Topology
 */

/** @param {unknown} v */
function str(v) {
  return typeof v === "string" && v !== "" ? v : null;
}

/** @param {StateObject} o */
export function isSeat(o) {
  return "instance" in o;
}

/**
 * Whether `o` belongs to another person on a shared line (spec §4.13 / §6.2 / #1134):
 * - When `o.user` is a non-empty string and `me` is known (non-empty and not `"you"`):
 *   returns `o.user !== me` (explicit ownership always wins, even while a device is offline).
 * - When `o.user === null` and the seat is not on this computer (`remote_reason` present,
 *   `device_name === null`, or `device_name` names a different computer than `localDevice`):
 *   treated strictly as another person's seat (owner unknown, spec §4.13).
 * - On legacy 0.6.x cloud shared lines where `user` is omitted, a remote seat
 *   (`"remote_reason" in o`) whose `device_name` is missing/null belongs to another person
 *   whenever the hub answered (`remote_reason` is not `"offline"` / `"hub_offline"`).
 * @param {StateObject | null | undefined} o
 * @param {string} [me]
 * @param {string | null} [localDevice]
 * @returns {boolean}
 */
export function isForeignSeat(o, me = "", localDevice = null) {
  if (o === null || o === undefined) return false;
  const owner = typeof o["user"] === "string" ? o["user"].trim() : "";
  const self = typeof me === "string" ? me.trim() : "";
  if (owner !== "" && self !== "" && self !== "you" && self !== "operator") {
    return owner !== self;
  }
  const device = typeof o["device_name"] === "string" ? o["device_name"].trim() : "";
  const isRemote = "remote_reason" in o && o["remote_reason"] !== undefined;
  // Spec §4.13 (#1134, #705): explicit `user: null` off this computer is unknown-owner -> foreign.
  if (o["user"] === null) {
    if (isRemote || o["device_name"] === null) return true;
    if (
      device !== "" &&
      typeof localDevice === "string" &&
      localDevice !== "" &&
      device !== localDevice
    ) {
      return true;
    }
    return false;
  }
  // Omitted `user` with explicit `device_name: null` and no `remote_reason` is off this computer.
  if (!isRemote && o["device_name"] === null) return true;
  if (isRemote && device === "") {
    const reason = o["remote_reason"];
    return reason !== "offline" && reason !== "hub_offline";
  }
  return false;
}

/**
 * Strips the deployment prefix (`lan:alice` -> `alice`) for compact display while preserving
 * explicit unknown-owner handling.
 * @param {string} u
 * @returns {string}
 */
export function shortUserHandle(u) {
  if (u === "unknown" || u.startsWith("\0")) return "unknown";
  const idx = u.indexOf(":");
  return idx >= 0 && idx + 1 < u.length ? u.slice(idx + 1) : u;
}

/**
 * Whether `seatObj` is a seat of this computer (spec §4.13, §4.14): no `remote_reason`,
 * `device_name` not `null`, and either no `device_name` or `device_name === localDevice`.
 * @param {Record<string, unknown> | null | undefined} seatObj
 * @param {string | null | undefined} [localDevice]
 * @returns {boolean}
 */
export function isSeatOnThisComputer(seatObj, localDevice = null) {
  if (seatObj === null || seatObj === undefined || typeof seatObj !== "object") return false;
  if ("remote_reason" in seatObj && seatObj["remote_reason"] !== undefined) return false;
  const dev = seatObj["device_name"];
  if (dev === null) return false;
  if (typeof dev === "string" && dev !== "") {
    return typeof localDevice === "string" && localDevice !== "" && dev === localDevice;
  }
  return true;
}

/**
 * Returns true if the seat is marked archived (`signals.archived === true`).
 * @param {StateObject | null | undefined} obj
 * @returns {boolean}
 */
export function isArchivedSeat(obj) {
  if (obj === null || obj === undefined) return false;
  const sig = /** @type {Record<string, unknown> | undefined} */ (obj["signals"]);
  return sig?.["archived"] === true;
}

/**
 * Limits for a seat's or line's `title` and `about` (spec §4.14, decision 0057/0058).
 */
export const SEAT_TITLE_MAX = { chars: 64, bytes: 256 };
export const SEAT_ABOUT_MAX = { chars: 500, bytes: 2048 };

const DESC_BLANK_RE = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]*$/u;
const DESC_CHAR_UNSEEN_RE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]$/u;
const UTF8_ENCODER = new TextEncoder();

/**
 * Validates `title` or `about` identically to `src/protocol/description.ts` (`describeProblem`),
 * written without regex set-notation flags so older browser engines parse the script cleanly.
 * Returns `null` when valid, or the plain-English problem string when invalid.
 * @param {"title" | "about"} what
 * @param {string} value
 * @returns {string | null}
 */
export function validateDescriptionField(what, value) {
  const max = what === "title" ? SEAT_TITLE_MAX : SEAT_ABOUT_MAX;
  if (DESC_BLANK_RE.test(value)) return "Write something, or leave it empty to clear it.";
  if ([...value].length > max.chars || UTF8_ENCODER.encode(value).length > max.bytes) {
    return `${what} is at most ${max.chars} characters and ${max.bytes} bytes`;
  }
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x200c || code === 0x200d || code === 0xfe0e || code === 0xfe0f) continue;
    if ((code >= 0xd800 && code <= 0xdfff) || DESC_CHAR_UNSEEN_RE.test(ch)) {
      return `${what} is one line, without control characters and characters that cannot be seen`;
    }
  }
  return null;
}

/**
 * Extracts a seat's structured display metadata (decision 0057, spec §4.13/§4.14):
 * - `title` & `about` (plus `title_by` / `about_by`) apply across all of the user's computers.
 * - When `title` is unset (`null`), a distinct `session_name` is exposed ONLY on this computer
 *   (`!isRemote`) and marked `kind: "session"` so callers label it explicitly as the session's name.
 * @param {StateObject | null | undefined} obj
 * @param {string} [seatName]
 * @param {string | null} [localDevice]
 * @returns {{
 *   seat: string,
 *   title: string | null,
 *   titleBy: "person" | "session" | null,
 *   about: string | null,
 *   aboutBy: "person" | "session" | null,
 *   sessionName: string | null,
 *   kind: "title" | "session" | "seat",
 *   isRemote: boolean,
 * }}
 */
export function seatDisplayInfo(obj, seatName, localDevice = null) {
  const seat = (seatName ?? str(obj?.["seat"]) ?? "").trim();
  if (obj === null || obj === undefined) {
    return {
      seat,
      title: null,
      titleBy: null,
      about: null,
      aboutBy: null,
      sessionName: null,
      kind: "seat",
      isRemote: false,
    };
  }
  const dev = str(obj["device_name"]);
  const isRemote =
    dev !== null && typeof localDevice === "string" && localDevice !== "" && dev !== localDevice;

  const rawTitle = typeof obj["title"] === "string" ? obj["title"] : null;
  const validTitle =
    rawTitle !== null && validateDescriptionField("title", rawTitle) === null
      ? visible(rawTitle)
      : null;
  const titleBy =
    validTitle !== null && (obj["title_by"] === "person" || obj["title_by"] === "session")
      ? obj["title_by"]
      : null;

  const rawAbout = typeof obj["about"] === "string" ? obj["about"] : null;
  const validAbout =
    rawAbout !== null && validateDescriptionField("about", rawAbout) === null
      ? visible(rawAbout)
      : null;
  const aboutBy =
    validAbout !== null && (obj["about_by"] === "person" || obj["about_by"] === "session")
      ? obj["about_by"]
      : null;

  /** @type {string | null} */
  let sessionName = null;
  if (validTitle === null && !isRemote) {
    const rawSess = str(obj["session_name"])?.trim() ?? "";
    if (rawSess !== "") {
      const lowRaw = rawSess.toLowerCase();
      const lowSeat = seat.toLowerCase();
      if (seat === "" || (lowRaw !== lowSeat && !lowRaw.endsWith(`:${lowSeat}`))) {
        sessionName = visible(rawSess);
      }
    }
  }

  return {
    seat,
    title: validTitle,
    titleBy,
    about: validAbout,
    aboutBy,
    sessionName,
    kind: validTitle !== null ? "title" : sessionName !== null ? "session" : "seat",
    isRemote,
  };
}

/**
 * Formats a seat's paired display heading so `@<seat>` ALWAYS appears alongside a seat's name,
 * external text is visibly quoted, and local `session_name` fallback is explicitly labeled as a
 * session name (decision 0057 §1 & §2).
 * @param {StateObject | null | undefined} obj
 * @param {string} seatName
 * @param {string | null} [localDevice]
 * @returns {string}
 */
export function formatSeatHeading(obj, seatName, localDevice = null) {
  const info = seatDisplayInfo(obj, seatName, localDevice);
  const cleanSeat = visible(seatName);
  if (info.kind === "title" && info.title !== null) {
    return `${quoted(info.title)} (@${cleanSeat})`;
  }
  if (info.kind === "session" && info.sessionName !== null) {
    return `@${cleanSeat} · session ${quoted(info.sessionName)}`;
  }
  return `@${cleanSeat}`;
}

/**
 * Formats a seat with its `@<seat>` address first, then its quoted `title` or local `session_name`
 * (`@api "Interface"` / `@api · session "Draft"` / `@api`), so a long name never pushes the
 * address out of sight where a person chooses whom to write to ("New message", Threads).
 * @param {StateObject | null | undefined} obj
 * @param {string} seatName
 * @param {string | null} [localDevice]
 * @returns {string}
 */
export function formatSeatAddressFirst(obj, seatName, localDevice = null) {
  const info = seatDisplayInfo(obj, seatName, localDevice);
  const cleanSeat = visible(seatName);
  if (info.kind === "title" && info.title !== null) {
    return `@${cleanSeat} ${quoted(info.title)}`;
  }
  if (info.kind === "session" && info.sessionName !== null) {
    return `@${cleanSeat} · session ${quoted(info.sessionName)}`;
  }
  return `@${cleanSeat}`;
}

/**
 * Checks whether `seatName` is the `star.hub` or holds `manage` rights in `rules`, in which case
 * `seat.rebind` from the page is refused and a terminal command is shown instead (0057 §7).
 * @param {Record<string, unknown> | null | undefined} rules
 * @param {string} seatName
 * @returns {{ protected: boolean, reason: "hub" | "manage" | null }}
 */
export function isProtectedRebindSeat(rules, seatName) {
  if (!rules || typeof rules !== "object" || !seatName) {
    return { protected: false, reason: null };
  }
  const star = /** @type {{ hub?: unknown } | undefined} */ (rules["star"]);
  if (typeof star?.hub === "string" && star.hub === seatName) {
    return { protected: true, reason: "hub" };
  }
  if (Array.isArray(rules["manage"])) {
    for (const entry of rules["manage"]) {
      const m = /** @type {{ seat?: unknown } | null | undefined} */ (entry);
      if (typeof m?.seat === "string" && m.seat === seatName) {
        return { protected: true, reason: "manage" };
      }
    }
  }
  return { protected: false, reason: null };
}

/**
 * Returns a distinct human-readable seat `title` (0057), or on this computer (`!isRemote`) a
 * distinct `session_name` fallback (ignoring empty strings, exact duplicates of `seat`, and
 * `<line>:<seat>` defaults).
 * @param {StateObject | null | undefined} obj
 * @param {string} [seatName]
 * @param {string | null} [localDevice]
 * @returns {string | null}
 */
export function seatTitle(obj, seatName, localDevice = null) {
  const info = seatDisplayInfo(obj, seatName, localDevice);
  return info.title ?? info.sessionName ?? null;
}

/**
 * Collects static rule edges (allow, deny, manage, subscribe) declared in `rules`.
 * @param {Record<string, unknown> | null} rules
 * @param {StateObject[]} seats
 * @param {StateObject[]} sources
 * @param {ReadonlySet<string>} [seenPairs] optional `"from->to"` set to mark used vs unused routes
 * @returns {StaticRuleEdge[]}
 */
export function extractStaticEdges(rules, seats, sources, seenPairs = new Set()) {
  if (rules === null) return [];
  const seatNames = new Set(seats.map((s) => String(s["seat"])));
  const sourceNames = new Set(sources.map((s) => String(s["seat"])));
  /** @type {StaticRuleEdge[]} */
  const edges = [];
  /** @type {Set<string>} */
  const dedup = new Set();

  /** @param {string} from @param {string} to @param {StaticRuleEdge["kind"]} kind @param {string} label */
  const add = (from, to, kind, label) => {
    if (from === to) return;
    if (!seatNames.has(from) && !sourceNames.has(from)) return;
    if (!seatNames.has(to)) return;
    const k = `${kind}|${from}|${to}`;
    if (dedup.has(k)) return;
    dedup.add(k);
    edges.push({ from, to, kind, label, used: seenPairs.has(`${from}->${to}`) });
  };

  /** Resolves a subject like `seat.beta` or `seat.*` to matching seat names. @param {string} subj */
  const matchSeats = (subj) => {
    const clean = subj.startsWith("seat.") ? subj.slice(5) : subj;
    if (clean === "*" || clean === ">") return [...seatNames];
    if (clean.endsWith("*")) {
      const p = clean.slice(0, -1);
      return [...seatNames].filter((n) => n.startsWith(p));
    }
    return seatNames.has(clean) ? [clean] : [];
  };

  // `manage`: [{ seat, start_stop: [...] }]
  if (Array.isArray(rules["manage"])) {
    for (const raw of rules["manage"]) {
      const m = /** @type {{ seat?: unknown, start_stop?: unknown } | undefined} */ (raw);
      const from = str(m?.seat);
      if (from === null || !Array.isArray(m?.start_stop)) continue;
      for (const target of m.start_stop) {
        if (typeof target !== "string") continue;
        for (const to of matchSeats(target)) add(from, to, "manage", "manage");
      }
    }
  }

  // §4.15 `seats`: [{ match: [...], publish?: { allow?, deny? } }]
  if (Array.isArray(rules["seats"])) {
    for (const raw of rules["seats"]) {
      const r = /** @type {Record<string, unknown> | undefined} */ (raw);
      if (r === undefined || r === null) continue;
      const matchList = r["match"];
      if (!Array.isArray(matchList)) continue;
      const actors = [...seatNames].filter((n) =>
        matchList.some((item) => {
          if (typeof item === "string") return item === n;
          if (item !== null && typeof item === "object" && !Array.isArray(item)) {
            const p = /** @type {{ prefix?: unknown }} */ (item).prefix;
            return typeof p === "string" && p !== "" && n.startsWith(p);
          }
          return false;
        }),
      );
      const pub = /** @type {{ allow?: unknown, deny?: unknown } | null | undefined} */ (
        r["publish"]
      );
      if (pub !== null && pub !== undefined && typeof pub === "object") {
        const denyTargets = new Set();
        if (Array.isArray(pub.deny)) {
          for (const t of pub.deny) {
            if (typeof t !== "string") continue;
            for (const to of matchSeats(t)) {
              denyTargets.add(to);
              for (const actor of actors) add(actor, to, "deny", "deny");
            }
          }
        }
        if (Array.isArray(pub.allow)) {
          for (const t of pub.allow) {
            if (typeof t !== "string") continue;
            for (const to of matchSeats(t)) {
              if (denyTargets.has(to)) continue;
              for (const actor of actors) add(actor, to, "allow", "allow");
            }
          }
        }
      }
    }
  }

  // §4.15 `subscriptions`: [{ seat, subject }]
  if (Array.isArray(rules["subscriptions"])) {
    for (const raw of rules["subscriptions"]) {
      const s = /** @type {{ seat?: unknown, subject?: unknown } | undefined} */ (raw);
      const actor = str(s?.seat);
      const sub = str(s?.subject);
      if (actor === null || sub === null) continue;
      for (const src of sourceNames) {
        if (sub === `t.${src}` || sub.startsWith(`t.${src}.`) || sub === "t.>" || sub === src) {
          add(src, actor, "subscribe", sub);
        }
      }
    }
  }

  // Legacy `grants`: [{ seat/source, publish/subscribe/allow/deny }]
  if (Array.isArray(rules["grants"])) {
    for (const raw of rules["grants"]) {
      const g = /** @type {Record<string, unknown> | undefined} */ (raw);
      if (g === undefined || g === null) continue;
      const actor = str(g["seat"]) ?? str(g["source"]) ?? str(g["from"]);
      if (actor === null) continue;
      const isDeny = g["effect"] === "deny" || g["action"] === "deny";
      const targets = [
        ...(Array.isArray(g["publish"]) ? g["publish"] : []),
        ...(Array.isArray(g["allow"]) ? g["allow"] : []),
        ...(Array.isArray(g["to"]) ? g["to"] : []),
      ];
      for (const t of targets) {
        if (typeof t !== "string") continue;
        for (const to of matchSeats(t)) {
          add(actor, to, isDeny ? "deny" : "allow", isDeny ? "deny" : "allow");
        }
      }
      if (Array.isArray(g["deny"])) {
        for (const t of g["deny"]) {
          if (typeof t !== "string") continue;
          for (const to of matchSeats(t)) add(actor, to, "deny", "deny");
        }
      }
      if (Array.isArray(g["subscribe"])) {
        for (const sub of g["subscribe"]) {
          if (typeof sub !== "string") continue;
          // Source -> seat subscriptions (`t.<source>` or `<source>`)
          for (const src of sourceNames) {
            if (sub === `t.${src}` || sub === "t.>" || sub === src) {
              add(src, actor, "subscribe", sub);
            }
          }
        }
      }
    }
  }

  // Top-level `deny` rules: [{ from, to }]
  if (Array.isArray(rules["deny"])) {
    for (const raw of rules["deny"]) {
      const d = /** @type {{ from?: unknown, to?: unknown } | undefined} */ (raw);
      const from = str(d?.from);
      const toRaw = str(d?.to);
      if (from === null || toRaw === null) continue;
      for (const to of matchSeats(toRaw)) add(from, to, "deny", "deny");
    }
  }

  return edges;
}

/**
 * Extracts wildcard prefixes held by a device's seats (e.g. `worker-*`, `qa-*`).
 * @param {StateObject[]} seats
 */
function devicePrefixes(seats) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const s of seats) {
    const name = String(s["seat"]);
    const m = /^([a-zA-Z]+-)\d+$/.exec(name) ?? /^([a-zA-Z]+)\d+$/.exec(name);
    if (m === null) continue;
    const pat = `${m[1]}*`;
    counts.set(pat, (counts.get(pat) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .map(([pat, n]) => `${pat} (${n})`)
    .sort();
}

/**
 * The line's static topology shape: star (when `rules.star.hub` exists) or mesh (no hub).
 * @param {Iterable<StateObject>} objects the line's state objects
 * @param {Record<string, unknown> | null} rules rules.show's rules (null: none usable)
 * @param {string} localDevice what to call this device
 * @param {ReadonlySet<string>} [seenPairs] optional `"from->to"` pairs seen in log (marks unused allowed edges dashed)
 * @returns {Topology}
 */
export function topology(objects, rules, localDevice, seenPairs = new Set()) {
  const all = [...objects];
  const seats = all.filter(isSeat);
  const sources = all.filter((o) => !isSeat(o)).sort(byName);
  const star = /** @type {{ hub?: unknown } | undefined} */ (rules?.["star"]);
  const hubName = str(star?.hub);
  const managers = new Set(
    (Array.isArray(rules?.["manage"]) ? /** @type {unknown[]} */ (rules["manage"]) : [])
      .map((m) => str(/** @type {{ seat?: unknown }} */ (m)?.seat))
      .filter((s) => s !== null),
  );
  const hubObj = hubName === null ? null : (seats.find((s) => s["seat"] === hubName) ?? null);
  const deviceOf = (/** @type {StateObject} */ o) => str(o["device_name"]) ?? localDevice;
  const users = new Set(seats.map((s) => str(s["user"])).filter((u) => u !== null));
  const team = users.size > 1;

  /** @type {Map<string, Person>} */
  const people = new Map();
  for (const s of seats) {
    if (s["seat"] === hubName) continue;
    const user = team ? (str(s["user"]) ?? "(unknown)") : null;
    const pk = user ?? "";
    let person = people.get(pk);
    if (person === undefined) {
      person = { user, devices: [] };
      people.set(pk, person);
    }
    const name = deviceOf(s);
    let device = person.devices.find((d) => d.name === name);
    if (device === undefined) {
      device = {
        name,
        local: str(s["device_name"]) === null,
        user,
        key: `${pk}|${name}`,
        seats: [],
        prefixes: [],
      };
      person.devices.push(device);
    }
    device.seats.push(s);
  }
  // In star mode, keep the hub's own device visible even when the hub is its only seat there.
  if (hubObj !== null) {
    const user = team ? (str(hubObj["user"]) ?? "(unknown)") : null;
    const pk = user ?? "";
    const person = people.get(pk) ?? { user, devices: [] };
    people.set(pk, person);
    const name = deviceOf(hubObj);
    if (!person.devices.some((d) => d.name === name)) {
      person.devices.push({
        name,
        local: str(hubObj["device_name"]) === null,
        user,
        key: `${pk}|${name}`,
        seats: [],
        prefixes: [],
      });
    }
  }
  const ordered = [...people.values()];
  for (const p of ordered) {
    p.devices.sort((a, b) => Number(b.local) - Number(a.local) || a.name.localeCompare(b.name));
    for (const d of p.devices) {
      d.seats.sort(byName);
      d.prefixes = devicePrefixes(d.seats);
    }
  }
  ordered.sort(
    (a, b) =>
      Number(b.devices.some((d) => d.local)) - Number(a.devices.some((d) => d.local)) ||
      String(a.user).localeCompare(String(b.user)),
  );
  return {
    mode: hubName === null ? "mesh" : "star",
    hub:
      hubName === null
        ? null
        : { name: hubName, obj: hubObj, device: hubObj === null ? null : deviceOf(hubObj) },
    team,
    people: ordered,
    sources,
    managers,
    staticEdges: extractStaticEdges(rules, seats, sources, seenPairs),
    seats: seats.length,
  };
}

/** @param {StateObject} a @param {StateObject} b */
function byName(a, b) {
  return String(a["seat"]).localeCompare(String(b["seat"]));
}

/** Columns of seat nodes in a frame of `n` seats. @param {number} n */
export function columns(n) {
  if (n <= 1) return 1;
  if (n <= 4) return 2;
  return 3;
}

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} Box
 * @typedef {Box & { obj: StateObject, name: string, device: string, key: string }} SeatBox
 * @typedef {Box & { name: string, local: boolean, user: string | null, key: string,
 *   seats: SeatBox[], prefixes: string[] }} FrameBox
 * @typedef {Box & { user: string }} BandBox
 * @typedef {{ from: string, to: string, kind: StaticRuleEdge["kind"], label: string,
 *   used: boolean, d: string, mx: number, my: number }} RuleLine
 * @typedef {{ width: number, height: number, mode: "star" | "mesh",
 *   hub: (Box & { name: string, obj: StateObject | null, device: string | null }) | null,
 *   busY: number, frames: FrameBox[], bands: BandBox[],
 *   sources: (Box & { obj: StateObject, name: string })[],
 *   trunks: { key: string, d: string }[], feeds: { name: string, d: string }[],
 *   ruleLines: RuleLine[] }} Layout
 */

/**
 * Computes static topology geometry for a stage `width` wide.
 * Star lines lay out the hub + static bus; mesh lines omit the hub bus and draw static rule edges.
 * @param {Topology} topo
 * @param {number} width
 * @returns {Layout}
 */
export function layout(topo, width) {
  let W = Math.max(Math.round(width), 760);
  let inner = W - PAD * 2;

  /** @type {{ w: number, h: number, place: (x: number, y: number) => void }[]} */
  const blocks = [];
  /** @type {FrameBox[]} */
  const frames = [];
  /** @type {BandBox[]} */
  const bands = [];

  const cellGap = topo.mode === "mesh" && topo.staticEdges.length > 0 ? 64 : GAP;

  /** @param {Device} d */
  const frameSize = (d) => {
    const n = d.seats.length;
    const c = columns(n);
    const rows = Math.max(1, Math.ceil(n / c));
    return {
      w: FRAME_PAD * 2 + c * NODE_W + (c - 1) * cellGap,
      h: FRAME_HEAD + FRAME_PAD + rows * NODE_H + (rows - 1) * cellGap + FRAME_PAD,
      c,
    };
  };
  /** @param {Device} d @param {number} x @param {number} y */
  const placeFrame = (d, x, y) => {
    const { w, h, c } = frameSize(d);
    const seats = d.seats.map((obj, i) => ({
      x: x + FRAME_PAD + (i % c) * (NODE_W + cellGap),
      y: y + FRAME_HEAD + FRAME_PAD + Math.floor(i / c) * (NODE_H + cellGap),
      w: NODE_W,
      h: NODE_H,
      obj,
      name: String(obj["seat"]),
      device: d.name,
      key: d.key,
    }));
    frames.push({
      x,
      y,
      w,
      h,
      name: d.name,
      local: d.local,
      user: d.user,
      key: d.key,
      seats,
      prefixes: d.prefixes,
    });
  };

  for (const p of topo.people) {
    if (topo.team) {
      const sizes = p.devices.map(frameSize);
      const w = BAND_PAD * 2 + sizes.reduce((a, s) => a + s.w, 0) + (sizes.length - 1) * 18;
      const h = BAND_HEAD + Math.max(...sizes.map((s) => s.h)) + BAND_PAD;
      blocks.push({
        w,
        h,
        place: (x, y) => {
          bands.push({ x, y, w, h, user: String(p.user) });
          let fx = x + BAND_PAD;
          p.devices.forEach((d, i) => {
            placeFrame(d, fx, y + BAND_HEAD);
            fx += (sizes[i]?.w ?? 0) + 18;
          });
        },
      });
    } else {
      for (const d of p.devices) {
        const { w, h } = frameSize(d);
        blocks.push({ w, h, place: (x, y) => placeFrame(d, x, y) });
      }
    }
  }

  const natural = blocks.reduce((a, b) => a + b.w, 0) + (blocks.length - 1) * BLOCK_GAP + PAD * 2;
  if (natural > W && natural <= W * FIT_STRETCH) {
    W = natural;
    inner = W - PAD * 2;
  }

  const starHub = topo.mode === "star" ? topo.hub : null;
  const isStar = starHub !== null;
  const hub =
    starHub !== null
      ? {
          x: Math.round(W / 2 - HUB_W / 2),
          y: PAD + 6,
          w: HUB_W,
          h: HUB_H,
          name: starHub.name,
          obj: starHub.obj,
          device: starHub.device,
        }
      : null;

  const sources = topo.sources.map((obj, i) => ({
    x: isStar ? PAD : PAD + i * (SOURCE_W + 14),
    y: isStar ? PAD + 6 + i * (SOURCE_H + 10) : PAD + 6,
    w: SOURCE_W,
    h: SOURCE_H,
    obj,
    name: String(obj["seat"]),
  }));

  const feeds =
    hub === null
      ? []
      : sources.map((s) => {
          const sx = s.x + s.w;
          const sy = s.y + s.h / 2;
          const tx = hub.x;
          const ty = hub.y + hub.h / 2;
          const mx = Math.round((sx + tx) / 2);
          return { name: s.name, d: `M${sx} ${sy} H${mx} V${ty} H${tx}` };
        });

  const sourcesBottom = sources.length === 0 ? 0 : Math.max(...sources.map((s) => s.y + s.h));
  const busY =
    hub !== null
      ? Math.max(hub.y + hub.h, sourcesBottom) + 40
      : Math.max(PAD + 36, sourcesBottom + (sources.length > 0 ? 28 : 0));

  // Pack device/person blocks into centred rows.
  /** @type {(typeof blocks)[]} */
  const rows = [];
  let row = /** @type {typeof blocks} */ ([]);
  let used = 0;
  for (const b of blocks) {
    if (row.length > 0 && used + BLOCK_GAP + b.w > inner) {
      rows.push(row);
      row = [];
      used = 0;
    }
    used += (row.length > 0 ? BLOCK_GAP : 0) + b.w;
    row.push(b);
  }
  if (row.length > 0) rows.push(row);

  let y = busY + (hub !== null ? 34 : 16);
  /** @type {number[]} */
  const rowTops = [];
  for (const r of rows) {
    const total = r.reduce((a, b) => a + b.w, 0) + (r.length - 1) * BLOCK_GAP;
    let x = Math.round(PAD + Math.max(0, (inner - total) / 2));
    rowTops.push(y);
    for (const b of r) {
      b.place(x, y);
      x += b.w + BLOCK_GAP;
    }
    y += Math.max(...r.map((b) => b.h)) + 40;
  }
  const height = Math.max(y - 8, busY + 120);

  // Star trunks: ONLY drawn when `star.hub` exists.
  /** @type {{ key: string, d: string }[]} */
  const trunks = [];
  if (hub !== null) {
    const hx = hub.x + hub.w / 2;
    const hy = hub.y + hub.h;
    const firstTop = rowTops[0] ?? busY + 34;
    /** @param {Box} b */
    const drop = (b) => {
      const bx = Math.round(b.x + b.w / 2);
      if (b.y <= firstTop + 1) return `M${hx} ${hy} V${busY} H${bx} V${b.y}`;
      return `M${hx} ${hy} V${busY} H${PAD / 2} V${b.y - 20} H${bx} V${b.y}`;
    };
    if (topo.team) {
      for (const b of bands) {
        const inside = frames.filter(
          (f) => f.y === b.y + BAND_HEAD && f.x > b.x && f.x < b.x + b.w,
        );
        const pk = inside[0]?.user ?? "";
        trunks.push({ key: `band:${pk}`, d: drop(b) });
        const by = b.y + BAND_HEAD - 9;
        const bx = Math.round(b.x + b.w / 2);
        for (const f of inside) {
          const fx = Math.round(f.x + f.w / 2);
          trunks.push({ key: f.key, d: `M${bx} ${b.y} V${by} H${fx} V${f.y}` });
        }
      }
    } else {
      for (const f of frames) trunks.push({ key: f.key, d: drop(f) });
    }
  }

  // Static rule edges (primarily mesh mode, plus explicit deny/manage annotations).
  // Routed cleanly from perimeter anchor points with signed arc offsets so opposite edges never
  // stack on top of each other and curves stay clear of card body text.
  /** @type {Map<string, Box>} */
  const boxOf = new Map();
  if (hub !== null) boxOf.set(hub.name, hub);
  for (const s of sources) boxOf.set(s.name, s);
  for (const f of frames) for (const seat of f.seats) boxOf.set(seat.name, seat);

  /** @param {Box} a @param {Box} b @param {number} laneOffset */
  const edgeAnchor = (a, b, laneOffset) => {
    const acx = a.x + a.w / 2;
    const acy = a.y + a.h / 2;
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    const dx = bcx - acx;
    const dy = bcy - acy;
    if (Math.abs(dx) >= Math.abs(dy)) {
      const right = dx >= 0;
      const sx = right ? a.x + a.w : a.x;
      const tx = right ? b.x : b.x + b.w;
      const sy = Math.max(a.y + 12, Math.min(a.y + a.h - 12, acy + laneOffset * 12));
      const ty = Math.max(b.y + 12, Math.min(b.y + b.h - 12, bcy + laneOffset * 12));
      const mx = Math.round((sx + tx) / 2);
      const my = Math.round((sy + ty) / 2 + laneOffset * 26);
      return {
        sx: Math.round(sx),
        sy: Math.round(sy),
        tx: Math.round(tx),
        ty: Math.round(ty),
        mx,
        my,
      };
    }
    const down = dy >= 0;
    const sy = down ? a.y + a.h : a.y;
    const ty = down ? b.y : b.y + b.h;
    const sx = Math.max(a.x + 18, Math.min(a.x + a.w - 18, acx + laneOffset * 18));
    const tx = Math.max(b.x + 18, Math.min(b.x + b.w - 18, bcx + laneOffset * 18));
    const mx = Math.round((sx + tx) / 2 + laneOffset * 30);
    const my = Math.round((sy + ty) / 2);
    return {
      sx: Math.round(sx),
      sy: Math.round(sy),
      tx: Math.round(tx),
      ty: Math.round(ty),
      mx,
      my,
    };
  };

  /** @type {RuleLine[]} */
  const ruleLines = [];
  const edgesToDraw =
    hub === null
      ? topo.staticEdges
      : topo.staticEdges.filter((e) => e.kind === "deny" || e.kind === "manage");
  /** @type {Map<string, number>} counts unordered pairs so bidirectional edges split symmetrically */
  const pairTotals = new Map();
  for (const edge of edgesToDraw) {
    const pk = [edge.from, edge.to].sort().join("|");
    pairTotals.set(pk, (pairTotals.get(pk) ?? 0) + 1);
  }
  /** @type {Map<string, number>} */
  const pairSeen = new Map();
  for (const edge of edgesToDraw) {
    const a = boxOf.get(edge.from);
    const b = boxOf.get(edge.to);
    if (a === undefined || b === undefined) continue;
    const pk = [edge.from, edge.to].sort().join("|");
    const total = pairTotals.get(pk) ?? 1;
    const slot = pairSeen.get(pk) ?? 0;
    pairSeen.set(pk, slot + 1);
    const laneOffset = total === 1 ? 0 : slot - (total - 1) / 2;
    const pt = edgeAnchor(a, b, laneOffset);
    // Label sits at the exact midpoint of the quadratic Bézier: 0.25*P0 + 0.5*C + 0.25*P1.
    const lx = Math.round(0.25 * pt.sx + 0.5 * pt.mx + 0.25 * pt.tx);
    const ly = Math.round(0.25 * pt.sy + 0.5 * pt.my + 0.25 * pt.ty);
    ruleLines.push({
      ...edge,
      d: `M${pt.sx} ${pt.sy} Q${pt.mx} ${pt.my} ${pt.tx} ${pt.ty}`,
      mx: lx,
      my: ly,
    });
  }

  return {
    width: W,
    height,
    mode: topo.mode,
    hub,
    busY,
    frames,
    bands,
    sources,
    trunks,
    feeds,
    ruleLines,
  };
}

/** The visual state of a seat or source: one of a few classes the stylesheet knows. */
export function stateClass(/** @type {unknown} */ state) {
  switch (state) {
    case "idle":
    case "working":
    case "blocked":
    case "starting":
    case "stopped":
    case "failed":
    case "connected":
    case "disconnected":
      return String(state);
    case "start_failed":
      return "failed";
    case "running":
      return "working";
    default:
      return "unknown";
  }
}

/**
 * The second and third lines of a seat node, as text.
 * @param {StateObject} o
 */
export function seatLines(o) {
  const host = str(o["host"]) ?? "-";
  const account = str(o["account_label"]) ?? str(o["account"]);
  const sub = account === null ? host : `${host} · ${account}`;
  /** @type {string[]} */
  const bits = [];
  if (o["state"] === "blocked") {
    const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
    return {
      sub: str(o["waiting_for"]) ?? "needs a person",
      meta: `needs you · ${str(attention?.kind) ?? "blocked"}`,
    };
  }
  if (o["state"] === "unknown") bits.push(str(o["remote_reason"]) ?? "state unknown");
  else {
    const queued = Number(o["undelivered"] ?? 0) + Number(o["unconfirmed"] ?? 0);
    if (queued > 0) bits.push(`${queued} queued`);
    const reading = contextReading(o);
    if (reading !== null) bits.push(`context ${reading.shortLabel}`);
    if (bits.length === 0) bits.push(o["instance"] === null ? "not running" : "ready");
  }
  return { sub, meta: bits.join(" · ") };
}

/**
 * How much of its context the seat has used (0..1), strictly from the local process's
 * `SeatSignals.context` (`state === "known"` -> `used_percent`).
 * Returns `null` when `context.state !== "known"` or unreported.
 * @param {StateObject} o
 */
export function context(o) {
  const signals =
    /** @type {{ context?: { state?: unknown, used_percent?: unknown } } | undefined} */ (
      o["signals"]
    );
  const ctxObj = signals?.context;
  if (
    ctxObj !== undefined &&
    ctxObj !== null &&
    typeof ctxObj === "object" &&
    ctxObj.state === "known" &&
    typeof ctxObj.used_percent === "number" &&
    Number.isFinite(ctxObj.used_percent) &&
    ctxObj.used_percent >= 0
  ) {
    return Math.min(ctxObj.used_percent / 100, 1);
  }
  return null;
}

/**
 * Normalizes an explicit priority token (`P0` / `P1` / `P2`) or leading `[P0]`/`[P1]`/`[P2]` tag.
 * Strictly explicit: never guesses priority from arbitrary prose.
 * @param {unknown} raw
 * @returns {"P0" | "P1" | "P2" | null}
 */
export function normalizePriority(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const exact = /^(P[012])$/i.exec(trimmed);
  if (exact !== null) return /** @type {"P0" | "P1" | "P2"} */ (String(exact[1]).toUpperCase());
  const tag = /^\[(P[012])(?:\s|\]|:|-)/i.exec(trimmed);
  if (tag !== null) return /** @type {"P0" | "P1" | "P2"} */ (String(tag[1]).toUpperCase());
  return null;
}

/**
 * Rounds a 0..100 percentage down to a whole integer for display without ever rounding a
 * sub-100 reading (e.g. `99.6`) up to `100`. Only readings `>= 100` return `100`.
 * @param {number} rawPercent
 * @returns {number}
 */
export function floorSubHundredPercent(rawPercent) {
  const clamped = Math.max(0, Math.min(100, rawPercent));
  if (clamped >= 100) return 100;
  return Math.min(99, Math.floor(clamped + 1e-9));
}

/**
 * 3-tier Context Window Health grading derived honestly from 0038 `context_window.used_percentage`.
 * Returns `null` when context usage is unreported.
 * @param {StateObject | number | null | undefined} input
 * @returns {{ pct: number, ratio: number, tier: "healthy" | "warm" | "critical", label: string } | null}
 */
export function contextHealth(input) {
  let ratio = null;
  if (typeof input === "number" && Number.isFinite(input) && input >= 0) {
    ratio = Math.min(input > 1 ? input / 100 : input, 1);
  } else if (input !== null && input !== undefined && typeof input === "object") {
    ratio = context(input);
  }
  if (ratio === null) return null;
  const pct = floorSubHundredPercent(ratio * 100);
  if (pct >= 82) return { pct, ratio, tier: "critical", label: "critical" };
  if (pct >= 65) return { pct, ratio, tier: "warm", label: "warm" };
  return { pct, ratio, tier: "healthy", label: "healthy" };
}

/**
 * Formats a non-negative token count as a compact unitless number (`"850"`, `"1.3k"`, `"128k"`, `"1M"`).
 * @param {number} tokens
 * @returns {string}
 */
export function formatCompactTokens(tokens) {
  if (!Number.isFinite(tokens) || tokens < 0) return "0";
  const n = Math.floor(tokens);
  if (n < 1_000) return String(n);
  if (n < 9_950) {
    const tenths = Math.round(n / 100);
    return tenths % 10 === 0 ? `${tenths / 10}k` : `${(tenths / 10).toFixed(1)}k`;
  }
  if (n < 999_500) {
    return `${Math.round(n / 1_000)}k`;
  }
  if (n < 9_950_000) {
    const tenths = Math.round(n / 100_000);
    return tenths % 10 === 0 ? `${tenths / 10}M` : `${(tenths / 10).toFixed(1)}M`;
  }
  return `${Math.round(n / 1_000_000)}M`;
}

/**
 * Formats a non-negative token count with unit (`"850 tok"`, `"128k tok"`, `"1M tok"`).
 * @param {number} tokens
 * @returns {string}
 */
export function formatContextTokens(tokens) {
  return `${formatCompactTokens(tokens)} tok`;
}

/**
 * Measured prompt token count from `SeatSignals.context` when present (`state === "known"` with
 * `used_tokens`, or `state === "unknown"` with `reason === "no_window_size"` and `used_tokens`).
 * Never derives or guesses a window denominator (spec §4.7, decision 0033).
 * @param {StateObject | null | undefined} o
 * @returns {number | null}
 */
export function contextTokens(o) {
  if (o === null || o === undefined || typeof o !== "object") return null;
  const signals =
    /** @type {{ context?: { state?: unknown, reason?: unknown, used_tokens?: unknown } } | undefined} */ (
      o["signals"]
    );
  const ctxObj = signals?.context;
  if (ctxObj === undefined || ctxObj === null || typeof ctxObj !== "object") return null;
  if (
    ctxObj.state !== "known" &&
    !(ctxObj.state === "unknown" && ctxObj.reason === "no_window_size")
  ) {
    return null;
  }
  if (
    typeof ctxObj.used_tokens === "number" &&
    Number.isFinite(ctxObj.used_tokens) &&
    ctxObj.used_tokens >= 0
  ) {
    return Math.floor(ctxObj.used_tokens);
  }
  return null;
}

/**
 * Unified honest reading of `SeatSignals.context`:
 * - `"known"`: host reported both percentage and `window_tokens` (optional `used_tokens`).
 * - `"tokens_only"`: host reported measured `used_tokens` without `window_tokens`
 *   (`state === "unknown"`, `reason === "no_window_size"`), shown as token count without a bar.
 * - `null`: unreported or unreadable.
 * @param {StateObject | null | undefined} o
 * @returns {
 *   | {
 *       kind: "known",
 *       pct: number,
 *       ratio: number,
 *       tier: "healthy" | "warm" | "critical",
 *       label: string,
 *       usedTokens: number | null,
 *       windowTokens: number | null,
 *       shortLabel: string,
 *       detailLabel: string,
 *     }
 *   | {
 *       kind: "tokens_only",
 *       pct: null,
 *       ratio: null,
 *       tier: null,
 *       label: "measured",
 *       usedTokens: number,
 *       windowTokens: null,
 *       shortLabel: string,
 *       detailLabel: string,
 *     }
 *   | null
 * }
 */
export function contextReading(o) {
  if (o === null || o === undefined || typeof o !== "object") return null;
  const signals =
    /** @type {{ context?: { state?: unknown, reason?: unknown, used_percent?: unknown, window_tokens?: unknown, used_tokens?: unknown } } | undefined} */ (
      o["signals"]
    );
  const ctxObj = signals?.context;
  if (ctxObj === undefined || ctxObj === null || typeof ctxObj !== "object") return null;
  const health = contextHealth(o);
  if (health !== null) {
    const windowTokens =
      typeof ctxObj.window_tokens === "number" &&
      Number.isFinite(ctxObj.window_tokens) &&
      ctxObj.window_tokens > 0
        ? Math.floor(ctxObj.window_tokens)
        : null;
    const usedTokens = contextTokens(o);
    const shortLabel = `${health.pct}%`;
    const detailLabel =
      usedTokens !== null && windowTokens !== null
        ? `${health.pct}% (${formatCompactTokens(usedTokens)} / ${formatCompactTokens(windowTokens)} tok)`
        : windowTokens !== null
          ? `${health.pct}% of ${formatContextTokens(windowTokens)}`
          : shortLabel;
    return {
      kind: "known",
      pct: health.pct,
      ratio: health.ratio,
      tier: health.tier,
      label: health.label,
      usedTokens,
      windowTokens,
      shortLabel,
      detailLabel,
    };
  }
  const onlyTokens = contextTokens(o);
  if (onlyTokens !== null) {
    const shortLabel = formatContextTokens(onlyTokens);
    return {
      kind: "tokens_only",
      pct: null,
      ratio: null,
      tier: null,
      label: "measured",
      usedTokens: onlyTokens,
      windowTokens: null,
      shortLabel,
      detailLabel: `${shortLabel} (window size not reported)`,
    };
  }
  return null;
}

/**
 * Host runtime capabilities derived strictly from the seat's state object and `local.status.adapters`
 * (spec §4.14 `hello` & `local.status`, issue #704) — never from hardcoded host names.
 * @param {StateObject | undefined} o
 * @param {readonly unknown[] | null | undefined} [adapters]
 * @returns {{
 *   host: string,
 *   canAttach: boolean,
 *   canOpen: boolean,
 *   canSteerNow: boolean,
 *   supportsTranscript: boolean,
 *   defaultAccountExplicit: boolean,
 *   singleAccount: boolean,
 *   permissionModes: string[],
 *   skipPermissionModes: string[],
 *   sessionPermissionModes: string[],
 *   defaultPermissionMode: string | null,
 * }}
 */
export function hostCapabilities(o, adapters = []) {
  const host = typeof o?.["host"] === "string" && o["host"] !== "" ? o["host"] : "";
  const adRaw = Array.isArray(adapters)
    ? adapters.find(
        (a) =>
          a !== null &&
          typeof a === "object" &&
          /** @type {Record<string, unknown>} */ (a)["host"] === host,
      )
    : undefined;
  const ad =
    adRaw !== undefined && adRaw !== null && typeof adRaw === "object"
      ? /** @type {Record<string, unknown>} */ (adRaw)
      : null;

  /** @param {unknown} v @returns {string[]} */
  const listOf = (v) =>
    Array.isArray(v) ? v.filter((x) => typeof x === "string" && x !== "") : [];

  const isRemote =
    o !== undefined && o !== null && ("remote_reason" in o || o["device_name"] === null);
  const hasExplicitAttach =
    (typeof o?.["attach"] === "object" && o["attach"] !== null) ||
    (Array.isArray(o?.["attach_argv"]) && o["attach_argv"].length > 0);
  const explicitNoAttach =
    o !== undefined &&
    o !== null &&
    (isRemote ||
      ("attach" in o && o["attach"] === null) ||
      ("attach_argv" in o && o["attach_argv"] === null));
  const adapterAttachCmd =
    ad !== null && Array.isArray(ad["attach_command"]) ? listOf(ad["attach_command"]) : null;
  const adapterHasAttach =
    ad !== null && "attach_command" in ad
      ? adapterAttachCmd !== null && adapterAttachCmd.length > 0
      : null;

  const hasExplicitOpen = typeof o?.["open"] === "object" && o["open"] !== null;
  const explicitNoOpen = o !== undefined && o !== null && "open" in o && o["open"] === null;
  const adapterOpenCmd =
    ad !== null && Array.isArray(ad["open_command"]) ? listOf(ad["open_command"]) : null;
  const adapterHasOpen =
    ad !== null && "open_command" in ad
      ? adapterOpenCmd !== null && adapterOpenCmd.length > 0
      : null;

  const canAttach = hasExplicitAttach
    ? true
    : explicitNoAttach
      ? false
      : adapterHasAttach !== null
        ? adapterHasAttach
        : o !== undefined && o !== null;

  const canOpen = hasExplicitOpen
    ? true
    : explicitNoOpen
      ? false
      : adapterHasOpen !== null
        ? adapterHasOpen
        : false;

  const seatCaps =
    o?.["capabilities"] !== null && typeof o?.["capabilities"] === "object"
      ? /** @type {Record<string, unknown>} */ (o["capabilities"])
      : null;
  const adCaps =
    ad?.["default_capabilities"] !== null && typeof ad?.["default_capabilities"] === "object"
      ? /** @type {Record<string, unknown>} */ (ad["default_capabilities"])
      : null;
  const pushModes = Array.isArray(seatCaps?.["push"])
    ? listOf(seatCaps["push"])
    : Array.isArray(adCaps?.["push"])
      ? listOf(adCaps["push"])
      : null;
  const canSteerNow = pushModes !== null ? pushModes.includes("now") : true;

  const supportsTranscript =
    ad !== null && typeof ad["transcript"] === "boolean" ? ad["transcript"] : true;

  return {
    host,
    canAttach,
    canOpen,
    canSteerNow,
    supportsTranscript,
    defaultAccountExplicit: ad?.["default_account"] === "explicit",
    singleAccount: ad?.["accounts"] === "single",
    permissionModes: ad !== null ? listOf(ad["permission_modes"]) : [],
    skipPermissionModes: ad !== null ? listOf(ad["skip_permission_modes"]) : [],
    sessionPermissionModes: ad !== null ? listOf(ad["session_permission_modes"]) : [],
    defaultPermissionMode:
      typeof ad?.["default_permission_mode"] === "string" && ad["default_permission_mode"] !== ""
        ? ad["default_permission_mode"]
        : null,
  };
}

/**
 * @typedef {{ id: string, label: string, desc: string, recommended: boolean, target_route?: string | null, action_scope?: string | null }} DecisionOption
 * @typedef {{
 *   kind: "permission" | "question" | "other",
 *   tool: string | null,
 *   toolUseId: string | null,
 *   title: string | null,
 *   text: string | null,
 *   detail: string | null,
 *   priority: "P0" | "P1" | "P2" | null,
 *   ref: string | null,
 *   url: string | null,
 *   options: string[],
 *   optionItems: DecisionOption[],
 * }} SeatQuestion
 */

/**
 * Extracts structured adapter question/approval signal (`#373`, `#389`, `#391`, `0034`) alongside
 * legacy `attention` / `waiting_for` fields. Accepts both plain `string[]` options and structured
 * multi-option objects (`{ id, label, desc, recommended }`) for high-context human approvals.
 * @param {StateObject | undefined} o
 * @returns {SeatQuestion | null}
 */
export function seatQuestion(o) {
  if (o === undefined) return null;
  const signals = /** @type {{ question?: Record<string, unknown> | null } | undefined} */ (
    o["signals"]
  );
  const q = signals?.question;
  if (q !== null && q !== undefined && typeof q === "object") {
    const k =
      q["kind"] === "permission" ? "permission" : q["kind"] === "question" ? "question" : "other";
    const tool = str(q["tool"]);
    const toolUseId = str(q["tool_use_id"]);
    const title = str(q["title"]);
    const text = str(q["text"]) ?? title ?? str(o["waiting_for"]);
    const detail = str(q["detail"]);
    const ref = str(q["ref"]);
    const url = str(q["url"]);
    const priority =
      normalizePriority(q["priority"]) ?? normalizePriority(title) ?? normalizePriority(text);
    /** @type {string[]} */
    const options = [];
    /** @type {DecisionOption[]} */
    const optionItems = [];
    if (Array.isArray(q["options"])) {
      q["options"].forEach((rawOpt, idx) => {
        if (typeof rawOpt === "string" && rawOpt.trim() !== "") {
          const lbl = rawOpt.trim();
          options.push(lbl);
          optionItems.push({ id: `opt_${idx}`, label: lbl, desc: "", recommended: false });
        } else if (rawOpt !== null && typeof rawOpt === "object") {
          const ro = /** @type {Record<string, unknown>} */ (rawOpt);
          const lbl = str(ro["label"]) ?? str(ro["title"]) ?? str(ro["id"]);
          if (lbl !== null) {
            options.push(lbl);
            optionItems.push({
              id: str(ro["id"]) ?? `opt_${idx}`,
              label: lbl,
              desc: str(ro["desc"]) ?? str(ro["description"]) ?? "",
              recommended: Boolean(ro["recommended"]),
              target_route: str(ro["target_route"]) ?? str(ro["target_seat"]) ?? null,
              action_scope: str(ro["action_scope"]) ?? str(ro["scope"]) ?? null,
            });
          }
        }
      });
    }
    return {
      kind: k,
      tool,
      toolUseId,
      title,
      text,
      detail,
      priority,
      ref,
      url,
      options,
      optionItems,
    };
  }
  if (o["state"] === "blocked") {
    const att = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
    const k = att?.kind === "question" ? "question" : "permission";
    const text = str(o["waiting_for"]);
    return {
      kind: k,
      tool: null,
      toolUseId: null,
      title: null,
      text,
      detail: null,
      priority: normalizePriority(text),
      ref: null,
      url: null,
      options: [],
      optionItems: [],
    };
  }
  return null;
}

const IRREVERSIBLE_OPT_RE =
  /发信|发送邮件|对外发|公开发布|合入\s*main|squash\s*merge|指派\s*@?\w*\s*评审|指派\s*reviewer/i;
const CODE_REPO_OPT_RE = /代码仓|官网.*博客|\/blog\/|rebase|worktree|开\s*draft\s*mr|强推|改仓/i;
const DRAFT_ONLY_OPT_RE = /仅出草稿|不外发|仅草稿|先看完|暂不指派|保持待命|保持静默/i;
const UUID_ROUTE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Extracts a seat's session/conversation UUID if present on the status object.
 * @param {StateObject} o
 * @returns {string | null}
 */
function seatSessionId(o) {
  const raw =
    typeof o["session_id"] === "string"
      ? o["session_id"]
      : typeof o["conversation_id"] === "string"
        ? o["conversation_id"]
        : null;
  const trimmed = raw !== null ? raw.trim() : "";
  return trimmed !== "" ? trimmed : null;
}

/**
 * Analyzes a multi-option decision choice against live seat telemetry to surface:
 * - explicit or text-inferred target seat (detecting hidden cross-seat handoffs!)
 * - live target context window load (>=85% circuit breaker warning) & running status
 * - action scope (`external` / `code` / `draft`) and whether 2-tap in-place confirmation is required.
 * @param {DecisionOption} opt
 * @param {string} cardSeat
 * @param {Map<string, StateObject> | null | undefined} objectsBySeat
 */
export function analyzeDecisionOption(opt, cardSeat, objectsBySeat) {
  const combined = `${opt.label} ${opt.desc}`;
  const rawExplicit =
    typeof opt.target_route === "string" && opt.target_route.trim() !== ""
      ? opt.target_route.trim()
      : null;
  const explicitTarget =
    rawExplicit !== null
      ? rawExplicit.startsWith("@")
        ? rawExplicit.slice(1).trim()
        : rawExplicit
      : null;

  let targetSeat = explicitTarget ?? cardSeat;
  if (explicitTarget !== null && objectsBySeat !== null && objectsBySeat !== undefined) {
    if (!objectsBySeat.has(targetSeat)) {
      const needle = targetSeat.toLowerCase();
      for (const [seatName, o] of objectsBySeat) {
        if (!isSeat(o)) continue;
        const sid = seatSessionId(o)?.toLowerCase() ?? "";
        if (sid !== "" && (sid === needle || (needle.length >= 8 && sid.startsWith(needle)))) {
          targetSeat = seatName;
          break;
        }
        const title = seatTitle(o, seatName);
        if (title !== null && title.toLowerCase() === needle) {
          targetSeat = seatName;
          break;
        }
      }
    }
  } else if (explicitTarget === null && objectsBySeat !== null && objectsBySeat !== undefined) {
    // Infer hidden cross-seat handoff if the option text explicitly names another known seat!
    /** @type {{ seat: string, len: number } | null} */
    let bestHit = null;
    for (const [seatName, o] of objectsBySeat) {
      if (!isSeat(o) || seatName === cardSeat) continue;
      const title = seatTitle(o, seatName);
      const candidates = [...(title !== null && title.length >= 2 ? [title] : []), `@${seatName}`];
      for (const cand of candidates) {
        if (combined.includes(cand) && (bestHit === null || cand.length > bestHit.len)) {
          bestHit = { seat: seatName, len: cand.length };
        }
      }
    }
    if (bestHit !== null) targetSeat = bestHit.seat;
  }

  const targetObj = objectsBySeat?.get(targetSeat);
  const targetTitle =
    seatTitle(targetObj, targetSeat) ??
    (UUID_ROUTE_RE.test(targetSeat) ? `session ${targetSeat.slice(0, 8)}` : `@${targetSeat}`);
  const isCrossSeat = targetSeat !== "" && targetSeat !== cardSeat;
  const targetHealth = targetObj !== undefined ? contextHealth(targetObj) : null;
  const targetPct = targetHealth?.pct ?? null;
  const isOverloaded = targetPct !== null && targetPct >= 85;
  const isWarm = targetPct !== null && targetPct >= 80;
  const targetRunning = targetObj !== undefined && stateClass(targetObj["state"]) === "working";

  const rawScope = (opt.action_scope ?? "").toLowerCase();
  const isIrreversible =
    rawScope === "external" ||
    (!DRAFT_ONLY_OPT_RE.test(combined) && IRREVERSIBLE_OPT_RE.test(combined));
  /** @type {"external" | "code" | "draft" | null} */
  const actionScope = isIrreversible
    ? "external"
    : rawScope === "code" || (!DRAFT_ONLY_OPT_RE.test(combined) && CODE_REPO_OPT_RE.test(combined))
      ? "code"
      : rawScope === "draft" || DRAFT_ONLY_OPT_RE.test(combined)
        ? "draft"
        : null;
  const actionLabel =
    actionScope === "external"
      ? "External / merge"
      : actionScope === "code"
        ? "Repo change"
        : actionScope === "draft"
          ? "Draft / read-only"
          : null;

  const highRisk = isCrossSeat || isOverloaded || isIrreversible;
  const reasons = [];
  if (isCrossSeat) reasons.push(`route to ${targetTitle}`);
  if (isOverloaded && targetPct !== null) reasons.push(`context ${targetPct}%`);
  if (isIrreversible) reasons.push("irreversible external/merge");
  const confirmPrompt =
    reasons.length > 0 ? `Confirm again · ${reasons.join(" · ")}` : "Click again to confirm";

  return {
    targetSeat,
    targetTitle,
    isCrossSeat,
    targetPct,
    isWarm,
    isOverloaded,
    targetRunning,
    actionScope,
    actionLabel,
    isIrreversible,
    highRisk,
    confirmPrompt,
  };
}

/**
 * Normalizes read-only host session transcript entries (`0036-seeing-the-session`, `#388`).
 * Tool frames stay capped at 2048 chars; human/assistant replies keep up to 16000 chars so
 * long structured answers are not truncated mid-sentence.
 * Matches protocol entry shape `{ at, kind, tool, text }` strictly.
 * @param {unknown} raw
 * @returns {{
 *   at: string,
 *   kind: "batolin" | "user" | "assistant" | "tool_call" | "tool_result" | "unknown",
 *   tool: string | null,
 *   text: string,
 *   truncated?: boolean,
 * }[]}
 */
export function normalizeTranscript(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {{ at: string, kind: "batolin" | "user" | "assistant" | "tool_call" | "tool_result" | "unknown", tool: string | null, text: string, truncated?: boolean }[]} */
  const out = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const e = /** @type {Record<string, unknown>} */ (item);
    const kRaw = e["kind"];
    const kind =
      kRaw === "batolin" ||
      kRaw === "user" ||
      kRaw === "assistant" ||
      kRaw === "tool_call" ||
      kRaw === "tool_result"
        ? kRaw
        : "unknown";
    const at = typeof e["at"] === "string" ? e["at"] : "";
    const tool = typeof e["tool"] === "string" && e["tool"] !== "" ? e["tool"] : null;
    const rawText = typeof e["text"] === "string" ? e["text"] : "";
    const cap = kind === "assistant" || kind === "user" || kind === "batolin" ? 16_384 : 2048;
    const clientCut = rawText.length > cap;
    const text = clientCut ? `${rawText.slice(0, cap - 1)}…` : rawText;
    const truncated = e["truncated"] === true || clientCut;
    out.push({ at, kind, tool, text, ...(truncated ? { truncated: true } : {}) });
  }
  return out;
}

/**
 * A transcript followed again after its stream broke off: `again` is its last entries read anew,
 * which is what is shown from then on, so nothing is there twice and nothing is missing. An entry
 * already shown stays the same object (its fold stays as it was), and no older ones come in above
 * the first one shown.
 * @param {TranscriptItem[]} shown
 * @param {TranscriptItem[]} again
 * @returns {TranscriptItem[]}
 */
export function resumeTranscript(shown, again) {
  /** @param {TranscriptItem} e */
  const keyOf = (e) => JSON.stringify([e.at, e.kind, e.tool, e.text]);
  /** @type {Map<string, TranscriptItem[]>} */
  const known = new Map();
  for (const e of shown) {
    const k = keyOf(e);
    const same = known.get(k);
    if (same === undefined) known.set(k, [e]);
    else same.push(e);
  }
  const out = [...again];
  for (let i = out.length - 1; i >= 0; i--) {
    const e = /** @type {TranscriptItem} */ (out[i]);
    out[i] = known.get(keyOf(e))?.pop() ?? e;
  }
  const first = shown[0];
  if (first === undefined || first.at === "" || !out.includes(first)) return out;
  const from = out.findIndex((e) => e.at === "" || e.at >= first.at);
  return out.slice(from);
}

/**
 * Formats an ISO timestamp for transcript entries.
 * Same local calendar day renders `HH:MM:SS`; any other day includes `YYYY-MM-DD`.
 * @param {string} rawAt
 * @param {Date} [now]
 */
export function formatTranscriptTime(rawAt, now = new Date()) {
  if (!rawAt) return "";
  const ms = Date.parse(rawAt);
  if (Number.isFinite(ms)) {
    const d = new Date(ms);
    const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) return time;
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
  }
  return rawAt.slice(11, 19) || rawAt;
}

/**
 * @typedef {{
 *   at: string,
 *   kind: "batolin" | "user" | "assistant" | "tool_call" | "tool_result" | "unknown",
 *   tool: string | null,
 *   text: string,
 *   truncated?: boolean,
 * }} TranscriptItem
 *
 * @typedef {{
 *   entry: TranscriptItem,
 *   stepKind: "batolin" | "user" | "tool_call" | "tool_result" | "progress",
 * }} TranscriptActivityStep
 *
 * @typedef {{
 *   type: "fold",
 *   id: string,
 *   steps: TranscriptActivityStep[],
 *   toolCount: number,
 *   messageCount: number,
 *   toolNames: string[],
 *   active: boolean,
 * }} TranscriptFoldSegment
 *
 * @typedef {{
 *   type: "gap" | "promoted" | "final",
 *   entry: TranscriptItem,
 * }} TranscriptEntrySegment
 *
 * @typedef {{
 *   type: "ask_question",
 *   id: string,
 *   entry: TranscriptItem,
 *   status: "pending" | "answered" | "unanswered",
 *   answered: boolean,
 *   answerText: string | null,
 * }} TranscriptAskSegment
 *
 * @typedef {TranscriptFoldSegment | TranscriptEntrySegment | TranscriptAskSegment} TranscriptSegment
 *
 * @typedef {{
 *   label: string,
 *   description: string,
 *   recommended: boolean,
 * }} AskQuestionOption
 *
 * @typedef {{
 *   header: string,
 *   question: string,
 *   multiSelect: boolean,
 *   options: AskQuestionOption[],
 * }} AskQuestionItem
 *
 * @typedef {{
 *   id: string,
 *   prompt: TranscriptItem | null,
 *   raw: TranscriptItem[],
 *   segments: TranscriptSegment[],
 *   activities: TranscriptActivityStep[],
 *   askQuestions: TranscriptAskSegment[],
 *   gaps: TranscriptItem[],
 *   promotedReply: TranscriptItem | null,
 *   finalReply: TranscriptItem | null,
 *   toolCount: number,
 *   messageCount: number,
 *   toolNames: string[],
 *   active: boolean,
 * }} TranscriptTurn
 */

/**
 * Returns whether a transcript tool name is a user-facing structured question prompt
 * (`ask_question` or Claude Code `AskUserQuestion`) that must surface outside regular tool folds.
 * @param {string | null | undefined} tool
 * @returns {boolean}
 */
export function isAskQuestionTool(tool) {
  if (typeof tool !== "string") return false;
  const base = tool.trim().replace(/^.*[:.]/, "");
  return base === "ask_question" || base === "AskUserQuestion";
}

/**
 * Parses a structured `ask_question` / `AskUserQuestion` JSON payload into normalized question items.
 * Compatible with both Antigravity (`{ questions: [{ question, options: string[], is_multi_select }] }`)
 * and Claude Code (`{ questions: [{ question, header, multiSelect, options: [{ label, description }] }] }`).
 * Returns `null` if the text cannot be parsed into at least one question.
 * @param {string} rawText
 * @returns {AskQuestionItem[] | null}
 */
export function parseAskQuestionPayload(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (trimmed === "") return null;
  /** @type {unknown} */
  let parsed = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const obj = /** @type {Record<string, unknown>} */ (parsed);
  const rawQuestions = Array.isArray(obj["questions"])
    ? obj["questions"]
    : typeof obj["question"] === "string"
      ? [obj]
      : null;
  if (rawQuestions === null) return null;

  /** @param {string} raw */
  const splitRec = (raw) => {
    const recRe = /^\s*\(recommended\)\s*|\s*\(recommended\)\s*$/i;
    const recommended = recRe.test(raw);
    const label = raw.replace(recRe, "").trim() || raw.trim();
    return { label, recommended };
  };

  /** @type {AskQuestionItem[]} */
  const out = [];
  for (const item of rawQuestions) {
    if (item === null || typeof item !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (item);
    const question = typeof rec["question"] === "string" ? rec["question"].trim() : "";
    if (question === "") continue;
    const header = typeof rec["header"] === "string" ? rec["header"].trim() : "";
    const multiSelect = rec["is_multi_select"] === true || rec["multiSelect"] === true;
    const rawOpts = Array.isArray(rec["options"]) ? rec["options"] : [];
    /** @type {AskQuestionOption[]} */
    const options = [];
    for (const o of rawOpts) {
      if (typeof o === "string") {
        const cleaned = o.trim();
        if (cleaned === "") continue;
        const { label, recommended } = splitRec(cleaned);
        options.push({ label, description: "", recommended });
      } else if (o !== null && typeof o === "object") {
        const oRec = /** @type {Record<string, unknown>} */ (o);
        const rawLbl = typeof oRec["label"] === "string" ? oRec["label"].trim() : "";
        if (rawLbl === "") continue;
        const { label, recommended } = splitRec(rawLbl);
        const desc = typeof oRec["description"] === "string" ? oRec["description"].trim() : "";
        options.push({
          label,
          description: desc,
          recommended: recommended || oRec["recommended"] === true,
        });
      }
    }
    out.push({ header, question, multiSelect, options });
  }
  return out.length > 0 ? out : null;
}

/**
 * Returns whether an earlier assistant message is substantive enough to surface directly in Chat
 * instead of being buried behind a brief closing reply (e.g. "Done.") or a stalled tool call.
 * When `finalText` is already a substantive reply (>= 80 chars), intermediate narration stays folded.
 * @param {string} text
 * @param {string | null} finalText
 */
function isSubstantiveEarlierMessage(text, finalText) {
  const trimmed = text.trim();
  const substantive = trimmed.length >= 80 || (trimmed.includes("\n") && trimmed.length >= 40);
  if (!substantive) return false;
  if (finalText === null) return true;
  const finalTrimmed = finalText.trim();
  if (finalTrimmed.length >= 80) return false;
  return trimmed.length > finalTrimmed.length;
}

/**
 * Groups flat 0036 read-only transcript entries into chronological conversation turns.
 *
 * - `user` and `batolin` entries open a new turn.
 * - `unknown` gap markers always stay inline as `gap` segments in their exact chronological place
 *   so skipped parts are never hidden inside collapsed folds.
 * - `ask_question` / `AskUserQuestion` tool calls always surface inline as `ask_question` segments
 *   outside regular activity folds regardless of `finalReply` or live working state. Only a
 *   `tool_result` that explicitly names the question tool marks it `"answered"`; earlier turns
 *   without a seen result are marked `"unanswered"` (`"No answer seen"`).
 * - Intermediate tool calls, tool results, and mid-turn assistant notes collapse into `fold`
 *   segments with explicit `messageCount` and `toolCount` counts.
 * - The trailing assistant reply after the last tool becomes `finalReply` even when the last turn
 *   is still `working` (for example, when a background task keeps the seat working after it already
 *   replied), while earlier steps collapse into the preceding `fold` (`active: true` when working).
 *   When tools are still the latest activity (`lastToolIdx > lastAssistantIdx`), they stay folded
 *   together under `Working`.
 * - On completed/non-working turns, if the trailing reply is brief (< 80 chars) or absent while an
 *   earlier mid-turn assistant message is longer and substantive, the last such message is promoted
 *   inline as `promotedReply`.
 *
 * @param {TranscriptItem[]} entries
 * @param {{ isWorking?: boolean }} [opts]
 * @returns {TranscriptTurn[]}
 */
export function groupTranscriptTurns(entries, opts = {}) {
  const isWorking = Boolean(opts.isWorking);
  /** @type {{ prompt: TranscriptItem | null, raw: TranscriptItem[] }[]} */
  const buckets = [];
  for (const e of entries) {
    if (e.kind === "user" || e.kind === "batolin") {
      buckets.push({ prompt: e, raw: [] });
      continue;
    }
    if (buckets.length === 0) buckets.push({ prompt: null, raw: [] });
    /** @type {{ prompt: TranscriptItem | null, raw: TranscriptItem[] }} */ (
      buckets[buckets.length - 1]
    ).raw.push(e);
  }

  /** @type {TranscriptTurn[]} */
  const turns = [];
  for (let bi = 0; bi < buckets.length; bi++) {
    const b = /** @type {{ prompt: TranscriptItem | null, raw: TranscriptItem[] }} */ (buckets[bi]);
    const isLastTurn = bi === buckets.length - 1;
    const turnActive = isLastTurn && isWorking;
    const turnId = `turn-${bi}-${b.prompt?.at ?? b.raw[0]?.at ?? "head"}`;

    let lastToolIdx = -1;
    let lastAssistantIdx = -1;
    for (let i = 0; i < b.raw.length; i++) {
      const it = /** @type {TranscriptItem} */ (b.raw[i]);
      if (it.kind === "tool_call" || it.kind === "tool_result") lastToolIdx = i;
      if (it.kind === "assistant") lastAssistantIdx = i;
    }

    const finalIdx =
      lastAssistantIdx >= 0 && lastAssistantIdx > lastToolIdx ? lastAssistantIdx : -1;

    let promotedIdx = -1;
    if (!turnActive) {
      const finalText = finalIdx >= 0 ? /** @type {TranscriptItem} */ (b.raw[finalIdx]).text : null;
      const scanEnd = finalIdx >= 0 ? finalIdx - 1 : b.raw.length - 1;
      for (let i = scanEnd; i >= 0; i--) {
        const it = /** @type {TranscriptItem} */ (b.raw[i]);
        if (it.kind !== "assistant") continue;
        if (isSubstantiveEarlierMessage(it.text, finalText)) {
          promotedIdx = i;
          break;
        }
      }
    }

    // Match each ask_question tool_call only with a tool_result that explicitly names the question
    // tool (never a tool-less result, which could belong to another tool). Earlier turns without a
    // seen result are marked "unanswered" rather than "answered".
    /** @type {Map<number, { status: "pending" | "answered" | "unanswered", answered: boolean, answerText: string | null }>} */
    const askMetaByIdx = new Map();
    /** @type {Set<number>} */
    const consumedAskResultIdx = new Set();
    for (let i = 0; i < b.raw.length; i++) {
      const it = /** @type {TranscriptItem} */ (b.raw[i]);
      if (it.kind !== "tool_call" || !isAskQuestionTool(it.tool)) continue;
      /** @type {"pending" | "answered" | "unanswered"} */
      let status = isLastTurn ? "pending" : "unanswered";
      /** @type {string | null} */
      let answerText = null;
      for (let j = i + 1; j < b.raw.length; j++) {
        const nxt = /** @type {TranscriptItem} */ (b.raw[j]);
        if (nxt.kind === "tool_call" && isAskQuestionTool(nxt.tool)) break;
        if (nxt.kind === "tool_result" && isAskQuestionTool(nxt.tool)) {
          status = "answered";
          const cleanAns = nxt.text.trim();
          answerText = cleanAns !== "" ? cleanAns : null;
          consumedAskResultIdx.add(j);
          break;
        }
      }
      askMetaByIdx.set(i, { status, answered: status === "answered", answerText });
    }

    const hasPendingAsk = [...askMetaByIdx.values()].some((m) => m.status === "pending");

    /** @type {TranscriptSegment[]} */
    const segments = [];
    /** @type {TranscriptActivityStep[]} */
    const activities = [];
    /** @type {TranscriptAskSegment[]} */
    const askQuestions = [];
    /** @type {TranscriptItem[]} */
    const gaps = [];
    /** @type {Set<string>} */
    const turnToolNameSet = new Set();
    /** @type {TranscriptActivityStep[]} */
    let pendingSteps = [];
    let foldOrdinal = 0;
    let askOrdinal = 0;
    let totalToolCount = 0;
    let totalMessageCount = 0;

    /** @param {boolean} activeFlag */
    const flushFold = (activeFlag) => {
      if (pendingSteps.length === 0 && !activeFlag) return;
      /** @type {Set<string>} */
      const segToolSet = new Set();
      let segToolCalls = 0;
      let segToolResults = 0;
      let segMessageCount = 0;
      for (const st of pendingSteps) {
        if (st.stepKind === "progress") {
          segMessageCount++;
        } else {
          if (st.stepKind === "tool_call") segToolCalls++;
          else segToolResults++;
          if (st.entry.tool !== null && st.entry.tool !== "") {
            segToolSet.add(st.entry.tool);
            turnToolNameSet.add(st.entry.tool);
          }
        }
        activities.push(st);
      }
      const segToolCount = segToolCalls > 0 ? segToolCalls : segToolResults;
      totalToolCount += segToolCount;
      totalMessageCount += segMessageCount;
      segments.push({
        type: "fold",
        id: `${turnId}:fold-${foldOrdinal++}`,
        steps: pendingSteps,
        toolCount: segToolCount,
        messageCount: segMessageCount,
        toolNames: [...segToolSet].slice(0, 4),
        active: activeFlag,
      });
      pendingSteps = [];
    };

    for (let i = 0; i < b.raw.length; i++) {
      if (consumedAskResultIdx.has(i)) continue;
      const it = /** @type {TranscriptItem} */ (b.raw[i]);
      const askMeta = askMetaByIdx.get(i);
      if (askMeta !== undefined) {
        flushFold(false);
        /** @type {TranscriptAskSegment} */
        const askSeg = {
          type: "ask_question",
          id: `${turnId}:ask-${askOrdinal++}`,
          entry: it,
          status: askMeta.status,
          answered: askMeta.answered,
          answerText: askMeta.answerText,
        };
        askQuestions.push(askSeg);
        segments.push(askSeg);
      } else if (i === finalIdx) {
        flushFold(turnActive && !hasPendingAsk);
        segments.push({ type: "final", entry: it });
      } else if (i === promotedIdx) {
        flushFold(false);
        segments.push({ type: "promoted", entry: it });
      } else if (it.kind === "unknown") {
        flushFold(false);
        gaps.push(it);
        segments.push({ type: "gap", entry: it });
      } else if (it.kind === "assistant") {
        pendingSteps.push({ entry: it, stepKind: "progress" });
      } else {
        pendingSteps.push({ entry: it, stepKind: it.kind });
      }
    }

    if (pendingSteps.length > 0 || (turnActive && finalIdx < 0 && !hasPendingAsk)) {
      flushFold(turnActive && finalIdx < 0 && !hasPendingAsk);
    }

    turns.push({
      id: turnId,
      prompt: b.prompt,
      raw: b.raw,
      segments,
      activities,
      askQuestions,
      gaps,
      promotedReply: promotedIdx >= 0 ? /** @type {TranscriptItem} */ (b.raw[promotedIdx]) : null,
      finalReply: finalIdx >= 0 ? /** @type {TranscriptItem} */ (b.raw[finalIdx]) : null,
      toolCount: totalToolCount,
      messageCount: totalMessageCount,
      toolNames: [...turnToolNameSet].slice(0, 4),
      active: turnActive,
    });
  }
  return turns;
}

/**
 * The things waiting for a person on this line: blocked seats, then failed ones.
 * Collaborator seats on shared lines are excluded because they wait on their own owner.
 * @param {Iterable<StateObject>} objects
 * @param {string} [me]
 * @param {string | null} [localDevice]
 */
export function inbox(objects, me = "", localDevice = null) {
  const rows = [];
  for (const o of objects) {
    if (!isSeat(o)) continue;
    if (isForeignSeat(o, me, localDevice)) continue;
    if (o["state"] !== "blocked" && o["state"] !== "failed" && o["state"] !== "start_failed")
      continue;
    const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
    rows.push({
      seat: String(o["seat"]),
      kind:
        o["state"] === "failed" || o["state"] === "start_failed"
          ? String(o["state"])
          : (str(attention?.kind) ?? "blocked"),
      what:
        o["state"] === "failed" || o["state"] === "start_failed"
          ? "stopped after repeated failures"
          : (str(o["waiting_for"]) ?? "waiting for a person"),
      where: str(o["device_name"]) ?? "this device",
    });
  }
  return rows.sort((a, b) => a.seat.localeCompare(b.seat));
}

/**
 * @typedef {{
 *   id: string,
 *   kind: "shell" | "subagent" | "cron" | "other",
 *   label: string,
 *   detail: string | null,
 *   since: string | null,
 *   pausable: boolean,
 *   paused: boolean,
 *   pauseCmd: string | null,
 *   resumeCmd: string | null,
 * }} BackgroundTaskItem
 */

/**
 * @typedef {{
 *   count: number,
 *   pausedCount: number,
 *   totalCount: number,
 *   byType: { shell: number, subagent: number, other: number },
 *   items: BackgroundTaskItem[],
 *   observedAt: string | null,
 *   summary: string,
 * }} SeatBackgroundSignal
 */

/**
 * Extracts normalized running/paused background tasks from standard `signals.background` (spec 4.7)
 * plus optional structured `items[]` metadata. Returns `null` when unknown or empty.
 * @param {StateObject | null | undefined} o
 * @returns {SeatBackgroundSignal | null}
 */
export function seatBackground(o) {
  if (o === null || o === undefined) return null;
  const sigs = /** @type {Record<string, unknown> | undefined} */ (o["signals"]);
  const raw = /** @type {Record<string, unknown> | undefined} */ (sigs?.["background"]);
  if (raw === undefined || raw === null || typeof raw !== "object") return null;
  if (raw["state"] !== "known") return null;

  const btRaw = /** @type {Record<string, unknown> | undefined} */ (raw["by_type"]);
  const shell =
    typeof btRaw?.["shell"] === "number" && btRaw["shell"] > 0 ? Math.floor(btRaw["shell"]) : 0;
  const subagent =
    typeof btRaw?.["subagent"] === "number" && btRaw["subagent"] > 0
      ? Math.floor(btRaw["subagent"])
      : 0;
  const other =
    typeof btRaw?.["other"] === "number" && btRaw["other"] > 0 ? Math.floor(btRaw["other"]) : 0;

  /** @type {BackgroundTaskItem[]} */
  const items = [];
  if (Array.isArray(raw["items"])) {
    for (let i = 0; i < raw["items"].length && items.length < 24; i++) {
      const it = raw["items"][i];
      if (it === null || typeof it !== "object") continue;
      const obj = /** @type {Record<string, unknown>} */ (it);
      const rawKind = str(obj["kind"]) ?? "other";
      const kind =
        rawKind === "shell" || rawKind === "subagent" || rawKind === "cron" ? rawKind : "other";
      const label = str(obj["label"]) ?? str(obj["name"]) ?? `Background task ${i + 1}`;
      const id = str(obj["id"]) ?? `bg-${i + 1}`;
      items.push({
        id,
        kind,
        label: label.length > 140 ? `${label.slice(0, 139)}…` : label,
        detail: str(obj["detail"]),
        since: str(obj["since"]),
        pausable: obj["pausable"] === true,
        paused: obj["paused"] === true,
        pauseCmd: str(obj["pause_cmd"]) ?? str(obj["pauseCmd"]),
        resumeCmd: str(obj["resume_cmd"]) ?? str(obj["resumeCmd"]),
      });
    }
  }

  const activeItemsCount = items.filter((it) => !it.paused).length;
  const pausedCount = items.filter((it) => it.paused).length;
  const rawCount =
    typeof raw["count"] === "number" && raw["count"] >= 0 ? Math.floor(raw["count"]) : 0;
  const count = Math.max(rawCount, activeItemsCount, shell + subagent + other);
  const totalCount = count + pausedCount;
  if (totalCount <= 0) return null;

  /** @type {string[]} */
  const parts = [];
  const cronCount = items.filter((it) => !it.paused && it.kind === "cron").length;
  const subCount = Math.max(
    subagent,
    items.filter((it) => !it.paused && it.kind === "subagent").length,
  );
  const shCount = Math.max(shell, items.filter((it) => !it.paused && it.kind === "shell").length);
  if (subCount > 0) parts.push(`${subCount} subagent`);
  if (shCount > 0) parts.push(`${shCount} shell`);
  if (cronCount > 0) parts.push(`${cronCount} cron`);
  if (parts.length === 0 && count > 0) parts.push(`${count} background`);
  if (pausedCount > 0) parts.push(`${pausedCount} paused`);

  return {
    count,
    pausedCount,
    totalCount,
    byType: { shell: shCount, subagent: subCount, other },
    items,
    observedAt: str(raw["observed_at"]),
    summary: parts.join(" · "),
  };
}

/**
 * Aggregates live/paused background tasks across all line snapshots for the global topbar Dream Cloud.
 * @param {{ line: string, objects: Map<string, StateObject> }[]} snaps
 */
export function collectBackgroundTasks(snaps) {
  /** @type {{ line: string, seat: string, title: string | null, state: string, bg: SeatBackgroundSignal, obj: StateObject }[]} */
  const seats = [];
  let activeCount = 0;
  let pausedCount = 0;
  for (const s of snaps) {
    for (const o of s.objects.values()) {
      if (!isSeat(o) || isArchivedSeat(o)) continue;
      const bg = seatBackground(o);
      if (bg === null) continue;
      const seat = String(o["seat"]);
      activeCount += bg.count;
      pausedCount += bg.pausedCount;
      seats.push({
        line: s.line,
        seat,
        title: seatTitle(o, seat),
        state: stateClass(o["state"]),
        bg,
        obj: o,
      });
    }
  }
  seats.sort(
    (a, b) =>
      b.bg.count - a.bg.count ||
      b.bg.pausedCount - a.bg.pausedCount ||
      a.seat.localeCompare(b.seat),
  );
  return {
    activeCount,
    pausedCount,
    totalCount: activeCount + pausedCount,
    seats,
  };
}

/** `s` cut to visual column budget `n` (CJK/full-width chars count as 2), with an ellipsis. @param {string} s @param {number} n */
export function clip(s, n) {
  let w = 0;
  let i = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    const cw = code > 0x2e7f ? 1.85 : 1;
    if (w + cw > n) return `${s.slice(0, i)}…`;
    w += cw;
    i += ch.length;
  }
  return s;
}

// ============================================================================
// 4D Adaptive Territory Canvas Layout (Fluxvita Edition)
// Supports:
//   - Single-user single-device (progressive degradation: zero wrapper boxes)
//   - Single-user multi-device (hardware enclosures + wildcard pool folding + abnormal pop-out)
//   - Multi-user federated (Own Territory | Trust Divider + open Gate Bridges | Foreign Blackbox/Transparent)
//   - Mesh (no fake hub bus; wide peer routing corridors)
// ============================================================================

export const T_SEAT_W = 166;
export const T_SEAT_H = 54;
export const T_HUB_W = 212;
export const T_HUB_H = 62;
export const T_POOL_W = 166;
export const T_POOL_H = 54;
export const T_SRC_W = 108;
export const T_SRC_H = 30;
export const T_NO_SEAT_W = 212;
export const T_NO_SEAT_H = 74;
const T_GAP = 12;
const T_ENC_PAD = 14;
const T_ENC_HEAD = 30;
const T_PAD = 24;
const UNNAMED_COMPUTER_LABEL = "computer not named";

/**
 * @typedef {{ x: number, y: number, w: number, h: number, name: string, obj: StateObject,
 *   device: string | null, user: string, isHub: boolean, isForeign: boolean, isBlackbox: boolean }} TNode
 * @typedef {{ x: number, y: number, w: number, h: number, key: string, prefix: string,
 *   device: string, seats: StateObject[], working: number, idle: number, stopped: number }} TPool
 * @typedef {{ x: number, y: number, w: number, h: number, key: string, name: string, local: boolean,
 *   asleep: boolean, user: string, isForeign: boolean, seats: TNode[], pools: TPool[],
 *   expandedPools: { key: string, prefix: string, count: number }[] }} TEnclosure
 * @typedef {{ x: number, y: number, w: number, h: number, user: string, isForeign: boolean,
 *   visibility: "blackbox" | "transparent", seatCount: number }} TZone
 * @typedef {{ id: string, x: number, y: number, w: number, h: number, fromUser: string,
 *   toUser: string, maxDeliver: string, seats: string[] }} TGate
 * @typedef {{ id: string, from: string, to: string, boundary: string, conditional: boolean,
 *   condId: string | null, waitCount: number, live: boolean, highlighted: boolean,
 *   last?: number, quietMs?: number | null,
 *   d: string, mx: number, my: number }} TFlowPath
 * @typedef {(import("./board-edges.js").BoardPairEdge | import("./board-edges.js").BoardNonSeatEdge) & {
 *   d: string, mx: number, my: number }} TBoardEdge
 * @typedef {{ x: number, y: number, w: number, h: number, cx: number, cy: number, r: number,
 *   name: string, linkPath: string | null }} TOperator
 * @typedef {{ x: number, y: number, w: number, h: number, user: string, label: string,
 *   displayName: string, role: "collaborator" | "owner" | "unknown", prefix: string,
 *   privacyNote: string, cx: number, cy: number, r: number }} TForeignOperator
 * @typedef {{ x: number, y: number, w: number, h: number, user: string,
 *   role: "collaborator" | "owner", statusLine: string, nextStepLine: string,
 *   prefix: string }} TNoSeatCollaborator
 * @typedef {{ x1: number, y1: number, x2: number, y2: number }} TDividerRay
 * @typedef {{ width: number, height: number, mode: "star" | "mesh", team: boolean,
 *   operator: TOperator,
 *   foreignOperators: TForeignOperator[],
 *   noSeatCards: TNoSeatCollaborator[],
 *   zones: TZone[], divider: { x: number, y1: number, y2: number } | null,
 *   dividerRays: TDividerRay[],
 *   gates: TGate[],
 *   enclosures: TEnclosure[], nodes: TNode[], pools: TPool[],
 *   sources: (Box & { name: string, obj: StateObject })[],
 *   anchors: Map<string, Box>,
 *   busPaths: { key: string, d: string }[],
 *   rulePaths: { key: string, from: string, to: string, kind: string, used: boolean, d: string }[],
 *   flowPaths: TFlowPath[],
 *   boardEdges: TBoardEdge[],
 *   restSummary: string }} TerritoryLayout
 */

/**
 * Splits a device's seats into standalone nodes and folded wildcard pools (>= 4 non-abnormal seats
 * sharing a prefix), unless the pool key is in `expandedPools`. Abnormal seats ALWAYS pop out.
 * @param {StateObject[]} seats
 * @param {string} deviceKey
 * @param {ReadonlySet<string>} expandedPools
 */
function foldDeviceSeats(seats, deviceKey, expandedPools) {
  /** @type {Map<string, StateObject[]>} */
  const byPrefix = new Map();
  /** @type {StateObject[]} */
  const standalone = [];

  for (const s of seats) {
    const st = String(s["state"] ?? "");
    const abnormal = st === "blocked" || st === "failed" || st === "start_failed";
    if (abnormal || isSeatOpenUnasked(s)) {
      standalone.push(s);
      continue;
    }
    const name = String(s["seat"]);
    const m = /^([a-zA-Z]+-)\d+$/.exec(name) ?? /^([a-zA-Z]+)\d+$/.exec(name);
    if (m === null) {
      standalone.push(s);
      continue;
    }
    const prefix = `${m[1]}*`;
    const list = byPrefix.get(prefix) ?? [];
    list.push(s);
    byPrefix.set(prefix, list);
  }

  /** @type {{ key: string, prefix: string, seats: StateObject[], working: number, idle: number, stopped: number }[]} */
  const pools = [];
  /** @type {{ key: string, prefix: string, count: number }[]} */
  const expandedGroups = [];
  for (const [prefix, list] of byPrefix) {
    const key = `${deviceKey}|${prefix}`;
    if (list.length >= 4 && !expandedPools.has(key)) {
      let working = 0;
      let idle = 0;
      let stopped = 0;
      for (const s of list) {
        if (s["state"] === "working" || s["state"] === "running") working++;
        else if (s["state"] === "idle") idle++;
        else stopped++;
      }
      pools.push({ key, prefix, seats: list, working, idle, stopped });
    } else {
      if (list.length >= 4 && expandedPools.has(key)) {
        expandedGroups.push({ key, prefix, count: list.length });
      }
      for (const s of list) standalone.push(s);
    }
  }

  // Abnormal seats first for instant scanning, then alphabetical.
  const prio = (/** @type {StateObject} */ s) => {
    const st = s["state"];
    if (st === "blocked") return 0;
    if (st === "failed" || st === "start_failed" || isSeatOpenUnasked(s)) return 1;
    if (st === "working" || st === "running") return 2;
    return 3;
  };
  standalone.sort((a, b) => prio(a) - prio(b) || byName(a, b));
  pools.sort((a, b) => a.prefix.localeCompare(b.prefix));
  expandedGroups.sort((a, b) => a.prefix.localeCompare(b.prefix));
  return { standalone, pools, expandedGroups };
}

/**
 * Derives live rescue-flame seats strictly from real state signals on the viewer's own seats:
 *   1. Failed / start_failed seat
 *   2. Context overload (`contextHealth >= 82%`, tier `"critical"`)
 *   3. Blocked seat with elevated context (`>= 65%`, tier `"warm"`) or undelivered messages
 * Foreign collaborators and unknown-owner off-computer seats (§4.13, #1134) are excluded.
 * @param {Map<string, Record<string, unknown>>} objects
 * @param {string} me
 * @param {string | null | undefined} [localDevice]
 * @returns {Map<string, { taskTitle: string }>}
 */
export function deriveRescueSeats(objects, me, localDevice = null) {
  /** @type {Map<string, { taskTitle: string }>} */
  const out = new Map();
  const self = typeof me === "string" ? me.trim() : "";
  for (const [name, o] of objects.entries()) {
    if (!isSeat(o) || isForeignSeat(o, me, localDevice)) continue;
    const owner = typeof o["user"] === "string" ? o["user"].trim() : "";
    const isOwn =
      owner !== "" ? self !== "" && owner === self : isSeatOnThisComputer(o, localDevice);
    if (!isOwn) continue;
    const st = String(o["state"] ?? "");
    const h = contextHealth(o);
    const lost = Number(o["failed_deliveries"] ?? 0);
    if (st === "failed" || st === "start_failed") {
      out.set(name, {
        taskTitle:
          h !== null
            ? `Seat failed (${h.pct}% context) — needs rescue`
            : "Seat failed — needs rescue",
      });
    } else if (h !== null && h.tier === "critical") {
      out.set(name, {
        taskTitle: `Context ${h.pct}% · near limit — consider handoff`,
      });
    } else if (st === "blocked" && (lost > 0 || (h !== null && h.tier === "warm"))) {
      out.set(name, {
        taskTitle:
          lost > 0
            ? `Blocked with ${lost} undelivered — needs rescue`
            : `Blocked at ${h?.pct ?? 0}% context — needs rescue`,
      });
    }
  }
  return out;
}

/**
 * Computes the 4D adaptive territory canvas layout.
 * @param {{
 *   objects: Iterable<StateObject>,
 *   rules: Record<string, unknown> | null,
 *   localDevice: string,
 *   me: string,
 *   width: number,
 *   seenPairs?: ReadonlySet<string>,
 *   expandedPools?: ReadonlySet<string>,
 *   collabVisibility?: ReadonlyMap<string, "blackbox" | "transparent">,
 *   openGatesList?: { id: string, fromUser: string, toUser: string, maxDeliver: string, seats: string[] }[],
 *   flowEdges?: { id: string, from: string, to: string, boundary: string, conditional: boolean,
 *     condId: string | null, waitCount: number, live: boolean, highlighted: boolean,
 *     last?: number, quietMs?: number | null }[],
 *   pairModel?: ReturnType<typeof import("./board-edges.js").buildBoardPairEdges>,
 *   nodeOffsets?: ReadonlyMap<string, { dx: number, dy: number }>,
 *   collaborators?: import("./perm-inspector.js").CollaboratorLineInfo | null,
 * }} opts
 * @returns {TerritoryLayout}
 */
export function territoryLayout(opts) {
  const all = [...opts.objects];
  const seats = all.filter(isSeat);
  const sources = all.filter((o) => !isSeat(o)).sort(byName);
  const star = /** @type {{ hub?: unknown } | undefined} */ (opts.rules?.["star"]);
  const hubName = str(star?.hub);
  const mode = hubName === null ? "mesh" : "star";
  const hubObj = hubName === null ? null : (seats.find((s) => s["seat"] === hubName) ?? null);
  const expanded = opts.expandedPools ?? new Set();
  const visMap = opts.collabVisibility ?? new Map();
  const nodeOffsets = opts.nodeOffsets ?? new Map();
  const collabInfo = opts.collaborators ?? null;
  let me = opts.me || "you";
  if (me === "you" || me === "operator") {
    if (typeof collabInfo?.self === "string" && collabInfo.self !== "") {
      me = collabInfo.self;
    } else {
      const localNamed = seats.find(
        (s) => isSeatOnThisComputer(s, opts.localDevice) && str(s["user"]) !== null,
      );
      if (localNamed !== undefined) me = /** @type {string} */ (str(localNamed["user"]));
    }
  }

  /** @type {Map<string, { displayName: string, role: "collaborator" | "owner", prefix: string }>} */
  const collabMetaByUser = new Map();
  if (collabInfo !== null) {
    if (collabInfo.view === "collaborator") {
      // Spec §6.2: Collaborator view sees ONLY the line owner (never any other collaborators).
      if (collabInfo.owner !== null && collabInfo.owner !== "" && collabInfo.owner !== me) {
        collabMetaByUser.set(collabInfo.owner, {
          displayName: shortUserHandle(collabInfo.owner),
          role: "owner",
          prefix: "",
        });
      }
    } else {
      for (const c of collabInfo.collaborators) {
        if (c.user !== "" && c.user !== me) {
          collabMetaByUser.set(c.user, {
            displayName: c.name !== "" ? c.name : shortUserHandle(c.user),
            role: "collaborator",
            prefix: c.prefix,
          });
        }
      }
    }
  }

  /** Applies user-dragged spatial offset to any box keyed by `offsetKey`. @template {Box} T @param {T} box @param {string} offsetKey @returns {T} */
  const applyBoxOffset = (box, offsetKey) => {
    const off = nodeOffsets.get(offsetKey);
    if (off !== undefined) {
      box.x = Math.round(box.x + off.dx);
      box.y = Math.round(box.y + off.dy);
    }
    return box;
  };

  /** Applies user-dragged spatial offset to a node without shifting static frames/viewBox. @param {TNode} n */
  const withOffset = (n) => applyBoxOffset(n, n.name);

  const userOf = (/** @type {StateObject} */ o) => {
    const u = str(o["user"]);
    if (u !== null) return u;
    return isSeatOnThisComputer(o, opts.localDevice) ? me : "unknown";
  };
  const users = new Set(seats.map(userOf));
  if (collabMetaByUser.size > 0) {
    users.add(me);
    for (const u of collabMetaByUser.keys()) users.add(u);
  }
  const team = users.size > 1;
  const foreignUsers = [...users].filter((u) => u !== me).sort();

  const ownSeats = seats.filter((s) => userOf(s) === me && s["seat"] !== hubName);
  const ownDeviceName = (/** @type {StateObject} */ o) => str(o["device_name"]) ?? opts.localDevice;

  /** @type {Map<string, { name: string, local: boolean, seats: StateObject[] }>} */
  const ownDevMap = new Map();
  for (const s of ownSeats) {
    const d = ownDeviceName(s);
    let entry = ownDevMap.get(d);
    if (entry === undefined) {
      entry = { name: d, local: str(s["device_name"]) === null, seats: [] };
      ownDevMap.set(d, entry);
    }
    entry.seats.push(s);
  }
  if (hubObj !== null && userOf(hubObj) === me) {
    const hd = ownDeviceName(hubObj);
    if (!ownDevMap.has(hd) && ownDevMap.size > 0) {
      ownDevMap.set(hd, { name: hd, local: str(hubObj["device_name"]) === null, seats: [] });
    }
  }
  const ownDevices = [...ownDevMap.values()].sort(
    (a, b) => Number(b.local) - Number(a.local) || a.name.localeCompare(b.name),
  );

  /** @type {TZone[]} */
  const zones = [];
  /** @type {TEnclosure[]} */
  const enclosures = [];
  /** @type {TNode[]} */
  const nodes = [];
  /** @type {TPool[]} */
  const pools = [];
  /** @type {(Box & { name: string, obj: StateObject })[]} */
  const srcBoxes = [];
  /** @type {{ key: string, d: string }[]} */
  const busPaths = [];
  /** @type {TGate[]} */
  const gates = [];
  /** @type {{ x: number, y1: number, y2: number } | null} */
  let divider = null;
  /** @type {TDividerRay[]} */
  const dividerRays = [];
  /** @type {TForeignOperator[]} */
  const foreignOperators = [];
  /** @type {TNoSeatCollaborator[]} */
  const noSeatCards = [];

  /** Maps seat name (or `"__person__"`) -> bounding box. @type {Map<string, Box>} */
  const anchorOf = new Map();
  /** @type {TNode | null} */
  let placedHub = null;
  let defaultOpX = T_PAD + 12;
  let defaultOpY = T_PAD + 12;

  /**
   * Computes size of a hardware enclosure holding standalone seats + folded pools.
   * @param {StateObject[]} devSeats
   * @param {string} devKey
   * @param {number} maxCols
   */
  const measureEnclosure = (devSeats, devKey, maxCols) => {
    const {
      standalone,
      pools: pList,
      expandedGroups,
    } = foldDeviceSeats(devSeats, devKey, expanded);
    const total = Math.max(1, standalone.length + pList.length);
    const cols = Math.min(maxCols, total);
    const rows = Math.ceil(total / cols);
    const itemH =
      pList.length > 0 && standalone.length === 0 ? T_POOL_H : Math.max(T_SEAT_H, T_POOL_H);
    const w = T_ENC_PAD * 2 + cols * T_SEAT_W + (cols - 1) * T_GAP;
    const h = T_ENC_HEAD + T_ENC_PAD + rows * itemH + (rows - 1) * T_GAP + T_ENC_PAD;
    return { standalone, pList, expandedGroups, cols, rows, itemH, w, h };
  };

  /**
   * Places a hardware enclosure at `(x, y)` and emits its nodes & pools.
   * @param {{
   *   name: string,
   *   keyId?: string,
   *   deviceName?: string | null,
   *   local: boolean,
   *   seats: StateObject[],
   *   user: string,
   *   isForeign: boolean,
   * }} dev
   * @param {number} x
   * @param {number} y
   * @param {number} maxCols
   */
  const placeEnclosure = (dev, x, y, maxCols) => {
    const devKey = `${dev.user}|${dev.keyId ?? dev.name}`;
    const enclKey = `encl:${devKey}`;
    const eOff = nodeOffsets.get(enclKey) ?? { dx: 0, dy: 0 };
    const baseX = Math.round(x + eOff.dx);
    const baseY = Math.round(y + eOff.dy);
    const m = measureEnclosure(dev.seats, devKey, maxCols);
    const asleep =
      dev.seats.length > 0 &&
      dev.seats.every((s) => s["state"] === "unknown" || s["state"] === "stopped");
    /** @type {TNode[]} */
    const encNodes = [];
    /** @type {TPool[]} */
    const encPools = [];
    const items = [
      ...m.standalone.map((s) => ({ kind: /** @type {const} */ ("seat"), s })),
      ...m.pList.map((p) => ({ kind: /** @type {const} */ ("pool"), p })),
    ];
    for (let i = 0; i < items.length; i++) {
      const col = i % m.cols;
      const row = Math.floor(i / m.cols);
      const ix = baseX + T_ENC_PAD + col * (T_SEAT_W + T_GAP);
      const iy = baseY + T_ENC_HEAD + T_ENC_PAD + row * (m.itemH + T_GAP);
      const item = items[i];
      if (item === undefined) continue;
      if (item.kind === "seat") {
        const node = withOffset({
          x: ix,
          y: iy,
          w: T_SEAT_W,
          h: T_SEAT_H,
          name: String(item.s["seat"]),
          obj: item.s,
          device: dev.deviceName !== undefined ? dev.deviceName : dev.name,
          user: dev.user,
          isHub: false,
          isForeign: dev.isForeign,
          isBlackbox: false,
        });
        encNodes.push(node);
        nodes.push(node);
        anchorOf.set(node.name, node);
      } else {
        const pool = applyBoxOffset(
          {
            x: ix,
            y: iy,
            w: T_POOL_W,
            h: T_POOL_H,
            key: item.p.key,
            prefix: item.p.prefix,
            device: dev.name,
            seats: item.p.seats,
            working: item.p.working,
            idle: item.p.idle,
            stopped: item.p.stopped,
          },
          `pool:${item.p.key}`,
        );
        encPools.push(pool);
        pools.push(pool);
        for (const member of pool.seats) anchorOf.set(String(member["seat"]), pool);
      }
    }
    // Auto-hug children cleanly so moving a seat/pool inside an enclosure smoothly resizes its parent frame!
    let ex = baseX;
    let ey = baseY;
    let ew = m.w;
    let eh = m.h;
    const allChildren = [...encNodes, ...encPools];
    if (allChildren.length > 0) {
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const c of allChildren) {
        if (c.x < minX) minX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.x + c.w > maxX) maxX = c.x + c.w;
        if (c.y + c.h > maxY) maxY = c.y + c.h;
      }
      ex = Math.round(minX - T_ENC_PAD);
      ey = Math.round(minY - T_ENC_HEAD - T_ENC_PAD);
      ew = Math.max(T_SEAT_W + T_ENC_PAD * 2, Math.round(maxX + T_ENC_PAD - ex));
      eh = Math.max(T_ENC_HEAD + T_SEAT_H + T_ENC_PAD * 2, Math.round(maxY + T_ENC_PAD - ey));
    }
    const enc = {
      x: ex,
      y: ey,
      w: ew,
      h: eh,
      key: enclKey,
      name: dev.name,
      local: dev.local,
      asleep,
      user: dev.user,
      isForeign: dev.isForeign,
      seats: encNodes,
      pools: encPools,
      expandedPools: m.expandedGroups,
    };
    enclosures.push(enc);
    return enc;
  };

  /** Creates a draggable collaborator person medallion centered at `(cx, cy)`. */
  const makeForeignOperator = (
    /** @type {string} */ user,
    /** @type {number} */ cx,
    /** @type {number} */ cy,
    r = 26,
  ) => {
    const box = applyBoxOffset({ x: cx - r, y: cy - r, w: r * 2, h: r * 2 }, `fop:${user}`);
    const meta = collabMetaByUser.get(user);
    const isUnknown = user === "unknown";
    /** @type {"collaborator" | "owner" | "unknown"} */
    const role = isUnknown ? "unknown" : (meta?.role ?? "collaborator");
    return {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      user,
      label: shortUserHandle(user),
      displayName: isUnknown ? "Owner unknown" : (meta?.displayName ?? shortUserHandle(user)),
      role,
      prefix: meta?.prefix ?? "",
      privacyNote: isUnknown
        ? "owner unknown · off this computer"
        : "their computers are not shown to you",
      cx: Math.round(box.x + box.w / 2),
      cy: Math.round(box.y + box.h / 2),
      r,
    };
  };

  /**
   * Creates a card for a person who takes part on this line (`collaborator.list`) with 0 visible seats.
   * @param {string} user
   * @param {number} x
   * @param {number} y
   * @returns {TNoSeatCollaborator}
   */
  const makeNoSeatCard = (user, x, y) => {
    const meta = collabMetaByUser.get(user);
    const role = meta?.role === "owner" ? "owner" : "collaborator";
    const box = applyBoxOffset({ x, y, w: T_NO_SEAT_W, h: T_NO_SEAT_H }, `noseat:${user}`);
    return {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      user,
      role,
      statusLine: role === "owner" ? "line owner" : "takes part, with no seat yet",
      nextStepLine:
        role === "owner" ? "no seats opened to you now" : "a session of theirs is still to join",
      prefix: meta?.prefix ?? "",
    };
  };

  /** Adaptive grid column count for a participant sector based on seat count. */
  const sectorColsFor = (/** @type {number} */ count) => {
    if (count <= 1) return 1;
    if (count <= 4) return 2;
    if (count <= 9) return 3;
    return 4;
  };

  const rawOptW = Number.isFinite(opts.width) ? opts.width : 960;
  let totalW = Math.max(820, Math.round(rawOptW));
  let totalH = 380;

  if (team && foreignUsers.length === 1) {
    // ── 2-PERSON PROPORTIONAL VERTICAL SPLIT: Left YOU | Full-bleed Trust Axis | Right Collaborator ──
    const fu = /** @type {string} */ (foreignUsers[0]);
    const fSeats = seats.filter((s) => userOf(s) === fu).sort(byName);
    const vis = visMap.get(fu) ?? "blackbox";
    const ownAllCount = Math.max(1, ownSeats.length + (hubObj !== null ? 1 : 0));
    const fCount = Math.max(1, fSeats.length);
    const share = Math.min(0.75, Math.max(0.25, ownAllCount / (ownAllCount + fCount)));

    const srcColW = sources.length > 0 ? T_SRC_W + 24 : 0;
    const ownInnerPad = 22;
    const ownCols = sectorColsFor(Math.max(1, ownSeats.length));
    const ownGridW = ownCols * T_SEAT_W + Math.max(0, ownCols - 1) * T_GAP;
    const devMeasured = ownDevices.map((d) => ({
      d,
      m: measureEnclosure(d.seats, `${me}|${d.name}`, 2),
    }));
    const useEnclosures =
      ownDevices.length > 1 ||
      devMeasured.some((x) => x.m.pList.length > 0 || x.m.expandedGroups.length > 0);
    const devRowW =
      devMeasured.reduce((acc, x) => acc + x.m.w, 0) + Math.max(0, devMeasured.length - 1) * 16;
    const ownMinW = Math.max(
      260,
      ownInnerPad * 2 +
        srcColW +
        Math.max(hubObj !== null ? T_HUB_W + 24 : 0, useEnclosures ? devRowW : ownGridW),
    );

    /** @type {Map<string, { groupKey: string, name: string, realName: string | null, seats: StateObject[] }>} */
    const fDevMap = new Map();
    if (vis === "transparent") {
      for (const s of fSeats) {
        const preview = /** @type {{ device_name?: unknown } | undefined} */ (
          s["transparent_preview"]
        );
        const realName = str(s["device_name"]) ?? str(preview?.device_name);
        const groupKey = realName !== null ? `named:${realName}` : "unnamed";
        let entry = fDevMap.get(groupKey);
        if (entry === undefined) {
          entry = {
            groupKey,
            name: realName ?? UNNAMED_COMPUTER_LABEL,
            realName,
            seats: [],
          };
          fDevMap.set(groupKey, entry);
        }
        entry.seats.push(s);
      }
    }
    const fDevMeasured =
      vis === "transparent"
        ? [...fDevMap.values()].map((item) => ({
            ...item,
            m: measureEnclosure(item.seats, `${fu}|${item.groupKey}`, 2),
          }))
        : [];
    const fEncRowW =
      fDevMeasured.reduce((acc, x) => acc + x.m.w, 0) + Math.max(0, fDevMeasured.length - 1) * 12;

    const fCols = sectorColsFor(fCount);
    const fRows = Math.ceil(fCount / fCols);
    const fMinW = Math.max(
      260,
      fSeats.length === 0
        ? 24 * 2 + T_NO_SEAT_W
        : vis === "transparent"
          ? 24 * 2 + fEncRowW
          : 24 * 2 + fCols * T_SEAT_W + Math.max(0, fCols - 1) * T_GAP,
    );

    const gapW = 84;
    const targetSpan = Math.max(totalW - T_PAD * 2 - gapW, ownMinW + fMinW);
    const ownZoneW = Math.max(ownMinW, Math.round(targetSpan * share));
    const fZoneW = Math.max(fMinW, Math.round(targetSpan * (1 - share)));
    const ownZoneX = T_PAD;
    const ownZoneY = T_PAD;
    const divX = ownZoneX + ownZoneW + Math.round(gapW / 2);
    const foreignX = ownZoneX + ownZoneW + gapW;

    const ownCenterX = ownZoneX + srcColW + (ownZoneW - srcColW) / 2;
    defaultOpX = Math.round(ownCenterX - 26);
    defaultOpY = ownZoneY + 26;
    let curY = defaultOpY + 86;

    /** @type {TNode | null} */
    let hubNode = null;
    if (hubObj !== null) {
      hubNode = withOffset({
        x: Math.round(ownCenterX - T_HUB_W / 2),
        y: curY,
        w: T_HUB_W,
        h: T_HUB_H,
        name: String(hubObj["seat"]),
        obj: hubObj,
        device: ownDeviceName(hubObj),
        user: me,
        isHub: true,
        isForeign: false,
        isBlackbox: false,
      });
      placedHub = hubNode;
      nodes.push(hubNode);
      anchorOf.set(hubNode.name, hubNode);
      curY += T_HUB_H + 34;
    }

    for (let i = 0; i < sources.length; i++) {
      const s = /** @type {StateObject} */ (sources[i]);
      const sb = applyBoxOffset(
        {
          x: ownZoneX + 14,
          y: curY + i * (T_SRC_H + 8),
          w: T_SRC_W,
          h: T_SRC_H,
          name: String(s["seat"]),
          obj: s,
        },
        `src:${String(s["seat"])}`,
      );
      srcBoxes.push(sb);
      anchorOf.set(sb.name, sb);
    }

    let ownBottom = curY + 60;
    if (useEnclosures) {
      let dx = ownZoneX + srcColW + Math.max(14, (ownZoneW - srcColW - devRowW) / 2);
      let maxEncH = 0;
      for (const item of devMeasured) {
        const enc = placeEnclosure(
          {
            name: item.d.name,
            local: item.d.local,
            seats: item.d.seats,
            user: me,
            isForeign: false,
          },
          Math.round(dx),
          curY,
          2,
        );
        if (hubNode !== null) {
          const cx = enc.x + enc.w / 2;
          const midY = Math.round((hubNode.y + hubNode.h + enc.y) / 2);
          busPaths.push({
            key: `bus-own-${enc.name}`,
            d: `M ${hubNode.x + hubNode.w / 2} ${hubNode.y + hubNode.h} V ${midY} H ${cx} V ${enc.y}`,
          });
        }
        dx += item.m.w + 16;
        if (item.m.h > maxEncH) maxEncH = item.m.h;
      }
      ownBottom = curY + maxEncH + 28;
    } else {
      const sortedOwn = [...ownSeats].sort(byName);
      const startX = Math.round(ownCenterX - ownGridW / 2);
      const ownRows = Math.ceil(sortedOwn.length / ownCols);
      for (let i = 0; i < sortedOwn.length; i++) {
        const s = /** @type {StateObject} */ (sortedOwn[i]);
        const node = withOffset({
          x: startX + (i % ownCols) * (T_SEAT_W + T_GAP),
          y: curY + Math.floor(i / ownCols) * (T_SEAT_H + T_GAP),
          w: T_SEAT_W,
          h: T_SEAT_H,
          name: String(s["seat"]),
          obj: s,
          device: ownDeviceName(s),
          user: me,
          isHub: false,
          isForeign: false,
          isBlackbox: false,
        });
        nodes.push(node);
        anchorOf.set(node.name, node);
      }
      ownBottom = curY + Math.max(1, ownRows) * T_SEAT_H + Math.max(0, ownRows - 1) * T_GAP + 36;
    }

    // Foreign collaborator territory on right with symmetrical draggable Person Medallion
    const fCenterX = foreignX + fZoneW / 2;
    const fOpCy = ownZoneY + 52;
    foreignOperators.push(makeForeignOperator(fu, Math.round(fCenterX), fOpCy, 26));
    const fStartY = fOpCy + 76;
    let fBottom = fStartY + 60;
    if (fSeats.length === 0) {
      noSeatCards.push(makeNoSeatCard(fu, Math.round(fCenterX - T_NO_SEAT_W / 2), fStartY));
      fBottom = fStartY + T_NO_SEAT_H + 36;
    } else if (vis === "transparent" && fDevMeasured.length > 0) {
      let ex = Math.round(fCenterX - fEncRowW / 2);
      let maxFH = 0;
      for (const item of fDevMeasured) {
        placeEnclosure(
          {
            name: item.name,
            keyId: item.groupKey,
            deviceName: item.realName,
            local: false,
            seats: item.seats,
            user: fu,
            isForeign: true,
          },
          ex,
          fStartY,
          2,
        );
        ex += item.m.w + 12;
        if (item.m.h > maxFH) maxFH = item.m.h;
      }
      fBottom = fStartY + maxFH + 36;
    } else {
      const fGridW = fCols * T_SEAT_W + Math.max(0, fCols - 1) * T_GAP;
      const fStartX = Math.round(fCenterX - fGridW / 2);
      for (let i = 0; i < fSeats.length; i++) {
        const s = /** @type {StateObject} */ (fSeats[i]);
        const node = withOffset({
          x: fStartX + (i % fCols) * (T_SEAT_W + T_GAP),
          y: fStartY + Math.floor(i / fCols) * (T_SEAT_H + T_GAP),
          w: T_SEAT_W,
          h: T_SEAT_H,
          name: String(s["seat"]),
          obj: s,
          device: null,
          user: fu,
          isHub: false,
          isForeign: true,
          isBlackbox: vis === "blackbox",
        });
        nodes.push(node);
        anchorOf.set(node.name, node);
      }
      fBottom = fStartY + fRows * T_SEAT_H + Math.max(0, fRows - 1) * T_GAP + 36;
    }

    const totalZonesH = Math.max(260, ownBottom - ownZoneY, fBottom - ownZoneY);
    zones.push(
      {
        x: ownZoneX,
        y: ownZoneY,
        w: ownZoneW,
        h: totalZonesH,
        user: me,
        isForeign: false,
        visibility: "transparent",
        seatCount: ownSeats.length + (hubObj !== null ? 1 : 0),
      },
      {
        x: foreignX,
        y: ownZoneY,
        w: fZoneW,
        h: totalZonesH,
        user: fu,
        isForeign: true,
        visibility: vis,
        seatCount: fSeats.length,
      },
    );
    divider = { x: divX, y1: -2400, y2: ownZoneY + totalZonesH + 2400 };
    const rawGates = opts.openGatesList ?? [];
    for (let gi = 0; gi < rawGates.length; gi++) {
      const g = rawGates[gi];
      if (!g) continue;
      const gw = 98;
      const gh = 26;
      const gy = Math.round(
        ownZoneY + totalZonesH / 2 - gh / 2 + (gi - (rawGates.length - 1) / 2) * 34,
      );
      gates.push({
        id: g.id,
        x: Math.round(divX - gw / 2),
        y: gy,
        w: gw,
        h: gh,
        fromUser: g.fromUser,
        toUser: g.toUser,
        maxDeliver: g.maxDeliver,
        seats: g.seats,
      });
      if (hubNode !== null) {
        const hx = hubNode.x + hubNode.w;
        const hy = hubNode.y + hubNode.h / 2;
        const gxL = divX - gw / 2;
        const gxR = divX + gw / 2;
        const gMidY = gy + gh / 2;
        busPaths.push({
          key: `gate-wire-${g.id}`,
          d: `M ${hx} ${hy} C ${(hx + gxL) / 2} ${hy} ${(hx + gxL) / 2} ${gMidY} ${gxL} ${gMidY} M ${gxR} ${gMidY} H ${foreignX}`,
        });
      }
    }
    totalW = Math.max(totalW, foreignX + fZoneW + T_PAD);
    totalH = ownZoneY + totalZonesH + T_PAD;
  } else if (team) {
    // ── 3+ PERSON UNIFIED PROPORTIONAL RADIAL SECTORS ──
    // Anchor the ray between YOU (left/top-left) and Collab 1 (top-right) straight UP (-90deg).
    // Going clockwise from -90deg: Collab 1 -> Collab 2 -> ... -> YOU.
    // Equal weights on 3 people produce the classic symmetric Y (-90deg, +30deg, +150deg);
    // adding seats dynamically widens that participant's angular wedge and computes the tightest
    // per-sector radial distance so neither medallions nor seat cards ever cross a divider ray.
    const ownList = [...(hubObj !== null ? [hubObj] : []), ...ownSeats].sort(byName);
    const participants = [
      ...foreignUsers.map((fu) => ({
        user: fu,
        isForeign: true,
        seats: seats.filter((s) => userOf(s) === fu).sort(byName),
      })),
      { user: me, isForeign: false, seats: ownList },
    ];
    const n = participants.length;
    const weights = participants.map((p) => Math.max(1, p.seats.length));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const minAngle =
      n === 3 ? Math.PI / 3 : Math.min(((2 * Math.PI) / n) * 0.55, (42 * Math.PI) / 180);
    const remAngle = Math.max(0, 2 * Math.PI - n * minAngle);
    const spans = weights.map((w) => minAngle + (remAngle * w) / Math.max(1, totalWeight));

    /** Normalizes angle into (-PI, PI]. @param {number} a */
    const wrapPi = (a) => {
      let x = a;
      while (x > Math.PI) x -= 2 * Math.PI;
      while (x < -Math.PI) x += 2 * Math.PI;
      return x;
    };

    /** Euclidean distance from (px, py) to the half-ray leaving (0, 0) at `angle`. */
    const distToRay = (
      /** @type {number} */ px,
      /** @type {number} */ py,
      /** @type {number} */ angle,
    ) => {
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const proj = Math.max(0, px * ux + py * uy);
      return Math.hypot(px - proj * ux, py - proj * uy);
    };

    const pointClear = (
      /** @type {number} */ px,
      /** @type {number} */ py,
      /** @type {number} */ a0,
      /** @type {number} */ a1,
      /** @type {number} */ mid,
      /** @type {number} */ halfSpan,
      /** @type {number} */ margin,
      /** @type {number} */ minOriginDist,
    ) => {
      if (Math.hypot(px, py) < minOriginDist) return false;
      if (Math.abs(wrapPi(Math.atan2(py, px) - mid)) >= halfSpan) return false;
      return distToRay(px, py, a0) >= margin && distToRay(px, py, a1) >= margin;
    };

    const rectClear = (
      /** @type {number} */ x0,
      /** @type {number} */ y0,
      /** @type {number} */ x1,
      /** @type {number} */ y1,
      /** @type {number} */ a0,
      /** @type {number} */ a1,
      /** @type {number} */ mid,
      /** @type {number} */ halfSpan,
      /** @type {number} */ margin,
      /** @type {number} */ minOriginDist,
    ) => {
      const stepsX = Math.max(2, Math.ceil((x1 - x0) / 56));
      const stepsY = Math.max(2, Math.ceil((y1 - y0) / 56));
      for (let i = 0; i <= stepsX; i++) {
        const px = x0 + ((x1 - x0) * i) / stepsX;
        if (
          !pointClear(px, y0, a0, a1, mid, halfSpan, margin, minOriginDist) ||
          !pointClear(px, y1, a0, a1, mid, halfSpan, margin, minOriginDist)
        ) {
          return false;
        }
      }
      for (let j = 1; j < stepsY; j++) {
        const py = y0 + ((y1 - y0) * j) / stepsY;
        if (
          !pointClear(x0, py, a0, a1, mid, halfSpan, margin, minOriginDist) ||
          !pointClear(x1, py, a0, a1, mid, halfSpan, margin, minOriginDist)
        ) {
          return false;
        }
      }
      return pointClear((x0 + x1) / 2, (y0 + y1) / 2, a0, a1, mid, halfSpan, margin, minOriginDist);
    };

    const OP_R = 26;
    const OP_TO_GRID = 96;
    const hasSrcs = sources.length > 0;
    const srcStackH = hasSrcs ? sources.length * T_SRC_H + (sources.length - 1) * 8 : 0;

    /**
     * @type {{
     *   p: (typeof participants)[number],
     *   a0: number,
     *   mid: number,
     *   bestR: number,
     *   cols: number,
     *   gridW: number,
     *   gridH: number,
     *   opCx: number,
     *   opCy: number,
     *   gridX: number,
     *   gridY: number,
     *   srcX: number,
     *   srcY: number,
     * }[]}
     */
    const placedSectors = [];
    let angleCursor = -Math.PI / 2;

    for (let i = 0; i < n; i++) {
      const p = /** @type {(typeof participants)[number]} */ (participants[i]);
      const span = /** @type {number} */ (spans[i]);
      const a0 = angleCursor;
      const a1 = a0 + span;
      const mid = a0 + span / 2;
      const halfSpan = span / 2;
      angleCursor = a1;

      const sectorHub = !p.isForeign ? hubObj : null;
      const gridSeats = sectorHub !== null ? p.seats.filter((s) => s["seat"] !== hubName) : p.seats;
      const hasNoSeatCard = p.isForeign && gridSeats.length === 0;
      const cols = sectorColsFor(Math.max(1, gridSeats.length));
      const rows = gridSeats.length > 0 ? Math.ceil(gridSeats.length / cols) : 0;
      const gridW = hasNoSeatCard
        ? T_NO_SEAT_W
        : gridSeats.length > 0
          ? cols * T_SEAT_W + Math.max(0, cols - 1) * T_GAP
          : T_HUB_W;
      const gridH = hasNoSeatCard
        ? T_NO_SEAT_H
        : rows > 0
          ? rows * T_SEAT_H + Math.max(0, rows - 1) * T_GAP
          : 0;
      const hubExtraH = sectorHub !== null ? T_HUB_H + (gridSeats.length > 0 ? 24 : 0) : 0;
      const blockW = Math.max(gridW, sectorHub !== null ? T_HUB_W : 0);
      const blockH = OP_TO_GRID + hubExtraH + gridH;
      const includeSrcs = !p.isForeign && hasSrcs;

      const gateRayMargin = (opts.openGatesList?.length ?? 0) > 0 ? 58 : 28;
      const fitsAt = (/** @type {number} */ r) => {
        const scx = Math.cos(mid) * r;
        const scy = Math.sin(mid) * r;
        const topY = scy - blockH / 2;
        const opCx = scx;
        const opCy = topY + OP_R;
        const bx0 = scx - blockW / 2;
        const by0 = topY + OP_TO_GRID;
        if (!pointClear(opCx, opCy, a0, a1, mid, halfSpan, 58, 74)) return false;
        if (
          !rectClear(
            bx0,
            by0,
            bx0 + blockW,
            by0 + hubExtraH + gridH,
            a0,
            a1,
            mid,
            halfSpan,
            gateRayMargin,
            48,
          )
        ) {
          return false;
        }
        if (includeSrcs) {
          const sx0 = bx0 - T_SRC_W - 20;
          if (!rectClear(sx0, by0, sx0 + T_SRC_W, by0 + srcStackH, a0, a1, mid, halfSpan, 22, 46)) {
            return false;
          }
        }
        return true;
      };

      let lo = 132;
      let hi = 240;
      while (hi < 920 && !fitsAt(hi)) hi += 80;
      if (fitsAt(lo)) {
        hi = lo;
      } else {
        for (let iter = 0; iter < 14; iter++) {
          const midR = (lo + hi) / 2;
          if (fitsAt(midR)) hi = midR;
          else lo = midR;
        }
      }
      const bestR = Math.round(hi);
      const scx = Math.round(Math.cos(mid) * bestR);
      const scy = Math.round(Math.sin(mid) * bestR);
      const topY = Math.round(scy - blockH / 2);
      const gridX = Math.round(scx - gridW / 2);
      const hubY = topY + OP_TO_GRID;
      const gridY = hubY + hubExtraH;
      placedSectors.push({
        p,
        a0,
        mid,
        bestR,
        cols,
        gridW: blockW,
        gridH: hubExtraH + gridH,
        opCx: scx,
        opCy: topY + OP_R,
        gridX: Math.round(scx - blockW / 2),
        gridY: hubY,
        srcX: Math.round(scx - blockW / 2) - T_SRC_W - 20,
        srcY: hubY,
      });
      // Keep exact per-sector seat placement coordinates on the sector entry
      Object.assign(placedSectors[placedSectors.length - 1] ?? {}, {
        seatGridX: gridX,
        seatGridY: gridY,
      });
    }

    // Frame the radial constellation cleanly around the junction and center inside totalW
    let minX = -32;
    let maxX = 32;
    let minY = -32;
    let maxY = 32;
    for (const ps of placedSectors) {
      const fopPadX = ps.p.isForeign ? 96 : 34;
      minX = Math.min(minX, ps.opCx - fopPadX, ps.gridX);
      maxX = Math.max(maxX, ps.opCx + fopPadX, ps.gridX + ps.gridW);
      minY = Math.min(minY, ps.opCy - 34, ps.gridY);
      maxY = Math.max(maxY, ps.opCy + 60, ps.gridY + ps.gridH);
      if (!ps.p.isForeign && hasSrcs) {
        minX = Math.min(minX, ps.srcX);
        maxY = Math.max(maxY, ps.srcY + srcStackH);
      }
    }
    const padX = 56;
    const padY = 44;
    const contentW = Math.round(maxX - minX + padX * 2);
    const contentH = Math.round(maxY - minY + padY * 2);
    totalW = Math.max(totalW, contentW);
    totalH = Math.max(440, contentH);
    const shiftX = Math.round(padX + Math.max(0, (totalW - contentW) / 2) - minX);
    const shiftY = Math.round(padY - minY);
    const RAY_LEN = 3200;

    /** @type {Map<string, number>} */
    const sectorIndexByUser = new Map();
    for (let si = 0; si < placedSectors.length; si++) {
      const ps =
        /** @type {(typeof placedSectors)[number] & { seatGridX?: number, seatGridY?: number }} */ (
          placedSectors[si]
        );
      sectorIndexByUser.set(ps.p.user, si);
      dividerRays.push({
        x1: shiftX,
        y1: shiftY,
        x2: Math.round(shiftX + Math.cos(ps.a0) * RAY_LEN),
        y2: Math.round(shiftY + Math.sin(ps.a0) * RAY_LEN),
      });

      const opCx = ps.opCx + shiftX;
      const opCy = ps.opCy + shiftY;
      if (!ps.p.isForeign) {
        defaultOpX = opCx - OP_R;
        defaultOpY = opCy - OP_R;
      } else {
        foreignOperators.push(makeForeignOperator(ps.p.user, opCx, opCy, OP_R));
      }

      const sectorLeft = ps.gridX + shiftX;
      const sectorTop = ps.gridY + shiftY;
      zones.push({
        x: sectorLeft - 14,
        y: opCy - OP_R - 8,
        w: Math.max(ps.gridW + 28, 120),
        h: sectorTop + ps.gridH - (opCy - OP_R) + 22,
        user: ps.p.user,
        isForeign: ps.p.isForeign,
        visibility: ps.p.isForeign ? (visMap.get(ps.p.user) ?? "blackbox") : "transparent",
        seatCount: ps.p.seats.length,
      });

      const sectorHub = !ps.p.isForeign ? hubObj : null;
      if (sectorHub !== null) {
        const hubNode = withOffset({
          x: Math.round(opCx - T_HUB_W / 2),
          y: sectorTop,
          w: T_HUB_W,
          h: T_HUB_H,
          name: String(sectorHub["seat"]),
          obj: sectorHub,
          device: ownDeviceName(sectorHub),
          user: ps.p.user,
          isHub: true,
          isForeign: false,
          isBlackbox: false,
        });
        placedHub = hubNode;
        nodes.push(hubNode);
        anchorOf.set(hubNode.name, hubNode);
      }

      const gridSeats =
        sectorHub !== null ? ps.p.seats.filter((s) => s["seat"] !== hubName) : ps.p.seats;
      const startX = (ps.seatGridX ?? ps.gridX) + shiftX;
      const startY = (ps.seatGridY ?? ps.gridY) + shiftY;
      if (ps.p.isForeign && gridSeats.length === 0) {
        noSeatCards.push(makeNoSeatCard(ps.p.user, Math.round(opCx - T_NO_SEAT_W / 2), startY));
      }
      for (let j = 0; j < gridSeats.length; j++) {
        const s = /** @type {StateObject} */ (gridSeats[j]);
        const node = withOffset({
          x: startX + (j % ps.cols) * (T_SEAT_W + T_GAP),
          y: startY + Math.floor(j / ps.cols) * (T_SEAT_H + T_GAP),
          w: T_SEAT_W,
          h: T_SEAT_H,
          name: String(s["seat"]),
          obj: s,
          device: ps.p.isForeign ? null : ownDeviceName(s),
          user: ps.p.user,
          isHub: false,
          isForeign: ps.p.isForeign,
          isBlackbox: ps.p.isForeign && (visMap.get(ps.p.user) ?? "blackbox") === "blackbox",
        });
        nodes.push(node);
        anchorOf.set(node.name, node);
      }

      if (!ps.p.isForeign && hasSrcs) {
        for (let srcIdx = 0; srcIdx < sources.length; srcIdx++) {
          const src = /** @type {StateObject} */ (sources[srcIdx]);
          const sb = applyBoxOffset(
            {
              x: ps.srcX + shiftX,
              y: ps.srcY + shiftY + srcIdx * (T_SRC_H + 8),
              w: T_SRC_W,
              h: T_SRC_H,
              name: String(src["seat"]),
              obj: src,
            },
            `src:${String(src["seat"])}`,
          );
          srcBoxes.push(sb);
          anchorOf.set(sb.name, sb);
        }
      }
    }

    // Place all explicit cross-user `open` gate airlocks cleanly on the boundary ray (for adjacent
    // sectors) or midpoint bridge (for non-adjacent / unseen-seat pairs), staggering multi-gate
    // pairs so bidirectional gates never stack on top of one another.
    const rawGates = opts.openGatesList ?? [];
    /** @type {Map<string, typeof rawGates>} */
    const gatesByPair = new Map();
    for (const g of rawGates) {
      const pairKey = [g.fromUser, g.toUser].sort().join("|");
      const list = gatesByPair.get(pairKey) ?? [];
      list.push(g);
      gatesByPair.set(pairKey, list);
    }
    const gw = 98;
    const gh = 26;
    for (const list of gatesByPair.values()) {
      const sample = list[0];
      if (sample === undefined) continue;
      const idxA = sectorIndexByUser.get(sample.fromUser);
      const idxB = sectorIndexByUser.get(sample.toUser);
      let baseX = shiftX;
      let baseY = shiftY;
      let stepX = 0;
      let stepY = 34;

      if (idxA !== undefined && idxB !== undefined && idxA !== idxB) {
        const psA = /** @type {(typeof placedSectors)[number]} */ (placedSectors[idxA]);
        const psB = /** @type {(typeof placedSectors)[number]} */ (placedSectors[idxB]);
        const isAdjacentNext = (idxA + 1) % n === idxB;
        const isAdjacentPrev = (idxB + 1) % n === idxA;
        if (isAdjacentNext || isAdjacentPrev) {
          const rayAngle = isAdjacentNext ? psB.a0 : psA.a0;
          const gateR = Math.min(
            180,
            Math.max(92, Math.round(((psA.bestR + psB.bestR) / 2) * 0.56)),
          );
          baseX = shiftX + Math.cos(rayAngle) * gateR;
          baseY = shiftY + Math.sin(rayAngle) * gateR;
          if (Math.abs(Math.sin(rayAngle)) >= 0.35) {
            stepX = Math.cos(rayAngle) * 36;
            stepY = Math.sin(rayAngle) * 36;
          }
        } else {
          const cxA = shiftX + psA.gridX + psA.gridW / 2;
          const cyA = shiftY + psA.gridY + psA.gridH / 2;
          const cxB = shiftX + psB.gridX + psB.gridW / 2;
          const cyB = shiftY + psB.gridY + psB.gridH / 2;
          baseX = (cxA + cxB) / 2;
          baseY = (cyA + cyB) / 2;
        }
      } else if (idxA !== undefined || idxB !== undefined) {
        const known = /** @type {(typeof placedSectors)[number]} */ (
          placedSectors[idxA ?? /** @type {number} */ (idxB)]
        );
        baseX = shiftX + Math.cos(known.mid) * 76;
        baseY = shiftY + Math.sin(known.mid) * 76;
      }

      for (let gi = 0; gi < list.length; gi++) {
        const g = /** @type {(typeof rawGates)[number]} */ (list[gi]);
        const offset = gi - (list.length - 1) / 2;
        const gx = Math.round(baseX + offset * stepX - gw / 2);
        const gy = Math.round(baseY + offset * stepY - gh / 2);
        gates.push({
          id: g.id,
          x: gx,
          y: gy,
          w: gw,
          h: gh,
          fromUser: g.fromUser,
          toUser: g.toUser,
          maxDeliver: g.maxDeliver,
          seats: g.seats,
        });
      }
    }
  } else if (mode === "star" && ownDevices.length > 1) {
    // ── SINGLE-USER MULTI-DEVICE STAR (my-fleet, scale-fleet) ──
    const measured = ownDevices.map((d) => ({
      d,
      m: measureEnclosure(d.seats, `${me}|${d.name}`, ownDevices.length >= 3 ? 2 : 3),
    }));
    const rowGap = 20;
    const rowW =
      measured.reduce((acc, x) => acc + x.m.w, 0) + Math.max(0, measured.length - 1) * rowGap;
    totalW = Math.max(820, rowW + T_PAD * 2);

    const hubY = T_PAD + 4;
    const hubX = Math.round((totalW - T_HUB_W) / 2);
    /** @type {TNode | null} */
    let hubNode = null;
    if (hubObj !== null) {
      hubNode = withOffset({
        x: hubX,
        y: hubY,
        w: T_HUB_W,
        h: T_HUB_H,
        name: String(hubObj["seat"]),
        obj: hubObj,
        device: ownDeviceName(hubObj),
        user: me,
        isHub: true,
        isForeign: false,
        isBlackbox: false,
      });
      placedHub = hubNode;
      defaultOpX = Math.min(totalW - T_PAD - 56, hubX + T_HUB_W + 58);
      defaultOpY = Math.round(hubY + (T_HUB_H - 52) / 2);
      nodes.push(hubNode);
      anchorOf.set(hubNode.name, hubNode);

      // Inbound sources cleanly flanking hub left (reserve >= 34px top margin for "Sources" heading)
      const srcYStart = Math.max(
        T_PAD + 10,
        hubY +
          Math.max(
            0,
            (T_HUB_H - (sources.length * T_SRC_H + Math.max(0, sources.length - 1) * 8)) / 2,
          ),
      );
      const srcX = Math.max(T_PAD, hubX - T_SRC_W - 64);
      for (let i = 0; i < sources.length; i++) {
        const s = /** @type {StateObject} */ (sources[i]);
        const sy = Math.round(srcYStart + i * (T_SRC_H + 8));
        const sb = applyBoxOffset(
          { x: srcX, y: sy, w: T_SRC_W, h: T_SRC_H, name: String(s["seat"]), obj: s },
          `src:${String(s["seat"])}`,
        );
        srcBoxes.push(sb);
        anchorOf.set(sb.name, sb);
        const y1 = sb.y + sb.h / 2;
        const y2 = hubNode.y + hubNode.h / 2 + (i - (sources.length - 1) / 2) * 10;
        const midX = (sb.x + sb.w + hubNode.x) / 2;
        busPaths.push({
          key: `src-${sb.name}`,
          d: `M ${sb.x + sb.w} ${y1} C ${midX} ${y1} ${midX} ${y2} ${hubNode.x} ${y2}`,
        });
      }
    }

    const encY = (hubNode !== null ? hubY + T_HUB_H : T_PAD) + 58;
    let ex = Math.round((totalW - rowW) / 2);
    let maxH = 0;
    for (const item of measured) {
      const enc = placeEnclosure(
        { name: item.d.name, local: item.d.local, seats: item.d.seats, user: me, isForeign: false },
        ex,
        encY,
        ownDevices.length >= 3 ? 2 : 3,
      );
      if (hubNode !== null) {
        const cx = enc.x + enc.w / 2;
        const midY = Math.round((hubNode.y + hubNode.h + enc.y) / 2);
        busPaths.push({
          key: `bus-${enc.name}`,
          d: `M ${hubNode.x + hubNode.w / 2} ${hubNode.y + hubNode.h} V ${midY} H ${cx} V ${enc.y}`,
        });
      }
      ex += item.m.w + rowGap;
      if (item.m.h > maxH) maxH = item.m.h;
    }
    totalH = encY + maxH + T_PAD;
  } else if (mode === "star") {
    // ── SINGLE-USER SINGLE-DEVICE STAR (solo-desk): Progressive Degradation — ZERO outer boxes! ──
    const sorted = [...ownSeats].sort(byName);
    const cols = Math.min(4, Math.max(1, sorted.length));
    const rows = Math.ceil(sorted.length / cols);
    const gridW = cols * T_SEAT_W + (cols - 1) * 20;
    totalW = Math.max(760, gridW + T_PAD * 2 + (sources.length > 0 ? 120 : 0));

    const hubY = T_PAD + 8;
    const hubX = Math.round((totalW - T_HUB_W) / 2);
    /** @type {TNode | null} */
    let hubNode = null;
    if (hubObj !== null) {
      hubNode = withOffset({
        x: hubX,
        y: hubY,
        w: T_HUB_W,
        h: T_HUB_H,
        name: String(hubObj["seat"]),
        obj: hubObj,
        device: opts.localDevice,
        user: me,
        isHub: true,
        isForeign: false,
        isBlackbox: false,
      });
      placedHub = hubNode;
      defaultOpX = Math.min(totalW - T_PAD - 56, hubX + T_HUB_W + 58);
      defaultOpY = Math.round(hubY + (T_HUB_H - 52) / 2);
      nodes.push(hubNode);
      anchorOf.set(hubNode.name, hubNode);
      for (let i = 0; i < sources.length; i++) {
        const s = /** @type {StateObject} */ (sources[i]);
        const sx = Math.max(T_PAD, hubX - T_SRC_W - 60);
        const sy = hubY + i * (T_SRC_H + 8);
        const sb = applyBoxOffset(
          { x: sx, y: sy, w: T_SRC_W, h: T_SRC_H, name: String(s["seat"]), obj: s },
          `src:${String(s["seat"])}`,
        );
        srcBoxes.push(sb);
        anchorOf.set(sb.name, sb);
        const midX = (sb.x + sb.w + hubNode.x) / 2;
        busPaths.push({
          key: `src-${sb.name}`,
          d: `M ${sb.x + sb.w} ${sb.y + sb.h / 2} C ${midX} ${sb.y + sb.h / 2} ${midX} ${hubNode.y + hubNode.h / 2} ${hubNode.x} ${hubNode.y + hubNode.h / 2}`,
        });
      }
    }

    const rowY = (hubNode !== null ? hubY + T_HUB_H : T_PAD) + 52;
    const startX = Math.round((totalW - gridW) / 2);
    for (let i = 0; i < sorted.length; i++) {
      const s = /** @type {StateObject} */ (sorted[i]);
      const col = i % cols;
      const row = Math.floor(i / cols);
      const nx = startX + col * (T_SEAT_W + 20);
      const ny = rowY + row * (T_SEAT_H + 22);
      const node = withOffset({
        x: nx,
        y: ny,
        w: T_SEAT_W,
        h: T_SEAT_H,
        name: String(s["seat"]),
        obj: s,
        device: opts.localDevice,
        user: me,
        isHub: false,
        isForeign: false,
        isBlackbox: false,
      });
      nodes.push(node);
      anchorOf.set(node.name, node);
      if (hubNode !== null && row === 0) {
        const cx = node.x + node.w / 2;
        const midY = Math.round((hubNode.y + hubNode.h + node.y) / 2);
        busPaths.push({
          key: `bus-solo-${node.name}`,
          d: `M ${hubNode.x + hubNode.w / 2} ${hubNode.y + hubNode.h} V ${midY} H ${cx} V ${node.y}`,
        });
      }
    }
    totalH = rowY + rows * T_SEAT_H + Math.max(0, rows - 1) * 22 + T_PAD + 8;
  } else {
    // ── MESH MODE (no star.hub, e.g. `default`): Zero fake hub, wide peer routing corridors! ──
    const sorted = [...seats].sort(byName);
    const peerGap = 112;
    const cols = Math.min(3, Math.max(1, sorted.length));
    const rows = Math.ceil(sorted.length / cols);
    const gridW = cols * T_SEAT_W + Math.max(0, cols - 1) * peerGap;
    totalW = Math.max(760, gridW + T_PAD * 2);
    const startX = Math.round((totalW - gridW) / 2);
    const startY = T_PAD + 92;
    defaultOpX = Math.round(totalW / 2 - 26);
    defaultOpY = T_PAD + 8;
    for (let i = 0; i < sorted.length; i++) {
      const s = /** @type {StateObject} */ (sorted[i]);
      const col = i % cols;
      const row = Math.floor(i / cols);
      const node = withOffset({
        x: startX + col * (T_SEAT_W + peerGap),
        y: startY + row * (T_SEAT_H + 64),
        w: T_SEAT_W,
        h: T_SEAT_H,
        name: String(s["seat"]),
        obj: s,
        device: ownDeviceName(s),
        user: userOf(s),
        isHub: false,
        isForeign: false,
        isBlackbox: false,
      });
      nodes.push(node);
      anchorOf.set(node.name, node);
    }
    // Also place inbound sources cleanly on top-left of mesh lines (e.g. `github` on `default`)
    for (let i = 0; i < sources.length; i++) {
      const s = /** @type {StateObject} */ (sources[i]);
      const sb = applyBoxOffset(
        {
          x: Math.max(T_PAD, startX - 18),
          y: T_PAD + 14 + i * (T_SRC_H + 8),
          w: T_SRC_W,
          h: T_SRC_H,
          name: String(s["seat"]),
          obj: s,
        },
        `src:${String(s["seat"])}`,
      );
      srcBoxes.push(sb);
      anchorOf.set(sb.name, sb);
    }
    totalH = startY + rows * T_SEAT_H + Math.max(0, rows - 1) * 64 + 62;
  }

  // First-class Human Operator Medallion (`YOU`) anchor — completes the human-in-the-loop topology!
  const opBox = applyBoxOffset({ x: defaultOpX, y: defaultOpY, w: 52, h: 52 }, "op:you");
  const opCx = Math.round(opBox.x + opBox.w / 2);
  const opCy = Math.round(opBox.y + opBox.h / 2);
  let opLinkPath = null;
  if (placedHub !== null) {
    const hcx = placedHub.x + placedHub.w / 2;
    const hcy = placedHub.y + placedHub.h / 2;
    const dx = opCx - hcx;
    const dy = opCy - hcy;
    if (Math.abs(dy) >= Math.abs(dx) * 0.65) {
      const above = dy < 0;
      const sx = opCx;
      const sy = above ? opBox.y + opBox.h : opBox.y;
      const ex = hcx;
      const ey = above ? placedHub.y : placedHub.y + placedHub.h;
      const my = Math.round((sy + ey) / 2);
      opLinkPath = `M ${sx} ${sy} C ${sx} ${my} ${ex} ${my} ${ex} ${ey}`;
    } else {
      const right = dx >= 0;
      const sx = right ? opBox.x : opBox.x + opBox.w;
      const sy = opCy;
      const ex = right ? placedHub.x + placedHub.w : placedHub.x;
      const ey = hcy;
      const mx = Math.round((sx + ex) / 2);
      opLinkPath = `M ${sx} ${sy} C ${mx} ${sy} ${mx} ${ey} ${ex} ${ey}`;
    }
  }
  const operator = {
    x: opBox.x,
    y: opBox.y,
    w: opBox.w,
    h: opBox.h,
    cx: opCx,
    cy: opCy,
    r: 26,
    name: me,
    linkPath: opLinkPath,
  };
  anchorOf.set("__person__", opBox);

  // ── STATIC RULE EDGES (deduplicated to at most 1 path per unordered pair) ──
  const staticEdges = extractStaticEdges(opts.rules, seats, sources, opts.seenPairs ?? new Set());
  /** @type {Map<string, StaticRuleEdge>} */
  const staticByPair = new Map();
  const kindRank = (/** @type {string} */ k) =>
    k === "deny" ? 3 : k === "manage" ? 2 : k === "subscribe" ? 1 : 0;
  for (const e of staticEdges) {
    const pk = [e.from, e.to].sort().join("|");
    const prev = staticByPair.get(pk);
    if (prev === undefined || kindRank(e.kind) > kindRank(prev.kind)) {
      staticByPair.set(pk, prev !== undefined ? { ...e, used: prev.used || e.used } : e);
    } else if (e.used && !prev.used) {
      staticByPair.set(pk, { ...prev, used: true });
    }
  }
  /** @type {{ key: string, from: string, to: string, kind: string, used: boolean, d: string }[]} */
  const rulePaths = [];
  let rIdx = 0;
  for (const e of staticByPair.values()) {
    const a = anchorOf.get(e.from);
    const b = anchorOf.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const ax = a.x + a.w / 2;
    const ay = a.y + a.h / 2;
    const bx = b.x + b.w / 2;
    const by = b.y + b.h / 2;
    const arch = e.kind === "deny" ? 42 : -36 - (rIdx++ % 2) * 14;
    const mx = (ax + bx) / 2;
    const my = Math.min(ay, by) + arch;
    rulePaths.push({
      key: `rule-${e.kind}-${e.from}-${e.to}`,
      from: e.from,
      to: e.to,
      kind: e.kind,
      used: e.used,
      d: `M ${ax} ${ay} Q ${mx} ${my} ${bx} ${by}`,
    });
  }

  /**
   * Computes a single clean SVG curve `{ d, mx, my }` between `fromName` and `toName`,
   * routing cross-user edges through their matching `open` airlock gate when present.
   * @param {string} fromName
   * @param {string} toName
   * @param {string} boundary
   * @param {boolean} conditional
   * @returns {{ d: string, mx: number, my: number } | null}
   */
  const routeBoardCurve = (fromName, toName, boundary, conditional) => {
    const a = anchorOf.get(fromName);
    const b = anchorOf.get(toName);
    if (a === undefined || b === undefined || a === b) return null;

    if (boundary === "cross_user" && gates.length > 0) {
      const fromObj = seats.find((s) => s["seat"] === fromName);
      const toObj = seats.find((s) => s["seat"] === toName);
      const fromU = fromObj !== undefined ? userOf(fromObj) : me;
      const toU = toObj !== undefined ? userOf(toObj) : me;
      const gate =
        gates.find(
          (g) =>
            g.fromUser === fromU &&
            g.toUser === toU &&
            (g.seats.includes(toName) || g.seats.includes(fromName)),
        ) ??
        gates.find(
          (g) =>
            g.fromUser === toU &&
            g.toUser === fromU &&
            (g.seats.includes(toName) || g.seats.includes(fromName)),
        ) ??
        gates.find((g) => g.fromUser === fromU && g.toUser === toU) ??
        gates.find((g) => g.fromUser === toU && g.toUser === fromU) ??
        gates.find((g) => g.seats.includes(toName) || g.seats.includes(fromName));
      if (gate !== undefined && (gate.fromUser === me || gate.toUser === me)) {
        const fromLeft = a.x < gate.x;
        const sx = fromLeft ? a.x + a.w : a.x;
        const sy = a.y + a.h / 2;
        const gx1 = fromLeft ? gate.x : gate.x + gate.w;
        const gx2 = fromLeft ? gate.x + gate.w : gate.x;
        const gy = gate.y + gate.h / 2;
        const c1 = (sx + gx1) / 2;

        const foreignBox = fromLeft ? b : a;
        const gateRightX = Math.max(gx1, gx2);
        if (foreignBox.x > gateRightX + 120) {
          if (fromLeft) {
            const ex = b.x + b.w / 2;
            const ey = b.y + b.h;
            const botY = Math.max(gy + 16, ey + 18);
            return {
              d: `M ${sx} ${sy} C ${c1} ${sy} ${c1} ${gy} ${gx1} ${gy} L ${gx2} ${gy} C ${gx2 + 34} ${gy} ${gx2 + 44} ${botY} ${ex} ${botY} L ${ex} ${ey}`,
              mx: Math.round(ex),
              my: Math.round(botY),
            };
          }
          const startX = a.x + a.w / 2;
          const startY = a.y + a.h;
          const botY = Math.max(gy + 16, startY + 18);
          const endX = b.x + b.w;
          const endY = b.y + b.h / 2;
          const c2 = (gx2 + endX) / 2;
          return {
            d: `M ${startX} ${startY} L ${startX} ${botY} C ${gx1 + 44} ${botY} ${gx1 + 34} ${gy} ${gx1} ${gy} L ${gx2} ${gy} C ${c2} ${gy} ${c2} ${endY} ${endX} ${endY}`,
            mx: Math.round(startX),
            my: Math.round(botY),
          };
        }

        const ex = fromLeft ? b.x : b.x + b.w;
        const ey = b.y + b.h / 2;
        const c2 = (gx2 + ex) / 2;
        return {
          d: `M ${sx} ${sy} C ${c1} ${sy} ${c1} ${gy} ${gx1} ${gy} L ${gx2} ${gy} C ${c2} ${gy} ${c2} ${ey} ${ex} ${ey}`,
          mx: Math.round(conditional ? b.x + b.w / 2 : (gx2 + ex) / 2),
          my: Math.round(conditional ? b.y - 14 : (gy + ey) / 2),
        };
      }
      if (gate !== undefined) {
        const fromAbove = a.y <= b.y;
        const sx = a.x + a.w / 2;
        const sy = fromAbove ? a.y + a.h : a.y;
        const gx = gate.x + gate.w / 2;
        const gy1 = fromAbove ? gate.y : gate.y + gate.h;
        const gy2 = fromAbove ? gate.y + gate.h : gate.y;
        const ex = b.x + b.w / 2;
        const ey = fromAbove ? b.y : b.y + b.h;
        return {
          d: `M ${Math.round(sx)} ${Math.round(sy)} C ${Math.round(sx)} ${Math.round((sy + gy1) / 2)} ${Math.round(gx)} ${Math.round((sy + gy1) / 2)} ${Math.round(gx)} ${Math.round(gy1)} L ${Math.round(gx)} ${Math.round(gy2)} C ${Math.round(gx)} ${Math.round((gy2 + ey) / 2)} ${Math.round(ex)} ${Math.round((gy2 + ey) / 2)} ${Math.round(ex)} ${Math.round(ey)}`,
          mx: Math.round((gx + ex) / 2),
          my: Math.round((gy2 + ey) / 2),
        };
      }
    }

    const acx = a.x + a.w / 2;
    const acy = a.y + a.h / 2;
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    const dx = bcx - acx;
    const dy = bcy - acy;

    let sx = acx;
    let sy = acy;
    let ex = bcx;
    let ey = bcy;
    let cx = (acx + bcx) / 2;
    let cy = (acy + bcy) / 2;

    const fromIsHub = placedHub !== null && fromName === placedHub.name;
    const toIsHub = placedHub !== null && toName === placedHub.name;
    const isHubVerticalFan = (fromIsHub || toIsHub) && Math.abs(dy) > 44;

    if (isHubVerticalFan || Math.abs(dy) > Math.abs(dx) * 0.55) {
      const down = dy > 0;
      const sideOffset = conditional ? -14 : 0;
      sx = fromIsHub
        ? acx + Math.max(-0.44, Math.min(0.44, dx / 440)) * a.w + sideOffset * 0.22
        : acx;
      sy = down ? a.y + a.h : a.y;
      ex = toIsHub
        ? bcx - Math.max(-0.44, Math.min(0.44, dx / 440)) * b.w + sideOffset * 0.22
        : bcx;
      ey = down ? b.y : b.y + b.h;
      cx = (sx + ex) / 2 + sideOffset;
      cy =
        isHubVerticalFan && Math.abs(dx) > 220
          ? fromIsHub
            ? sy + (ey - sy) * 0.24
            : ey + (sy - ey) * 0.24
          : (sy + ey) / 2;
    } else {
      const spansOverPeer = Math.abs(acy - bcy) < 18 && Math.abs(dx) > T_SEAT_W + 132;
      if (spansOverPeer) {
        sx = acx;
        sy = a.y + a.h;
        ex = bcx;
        ey = b.y + b.h;
        cx = (sx + ex) / 2;
        cy = Math.max(sy, ey) + 34;
      } else {
        const right = dx >= 0;
        sx = right ? a.x + a.w : a.x;
        sy = acy;
        ex = right ? b.x : b.x + b.w;
        ey = bcy;
        const lift = -(conditional ? 38 : 22);
        cx = (sx + ex) / 2;
        cy = (sy + ey) / 2 + lift;
      }
    }

    const tParam =
      conditional && (isHubVerticalFan || Math.abs(dy) > Math.abs(dx) * 0.55) ? 0.28 : 0.5;
    const inv = 1 - tParam;
    const mx = Math.round(inv * inv * sx + 2 * inv * tParam * cx + tParam * tParam * ex);
    const my = Math.round(inv * inv * sy + 2 * inv * tParam * cy + tParam * tParam * ey);
    return {
      d: `M ${Math.round(sx)} ${Math.round(sy)} Q ${Math.round(cx)} ${Math.round(cy)} ${Math.round(ex)} ${Math.round(ey)}`,
      mx,
      my,
    };
  };

  // ── MERGED SINGLE-LINE BOARD EDGES & CAUSAL FLOW PATHS (#1149) ──
  /** @type {TBoardEdge[]} */
  const boardEdges = [];
  /** @type {TFlowPath[]} */
  const flowPaths = [];
  let restSummary = "";

  if (opts.pairModel !== undefined) {
    restSummary = opts.pairModel.restSummary;
    for (const pe of opts.pairModel.pairEdges) {
      const curve = routeBoardCurve(pe.pathFrom, pe.pathTo, pe.boundary, pe.conditional);
      if (curve === null) continue;
      boardEdges.push({ ...pe, ...curve });
      if (pe.atRest || pe.quietMs !== null) {
        flowPaths.push({
          id: pe.id,
          from: pe.pathFrom,
          to: pe.pathTo,
          boundary: pe.boundary,
          conditional: pe.conditional,
          condId: pe.condId,
          waitCount: pe.waitCount,
          live: pe.live,
          highlighted: pe.highlighted,
          ...(pe.last !== undefined ? { last: pe.last } : {}),
          quietMs: pe.quietMs,
          ...curve,
        });
      }
    }
    for (const nf of opts.pairModel.nonSeatFlows) {
      const curve = routeBoardCurve(nf.pathFrom, nf.pathTo, nf.boundary, nf.conditional);
      if (curve === null) continue;
      boardEdges.push({ ...nf, ...curve });
      if (nf.atRest || nf.quietMs !== null) {
        flowPaths.push({
          id: nf.id,
          from: nf.pathFrom,
          to: nf.pathTo,
          boundary: nf.boundary,
          conditional: nf.conditional,
          condId: nf.condId,
          waitCount: nf.waitCount,
          live: nf.live,
          highlighted: nf.highlighted,
          ...(nf.last !== undefined ? { last: nf.last } : {}),
          quietMs: nf.quietMs,
          ...curve,
        });
      }
    }
  } else {
    // Fallback for direct `territoryLayout({ flowEdges })` callers: merge opposite seat-to-seat
    // flows into a single canonical path per pair so two seats never get two lines.
    const seatNameSet = new Set(seats.map((s) => String(s["seat"])));
    /** @type {Map<string, NonNullable<typeof opts.flowEdges>[number]>} */
    const mergedRaw = new Map();
    for (const fe of opts.flowEdges ?? []) {
      const bothSeats = seatNameSet.has(fe.from) && seatNameSet.has(fe.to);
      if (!bothSeats) {
        mergedRaw.set(`${fe.from}->${fe.to}`, fe);
        continue;
      }
      const sorted = [fe.from, fe.to].sort();
      const s0 = /** @type {string} */ (sorted[0]);
      const s1 = /** @type {string} */ (sorted[1]);
      const canonFrom = hubName !== null && s1 === hubName ? s1 : s0;
      const canonTo = canonFrom === s0 ? s1 : s0;
      const pk = `${s0}|${s1}`;
      const prev = mergedRaw.get(pk);
      if (prev === undefined) {
        mergedRaw.set(pk, {
          ...fe,
          id: `pair:${pk}`,
          from: canonFrom,
          to: canonTo,
        });
      } else {
        const prevQuiet = prev.quietMs ?? null;
        const curQuiet = fe.quietMs ?? null;
        const nextQuiet =
          prevQuiet === null || curQuiet === null ? null : Math.min(prevQuiet, curQuiet);
        const nextLast =
          prev.last !== undefined && fe.last !== undefined
            ? Math.max(prev.last, fe.last)
            : (prev.last ?? fe.last);
        mergedRaw.set(pk, {
          ...prev,
          conditional: prev.conditional || fe.conditional,
          condId: prev.condId ?? fe.condId,
          waitCount: prev.waitCount + fe.waitCount,
          live: prev.live || fe.live,
          highlighted: prev.highlighted || fe.highlighted,
          ...(nextLast !== undefined ? { last: nextLast } : {}),
          quietMs: nextQuiet,
        });
      }
    }
    for (const fe of mergedRaw.values()) {
      const curve = routeBoardCurve(fe.from, fe.to, fe.boundary, fe.conditional);
      if (curve === null) continue;
      flowPaths.push({ ...fe, ...curve });
    }
  }

  return {
    width: totalW,
    height: totalH,
    mode,
    team,
    operator,
    foreignOperators,
    noSeatCards,
    zones,
    divider,
    dividerRays,
    gates,
    enclosures,
    nodes,
    pools,
    sources: srcBoxes,
    anchors: anchorOf,
    busPaths,
    rulePaths,
    flowPaths,
    boardEdges,
    restSummary,
  };
}

/**
 * Spatial Multi-Line Orbital Cosmos Layout:
 * Places all Lines as living concentric orbital radar islands across the upper cosmos,
 * tethered smoothly down to a Shared Physical Device & Account Quota Resource Spine below!
 *
 * @typedef {{
 *   line: string, displayName?: string, color?: string,
 *   mode: "star" | "mesh", team: boolean, hubName: string | null,
 *   cx: number, cy: number, r: number,
 *   seats: StateObject[], workingCount: number, blockedCount: number, waitCount: number,
 *   doneTasks: number, totalTasks: number,
 *   about?: string | null, pending?: boolean, canEdit?: boolean,
 * }} CosmosIsland
 * @typedef {{
 *   id: string, kind: "device" | "quota", label: string, accountPath?: string, sub: string,
 *   x: number, y: number, w: number, h: number, level: "ok" | "near" | "at",
 *   usedPct?: number, observedLabel?: string, quotaDetail?: string, host?: string, local?: boolean, contended: boolean,
 *   lines: { line: string, seats: number, working: number, blocked: number }[],
 * }} CosmosResource
 * @typedef {{
 *   id: string, line: string, resourceId: string, kind: "device" | "quota",
 *   contended: boolean, level: "ok" | "near" | "at", seats: number, d: string,
 * }} CosmosTether
 */

export const GHOST_PEBBLE_RADIUS = 46;

/** Ordered keys for deterministic distinct Morandi single-theme hues across lines. */
export const MORANDI_HUE_KEYS = /** @type {const} */ ([
  "sky",
  "emerald",
  "violet",
  "gold",
  "coral",
  "slate",
]);

/** Luminous, airy single-theme frosted-glass palettes for soft-body cosmos pebbles. */
export const MORANDI_HUES = {
  sky: {
    fillA: "#e4f4fb",
    fillMid: "#bce2f2",
    fillB: "#89c0e3",
    bloom: "#9ce6de",
    depth: "#6a9ed1",
    mist: "#f4fbff",
    pod: "rgba(32, 102, 148, 0.12)",
    podStroke: "rgba(32, 102, 148, 0.24)",
    orbit: "#4893be",
    hi: "#1e6fa8",
    dragStroke: "rgba(30, 111, 168, 0.52)",
    hubAccent: "#237bb3",
  },
  emerald: {
    fillA: "#e8f8ee",
    fillMid: "#bce7cf",
    fillB: "#84cbb0",
    bloom: "#d0eb9f",
    depth: "#5eb09c",
    mist: "#f4fcf7",
    pod: "rgba(26, 114, 82, 0.12)",
    podStroke: "rgba(26, 114, 82, 0.24)",
    orbit: "#3f9c7c",
    hi: "#177e5d",
    dragStroke: "rgba(23, 126, 93, 0.52)",
    hubAccent: "#1f8c69",
  },
  violet: {
    fillA: "#efeafc",
    fillMid: "#d4c5f5",
    fillB: "#b19ce8",
    bloom: "#f5b8de",
    depth: "#8c7bd6",
    mist: "#f9f6ff",
    pod: "rgba(88, 66, 156, 0.12)",
    podStroke: "rgba(88, 66, 156, 0.24)",
    orbit: "#7e68c4",
    hi: "#5b42b0",
    dragStroke: "rgba(91, 66, 176, 0.52)",
    hubAccent: "#694fc2",
  },
  gold: {
    fillA: "#fff6df",
    fillMid: "#fae0a8",
    fillB: "#f0be7a",
    bloom: "#ffe68a",
    depth: "#e39b66",
    mist: "#fffcf0",
    pod: "rgba(164, 104, 24, 0.13)",
    podStroke: "rgba(164, 104, 24, 0.26)",
    orbit: "#c68934",
    hi: "#a86414",
    dragStroke: "rgba(168, 100, 20, 0.52)",
    hubAccent: "#b8711c",
  },
  coral: {
    fillA: "#ffefe8",
    fillMid: "#fbd0bc",
    fillB: "#f0a28f",
    bloom: "#ffd59e",
    depth: "#de7c70",
    mist: "#fff7f2",
    pod: "rgba(170, 74, 56, 0.12)",
    podStroke: "rgba(170, 74, 56, 0.24)",
    orbit: "#cc705e",
    hi: "#b54938",
    dragStroke: "rgba(181, 73, 56, 0.52)",
    hubAccent: "#c25544",
  },
  slate: {
    fillA: "#ecf2f9",
    fillMid: "#cedceb",
    fillB: "#a6bfd9",
    bloom: "#bfe3ea",
    depth: "#7f9ec2",
    mist: "#f7fafd",
    pod: "rgba(62, 88, 120, 0.12)",
    podStroke: "rgba(62, 88, 120, 0.24)",
    orbit: "#5e7fa3",
    hi: "#3c5d82",
    dragStroke: "rgba(60, 93, 130, 0.50)",
    hubAccent: "#496c94",
  },
};

/** Varied multi-point mesh-like light orientations per pebble. */
export const PEBBLE_LIGHT_VARIANTS = [
  {
    x1: "8%",
    y1: "4%",
    x2: "92%",
    y2: "96%",
    bx: "24%",
    by: "72%",
    dx: "86%",
    dy: "84%",
    mx: "20%",
    my: "16%",
  },
  {
    x1: "92%",
    y1: "8%",
    x2: "8%",
    y2: "92%",
    bx: "76%",
    by: "68%",
    dx: "16%",
    dy: "84%",
    mx: "80%",
    my: "18%",
  },
  {
    x1: "14%",
    y1: "92%",
    x2: "86%",
    y2: "8%",
    bx: "74%",
    by: "26%",
    dx: "22%",
    dy: "82%",
    mx: "20%",
    my: "24%",
  },
  {
    x1: "86%",
    y1: "88%",
    x2: "14%",
    y2: "12%",
    bx: "26%",
    by: "28%",
    dx: "82%",
    dy: "76%",
    mx: "78%",
    my: "22%",
  },
  {
    x1: "50%",
    y1: "2%",
    x2: "50%",
    y2: "98%",
    bx: "30%",
    by: "66%",
    dx: "78%",
    dy: "86%",
    mx: "58%",
    my: "16%",
  },
  {
    x1: "4%",
    y1: "46%",
    x2: "96%",
    y2: "54%",
    bx: "68%",
    by: "36%",
    dx: "22%",
    dy: "78%",
    mx: "26%",
    my: "22%",
  },
];

/**
 * Smooth seat-count to base pebble radius mapping (0 seats ≈ 52px, 5 seats ≈ 69px, 14 seats ≈ 92px).
 * @param {number} seatCount
 */
export function pebbleRadiusForSeats(seatCount) {
  const n = Math.max(0, seatCount);
  return Math.round(Math.min(104, 52 + 4.35 * n ** 0.84));
}

/**
 * Splits an island's metadata segments (`["9 seats", "3 busy", "4 need you"]`) onto at most two
 * balanced lines whenever the joined single-line text exceeds `18` characters so wider system
 * fonts (such as Linux DejaVu / Liberation Sans) never truncate `"N need(s) you"` with an ellipsis.
 * @param {readonly string[]} metaBits
 * @returns {string[]}
 */
export function splitIslandMetaBits(metaBits) {
  if (metaBits.length <= 1) return [...metaBits];
  const single = metaBits.join(" · ");
  if (single.length <= 18) return [single];
  let bestIdx = 1;
  let bestMax = Number.POSITIVE_INFINITY;
  for (let i = 1; i < metaBits.length; i++) {
    const left = metaBits.slice(0, i).join(" · ");
    const right = metaBits.slice(i).join(" · ");
    const worst = Math.max(left.length, right.length);
    if (worst < bestMax) {
      bestMax = worst;
      bestIdx = i;
    }
  }
  return [metaBits.slice(0, bestIdx).join(" · "), metaBits.slice(bestIdx).join(" · ")];
}

/**
 * Computes an island's effective pebble radius, guaranteeing enough vertical and chord room when
 * its metadata wraps onto two lines alongside an optional failed/blocked badge.
 * @param {{
 *   line: string,
 *   displayName?: string,
 *   seats: StateObject[],
 *   workingCount: number,
 *   blockedCount: number,
 *   waitCount: number,
 * }} item
 * @param {string} [me]
 * @param {string | null} [localDevice]
 */
function islandPebbleRadius(item, me = "", localDevice = null) {
  const base = pebbleRadiusForSeats(item.seats.length);
  const hasDistinctTitle = Boolean(
    item.displayName && item.displayName !== "" && item.displayName !== item.line,
  );
  const busyCount =
    item.seats.length > 0
      ? item.seats.filter((s) => stateClass(s["state"]) === "working").length
      : item.workingCount;
  const seatUnit = item.seats.length === 1 ? "seat" : "seats";
  const metaBits = [
    ...(hasDistinctTitle ? [item.line] : []),
    `${item.seats.length} ${seatUnit}`,
    ...(busyCount > 0 ? [`${busyCount} busy`] : []),
    ...(item.waitCount > 0
      ? [`${item.waitCount} ${item.waitCount === 1 ? "needs you" : "need you"}`]
      : []),
  ];
  if (splitIslandMetaBits(metaBits).length <= 1) return base;
  const hasBadge =
    item.blockedCount > 0 ||
    item.seats.some((s) => {
      if (isForeignSeat(s, me, localDevice)) return false;
      const st = stateClass(s["state"]);
      return st === "failed" || st === "start_failed" || st === "blocked";
    });
  return Math.min(104, Math.max(base, hasBadge ? 84 : 68));
}

/**
 * Fits a line label cleanly inside a pebble of radius `r` (accounting for wide CJK and bold Latin
 * glyphs) or an explicit `maxWidthPx` budget so text never overflows into neighboring pebbles.
 * @param {string} raw
 * @param {number} r
 * @param {number} fontPx
 * @param {number} [maxWidthPx]
 */
export function fitPebbleLabel(raw, r, fontPx, maxWidthPx) {
  const maxPx = maxWidthPx ?? Math.max(54, r * 1.32);
  let acc = 0;
  let cutIdx = raw.length;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    const code = raw.charCodeAt(i);
    const w =
      code > 0x2e7f
        ? fontPx * 1.04
        : ch === "m" || ch === "w" || ch === "M" || ch === "W" || ch === "@"
          ? fontPx * 0.86
          : ch === "i" ||
              ch === "l" ||
              ch === "I" ||
              ch === "t" ||
              ch === "r" ||
              ch === "f" ||
              ch === "j" ||
              ch === "1" ||
              ch === "." ||
              ch === "-" ||
              ch === " " ||
              ch === "·"
            ? fontPx * 0.36
            : fontPx * 0.58;
    if (acc + w > maxPx) {
      cutIdx = i;
      break;
    }
    acc += w;
  }
  if (cutIdx >= raw.length) return raw;
  const safe = Math.max(2, cutIdx - 1);
  return `${raw.slice(0, safe).trimEnd()}…`;
}

/**
 * Computes the horizontal chord `[left, right]` of a convex polygon at vertical coordinate `y`.
 * Returns `null` if `y` lies outside the polygon's vertical span.
 * @param {readonly { x: number, y: number }[]} poly
 * @param {number} y
 */
export function polygonChordAtY(poly, y) {
  const n = poly.length;
  if (n < 3) return null;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const a = /** @type {{ x: number, y: number }} */ (poly[i]);
    const b = /** @type {{ x: number, y: number }} */ (poly[(i + 1) % n]);
    if ((a.y <= y && b.y >= y) || (b.y <= y && a.y >= y)) {
      const dy = b.y - a.y;
      if (Math.abs(dy) < 1e-6) {
        if (a.x < minX) minX = a.x;
        if (a.x > maxX) maxX = a.x;
        if (b.x < minX) minX = b.x;
        if (b.x > maxX) maxX = b.x;
      } else {
        const t = (y - a.y) / dy;
        const ix = a.x + (b.x - a.x) * t;
        if (ix < minX) minX = ix;
        if (ix > maxX) maxX = ix;
      }
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX <= minX) return null;
  return { left: minX, right: maxX, width: maxX - minX };
}

/**
 * Builds a smooth cubic tether path from an island shore to a shared resource card.
 * @param {number} sx
 * @param {number} sy
 * @param {number} tx
 * @param {number} ty
 * @param {"device" | "quota"} kind
 */
/**
 * Computes direction-aware shore and card edge endpoints `(sx, sy) -> (tx, ty)` for an overview
 * tether so left-wing devices, right-wing account quotas, and user-dragged cards connect cleanly.
 * @param {number} islCx
 * @param {number} islCy
 * @param {number} islR
 * @param {number} resX
 * @param {number} resY
 * @param {number} resW
 * @param {number} resH
 */
export function resolveCosmosTetherEndpoints(islCx, islCy, islR, resX, resY, resW, resH) {
  const rcx = resX + resW / 2;
  const rcy = resY + resH / 2;
  if (resX + resW <= islCx - islR * 0.25) {
    const tx = resX + resW;
    const ty = rcy;
    const syOff = Math.max(-islR * 0.55, Math.min(islR * 0.55, (ty - islCy) * 0.32));
    const sx = islCx - Math.sqrt(Math.max(0, islR * islR - syOff * syOff));
    const sy = islCy + syOff;
    return { sx, sy, tx, ty };
  }
  if (resX >= islCx + islR * 0.25) {
    const tx = resX;
    const ty = rcy;
    const syOff = Math.max(-islR * 0.55, Math.min(islR * 0.55, (ty - islCy) * 0.32));
    const sx = islCx + Math.sqrt(Math.max(0, islR * islR - syOff * syOff));
    const sy = islCy + syOff;
    return { sx, sy, tx, ty };
  }
  const tx = rcx;
  const cardBelow = rcy >= islCy;
  const ty = cardBelow ? resY : resY + resH;
  const sx = islCx + Math.max(-20, Math.min(20, (tx - islCx) * 0.1));
  const sy = cardBelow ? islCy + islR : islCy - islR;
  return { sx, sy, tx, ty };
}

/**
 * Builds a smooth cubic tether path from an island shore to a shared resource card.
 * @param {number} sx
 * @param {number} sy
 * @param {number} tx
 * @param {number} ty
 * @param {"device" | "quota"} kind
 */
export function cosmosTetherPath(sx, sy, tx, ty, kind) {
  if (Math.abs(tx - sx) >= Math.abs(ty - sy)) {
    const midX = Math.round((sx + tx) / 2 + (kind === "quota" ? 8 : -8));
    return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${midX} ${sy.toFixed(1)} ${midX} ${ty.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`;
  }
  const midY = Math.round((sy + ty) / 2 + (kind === "quota" ? 12 : -4));
  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${midY} ${tx.toFixed(1)} ${midY} ${tx.toFixed(1)} ${ty.toFixed(1)}`;
}

/**
 * Computes bounded soft-body Power-Voronoi pebble placement and shared resource cards for the
 * all-lines overview canvas, placing shared devices on the left wing and shared account quotas on
 * the right wing around the central pebble cluster.
 *
 * @typedef {{ left: number, right: number, top: number, bottom: number }} CosmosBounds
 * @param {{
 *   width: number,
 *   height?: number,
 *   islands: {
 *     line: string, displayName?: string, color?: string,
 *     mode: "star" | "mesh", team: boolean, hubName: string | null,
 *     seats: StateObject[], workingCount: number, blockedCount: number, waitCount: number,
 *     doneTasks: number, totalTasks: number,
 *   }[],
 *   devices: import("./threads.js").SharedResourceNode[],
 *   quotas: import("./threads.js").SharedResourceNode[],
 *   offsets?: ReadonlyMap<string, { dx: number, dy: number }>,
 *   savedPositions?: ReadonlyMap<string, { x: number, y: number }>,
 *   showAddGhost?: boolean,
 *   me?: string,
 *   localDevice?: string | null,
 * }} opts
 * @returns {{ width: number, height: number, centerX: number, centerY: number, bounds: CosmosBounds,
 *   islands: CosmosIsland[], addGhost: { cx: number, cy: number, r: number } | null,
 *   devices: CosmosResource[], quotas: CosmosResource[], tethers: CosmosTether[] }}
 */
export function constellationLayout(opts) {
  const showGhost = opts.showAddGhost === true;
  const count = opts.islands.length;
  const resW = 168;
  const resH = 46;
  const resCardGap = 16;
  const wingClearance = 22;

  // 1. Seat-scaled base radii + side wing reserves (devices on the left, account quotas on the right)
  const radii = opts.islands.map((item) =>
    islandPebbleRadius(item, opts.me ?? "", opts.localDevice ?? null),
  );
  const maxR = radii.reduce((acc, r) => Math.max(acc, r), 64);

  const rawW = Math.max(960, Math.round(opts.width));
  const wingPadX = rawW >= 1280 ? 36 : 24;
  const leftReserve = opts.devices.length > 0 ? wingPadX + resW + wingClearance : 18;
  const rightReserve = opts.quotas.length > 0 ? wingPadX + resW + wingClearance : 18;
  const minCenterSpanX = Math.max(460, maxR * 3 + 72);
  const finalW = Math.max(rawW, leftReserve + minCenterSpanX + rightReserve);

  const devStackH =
    opts.devices.length > 0
      ? opts.devices.length * resH + (opts.devices.length - 1) * resCardGap
      : 0;
  const quotaStackH =
    opts.quotas.length > 0 ? opts.quotas.length * resH + (opts.quotas.length - 1) * resCardGap : 0;
  const maxWingBlockH = Math.max(
    devStackH > 0 ? devStackH + 28 : 0,
    quotaStackH > 0 ? quotaStackH + 28 : 0,
  );

  // Fill the full viewport height (reserving bottom space for floating Cmd+K pill)
  const minH = count >= 5 ? 520 : 480;
  const bottomPillReserve = 82;
  const minBoundsSpanY = maxR * 2 + 44;
  const topMargin = 18;
  const rawFinalH = Math.max(minH, Math.round(opts.height ?? minH));
  const finalH = Math.max(
    rawFinalH,
    topMargin + Math.max(minBoundsSpanY, maxWingBlockH) + bottomPillReserve + 12,
  );

  /** @type {CosmosBounds} */
  const bounds = {
    left: leftReserve,
    right: finalW - rightReserve,
    top: topMargin,
    bottom: finalH - bottomPillReserve - 12,
  };
  const centerX = Math.round((bounds.left + bounds.right) / 2);
  const centerY = Math.round((bounds.top + bounds.bottom) / 2);
  const offsets = opts.offsets ?? new Map();
  const saved = opts.savedPositions ?? new Map();
  const packed = 0.94;
  /** @type {{ cx: number, cy: number }[]} */
  const seeds = opts.islands.map((_, idx) => {
    const r = radii[idx] ?? 64;
    if (count === 1) return { cx: centerX, cy: centerY };
    if (count === 2) {
      const sep = ((radii[0] ?? 64) + (radii[1] ?? 64)) * packed * 0.52;
      return { cx: Math.round(centerX + (idx === 0 ? -sep : sep)), cy: centerY };
    }
    if (count === 3) {
      const r0 = radii[0] ?? 64;
      const r1 = radii[1] ?? 64;
      const r2 = radii[2] ?? 64;
      if (idx === 0) return { cx: centerX, cy: centerY - 12 };
      const side = idx === 1 ? -1 : 1;
      const dx = (r0 + (idx === 1 ? r1 : r2)) * packed * 0.96;
      return { cx: Math.round(centerX + side * dx), cy: centerY + 14 };
    }
    // 4+ islands: anchor largest/first island near center; for 5+ spread along a golden-angle spiral
    // so large fleets start neatly packed across the viewport instead of piled onto a single ring.
    if (idx === 0) return { cx: centerX, cy: centerY };
    if (count <= 4) {
      const ringTotal = count - 1;
      const ang = ((idx - 1) / ringTotal) * Math.PI * 2 - Math.PI * 0.72;
      const dist = ((radii[0] ?? 76) + r) * packed;
      return {
        cx: Math.round(centerX + Math.cos(ang) * dist * 1.12),
        cy: Math.round(centerY + Math.sin(ang) * dist * 0.88),
      };
    }
    const golden = 2.399963229728653;
    const ang = idx * golden;
    const spanX = Math.max(120, bounds.right - bounds.left - r * 2);
    const spanY = Math.max(120, bounds.bottom - bounds.top - r * 2);
    const frac = Math.sqrt(idx / count);
    return {
      cx: Math.round(centerX + Math.cos(ang) * frac * (spanX * 0.46)),
      cy: Math.round(centerY + Math.sin(ang) * frac * (spanY * 0.46)),
    };
  });

  /** @type {CosmosIsland[]} */
  const islands = [];
  /** @type {Map<string, CosmosIsland>} */
  const islandByName = new Map();
  let maxRightX = centerX;

  opts.islands.forEach((item, i) => {
    const r = radii[i] ?? 64;
    const seed = seeds[i] ?? { cx: centerX, cy: centerY };
    const persisted = saved.get(item.line);
    const off = offsets.get(`island:${item.line}`) ?? { dx: 0, dy: 0 };
    const rawX = persisted !== undefined ? persisted.x : seed.cx + off.dx;
    const rawY = persisted !== undefined ? persisted.y : seed.cy + off.dy;
    const padX = Math.min(r + 4, (bounds.right - bounds.left) * 0.45);
    const padY = Math.min(r + 4, (bounds.bottom - bounds.top) * 0.45);
    const cx = Math.round(Math.max(bounds.left + padX, Math.min(bounds.right - padX, rawX)));
    const cy = Math.round(Math.max(bounds.top + padY, Math.min(bounds.bottom - padY, rawY)));
    if (cx + r > maxRightX) maxRightX = cx + r;
    const isl = { ...item, cx, cy, r };
    islands.push(isl);
    islandByName.set(item.line, isl);
  });

  /** @type {{ cx: number, cy: number, r: number } | null} */
  let addGhost = null;
  if (showGhost) {
    const persistedGhost = saved.get("__add_ghost__");
    const defaultGx = Math.min(
      bounds.right - GHOST_PEBBLE_RADIUS - 8,
      Math.round(maxRightX + GHOST_PEBBLE_RADIUS + 20),
    );
    const gx = persistedGhost !== undefined ? persistedGhost.x : defaultGx;
    const gy = persistedGhost !== undefined ? persistedGhost.y : centerY + 12;
    addGhost = {
      cx: Math.round(
        Math.max(
          bounds.left + GHOST_PEBBLE_RADIUS,
          Math.min(bounds.right - GHOST_PEBBLE_RADIUS, gx),
        ),
      ),
      cy: Math.round(
        Math.max(
          bounds.top + GHOST_PEBBLE_RADIUS,
          Math.min(bounds.bottom - GHOST_PEBBLE_RADIUS, gy),
        ),
      ),
      r: GHOST_PEBBLE_RADIUS,
    };
  }

  // 2. Left Shared Devices Wing & Right Shared Account Quotas Wing (each card freely draggable & persisted)
  const clampResX = (/** @type {number} */ v) =>
    Math.round(Math.max(12, Math.min(finalW - resW - 12, v)));
  const clampResY = (/** @type {number} */ v) =>
    Math.round(Math.max(16, Math.min(finalH - resH - 14, v)));
  const devX = wingPadX;
  let devY = Math.max(topMargin + 12, Math.round(centerY - devStackH / 2));
  /** @type {CosmosResource[]} */
  const devices = [];
  for (const d of opts.devices) {
    const pRes = saved.get(`res:${d.id}`);
    devices.push({
      id: d.id,
      kind: "device",
      label: d.label,
      sub: d.sub,
      x: pRes !== undefined ? clampResX(pRes.x) : devX,
      y: pRes !== undefined ? clampResY(pRes.y) : clampResY(devY),
      w: resW,
      h: resH,
      level: d.level,
      ...(d.local === undefined ? {} : { local: d.local }),
      contended: d.contended,
      lines: d.lines,
    });
    devY += resH + resCardGap;
  }

  const quotaX = finalW - wingPadX - resW;
  let quotaY = Math.max(topMargin + 12, Math.round(centerY - quotaStackH / 2));
  /** @type {CosmosResource[]} */
  const quotas = [];
  for (const q of opts.quotas) {
    const pRes = saved.get(`res:${q.id}`);
    quotas.push({
      id: q.id,
      kind: "quota",
      label: q.label,
      ...(q.accountPath ? { accountPath: q.accountPath } : {}),
      sub: q.sub,
      x: pRes !== undefined ? clampResX(pRes.x) : quotaX,
      y: pRes !== undefined ? clampResY(pRes.y) : clampResY(quotaY),
      w: resW,
      h: resH,
      level: q.level,
      ...(typeof q.usedPct === "number" ? { usedPct: q.usedPct } : {}),
      ...(q.observedLabel ? { observedLabel: q.observedLabel } : {}),
      ...(q.quotaDetail ? { quotaDetail: q.quotaDetail } : {}),
      ...(q.host === undefined ? {} : { host: q.host }),
      contended: q.contended,
      lines: q.lines,
    });
    quotaY += resH + resCardGap;
  }

  // 3. Smooth Tether Arcs connecting each Line Island to every shared Machine & Quota it uses
  /** @type {CosmosTether[]} */
  const tethers = [];
  for (const res of [...devices, ...quotas]) {
    for (const ln of res.lines) {
      const isl = islandByName.get(ln.line);
      if (isl === undefined) continue;
      const { sx, sy, tx, ty } = resolveCosmosTetherEndpoints(
        isl.cx,
        isl.cy,
        isl.r,
        res.x,
        res.y,
        res.w,
        res.h,
      );
      tethers.push({
        id: `${ln.line}->${res.id}`,
        line: ln.line,
        resourceId: res.id,
        kind: res.kind,
        contended: res.contended,
        level: res.level,
        seats: ln.seats,
        d: cosmosTetherPath(sx, sy, tx, ty, res.kind),
      });
    }
  }

  return {
    width: finalW,
    height: finalH,
    centerX,
    centerY,
    bounds,
    islands,
    addGhost,
    devices,
    quotas,
    tethers,
  };
}

/** Soft-body Power-Voronoi & spring-damping configuration constants. */
export const SOFT_COSMOS_CONFIG = {
  N_SIDES: 22,
  GAP: 10,
  FILLET_MAX: 20,
  MERGE_DIST: 2.5,
  PACK_FACTOR: 0.92,
  REPULSION_K: 18,
  CENTER_PULL: 0.8,
  NEAR_ATTRACT_K: 0.55,
  NEAR_ATTRACT_MULT: 1.4,
  DAMPING_RATE: 9.5,
  VEL_SCALE: 12,
  SLEEP_VEL: 0.16,
  MAX_SETTLE_SEC: 3.0,
  HOVER_BREATHE_PX: 14,
  OUTER_ORBIT_OFFSET: 10,
  MIN_OUTER_ARC_DEG: 45,
  SEMI_MAX_DEG: 130,
  MAX_OPEN_ARC_DEG: 204,
  COAST_SAMPLES: 72,
};

/**
 * Generates a regular CCW polygon around `(cx, cy)` with radius `r`.
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @param {number} [sides]
 * @returns {{ x: number, y: number }[]}
 */
export function buildRegularPolygon(cx, cy, r, sides = SOFT_COSMOS_CONFIG.N_SIDES) {
  /** @type {{ x: number, y: number }[]} */
  const pts = [];
  for (let i = 0; i < sides; i++) {
    const ang = (i / sides) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
  }
  return pts;
}

/**
 * Sutherland-Hodgman convex polygon clipping against the half-plane
 * `(P.x - ox) * nx + (P.y - oy) * ny <= cut`.
 * @param {{ x: number, y: number }[]} poly
 * @param {number} ox
 * @param {number} oy
 * @param {number} nx
 * @param {number} ny
 * @param {number} cut
 * @returns {{ x: number, y: number }[]}
 */
export function clipPolygonHalfPlane(poly, ox, oy, nx, ny, cut) {
  const n = poly.length;
  if (n < 3) return poly;
  /** @type {{ x: number, y: number }[]} */
  const out = [];
  let prev = /** @type {{ x: number, y: number }} */ (poly[n - 1]);
  let prevDist = (prev.x - ox) * nx + (prev.y - oy) * ny - cut;
  for (let i = 0; i < n; i++) {
    const curr = /** @type {{ x: number, y: number }} */ (poly[i]);
    const currDist = (curr.x - ox) * nx + (curr.y - oy) * ny - cut;
    const prevIn = prevDist <= 0;
    const currIn = currDist <= 0;
    if (prevIn !== currIn) {
      const denom = prevDist - currDist;
      const t = Math.abs(denom) > 1e-9 ? prevDist / denom : 0.5;
      out.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      });
    }
    if (currIn) out.push(curr);
    prev = curr;
    prevDist = currDist;
  }
  return out;
}

/**
 * Merges consecutive polygon vertices closer than `minDist` (including wrap-around)
 * to suppress micro-jitter at grazing clip intersections.
 * @param {{ x: number, y: number }[]} poly
 * @param {number} [minDist]
 * @returns {{ x: number, y: number }[]}
 */
export function mergeCloseVertices(poly, minDist = SOFT_COSMOS_CONFIG.MERGE_DIST) {
  if (poly.length <= 3) return poly;
  const minSq = minDist * minDist;
  /** @type {{ x: number, y: number }[]} */
  const out = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (last === undefined) {
      out.push(p);
    } else {
      const dx = p.x - last.x;
      const dy = p.y - last.y;
      if (dx * dx + dy * dy >= minSq) out.push(p);
    }
  }
  while (out.length > 3) {
    const first = /** @type {{ x: number, y: number }} */ (out[0]);
    const last = /** @type {{ x: number, y: number }} */ (out[out.length - 1]);
    const dx = first.x - last.x;
    const dy = first.y - last.y;
    if (dx * dx + dy * dy < minSq) out.pop();
    else break;
  }
  return out;
}

/**
 * Symmetric Power-Voronoi half-plane cut distance from `r1`'s center toward `r2` at distance `d`.
 * Guarantees `cut(r1, r2) + cut(r2, r1) <= d - effGap` for every `d > 0`, so neighboring pebbles
 * never geometrically overlap even when compressed at an edge or dragged across one another, while
 * protecting smaller pebbles from engulfment whenever `d >= 0.45 * (r1 + r2)`.
 * @param {number} d
 * @param {number} r1
 * @param {number} r2
 * @param {number} gap
 * @returns {number}
 */
function pebbleHalfPlaneCut(d, r1, r2, gap) {
  const min1 = r1 * 0.45;
  const min2 = r2 * 0.45;
  const rawCut = (d * d + r1 * r1 - r2 * r2) / (2 * d);
  if (d >= min1 + min2) {
    const clamped = Math.max(min1, Math.min(d - min2, rawCut));
    return Math.max(0, clamped - gap * 0.5);
  }
  const share = r1 / Math.max(1e-3, r1 + r2);
  const effGap = Math.min(gap, d * 0.25);
  return Math.max(0, d * share - effGap * 0.5);
}

/**
 * Computes the bounded Power-Voronoi clipped convex polygon for `nodes[index]`.
 * @param {number} index
 * @param {readonly { x: number, y: number, r: number }[]} nodes
 * @param {{ left: number, right: number, top: number, bottom: number }} bounds
 * @param {{ N_SIDES?: number, GAP?: number, MERGE_DIST?: number }} [cfg]
 * @returns {{ x: number, y: number }[]}
 */
export function computePowerVoronoiPebble(index, nodes, bounds, cfg = SOFT_COSMOS_CONFIG) {
  const me = nodes[index];
  if (me === undefined) return [];
  const sides = cfg.N_SIDES ?? SOFT_COSMOS_CONFIG.N_SIDES;
  const gap = cfg.GAP ?? SOFT_COSMOS_CONFIG.GAP;
  const mergeDist = cfg.MERGE_DIST ?? SOFT_COSMOS_CONFIG.MERGE_DIST;
  const r1 = me.r;
  let poly = buildRegularPolygon(me.x, me.y, r1, sides);

  for (let j = 0; j < nodes.length; j++) {
    if (j === index) continue;
    const other = /** @type {{ x: number, y: number, r: number }} */ (nodes[j]);
    const r2 = other.r;
    const dx = other.x - me.x;
    const dy = other.y - me.y;
    const rawD = Math.hypot(dx, dy);
    if (rawD >= r1 + r2 + gap) continue;
    const d = Math.max(1e-3, rawD);
    const nx = rawD > 1e-3 ? dx / d : index < j ? 1 : -1;
    const ny = rawD > 1e-3 ? dy / d : 0;
    const cut = pebbleHalfPlaneCut(d, r1, r2, gap);
    const next = clipPolygonHalfPlane(poly, me.x, me.y, nx, ny, cut);
    if (next.length >= 3) poly = next;
  }

  // Safe canvas boundary clip
  const cLeft = clipPolygonHalfPlane(poly, me.x, me.y, -1, 0, Math.max(16, me.x - bounds.left));
  if (cLeft.length >= 3) poly = cLeft;
  const cRight = clipPolygonHalfPlane(poly, me.x, me.y, 1, 0, Math.max(16, bounds.right - me.x));
  if (cRight.length >= 3) poly = cRight;
  const cTop = clipPolygonHalfPlane(poly, me.x, me.y, 0, -1, Math.max(16, me.y - bounds.top));
  if (cTop.length >= 3) poly = cTop;
  const cBot = clipPolygonHalfPlane(poly, me.x, me.y, 0, 1, Math.max(16, bounds.bottom - me.y));
  if (cBot.length >= 3) poly = cBot;

  return mergeCloseVertices(poly, mergeDist);
}

/**
 * Converts a convex polygon into a smooth closed SVG `<path>` using quadratic Bézier fillets.
 * @param {readonly { x: number, y: number }[]} pts
 * @param {number} [maxRadius]
 * @returns {string}
 */
export function polygonToFilletedPath(pts, maxRadius = SOFT_COSMOS_CONFIG.FILLET_MAX) {
  const n = pts.length;
  if (n < 3) return "";
  /** @type {string[]} */
  const segs = [];
  for (let i = 0; i < n; i++) {
    const p0 = /** @type {{ x: number, y: number }} */ (pts[(i - 1 + n) % n]);
    const p1 = /** @type {{ x: number, y: number }} */ (pts[i]);
    const p2 = /** @type {{ x: number, y: number }} */ (pts[(i + 1) % n]);
    const dx1 = p0.x - p1.x;
    const dy1 = p0.y - p1.y;
    const dx2 = p2.x - p1.x;
    const dy2 = p2.y - p1.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1e-4 || len2 < 1e-4) continue;
    const cr = Math.min(maxRadius, len1 * 0.45, len2 * 0.45);
    const s1x = p1.x + (dx1 / len1) * cr;
    const s1y = p1.y + (dy1 / len1) * cr;
    const s2x = p1.x + (dx2 / len2) * cr;
    const s2y = p1.y + (dy2 / len2) * cr;
    if (segs.length === 0) {
      segs.push(`M ${s1x.toFixed(1)} ${s1y.toFixed(1)}`);
    } else {
      segs.push(`L ${s1x.toFixed(1)} ${s1y.toFixed(1)}`);
    }
    segs.push(`Q ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} ${s2x.toFixed(1)} ${s2y.toFixed(1)}`);
  }
  if (segs.length === 0) return "";
  segs.push("Z");
  return segs.join(" ");
}

/**
 * Analyzes angular free coastline around `nodes[index]` for adaptive outer/inner star-orbit grading:
 * - `maxFreeDeg < 45` -> `"enclosed"` (fade outer orbit to 0, relay load arc onto concentric inner ring)
 * - `45 <= maxFreeDeg <= 130` -> `"semi"` (local open outer star-orbit along the free shore)
 * - `maxFreeDeg > 130` -> `"open"` (graceful outer orbital crescent on free flank)
 *
 * @param {number} index
 * @param {readonly { x: number, y: number, r: number }[]} nodes
 * @param {{ left: number, right: number, top: number, bottom: number }} bounds
 * @param {typeof SOFT_COSMOS_CONFIG} [cfg]
 * @returns {{ mode: "open" | "semi" | "enclosed", maxFreeDeg: number, startRad: number, endRad: number, orbitR: number }}
 */
export function analyzeCoastlineExposure(index, nodes, bounds, cfg = SOFT_COSMOS_CONFIG) {
  const me = nodes[index];
  if (me === undefined) {
    return { mode: "enclosed", maxFreeDeg: 0, startRad: 0, endRad: 0, orbitR: 60 };
  }
  const S = cfg.COAST_SAMPLES ?? SOFT_COSMOS_CONFIG.COAST_SAMPLES;
  const gap = cfg.GAP ?? SOFT_COSMOS_CONFIG.GAP;
  const orbitR = me.r + (cfg.OUTER_ORBIT_OFFSET ?? SOFT_COSMOS_CONFIG.OUTER_ORBIT_OFFSET);
  const stepRad = (Math.PI * 2) / S;

  /** @type {{ nx: number, ny: number, limit: number }[]} */
  const planes = [];
  for (let j = 0; j < nodes.length; j++) {
    if (j === index) continue;
    const other = /** @type {{ x: number, y: number, r: number }} */ (nodes[j]);
    const dx = other.x - me.x;
    const dy = other.y - me.y;
    const d = Math.hypot(dx, dy);
    if (d >= me.r + other.r + gap + 24) continue;
    const safeD = Math.max(1e-3, d);
    const nx = d > 1e-3 ? dx / safeD : index < j ? 1 : -1;
    const ny = d > 1e-3 ? dy / safeD : 0;
    const cut = pebbleHalfPlaneCut(safeD, me.r, other.r, gap);
    planes.push({ nx, ny, limit: cut - 4 });
  }

  /** @type {boolean[]} */
  const freeMask = new Array(S);
  let freeCount = 0;
  for (let k = 0; k < S; k++) {
    const ang = k * stepRad;
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const px = me.x + ux * orbitR;
    const py = me.y + uy * orbitR;
    let blocked =
      px < bounds.left + 2 ||
      px > bounds.right - 2 ||
      py < bounds.top + 2 ||
      py > bounds.bottom - 2;
    if (!blocked) {
      for (const pl of planes) {
        if (orbitR * (ux * pl.nx + uy * pl.ny) > pl.limit) {
          blocked = true;
          break;
        }
      }
    }
    freeMask[k] = !blocked;
    if (!blocked) freeCount++;
  }

  if (freeCount === 0) {
    return { mode: "enclosed", maxFreeDeg: 0, startRad: 0, endRad: 0, orbitR };
  }

  if (freeCount === S) {
    const maxSpan = ((cfg.MAX_OPEN_ARC_DEG ?? 204) * Math.PI) / 180;
    const mid = -Math.PI * 0.72;
    return {
      mode: "open",
      maxFreeDeg: 360,
      startRad: mid - maxSpan / 2,
      endRad: mid + maxSpan / 2,
      orbitR,
    };
  }

  const firstBlocked = freeMask.indexOf(false);
  /** @type {{ startIdx: number, len: number }[]} */
  const runs = [];
  let curStart = -1;
  let curLen = 0;
  for (let offset = 1; offset <= S; offset++) {
    const idx = (firstBlocked + offset) % S;
    if (freeMask[idx]) {
      if (curStart === -1) curStart = idx;
      curLen++;
    } else if (curStart !== -1) {
      runs.push({ startIdx: curStart, len: curLen });
      curStart = -1;
      curLen = 0;
    }
  }
  if (curStart !== -1) runs.push({ startIdx: curStart, len: curLen });

  let best = /** @type {{ startIdx: number, len: number }} */ (runs[0]);
  const upperPrefScore = (/** @type {{ startIdx: number, len: number }} */ r) => {
    const midAng = (r.startIdx + r.len / 2) * stepRad;
    return r.len * (360 / S) + -Math.sin(midAng) * 6;
  };
  for (let i = 1; i < runs.length; i++) {
    const cand = /** @type {{ startIdx: number, len: number }} */ (runs[i]);
    if (upperPrefScore(cand) > upperPrefScore(best)) best = cand;
  }

  const maxFreeDeg = Math.round(best.len * (360 / S));
  const minArc = cfg.MIN_OUTER_ARC_DEG ?? SOFT_COSMOS_CONFIG.MIN_OUTER_ARC_DEG;
  const semiMax = cfg.SEMI_MAX_DEG ?? SOFT_COSMOS_CONFIG.SEMI_MAX_DEG;
  if (maxFreeDeg < minArc) {
    return { mode: "enclosed", maxFreeDeg, startRad: 0, endRad: 0, orbitR };
  }

  const rawStart = best.startIdx * stepRad;
  const rawSpan = best.len * stepRad;
  const trim = Math.min((12 * Math.PI) / 180, rawSpan * 0.14);
  let span = Math.max(0.2, rawSpan - trim * 2);
  const maxAllowed = ((cfg.MAX_OPEN_ARC_DEG ?? 204) * Math.PI) / 180;
  const mid = rawStart + rawSpan / 2;
  if (span > maxAllowed) span = maxAllowed;

  return {
    mode: maxFreeDeg <= semiMax ? "semi" : "open",
    maxFreeDeg,
    startRad: mid - span / 2,
    endRad: mid + span / 2,
    orbitR,
  };
}

/**
 * Formats an SVG circular arc `<path>` from `startRad` to `endRad` (clockwise in screen space).
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @param {number} startRad
 * @param {number} endRad
 */
export function arcPathD(cx, cy, r, startRad, endRad) {
  const span = endRad - startRad;
  if (Math.abs(span) < 0.02 || r <= 0) return "";
  const sx = cx + Math.cos(startRad) * r;
  const sy = cy + Math.sin(startRad) * r;
  const ex = cx + Math.cos(endRad) * r;
  const ey = cy + Math.sin(endRad) * r;
  const large = Math.abs(span) > Math.PI ? 1 : 0;
  const sweep = span >= 0 ? 1 : 0;
  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 ${large} ${sweep} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
}

/**
 * Returns true when any pair of cosmos pebbles is compressed noticeably below the resting
 * separation target (for example after narrowing the viewport or restoring edge-clamped positions).
 * @param {readonly { x: number, y: number, r: number }[]} nodes
 * @param {{ left: number, right: number, top: number, bottom: number }} bounds
 * @param {typeof SOFT_COSMOS_CONFIG} [cfg]
 * @returns {boolean}
 */
export function hasOverlappingCosmosPebbles(nodes, bounds, cfg = SOFT_COSMOS_CONFIG) {
  const n = nodes.length;
  if (n < 2) return false;
  const spanX = Math.max(1, bounds.right - bounds.left);
  const spanY = Math.max(1, bounds.bottom - bounds.top);
  const boxArea = spanX * spanY;
  let diskArea = 0;
  for (let i = 0; i < n; i++) {
    const r = /** @type {{ r: number }} */ (nodes[i]).r;
    diskArea += Math.PI * r * r;
  }
  const crowding = diskArea > boxArea * 0.56 ? Math.sqrt((boxArea * 0.56) / diskArea) : 1;
  const minFactor = Math.max(0.52, cfg.PACK_FACTOR * crowding) * 0.94;
  for (let i = 0; i < n; i++) {
    const a = /** @type {{ x: number, y: number, r: number }} */ (nodes[i]);
    for (let j = i + 1; j < n; j++) {
      const b = /** @type {{ x: number, y: number, r: number }} */ (nodes[j]);
      if (Math.hypot(b.x - a.x, b.y - a.y) < (a.r + b.r) * minFactor) return true;
    }
  }
  return false;
}

/**
 * Advances the spring-damped soft-body physics simulation by one clamped frame step `dt`.
 * Mutates `nodes` in place and returns `{ maxSpeed, settled }`.
 *
 * - Nodes marked `pinned: true` (user-dragged or restored from saved positions) receive neither
 *   `CENTER_PULL` nor `NEAR_ATTRACT_K`. On overlap, a pinned node holds its place while unpinned
 *   or lower-`pinOrder` neighbors make way for it; equal-priority nodes share the push.
 * - Under dense packing (e.g. 20–40 lines in a compact box), effective packing scales down and
 *   boundary clamps are strictly inelastic (zero bounce) so crowded clusters converge cleanly.
 * - When `opts.elapsedSec >= cfg.MAX_SETTLE_SEC` without an active drag, all velocities zero and
 *   the loop sleeps immediately.
 *
 * @param {{ x: number, y: number, vx: number, vy: number, r: number, pinned?: boolean, pinOrder?: number }[]} nodes
 * @param {number} rawDtSec
 * @param {{ x: number, y: number }} center
 * @param {{ left: number, right: number, top: number, bottom: number }} bounds
 * @param {{
 *   draggedIdx?: number,
 *   breatheIdx?: number,
 *   packFactor?: number,
 *   elapsedSec?: number,
 *   cfg?: typeof SOFT_COSMOS_CONFIG,
 * }} [opts]
 */
export function stepSoftCosmosPhysics(nodes, rawDtSec, center, bounds, opts = {}) {
  const cfg = opts.cfg ?? SOFT_COSMOS_CONFIG;
  const dt = Math.min(0.05, Math.max(0.001, rawDtSec));
  const draggedIdx = opts.draggedIdx ?? -1;
  const breatheIdx = opts.breatheIdx ?? -1;
  const basePack = opts.packFactor ?? cfg.PACK_FACTOR;
  const maxSettleSec = cfg.MAX_SETTLE_SEC ?? 3.0;

  if (draggedIdx < 0 && typeof opts.elapsedSec === "number" && opts.elapsedSec >= maxSettleSec) {
    for (const node of nodes) {
      node.vx = 0;
      node.vy = 0;
    }
    return { maxSpeed: 0, settled: true };
  }

  const n = nodes.length;
  const spanX = Math.max(1, bounds.right - bounds.left);
  const spanY = Math.max(1, bounds.bottom - bounds.top);
  const boxArea = spanX * spanY;
  let diskArea = 0;
  for (let i = 0; i < n; i++) {
    const r = /** @type {{ r: number }} */ (nodes[i]).r;
    diskArea += Math.PI * r * r;
  }
  const crowding = diskArea > boxArea * 0.56 ? Math.sqrt((boxArea * 0.56) / diskArea) : 1;
  const packFactor = Math.max(0.52, basePack * crowding);
  const effDampRate = crowding < 1 ? cfg.DAMPING_RATE + (1 - crowding) * 6 : cfg.DAMPING_RATE;
  const damp = Math.exp(-effDampRate * dt);
  const effRepulsionK = cfg.REPULSION_K * (crowding < 1 ? Math.max(0.45, crowding) : 1);
  /** @param {{ pinned?: boolean, pinOrder?: number }} node */
  const pinRank = (node) => (node.pinned ? Math.max(0, node.pinOrder ?? 0) : -1);

  const wallContact = nodes.map((nd) => {
    const padX = Math.min(nd.r + 4, spanX * 0.45);
    const padY = Math.min(nd.r + 4, spanY * 0.45);
    return {
      left: nd.x <= bounds.left + padX + 1.5,
      right: nd.x >= bounds.right - padX - 1.5,
      top: nd.y <= bounds.top + padY + 1.5,
      bottom: nd.y >= bounds.bottom - padY - 1.5,
    };
  });

  // Every index below n is there, which an array's type does not say.
  /** @type {{ [i: number]: any }} */
  const fx = new Array(n).fill(0);
  /** @type {{ [i: number]: any }} */
  const fy = new Array(n).fill(0);

  /**
   * When a node is pushed into a boundary wall it already touches, redirect the blocked normal
   * push into a tangential slip along the free wall axis so edge pebbles glide around neighbors
   * instead of crushing flat against the border.
   * @param {number} idx
   * @param {number} otherIdx
   * @param {number} pushX
   * @param {number} pushY
   * @returns {boolean} true if any push component was blocked by a boundary wall
   */
  const applyBoundedPush = (idx, otherIdx, pushX, pushY) => {
    const w = /** @type {{ left: boolean, right: boolean, top: boolean, bottom: boolean }} */ (
      wallContact[idx]
    );
    const blockedX = (pushX < 0 && w.left) || (pushX > 0 && w.right);
    const blockedY = (pushY < 0 && w.top) || (pushY > 0 && w.bottom);
    fx[idx] += pushX;
    fy[idx] += pushY;
    if (blockedX && !blockedY) {
      const nd = /** @type {{ y: number }} */ (nodes[idx]);
      const other = /** @type {{ y: number }} */ (nodes[otherIdx]);
      let dirY =
        Math.abs(nd.y - other.y) >= 1 ? (nd.y >= other.y ? 1 : -1) : center.y >= nd.y ? 1 : -1;
      if ((dirY > 0 && w.bottom) || (dirY < 0 && w.top)) dirY = -dirY;
      fy[idx] += dirY * Math.abs(pushX) * 0.85;
    }
    if (blockedY && !blockedX) {
      const nd = /** @type {{ x: number }} */ (nodes[idx]);
      const other = /** @type {{ x: number }} */ (nodes[otherIdx]);
      let dirX =
        Math.abs(nd.x - other.x) >= 1 ? (nd.x >= other.x ? 1 : -1) : center.x >= nd.x ? 1 : -1;
      if ((dirX > 0 && w.right) || (dirX < 0 && w.left)) dirX = -dirX;
      fx[idx] += dirX * Math.abs(pushY) * 0.85;
    }
    return blockedX || blockedY;
  };

  for (let i = 0; i < n; i++) {
    const a =
      /** @type {{ x: number, y: number, vx: number, vy: number, r: number, pinned?: boolean, pinOrder?: number }} */ (
        nodes[i]
      );
    if (i !== draggedIdx && !a.pinned && crowding >= 1) {
      fx[i] += (center.x - a.x) * cfg.CENTER_PULL;
      fy[i] += (center.y - a.y) * cfg.CENTER_PULL;
    }
    for (let j = i + 1; j < n; j++) {
      const b =
        /** @type {{ x: number, y: number, vx: number, vy: number, r: number, pinned?: boolean, pinOrder?: number }} */ (
          nodes[j]
        );
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const rawD = Math.hypot(dx, dy);
      const d = Math.max(1e-2, rawD);
      const nx = rawD > 1e-2 ? dx / d : 1;
      const ny = rawD > 1e-2 ? dy / d : 0;
      const breatheExtra =
        breatheIdx >= 0 && (i === breatheIdx || j === breatheIdx) ? cfg.HOVER_BREATHE_PX : 0;
      const target = (a.r + b.r) * packFactor + breatheExtra;
      if (d < target) {
        const push = (target - d) * effRepulsionK;
        const aFixed = i === draggedIdx || (j !== draggedIdx && pinRank(a) > pinRank(b));
        const bFixed = j === draggedIdx || (i !== draggedIdx && pinRank(b) > pinRank(a));
        const aBlocked = !aFixed ? applyBoundedPush(i, j, -nx * push, -ny * push) : false;
        const bBlocked = !bFixed ? applyBoundedPush(j, i, nx * push, ny * push) : false;
        // If one pebble is pinned flat against a boundary wall with no room behind it, relieve
        // overlap by gently recoiling the non-dragged pinning neighbor inward away from the wall.
        if (bBlocked && aFixed && i !== draggedIdx && d < target * 0.96) {
          applyBoundedPush(i, j, -nx * push * 0.65, -ny * push * 0.65);
        }
        if (aBlocked && bFixed && j !== draggedIdx && d < target * 0.96) {
          applyBoundedPush(j, i, nx * push * 0.65, ny * push * 0.65);
        }
      } else if (
        breatheExtra === 0 &&
        i !== draggedIdx &&
        j !== draggedIdx &&
        !a.pinned &&
        !b.pinned &&
        crowding >= 0.98 &&
        d < target * cfg.NEAR_ATTRACT_MULT
      ) {
        const pull = (d - target) * cfg.NEAR_ATTRACT_K;
        fx[i] += nx * pull;
        fy[i] += ny * pull;
        fx[j] -= nx * pull;
        fy[j] -= ny * pull;
      }
    }
  }

  let maxSpeed = 0;
  for (let i = 0; i < n; i++) {
    const node =
      /** @type {{ x: number, y: number, vx: number, vy: number, r: number, pinned?: boolean }} */ (
        nodes[i]
      );
    if (i === draggedIdx) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    const prevX = node.x;
    const prevY = node.y;
    node.vx = (node.vx + /** @type {number} */ (fx[i]) * dt) * damp;
    node.vy = (node.vy + /** @type {number} */ (fy[i]) * dt) * damp;
    // Clamp step speed to prevent high-density oscillation spikes
    const rawSpd = Math.hypot(node.vx, node.vy);
    if (rawSpd > 120) {
      const s = 120 / rawSpd;
      node.vx *= s;
      node.vy *= s;
    }
    node.x += node.vx * dt * cfg.VEL_SCALE;
    node.y += node.vy * dt * cfg.VEL_SCALE;

    const padX = Math.min(node.r + 4, spanX * 0.45);
    const padY = Math.min(node.r + 4, spanY * 0.45);
    const minX = bounds.left + padX;
    const maxX = bounds.right - padX;
    const minY = bounds.top + padY;
    const maxY = bounds.bottom - padY;
    // Strictly inelastic boundary clamping (no wall bounce)
    if (node.x <= minX) {
      node.x = minX;
      if (node.vx < 0) node.vx = 0;
    } else if (node.x >= maxX) {
      node.x = maxX;
      if (node.vx > 0) node.vx = 0;
    }
    if (node.y <= minY) {
      node.y = minY;
      if (node.vy < 0) node.vy = 0;
    } else if (node.y >= maxY) {
      node.y = maxY;
      if (node.vy > 0) node.vy = 0;
    }

    const actualSpd = Math.hypot(node.x - prevX, node.y - prevY) / (dt * cfg.VEL_SCALE);
    const effSpd = Math.min(Math.hypot(node.vx, node.vy), actualSpd);
    if (effSpd < cfg.SLEEP_VEL * 0.5) {
      node.vx = 0;
      node.vy = 0;
    }
    if (effSpd > maxSpeed) maxSpeed = effSpd;
  }

  const settled = draggedIdx < 0 && maxSpeed < cfg.SLEEP_VEL;
  if (settled) {
    for (const node of nodes) {
      node.vx = 0;
      node.vy = 0;
    }
  }
  return { maxSpeed, settled };
}
