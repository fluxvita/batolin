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
 * Returns a distinct human-readable session title if the seat carries one
 * (ignoring empty strings, exact duplicates of `seat`, and tmux-style `<line>:<seat>` defaults).
 * @param {StateObject | null | undefined} obj
 * @param {string} [seatName]
 * @returns {string | null}
 */
export function seatTitle(obj, seatName) {
  if (obj === null || obj === undefined) return null;
  const raw = str(obj["session_name"])?.trim() ?? "";
  if (raw === "") return null;
  const seat = (seatName ?? str(obj["seat"]) ?? "").trim();
  if (seat !== "") {
    const lowRaw = raw.toLowerCase();
    const lowSeat = seat.toLowerCase();
    if (lowRaw === lowSeat || lowRaw.endsWith(`:${lowSeat}`)) return null;
  }
  return raw;
}

/**
 * @typedef {{ id: string, name: string, color: string, collapsed: boolean }} SeatGroup
 */

/**
 * Extracts optional L2 Squad / Folder grouping metadata (`signals.group`) from a seat state object.
 * @param {StateObject | null | undefined} obj
 * @returns {SeatGroup | null}
 */
export function seatGroup(obj) {
  if (obj === null || obj === undefined) return null;
  const sig = /** @type {Record<string, unknown> | undefined} */ (obj["signals"]);
  const raw = /** @type {Record<string, unknown> | undefined} */ (sig?.["group"]);
  if (raw === undefined || raw === null || typeof raw !== "object") return null;
  const id = str(raw["id"])?.trim() ?? "";
  const name = str(raw["name"])?.trim() ?? "";
  if (id === "" || name === "") return null;
  return {
    id,
    name,
    color: str(raw["color"])?.trim() ?? "sky",
    collapsed: raw["collapsed"] === true,
  };
}

/**
 * @typedef {{
 *   id: string,
 *   step: number,
 *   finishedAt: string,
 *   durationMs: number,
 *   toolSteps: number,
 *   kind: "delivered" | "needs_input",
 *   substantive: boolean,
 *   unread: boolean,
 *   promptPreview: string,
 *   title: string,
 *   summary: string,
 *   body: string,
 * }} SeatCompletion
 */

/**
 * Extracts structured `signals.last_completion` metadata for a seat's most recent completed turn.
 * @param {StateObject | null | undefined} obj
 * @returns {SeatCompletion | null}
 */
export function seatCompletion(obj) {
  if (obj === null || obj === undefined) return null;
  const sig = /** @type {Record<string, unknown> | undefined} */ (obj["signals"]);
  const raw = /** @type {Record<string, unknown> | undefined} */ (sig?.["last_completion"]);
  if (raw === undefined || raw === null || typeof raw !== "object") return null;
  const id = str(raw["id"])?.trim() ?? "";
  const body = typeof raw["body"] === "string" ? raw["body"].trim() : "";
  const summary = str(raw["summary"])?.trim() ?? "";
  if (id === "" || (body === "" && summary === "")) return null;
  const step = typeof raw["step"] === "number" && Number.isFinite(raw["step"]) ? raw["step"] : 0;
  const durationMs =
    typeof raw["duration_ms"] === "number" && Number.isFinite(raw["duration_ms"])
      ? Math.max(0, raw["duration_ms"])
      : 0;
  const toolSteps =
    typeof raw["tool_steps"] === "number" && Number.isFinite(raw["tool_steps"])
      ? Math.max(0, Math.round(raw["tool_steps"]))
      : 0;
  const kind = raw["kind"] === "needs_input" ? "needs_input" : "delivered";
  const title = str(raw["title"])?.trim() || summary.slice(0, 72) || "本轮已完成";
  return {
    id,
    step,
    finishedAt: str(raw["finished_at"])?.trim() ?? "",
    durationMs,
    toolSteps,
    kind,
    substantive: raw["substantive"] === true,
    unread: raw["unread"] === true,
    promptPreview: str(raw["prompt_preview"])?.trim() ?? "",
    title,
    summary: summary || title,
    body: body || summary,
  };
}

/**
 * Returns true if the seat currently has an unread natural turn completion waiting for review.
 * Automatically excludes archived, working, blocked, and failed seats.
 * @param {StateObject | null | undefined} obj
 * @param {ReadonlySet<string> | null | undefined} [ackedCompletions]
 * @returns {boolean}
 */
export function isSeatUnreadCompletion(obj, ackedCompletions) {
  if (obj === null || obj === undefined || isArchivedSeat(obj)) return false;
  const st = stateClass(obj["state"]);
  if (st === "working" || st === "blocked" || st === "failed") return false;
  const comp = seatCompletion(obj);
  if (comp === null || !comp.unread) return false;
  if (ackedCompletions?.has(comp.id)) return false;
  return true;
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

  // `grants`: [{ seat/source, publish/subscribe/allow/deny }]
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

  const isStar = topo.mode === "star" && topo.hub !== null;
  const hub = isStar
    ? {
        x: Math.round(W / 2 - HUB_W / 2),
        y: PAD + 6,
        w: HUB_W,
        h: HUB_H,
        name: topo.hub.name,
        obj: topo.hub.obj,
        device: topo.hub.device,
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
  const account = str(o["account"]);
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
    const ctx = context(o);
    if (ctx !== null) bits.push(`context ${Math.round(ctx * 100)}%`);
    if (bits.length === 0) bits.push(o["instance"] === null ? "not running" : "ready");
  }
  return { sub, meta: bits.join(" · ") };
}

/**
 * How much of its context the seat has used (0..1), supporting both legacy `signals.context.used`
 * and 0.3.0 adapter `signals.context_window.used_percentage` (`#379`, `#389`, `#391`).
 * @param {StateObject} o
 */
export function context(o) {
  const signals =
    /** @type {{ context?: { used?: unknown, used_percentage?: unknown }, context_window?: { used_percentage?: unknown } } | undefined} */ (
      o["signals"]
    );
  const direct = signals?.context?.used ?? o["context_used"];
  if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0) {
    return Math.min(direct > 1 ? direct / 100 : direct, 1);
  }
  const pct = signals?.context_window?.used_percentage ?? signals?.context?.used_percentage;
  if (typeof pct === "number" && Number.isFinite(pct) && pct >= 0) {
    return Math.min(pct / 100, 1);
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
  if (exact !== null) return /** @type {"P0" | "P1" | "P2"} */ (exact[1].toUpperCase());
  const tag = /^\[(P[012])(?:\s|\]|:|-)/i.exec(trimmed);
  if (tag !== null) return /** @type {"P0" | "P1" | "P2"} */ (tag[1].toUpperCase());
  return null;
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
  const pct = Math.round(ratio * 100);
  if (pct >= 82) return { pct, ratio, tier: "critical", label: "过载" };
  if (pct >= 65) return { pct, ratio, tier: "warm", label: "拥挤" };
  return { pct, ratio, tier: "healthy", label: "充裕" };
}

/**
 * Host runtime capabilities derived from decision records 0036 & 0038.
 * @param {StateObject | undefined} o
 * @returns {{ host: string, canAttach: boolean, canSteerNow: boolean, supportsTranscript: boolean, defaultAccountExplicit: boolean }}
 */
export function hostCapabilities(o) {
  const host = typeof o?.["host"] === "string" && o["host"] !== "" ? o["host"] : "claude-code";
  const isDsh = host === "dsh" || host.startsWith("dsh-");
  const hasExplicitAttach =
    typeof o?.["attach"] === "object" && o?.["attach"] !== null
      ? true
      : Array.isArray(o?.["attach_argv"]) && o["attach_argv"].length > 0;
  return {
    host,
    canAttach: isDsh ? hasExplicitAttach : true,
    canSteerNow: !isDsh,
    supportsTranscript: host === "claude-code" || host === "antigravity" || isDsh,
    defaultAccountExplicit: isDsh,
  };
}

/**
 * @typedef {{ id: string, label: string, desc: string, recommended: boolean, target_route?: string | null, action_scope?: string | null }} DecisionOption
 * @typedef {{ at: string, text: string, running: boolean }} IdeReplySignal
 * @typedef {{
 *   kind: "permission" | "question" | "other",
 *   tool: string | null,
 *   toolUseId: string | null,
 *   approvalId?: string | null,
 *   createdAt?: string | null,
 *   ideActivity?: IdeReplySignal | null,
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
    const approvalId = str(q["approval_id"]);
    const createdAt = str(q["created_at"]);
    const rawIdeAct = /** @type {Record<string, unknown> | null | undefined} */ (q["ide_activity"]);
    const ideActAt = rawIdeAct && typeof rawIdeAct === "object" ? str(rawIdeAct["at"]) : null;
    const ideActivity =
      ideActAt !== null
        ? {
            at: ideActAt,
            text: str(rawIdeAct?.["text"]) ?? "",
            running: rawIdeAct?.["running"] === true,
          }
        : null;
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
      ...(approvalId !== null ? { approvalId } : {}),
      ...(createdAt !== null ? { createdAt } : {}),
      ...(ideActivity !== null ? { ideActivity } : {}),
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

/**
 * Extracts latest direct IDE user reply telemetry (`signals.last_ide_reply`) if reported by adapter.
 * @param {StateObject | null | undefined} obj
 * @returns {IdeReplySignal | null}
 */
export function seatIdeReply(obj) {
  if (obj === null || obj === undefined) return null;
  const sig = /** @type {Record<string, unknown> | undefined} */ (obj["signals"]);
  const raw = /** @type {Record<string, unknown> | null | undefined} */ (sig?.["last_ide_reply"]);
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const at = str(raw["at"]);
  if (at === null) return null;
  return {
    at,
    text: str(raw["text"]) ?? "",
    running: raw["running"] === true,
  };
}

/**
 * Determines whether the user has already replied directly inside the IDE after a pending decision
 * was created (within a 2-hour window), returning a concise non-destructive indicator badge payload.
 * @param {StateObject | null | undefined} seatObj
 * @param {SeatQuestion | null | undefined} question
 * @param {string | null | undefined} createdTs
 * @param {number} [nowMs]
 * @returns {{ at: string, text: string, running: boolean, label: string, tooltip: string } | null}
 */
export function matchIdeActivityForDecision(seatObj, question, createdTs, nowMs = Date.now()) {
  if (question?.tool === "ask_question") return null;
  const direct = question?.ideActivity ?? null;
  const fallback = seatIdeReply(seatObj);
  const candidate = direct ?? fallback;
  if (candidate === null) return null;
  const replyMs = Date.parse(candidate.at);
  if (Number.isNaN(replyMs)) return null;
  if (nowMs - replyMs > 2 * 3600_000) return null;
  if (direct === null) {
    const baseTs = question?.createdAt ?? createdTs ?? null;
    if (baseTs === null) return null;
    const createdMs = Date.parse(baseTs);
    if (Number.isNaN(createdMs) || replyMs <= createdMs) return null;
  }
  const clipped =
    candidate.text.length > 14 ? `${candidate.text.slice(0, 13)}…` : candidate.text.trim();
  const label = candidate.running
    ? "IDE 已介入 · 执行中"
    : clipped !== ""
      ? `IDE 已介入「${clipped}」`
      : "IDE 已直接回复";
  const tooltip = candidate.text
    ? `你在 IDE 直接回复了「${candidate.text}」${candidate.running ? "（会话执行中）" : ""}；如已处理可点「已在 IDE 处理」消卡，避免重复派发`
    : "检测到你在 IDE 直接回复了该会话；如已处理可点「已在 IDE 处理」消卡";
  return { at: candidate.at, text: candidate.text, running: candidate.running, label, tooltip };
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
    (UUID_ROUTE_RE.test(targetSeat) ? `会话 ${targetSeat.slice(0, 8)}` : `@${targetSeat}`);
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
      ? "对外 / 合入"
      : actionScope === "code"
        ? "改代码仓"
        : actionScope === "draft"
          ? "仅草稿 / 只读"
          : null;

  const highRisk = isCrossSeat || isOverloaded || isIrreversible;
  const reasons = [];
  if (isCrossSeat) reasons.push(`转派 ${targetTitle}`);
  if (isOverloaded && targetPct !== null) reasons.push(`上下文 ${targetPct}%`);
  if (isIrreversible) reasons.push("不可逆外发/合入");
  const confirmPrompt =
    reasons.length > 0 ? `再次确认 · ${reasons.join(" · ")}` : "再次点击确认执行";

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
 * long structured Markdown answers are not truncated mid-sentence.
 * @param {unknown} raw
 * @returns {{ at: string, kind: "batolin" | "user" | "assistant" | "tool_call" | "tool_result" | "unknown", tool: string | null, text: string }[]}
 */
export function normalizeTranscript(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {{ at: string, kind: "batolin" | "user" | "assistant" | "tool_call" | "tool_result" | "unknown", tool: string | null, text: string }[]} */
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
    const cap = kind === "assistant" || kind === "user" || kind === "batolin" ? 16_000 : 2048;
    const text = rawText.length > cap ? `${rawText.slice(0, cap - 1)}…` : rawText;
    out.push({ at, kind, tool, text });
  }
  return out;
}

/**
 * The things waiting for a person on this line: blocked seats, then failed ones.
 * @param {Iterable<StateObject>} objects
 */
export function inbox(objects) {
  const rows = [];
  for (const o of objects) {
    if (!isSeat(o)) continue;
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
      const label = str(obj["label"]) ?? str(obj["name"]) ?? `后台任务 ${i + 1}`;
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
  if (subCount > 0) parts.push(`${subCount} 子 Agent`);
  if (shCount > 0) parts.push(`${shCount} 终端`);
  if (cronCount > 0) parts.push(`${cronCount} 定时`);
  if (parts.length === 0 && count > 0) parts.push(`${count} 个后台任务`);
  if (pausedCount > 0) parts.push(`${pausedCount} 已暂停`);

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
export const T_POOL_H = 58;
export const T_SRC_W = 108;
export const T_SRC_H = 30;
const T_GAP = 12;
const T_ENC_PAD = 14;
const T_ENC_HEAD = 30;
const T_PAD = 24;

/**
 * @typedef {{ x: number, y: number, w: number, h: number, name: string, obj: StateObject,
 *   device: string | null, user: string, isHub: boolean, isForeign: boolean, isBlackbox: boolean,
 *   elevated?: boolean }} TNode
 * @typedef {{ seat: string, title: string, reason: "failed" | "blocked" | "ask" | "critical",
 *   priority: string | null, subtitle: string, pct: number | null,
 *   healthTier: "ok" | "warn" | "critical" | null, obj: StateObject }} TAttentionItem
 * @typedef {{ count: number, seats: string[], items: TAttentionItem[] }} TAttentionLane
 * @typedef {{ x: number, y: number, w: number, h: number, seat: string, title: string,
 *   reason: "failed" | "blocked" | "ask" | "critical" }} TAttentionGhost
 * @typedef {{ x: number, y: number, w: number, h: number, key: string, prefix: string,
 *   device: string, seats: StateObject[], working: number, idle: number, stopped: number }} TPool
 * @typedef {{ x: number, y: number, w: number, h: number, key: string, name: string, local: boolean,
 *   asleep: boolean, user: string, isForeign: boolean, seats: TNode[], pools: TPool[] }} TEnclosure
 * @typedef {{ id: string, key: string, name: string, color: string, ungrouped: boolean,
 *   collapsed: boolean, x: number, y: number, w: number, h: number,
 *   seatNames: string[], seats: TNode[],
 *   workingCount: number, blockedCount: number, failedCount: number, idleCount: number }} TSquad
 * @typedef {{ x: number, y: number, w: number, h: number, user: string, isForeign: boolean,
 *   visibility: "blackbox" | "transparent", seatCount: number }} TZone
 * @typedef {{ id: string, x: number, y: number, w: number, h: number, fromUser: string,
 *   toUser: string, maxDeliver: string, seats: string[] }} TGate
 * @typedef {{ id: string, from: string, to: string, boundary: string, conditional: boolean,
 *   condId: string | null, waitCount: number, live: boolean, highlighted: boolean,
 *   d: string, mx: number, my: number }} TFlowPath
 * @typedef {{ x: number, y: number, w: number, h: number, cx: number, cy: number, r: number,
 *   name: string, linkPath: string | null }} TOperator
 * @typedef {{ width: number, height: number, mode: "star" | "mesh", team: boolean,
 *   operator: TOperator,
 *   zones: TZone[], divider: { x: number, y1: number, y2: number } | null, gates: TGate[],
 *   enclosures: TEnclosure[], squads: TSquad[], nodes: TNode[], pools: TPool[],
 *   attentionLane: TAttentionLane | null,
 *   attentionGhosts: TAttentionGhost[],
 *   sources: (Box & { name: string, obj: StateObject })[],
 *   anchors: Map<string, Box>,
 *   busPaths: { key: string, d: string }[],
 *   rulePaths: { key: string, from: string, to: string, kind: string, used: boolean, d: string }[],
 *   flowPaths: TFlowPath[] }} TerritoryLayout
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
    if (abnormal) {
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
      for (const s of list) standalone.push(s);
    }
  }

  // Abnormal seats first for instant scanning, then alphabetical.
  const prio = (/** @type {StateObject} */ s) => {
    const st = s["state"];
    if (st === "blocked") return 0;
    if (st === "failed" || st === "start_failed") return 1;
    if (st === "working" || st === "running") return 2;
    return 3;
  };
  standalone.sort((a, b) => prio(a) - prio(b) || byName(a, b));
  pools.sort((a, b) => a.prefix.localeCompare(b.prefix));
  return { standalone, pools };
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
 *     condId: string | null, waitCount: number, live: boolean, highlighted: boolean }[],
 *   nodeOffsets?: ReadonlyMap<string, { dx: number, dy: number }>,
 *   squads?: { id: string, name: string, color?: string, collapsed?: boolean }[],
 *   collapsedSquads?: ReadonlySet<string>,
 *   seatSquadOverrides?: ReadonlyMap<string, string | null>,
 *   ackedCompletions?: ReadonlySet<string>,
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
  const me = opts.me || "you";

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

  const userOf = (/** @type {StateObject} */ o) => str(o["user"]) ?? me;
  const users = new Set(seats.map(userOf));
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
  /** @type {TSquad[]} */
  const squads = [];
  /** @type {TNode[]} */
  const nodes = [];

  // Resolve configured L2 Squad Folders (explicit opts.squads -> rules.squads -> seat signals.group)
  /** @type {{ id: string, name: string, color: string, collapsed: boolean }[]} */
  const squadDefs = [];
  const seenSquadIds = new Set();
  const rawSquadSources = [
    ...(Array.isArray(opts.squads) ? opts.squads : []),
    ...(Array.isArray(opts.rules?.["squads"])
      ? /** @type {Record<string, unknown>[]} */ (opts.rules["squads"])
      : []),
  ];
  for (const rs of rawSquadSources) {
    if (rs === null || typeof rs !== "object") continue;
    const rObj = /** @type {Record<string, unknown>} */ (rs);
    const sid = str(rObj["id"])?.trim() ?? "";
    const sname = str(rObj["name"])?.trim() ?? "";
    if (sid === "" || sname === "" || seenSquadIds.has(sid)) continue;
    seenSquadIds.add(sid);
    const colFlag = opts.collapsedSquads?.has(sid) === true || rObj["collapsed"] === true;
    squadDefs.push({
      id: sid,
      name: sname,
      color: str(rObj["color"])?.trim() ?? "sky",
      collapsed: colFlag,
    });
  }
  for (const s of ownSeats) {
    const g = seatGroup(s);
    if (g !== null && !seenSquadIds.has(g.id)) {
      seenSquadIds.add(g.id);
      squadDefs.push({
        id: g.id,
        name: g.name,
        color: g.color,
        collapsed: opts.collapsedSquads?.has(g.id) === true || g.collapsed,
      });
    }
  }
  const hasSquadFolders = !team && squadDefs.length > 0;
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
    const { standalone, pools: pList } = foldDeviceSeats(devSeats, devKey, expanded);
    const total = Math.max(1, standalone.length + pList.length);
    const cols = Math.min(maxCols, total);
    const rows = Math.ceil(total / cols);
    const itemH =
      pList.length > 0 && standalone.length === 0 ? T_POOL_H : Math.max(T_SEAT_H, T_POOL_H);
    const w = T_ENC_PAD * 2 + cols * T_SEAT_W + (cols - 1) * T_GAP;
    const h = T_ENC_HEAD + T_ENC_PAD + rows * itemH + (rows - 1) * T_GAP + T_ENC_PAD;
    return { standalone, pList, cols, rows, itemH, w, h };
  };

  /**
   * Places a hardware enclosure at `(x, y)` and emits its nodes & pools.
   * @param {{ name: string, local: boolean, seats: StateObject[], user: string, isForeign: boolean }} dev
   * @param {number} x
   * @param {number} y
   * @param {number} maxCols
   */
  const placeEnclosure = (dev, x, y, maxCols) => {
    const devKey = `${dev.user}|${dev.name}`;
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
          device: dev.name,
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
    };
    enclosures.push(enc);
    return enc;
  };

  let totalW = Math.max(820, Math.round(opts.width));
  let totalH = 380;

  if (team) {
    // ── FEDERATED MULTI-USER LAYOUT: Own Territory | Trust Divider + Gates | Foreign Zones ──
    const srcColW = sources.length > 0 ? T_SRC_W + 26 : 0;
    const ownInnerPad = 18;
    const devMeasured = ownDevices.map((d) => ({
      d,
      m: measureEnclosure(d.seats, `${me}|${d.name}`, 2),
    }));
    const devRowW =
      devMeasured.reduce((acc, x) => acc + x.m.w, 0) + Math.max(0, devMeasured.length - 1) * 16;
    const ownContentW = Math.max(T_HUB_W + 130, devRowW);
    const ownZoneW = Math.max(420, ownInnerPad * 2 + srcColW + ownContentW);
    const ownZoneX = T_PAD;
    const ownZoneY = T_PAD;

    const hubAreaX = ownZoneX + ownInnerPad + srcColW;
    const hubCenterX = hubAreaX + ownContentW / 2 - 10;
    let curY = ownZoneY + 80;

    /** @type {TNode | null} */
    let hubNode = null;
    if (hubObj !== null) {
      hubNode = withOffset({
        x: Math.round(hubCenterX - T_HUB_W / 2),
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
      // Place YOU medallion directly above Hub on federated lines so cross-user channels on the right stay 100% unobstructed!
      defaultOpX = Math.round(hubCenterX - 26);
      defaultOpY = ownZoneY + 14;
      nodes.push(hubNode);
      anchorOf.set(hubNode.name, hubNode);

      // Inbound sources along left edge feeding hub
      for (let i = 0; i < sources.length; i++) {
        const s = /** @type {StateObject} */ (sources[i]);
        const sx = ownZoneX + ownInnerPad;
        const sy = curY + i * (T_SRC_H + 8);
        const sb = applyBoxOffset(
          { x: sx, y: sy, w: T_SRC_W, h: T_SRC_H, name: String(s["seat"]), obj: s },
          `src:${String(s["seat"])}`,
        );
        srcBoxes.push(sb);
        anchorOf.set(sb.name, sb);
        const y1 = sb.y + sb.h / 2;
        const y2 = hubNode.y + hubNode.h / 2 + (i - (sources.length - 1) / 2) * 12;
        const midX = (sb.x + sb.w + hubNode.x) / 2;
        busPaths.push({
          key: `src-${sb.name}`,
          d: `M ${sb.x + sb.w} ${y1} C ${midX} ${y1} ${midX} ${y2} ${hubNode.x} ${y2}`,
        });
      }
      curY += T_HUB_H + 34;
    }

    // Place owned machine enclosures below hub
    let dx = hubAreaX + Math.max(0, (ownContentW - devRowW) / 2);
    let maxEncH = 0;
    const placedOwnEnc = [];
    for (const item of devMeasured) {
      const enc = placeEnclosure(
        { name: item.d.name, local: item.d.local, seats: item.d.seats, user: me, isForeign: false },
        Math.round(dx),
        curY,
        2,
      );
      placedOwnEnc.push(enc);
      dx += item.m.w + 16;
      if (item.m.h > maxEncH) maxEncH = item.m.h;
    }
    if (hubNode !== null && placedOwnEnc.length > 0) {
      for (const enc of placedOwnEnc) {
        const cx = enc.x + enc.w / 2;
        const midY = Math.round((hubNode.y + hubNode.h + enc.y) / 2);
        busPaths.push({
          key: `bus-own-${enc.name}`,
          d: `M ${hubNode.x + hubNode.w / 2} ${hubNode.y + hubNode.h} V ${midY} H ${cx} V ${enc.y}`,
        });
      }
    }
    const ownZoneH = Math.max(230, curY + maxEncH + 18 - ownZoneY);

    // Trust Divider + Foreign Collaborator Territories on the right
    const divX = ownZoneX + ownZoneW + 62;
    const foreignX = divX + 62;
    let fy = ownZoneY;
    let maxForeignW = 300;
    /** @type {Map<string, TZone>} */
    const foreignZoneByUser = new Map();

    for (const fu of foreignUsers) {
      const fSeats = seats.filter((s) => userOf(s) === fu).sort(byName);
      const vis = visMap.get(fu) ?? "blackbox";

      if (vis === "blackbox") {
        // True §6.2 Blackbox: NO machine enclosure, ONLY open-exposed seat chips
        const cols = Math.min(2, Math.max(1, fSeats.length));
        const rows = Math.ceil(fSeats.length / cols);
        const zw = Math.max(300, 18 * 2 + cols * T_SEAT_W + (cols - 1) * T_GAP);
        const zh = 40 + rows * T_SEAT_H + (rows - 1) * T_GAP + 18;
        const zone = {
          x: foreignX,
          y: fy,
          w: zw,
          h: zh,
          user: fu,
          isForeign: true,
          visibility: /** @type {"blackbox"} */ ("blackbox"),
          seatCount: fSeats.length,
        };
        zones.push(zone);
        foreignZoneByUser.set(fu, zone);
        for (let i = 0; i < fSeats.length; i++) {
          const s = /** @type {StateObject} */ (fSeats[i]);
          const node = withOffset({
            x: foreignX + 18 + (i % cols) * (T_SEAT_W + T_GAP),
            y: fy + 38 + Math.floor(i / cols) * (T_SEAT_H + T_GAP),
            w: T_SEAT_W,
            h: T_SEAT_H,
            name: String(s["seat"]),
            obj: s,
            device: null,
            user: fu,
            isHub: false,
            isForeign: true,
            isBlackbox: true,
          });
          nodes.push(node);
          anchorOf.set(node.name, node);
        }
        if (zw > maxForeignW) maxForeignW = zw;
        fy += zh + 16;
      } else {
        // Opt-in Team Transparent: reveals collaborator's authorized machine enclosure(s)
        /** @type {Map<string, StateObject[]>} */
        const fDevMap = new Map();
        for (const s of fSeats) {
          const preview = /** @type {{ device_name?: unknown } | undefined} */ (
            s["transparent_preview"]
          );
          const dName = str(s["device_name"]) ?? str(preview?.device_name) ?? `${fu}-host`;
          const list = fDevMap.get(dName) ?? [];
          list.push(s);
          fDevMap.set(dName, list);
        }
        let ex = foreignX + 16;
        let maxFH = 0;
        for (const [dName, dSeats] of fDevMap) {
          const fm = measureEnclosure(dSeats, `${fu}|${dName}`, 2);
          placeEnclosure(
            { name: dName, local: false, seats: dSeats, user: fu, isForeign: true },
            ex,
            fy + 38,
            2,
          );
          ex += fm.w + 12;
          if (fm.h > maxFH) maxFH = fm.h;
        }
        const zw = Math.max(300, ex - foreignX + 4);
        const zh = 38 + maxFH + 16;
        const zone = {
          x: foreignX,
          y: fy,
          w: zw,
          h: zh,
          user: fu,
          isForeign: true,
          visibility: /** @type {"transparent"} */ ("transparent"),
          seatCount: fSeats.length,
        };
        zones.push(zone);
        foreignZoneByUser.set(fu, zone);
        if (zw > maxForeignW) maxForeignW = zw;
        fy += zh + 16;
      }
    }

    const totalZonesH = Math.max(ownZoneH, fy - 16 - ownZoneY);
    zones.unshift({
      x: ownZoneX,
      y: ownZoneY,
      w: ownZoneW,
      h: totalZonesH,
      user: me,
      isForeign: false,
      visibility: "transparent",
      seatCount: ownSeats.length + (hubObj !== null ? 1 : 0),
    });

    divider = { x: divX, y1: ownZoneY, y2: ownZoneY + totalZonesH };

    // Place explicit `open` Gate Bridges centered on the trust divider, aligned with each collaborator
    const rawGates = opts.openGatesList ?? [];
    for (const g of rawGates) {
      const fu = g.fromUser === me ? g.toUser : g.fromUser;
      const fz = foreignZoneByUser.get(fu);
      const gy = fz !== undefined ? Math.round(fz.y + fz.h / 2 - 13) : ownZoneY + 80;
      const gw = 98;
      const gh = 26;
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
      // Faint structural bridge wire connecting hub -> gate -> foreign zone edge
      if (hubNode !== null && fz !== undefined) {
        const hx = hubNode.x + hubNode.w;
        const hy = hubNode.y + hubNode.h / 2;
        const gxL = divX - gw / 2;
        const gxR = divX + gw / 2;
        const gMidY = gy + gh / 2;
        busPaths.push({
          key: `gate-wire-${g.id}`,
          d: `M ${hx} ${hy} C ${(hx + gxL) / 2} ${hy} ${(hx + gxL) / 2} ${gMidY} ${gxL} ${gMidY} M ${gxR} ${gMidY} H ${fz.x}`,
        });
      }
    }

    totalW = Math.max(totalW, foreignX + maxForeignW + T_PAD);
    totalH = ownZoneY + totalZonesH + T_PAD;
  } else if (hasSquadFolders) {
    // ── SQUAD FOLDER CLUSTERS (L2 Sub-Teams inside a Project Line, zero outer machine-box nesting!) ──
    const SQ_HEAD = 38;
    const SQ_PAD = 14;
    const SQ_GAP = 14;
    const SQ_COL_W = 248;
    const SQ_COL_H = 96;
    const SQ_EMPTY_W = 248;
    const SQ_EMPTY_H = 104;
    const ROW_GAP = 20;
    const COL_GAP = 18;

    const squadIdOf = (/** @type {StateObject} */ s) => {
      const sName = String(s["seat"]);
      if (opts.seatSquadOverrides?.has(sName)) {
        const ov = opts.seatSquadOverrides.get(sName) ?? null;
        return ov !== null && seenSquadIds.has(ov) ? ov : null;
      }
      const g = seatGroup(s);
      return g !== null && seenSquadIds.has(g.id) ? g.id : null;
    };

    /** @type {Map<string, StateObject[]>} */
    const membersBySq = new Map();
    for (const def of squadDefs) membersBySq.set(def.id, []);
    /** @type {StateObject[]} */
    const ungroupedSeats = [];
    for (const s of [...ownSeats].sort(byName)) {
      const sid = squadIdOf(s);
      if (sid !== null) membersBySq.get(sid)?.push(s);
      else ungroupedSeats.push(s);
    }

    /** @type {{ id: string, name: string, color: string, ungrouped: boolean, collapsed: boolean, members: StateObject[] }[]} */
    const buckets = squadDefs.map((def) => ({
      id: def.id,
      name: def.name,
      color: def.color,
      ungrouped: false,
      collapsed: def.collapsed,
      members: membersBySq.get(def.id) ?? [],
    }));
    if (ungroupedSeats.length > 0) {
      buckets.push({
        id: "__ungrouped__",
        name: "未分组",
        color: "slate",
        ungrouped: true,
        collapsed: opts.collapsedSquads?.has("__ungrouped__") === true,
        members: ungroupedSeats,
      });
    }

    const measureSquad = (/** @type {(typeof buckets)[number]} */ b) => {
      if (b.collapsed) return { w: SQ_COL_W, h: SQ_COL_H, cols: 1 };
      if (b.members.length === 0) return { w: SQ_EMPTY_W, h: SQ_EMPTY_H, cols: 1 };
      const cols = b.members.length >= 5 ? 3 : Math.min(2, b.members.length);
      const rows = Math.ceil(b.members.length / cols);
      return {
        w: Math.max(SQ_EMPTY_W, SQ_PAD * 2 + cols * T_SEAT_W + (cols - 1) * SQ_GAP),
        h: SQ_HEAD + SQ_PAD * 2 + rows * T_SEAT_H + (rows - 1) * SQ_GAP,
        cols,
      };
    };

    const maxRowW = Math.max(880, Math.round(opts.width) - T_PAD * 2);
    /** @type {{ items: { b: (typeof buckets)[number], m: { w: number, h: number, cols: number } }[], w: number, h: number }[]} */
    const sqRows = [];
    let curRow = {
      items:
        /** @type {{ b: (typeof buckets)[number], m: { w: number, h: number, cols: number } }[]} */ ([]),
      w: 0,
      h: 0,
    };
    for (const b of buckets) {
      const m = measureSquad(b);
      const nextW = curRow.items.length === 0 ? m.w : curRow.w + COL_GAP + m.w;
      if (curRow.items.length > 0 && nextW > maxRowW) {
        sqRows.push(curRow);
        curRow = { items: [{ b, m }], w: m.w, h: m.h };
      } else {
        curRow.items.push({ b, m });
        curRow.w = nextW;
        if (m.h > curRow.h) curRow.h = m.h;
      }
    }
    if (curRow.items.length > 0) sqRows.push(curRow);

    const widestRow = sqRows.reduce((acc, r) => Math.max(acc, r.w), 0);
    totalW = Math.max(820, widestRow + T_PAD * 2 + (sources.length > 0 ? 120 : 0));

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
    } else {
      defaultOpX = Math.round(totalW / 2 - 26);
      defaultOpY = T_PAD + 8;
    }

    let curY = hubNode !== null ? hubY + T_HUB_H + 54 : T_PAD + 82;
    sqRows.forEach((row, rowIdx) => {
      let sx = Math.round((totalW - row.w) / 2);
      for (const { b, m } of row.items) {
        const sqKey = `sq:${b.id}`;
        const sqOff = nodeOffsets.get(sqKey) ?? { dx: 0, dy: 0 };
        const baseX = Math.round(sx + sqOff.dx);
        const baseY = Math.round(curY + sqOff.dy);

        const workingCount = b.members.filter((s) => stateClass(s["state"]) === "working").length;
        const blockedCount = b.members.filter((s) => stateClass(s["state"]) === "blocked").length;
        const failedCount = b.members.filter((s) => stateClass(s["state"]) === "failed").length;
        const idleCount = b.members.filter((s) => stateClass(s["state"]) === "idle").length;
        const seatNames = b.members.map((s) => String(s["seat"]));

        /** @type {TNode[]} */
        const sqNodes = [];
        let fx = baseX;
        let fy = baseY;
        let fw = m.w;
        let fh = m.h;

        if (!b.collapsed) {
          for (let i = 0; i < b.members.length; i++) {
            const s = /** @type {StateObject} */ (b.members[i]);
            const col = i % m.cols;
            const r = Math.floor(i / m.cols);
            const node = withOffset({
              x: baseX + SQ_PAD + col * (T_SEAT_W + SQ_GAP),
              y: baseY + SQ_HEAD + SQ_PAD + r * (T_SEAT_H + SQ_GAP),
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
            sqNodes.push(node);
            nodes.push(node);
            anchorOf.set(node.name, node);
          }
          if (sqNodes.length > 0) {
            let minX = Number.POSITIVE_INFINITY;
            let minY = Number.POSITIVE_INFINITY;
            let maxX = Number.NEGATIVE_INFINITY;
            let maxY = Number.NEGATIVE_INFINITY;
            for (const c of sqNodes) {
              if (c.x < minX) minX = c.x;
              if (c.y < minY) minY = c.y;
              if (c.x + c.w > maxX) maxX = c.x + c.w;
              if (c.y + c.h > maxY) maxY = c.y + c.h;
            }
            fx = Math.round(minX - SQ_PAD);
            fy = Math.round(minY - SQ_HEAD - SQ_PAD);
            fw = Math.max(SQ_EMPTY_W, Math.round(maxX + SQ_PAD - fx));
            fh = Math.max(SQ_EMPTY_H, Math.round(maxY + SQ_PAD - fy));
          }
        }

        const sqBox = {
          id: b.id,
          key: sqKey,
          name: b.name,
          color: b.color,
          ungrouped: b.ungrouped,
          collapsed: b.collapsed,
          x: fx,
          y: fy,
          w: fw,
          h: fh,
          seatNames,
          seats: sqNodes,
          workingCount,
          blockedCount,
          failedCount,
          idleCount,
        };
        squads.push(sqBox);
        if (b.collapsed) {
          for (const sn of seatNames) anchorOf.set(sn, sqBox);
        }
        if (hubNode !== null && rowIdx === 0 && !b.ungrouped) {
          const cx = sqBox.x + sqBox.w / 2;
          const midY = Math.round((hubNode.y + hubNode.h + sqBox.y) / 2);
          busPaths.push({
            key: `bus-sq-${b.id}`,
            d: `M ${hubNode.x + hubNode.w / 2} ${hubNode.y + hubNode.h} V ${midY} H ${cx} V ${sqBox.y}`,
          });
        }
        sx += m.w + COL_GAP;
      }
      curY += row.h + ROW_GAP;
    });
    totalH = Math.max(360, curY + T_PAD);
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

      // Inbound sources cleanly flanking hub left
      const srcYStart =
        hubY +
        Math.max(
          0,
          (T_HUB_H - (sources.length * T_SRC_H + Math.max(0, sources.length - 1) * 8)) / 2,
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

  // ── SCHEME 1: TOP FULL-WIDTH HORIZONTAL "NEEDS YOU" SWIMLANE (zero-shift fixed spatial memory!) ──
  // Collects blocked / failed / unread needs_input / >=85% critical non-hub seats for the top
  // viewport-wide horizontal swimlane while keeping EVERY seat's fixed home coordinate untouched
  // and reserving each elevated seat's exact home cell with a quiet ghost footprint.
  /** @type {TAttentionLane | null} */
  let attentionLane = null;
  /** @type {TAttentionGhost[]} */
  const attentionGhosts = [];
  if (!team) {
    /**
     * @param {StateObject} o
     * @returns {{ rank: number, reason: "failed" | "blocked" | "ask" | "critical", priority: string | null, subtitle: string } | null}
     */
    const attentionHit = (o) => {
      const st = stateClass(o["state"]);
      const sq = seatQuestion(o);
      if (st === "failed" || st === "start_failed") {
        const err = typeof o["error"] === "string" ? o["error"].trim() : "";
        return { rank: 0, reason: "failed", priority: "P0", subtitle: err || "运行异常中断" };
      }
      if (st === "blocked") {
        const p = sq?.priority ?? "P1";
        const r = p === "P0" ? 0 : p === "P1" ? 1 : 2;
        const prompt = (sq?.text ?? sq?.title ?? "").trim();
        return { rank: r, reason: "blocked", priority: p, subtitle: prompt || "等待人工决策" };
      }
      if (isSeatUnreadCompletion(o, opts.ackedCompletions)) {
        const comp = seatCompletion(o);
        if (comp?.kind === "needs_input") {
          const sum = typeof comp.summary === "string" ? comp.summary.trim() : "";
          return { rank: 2.5, reason: "ask", priority: null, subtitle: sum || "等待你回复确认" };
        }
      }
      const health = contextHealth(o);
      if (health !== null && health.tier === "critical") {
        const tool = typeof o["tool"] === "string" ? o["tool"] : "";
        return {
          rank: 3,
          reason: "critical",
          priority: null,
          subtitle: tool ? `${tool} · 上下文接近上限` : "上下文接近上限，建议压缩或接力",
        };
      }
      return null;
    };

    const nonHubNodes = nodes.filter((n) => !n.isHub && !n.isForeign && !n.isBlackbox);
    const elevated = nonHubNodes
      .map((n) => ({ n, hit: attentionHit(n.obj) }))
      .filter(
        /** @returns {x is { n: TNode, hit: { rank: number, reason: "failed" | "blocked" | "ask" | "critical", priority: string | null, subtitle: string } }} */
        (x) => x.hit !== null,
      )
      .sort((a, b) => a.hit.rank - b.hit.rank || a.n.name.localeCompare(b.n.name));

    if (elevated.length > 0 && nonHubNodes.length > 4 && elevated.length < nonHubNodes.length) {
      /** @type {TAttentionItem[]} */
      const items = [];
      for (const { n, hit } of elevated) {
        const title = seatTitle(n.obj, n.name) ?? n.name;
        const health = contextHealth(n.obj);
        n.elevated = true;
        attentionGhosts.push({
          x: n.x,
          y: n.y,
          w: n.w,
          h: n.h,
          seat: n.name,
          title,
          reason: hit.reason,
        });
        items.push({
          seat: n.name,
          title,
          reason: hit.reason,
          priority: hit.priority,
          subtitle: hit.subtitle,
          pct: health?.pct ?? null,
          healthTier: health?.tier ?? null,
          obj: n.obj,
        });
      }
      attentionLane = {
        count: items.length,
        seats: items.map((x) => x.seat),
        items,
      };
    }
  }

  // ── STATIC RULE EDGES (allow / deny / manage / subscribe) ──
  const staticEdges = extractStaticEdges(opts.rules, seats, sources, opts.seenPairs ?? new Set());
  /** @type {{ key: string, from: string, to: string, kind: string, used: boolean, d: string }[]} */
  const rulePaths = [];
  for (let i = 0; i < staticEdges.length; i++) {
    const e = /** @type {StaticRuleEdge} */ (staticEdges[i]);
    const a = anchorOf.get(e.from);
    const b = anchorOf.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const ax = a.x + a.w / 2;
    const ay = a.y + a.h / 2;
    const bx = b.x + b.w / 2;
    const by = b.y + b.h / 2;
    const arch = e.kind === "deny" ? 42 : -36 - (i % 2) * 14;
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

  // ── LIVE CAUSAL FLOW EDGES (reply_to / refs / conditional wait_for) ──
  /** @type {TFlowPath[]} */
  const flowPaths = [];
  const rawFlows = opts.flowEdges ?? [];
  /** @type {Map<string, number>} */
  const pairSeen = new Map();

  for (const fe of rawFlows) {
    const a = anchorOf.get(fe.from);
    const b = anchorOf.get(fe.to);
    if (a === undefined || b === undefined || a === b) continue;

    // Cross-user flows visibly route THROUGH their `open` Gate Bridge on the trust divider!
    if (fe.boundary === "cross_user" && gates.length > 0) {
      const gate =
        gates.find((g) => g.seats.includes(fe.to) || g.seats.includes(fe.from)) ?? gates[0];
      if (gate !== undefined) {
        const fromLeft = a.x < gate.x;
        const sx = fromLeft ? a.x + a.w : a.x;
        const sy = a.y + a.h / 2;
        const gx1 = fromLeft ? gate.x : gate.x + gate.w;
        const gx2 = fromLeft ? gate.x + gate.w : gate.x;
        const gy = gate.y + gate.h / 2;
        const c1 = (sx + gx1) / 2;

        // If conditional cross-user edge enters a right-hand column seat (like mia-qa behind mia-docs),
        // sweep cleanly below the row into the target's bottom port so the pill sits in open whitespace
        // and NEVER touches the collaborator header toggle or sibling seats!
        if (fe.conditional && fromLeft && b.x > gx2 + 120) {
          const ex = b.x + b.w / 2;
          const ey = b.y + b.h;
          const botY = Math.max(gy + 16, ey + 24);
          const d = `M ${sx} ${sy} C ${c1} ${sy} ${c1} ${gy} ${gx1} ${gy} L ${gx2} ${gy} C ${gx2 + 34} ${gy} ${gx2 + 44} ${botY} ${ex} ${botY} L ${ex} ${ey}`;
          flowPaths.push({
            ...fe,
            d,
            mx: Math.round(ex),
            my: Math.round(botY),
          });
          continue;
        }

        const ex = fromLeft ? b.x : b.x + b.w;
        const ey = b.y + b.h / 2;
        const c2 = (gx2 + ex) / 2;
        const d = `M ${sx} ${sy} C ${c1} ${sy} ${c1} ${gy} ${gx1} ${gy} L ${gx2} ${gy} C ${c2} ${gy} ${c2} ${ey} ${ex} ${ey}`;
        flowPaths.push({
          ...fe,
          d,
          mx: Math.round(fe.conditional ? b.x + b.w / 2 : (gx2 + ex) / 2),
          my: Math.round(fe.conditional ? b.y - 14 : (gy + ey) / 2),
        });
        continue;
      }
    }

    const pairKey = [fe.from, fe.to].sort().join("|");
    const idx = pairSeen.get(pairKey) ?? 0;
    pairSeen.set(pairKey, idx + 1);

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

    const isHubVerticalFan =
      placedHub !== null &&
      (fe.from === placedHub.name || fe.to === placedHub.name) &&
      Math.abs(dy) > 44;

    if (isHubVerticalFan || Math.abs(dy) > Math.abs(dx) * 0.55) {
      // Vertical / star-fan flow: spread port across Hub bottom/top so outer arcs arch cleanly over neighbor cards
      const down = dy > 0;
      const spread = Math.max(-0.44, Math.min(0.44, dx / 440)) * a.w;
      const sideOffset = (idx === 0 ? 0 : idx % 2 === 1 ? -14 : 14) + (fe.conditional ? -14 : 0);
      sx = acx + spread + sideOffset * 0.22;
      sy = down ? a.y + a.h : a.y;
      ex = bcx + (idx === 0 ? 0 : sideOffset * 0.35);
      ey = down ? b.y : b.y + b.h;
      cx = (sx + ex) / 2 + sideOffset;
      cy = isHubVerticalFan && Math.abs(dx) > 220 ? sy + (ey - sy) * 0.24 : (sy + ey) / 2;
    } else {
      // Horizontal / peer flow (Mesh or cross-enclosure)
      const right = dx >= 0;
      sx = right ? a.x + a.w : a.x;
      sy = acy + (idx === 0 ? -6 : 6);
      ex = right ? b.x : b.x + b.w;
      ey = bcy + (idx === 0 ? -6 : 6);
      const lift = (idx % 2 === 0 ? -1 : 1) * (fe.conditional ? 38 : 26);
      cx = (sx + ex) / 2;
      cy = (sy + ey) / 2 + lift;
    }

    // Place conditional pills cleanly in open corridor space (never colliding with enclosure borders or node text)
    const tParam =
      fe.conditional && (isHubVerticalFan || Math.abs(dy) > Math.abs(dx) * 0.55) ? 0.28 : 0.5;
    const inv = 1 - tParam;
    const mx = Math.round(inv * inv * sx + 2 * inv * tParam * cx + tParam * tParam * ex);
    const my = Math.round(inv * inv * sy + 2 * inv * tParam * cy + tParam * tParam * ey);
    flowPaths.push({
      ...fe,
      d: `M ${Math.round(sx)} ${Math.round(sy)} Q ${Math.round(cx)} ${Math.round(cy)} ${Math.round(ex)} ${Math.round(ey)}`,
      mx,
      my,
    });
  }

  return {
    width: totalW,
    height: totalH,
    mode,
    team,
    operator,
    zones,
    divider,
    gates,
    enclosures,
    squads,
    nodes,
    pools,
    attentionLane,
    attentionGhosts,
    sources: srcBoxes,
    anchors: anchorOf,
    busPaths,
    rulePaths,
    flowPaths,
  };
}

/**
 * Spatial Multi-Line Orbital Cosmos Layout:
 * Places all Lines as living concentric orbital radar islands across the upper cosmos,
 * tethered smoothly down to a Shared Physical Device & Account Quota Resource Spine below!
 *
 * @typedef {{
 *   line: string, displayName?: string, color?: string,
 *   squads?: { id: string, name: string, color: string }[],
 *   mode: "star" | "mesh", team: boolean, hubName: string | null,
 *   cx: number, cy: number, r: number,
 *   seats: StateObject[], workingCount: number, blockedCount: number, waitCount: number,
 *   doneTasks: number, totalTasks: number,
 * }} CosmosIsland
 * @typedef {{
 *   id: string, kind: "device" | "quota", label: string, sub: string,
 *   x: number, y: number, w: number, h: number, level: "ok" | "near" | "at",
 *   usedPct?: number, host?: string, local?: boolean, contended: boolean,
 *   lines: { line: string, seats: number, working: number, blocked: number }[],
 * }} CosmosResource
 * @typedef {{
 *   id: string, line: string, resourceId: string, kind: "device" | "quota",
 *   contended: boolean, level: "ok" | "near" | "at", seats: number, d: string,
 * }} CosmosTether
 * @param {{
 *   width: number,
 *   islands: {
 *     line: string, displayName?: string, color?: string,
 *     squads?: { id: string, name: string, color: string }[],
 *     mode: "star" | "mesh", team: boolean, hubName: string | null,
 *     seats: StateObject[], workingCount: number, blockedCount: number, waitCount: number,
 *     doneTasks: number, totalTasks: number,
 *   }[],
 *   devices: import("./threads.js").SharedResourceNode[],
 *   quotas: import("./threads.js").SharedResourceNode[],
 *   offsets?: ReadonlyMap<string, { dx: number, dy: number }>,
 *   showAddGhost?: boolean,
 * }} opts
 * @returns {{ width: number, height: number, islands: CosmosIsland[], addGhost: { cx: number, cy: number, r: number } | null,
 *   devices: CosmosResource[], quotas: CosmosResource[], tethers: CosmosTether[] }}
 */
export function constellationLayout(opts) {
  const showGhost = opts.showAddGhost === true;
  const totalSlots = Math.max(1, opts.islands.length + (showGhost ? 1 : 0));
  const islandR = 72;
  const colSpan = 248;
  const W = Math.max(980, Math.round(opts.width), totalSlots * colSpan + 112);
  const offsets = opts.offsets ?? new Map();

  // 1. Place Orbital Star Islands along a gentle celestial arc across the upper cosmos
  const spanW = (totalSlots - 1) * Math.min(colSpan, (W - 220) / Math.max(1, totalSlots - 1));
  const x0 = Math.round(W / 2 - spanW / 2);
  /** @type {CosmosIsland[]} */
  const islands = [];
  /** @type {Map<string, CosmosIsland>} */
  const islandByName = new Map();

  opts.islands.forEach((item, i) => {
    const t = totalSlots === 1 ? 0.5 : i / (totalSlots - 1);
    const arcLift = Math.round(Math.sin(t * Math.PI) * 24);
    const off = offsets.get(`island:${item.line}`) ?? { dx: 0, dy: 0 };
    const cx = Math.round((totalSlots === 1 ? W / 2 : x0 + t * spanW) + off.dx);
    const cy = Math.round(112 - arcLift + off.dy);
    const isl = { ...item, cx, cy, r: islandR };
    islands.push(isl);
    islandByName.set(item.line, isl);
  });

  /** @type {{ cx: number, cy: number, r: number } | null} */
  let addGhost = null;
  if (showGhost) {
    const i = opts.islands.length;
    const t = totalSlots === 1 ? 0.5 : i / (totalSlots - 1);
    const arcLift = Math.round(Math.sin(t * Math.PI) * 24);
    addGhost = {
      cx: Math.round(totalSlots === 1 ? W / 2 : x0 + t * spanW),
      cy: Math.round(112 - arcLift),
      r: 56,
    };
  }

  // 2. Shared Physical Resource Spine along the lower cosmos:
  //    Left wing = Shared Machines (`devices`), Right wing = Shared Account Quota Pools (`quotas`)
  const spineY = 314;
  const resW = 152;
  const resH = 46;
  const resGap = 14;
  const wingGap = 42;

  const devW =
    opts.devices.length > 0 ? opts.devices.length * resW + (opts.devices.length - 1) * resGap : 0;
  const quotaW =
    opts.quotas.length > 0 ? opts.quotas.length * resW + (opts.quotas.length - 1) * resGap : 0;
  const totalResW = devW + (devW > 0 && quotaW > 0 ? wingGap : 0) + quotaW;
  const finalW = Math.max(W, totalResW + 80);
  const shiftX = Math.round((finalW - W) / 2);
  if (shiftX > 0) {
    for (const isl of islands) isl.cx += shiftX;
    if (addGhost !== null) addGhost.cx += shiftX;
  }

  let rx = Math.round((finalW - totalResW) / 2);
  /** @type {CosmosResource[]} */
  const devices = [];
  for (const d of opts.devices) {
    devices.push({
      id: d.id,
      kind: "device",
      label: d.label,
      sub: d.sub,
      x: rx,
      y: spineY,
      w: resW,
      h: resH,
      level: d.level,
      local: d.local,
      contended: d.contended,
      lines: d.lines,
    });
    rx += resW + resGap;
  }
  if (devW > 0 && quotaW > 0) rx += wingGap - resGap;
  /** @type {CosmosResource[]} */
  const quotas = [];
  for (const q of opts.quotas) {
    quotas.push({
      id: q.id,
      kind: "quota",
      label: q.label,
      sub: q.sub,
      x: rx,
      y: spineY,
      w: resW,
      h: resH,
      level: q.level,
      usedPct: q.usedPct,
      host: q.host,
      contended: q.contended,
      lines: q.lines,
    });
    rx += resW + resGap;
  }

  // 3. Smooth luminous Tether Arcs connecting each Line Island to every shared Machine & Quota it uses
  /** @type {CosmosTether[]} */
  const tethers = [];
  for (const res of [...devices, ...quotas]) {
    const tx = Math.round(res.x + res.w / 2);
    const ty = res.y;
    for (const ln of res.lines) {
      const isl = islandByName.get(ln.line);
      if (isl === undefined) continue;
      // Anchor smoothly below the island's caption + quick-dispatch footer so tethers never cross text!
      const sx = Math.round(isl.cx + Math.max(-18, Math.min(18, (tx - isl.cx) * 0.08)));
      const sy = Math.round(isl.cy + isl.r + 68);
      const midY = Math.round((sy + ty) / 2 + (res.kind === "quota" ? 10 : -6));
      tethers.push({
        id: `${ln.line}->${res.id}`,
        line: ln.line,
        resourceId: res.id,
        kind: res.kind,
        contended: res.contended,
        level: res.level,
        seats: ln.seats,
        d: `M ${sx} ${sy} C ${sx} ${midY} ${tx} ${midY} ${tx} ${ty}`,
      });
    }
  }

  return {
    width: finalW,
    height: spineY + resH + 34,
    islands,
    addGhost,
    devices,
    quotas,
    tethers,
  };
}
