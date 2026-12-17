// batolin ui's page: the line as a graph (0.2.1 "界面是人的控制台"). Three tiers, top down:
//
//   1. the orchestrator: the line rules' `star` hub (4.9 §star). A line without one shows an
//      empty, dashed slot: the layer is missing, not hidden;
//   2. the people (a team line: seats carrying `user`) and their devices, each device a frame;
//   3. the seats on each device, as nodes in their frame.
//
// Sources (inbound channels) sit beside the orchestrator and feed into it. Every device frame
// hangs off one bus under the orchestrator: with `star` every `seat.` message goes through the
// hub, so the bus is the line's real shape. Plain data and plain numbers here, no DOM, so the
// tests run it in Node; app.js draws it.

/** Seat node size and the gaps (px, in the SVG's own units). */
export const NODE_W = 196;
export const NODE_H = 74;
export const GAP = 14;
export const FRAME_PAD = 16;
export const FRAME_HEAD = 36;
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
 *   seats: StateObject[] }} Device
 * @typedef {{ user: string | null, devices: Device[] }} Person
 * @typedef {{ hub: { name: string, obj: StateObject | null, device: string | null } | null,
 *   team: boolean, people: Person[], sources: StateObject[], managers: Set<string>,
 *   seats: number }} Topology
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
 * The line's shape: who orchestrates, which people and devices, which seats where.
 * @param {Iterable<StateObject>} objects the line's state objects
 * @param {Record<string, unknown> | null} rules rules.show's rules (null: none usable)
 * @param {string} localDevice what to call this device
 * @returns {Topology}
 */
export function topology(objects, rules, localDevice) {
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
      };
      person.devices.push(device);
    }
    device.seats.push(s);
  }
  // The hub's own device still shows, even when the hub is its only seat there.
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
      });
    }
  }
  const ordered = [...people.values()];
  for (const p of ordered) {
    p.devices.sort((a, b) => Number(b.local) - Number(a.local) || a.name.localeCompare(b.name));
    for (const d of p.devices) d.seats.sort(byName);
  }
  // This device's person first, then by name.
  ordered.sort(
    (a, b) =>
      Number(b.devices.some((d) => d.local)) - Number(a.devices.some((d) => d.local)) ||
      String(a.user).localeCompare(String(b.user)),
  );
  return {
    hub:
      hubName === null
        ? null
        : { name: hubName, obj: hubObj, device: hubObj === null ? null : deviceOf(hubObj) },
    team,
    people: ordered,
    sources,
    managers,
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
 *   seats: SeatBox[] }} FrameBox
 * @typedef {Box & { user: string }} BandBox
 * @typedef {{ width: number, height: number,
 *   hub: Box & { name: string | null, obj: StateObject | null, device: string | null },
 *   busY: number, frames: FrameBox[], bands: BandBox[],
 *   sources: (Box & { obj: StateObject, name: string })[],
 *   trunks: { key: string, d: string }[], feeds: { name: string, d: string }[] }} Layout
 */

/**
 * Where everything goes, for a stage `width` wide.
 * @param {Topology} topo
 * @param {number} width
 * @returns {Layout}
 */
export function layout(topo, width) {
  let W = Math.max(Math.round(width), 760);
  let inner = W - PAD * 2;

  // The blocks of the device tier: a device frame each, or a person's band of frames.
  /** @type {{ w: number, h: number, place: (x: number, y: number) => void }[]} */
  const blocks = [];
  /** @type {FrameBox[]} */
  const frames = [];
  /** @type {BandBox[]} */
  const bands = [];

  /** @param {Device} d */
  const frameSize = (d) => {
    const n = d.seats.length;
    const c = columns(n);
    const rows = Math.max(1, Math.ceil(n / c));
    return {
      w: FRAME_PAD * 2 + c * NODE_W + (c - 1) * GAP,
      h: FRAME_HEAD + FRAME_PAD + rows * NODE_H + (rows - 1) * GAP + FRAME_PAD,
      c,
    };
  };
  /** @param {Device} d @param {number} x @param {number} y */
  const placeFrame = (d, x, y) => {
    const { w, h, c } = frameSize(d);
    const seats = d.seats.map((obj, i) => ({
      x: x + FRAME_PAD + (i % c) * (NODE_W + GAP),
      y: y + FRAME_HEAD + FRAME_PAD + Math.floor(i / c) * (NODE_H + GAP),
      w: NODE_W,
      h: NODE_H,
      obj,
      name: String(obj["seat"]),
      device: d.name,
      key: d.key,
    }));
    frames.push({ x, y, w, h, name: d.name, local: d.local, user: d.user, key: d.key, seats });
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

  // One row when it is close: the SVG scales down a little rather than wrapping.
  const natural = blocks.reduce((a, b) => a + b.w, 0) + (blocks.length - 1) * BLOCK_GAP + PAD * 2;
  if (natural > W && natural <= W * FIT_STRETCH) {
    W = natural;
    inner = W - PAD * 2;
  }

  // Tier 1: the orchestrator, centred; the sources on the left, feeding into it.
  const hub = {
    x: Math.round(W / 2 - HUB_W / 2),
    y: PAD + 6,
    w: HUB_W,
    h: HUB_H,
    name: topo.hub?.name ?? null,
    obj: topo.hub?.obj ?? null,
    device: topo.hub?.device ?? null,
  };
  const sources = topo.sources.map((obj, i) => ({
    x: PAD,
    y: PAD + 6 + i * (SOURCE_H + 10),
    w: SOURCE_W,
    h: SOURCE_H,
    obj,
    name: String(obj["seat"]),
  }));
  const feeds = sources.map((s) => {
    const sx = s.x + s.w;
    const sy = s.y + s.h / 2;
    const tx = hub.x;
    const ty = hub.y + hub.h / 2;
    const mx = Math.round((sx + tx) / 2);
    return { name: s.name, d: `M${sx} ${sy} H${mx} V${ty} H${tx}` };
  });
  const sourcesBottom = sources.length === 0 ? 0 : sources[sources.length - 1].y + SOURCE_H;
  const busY = Math.max(hub.y + hub.h, sourcesBottom) + 40;

  // Tier 2 and 3: the blocks, packed into rows and centred.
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

  let y = busY + 34;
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
  const height = Math.max(y - 12, busY + 120);

  // The bus: one trunk per block (a device frame, or on a team line a person's band), down from
  // the orchestrator; inside a band, a short bus of its own drops to each device. Blocks below
  // the first row take the left gutter and cross over in the gap above their row, so that no
  // trunk crosses a frame or a band.
  const hx = hub.x + hub.w / 2;
  const hy = hub.y + hub.h;
  const firstTop = rowTops[0] ?? busY + 34;
  /** @param {Box} b */
  const drop = (b) => {
    const bx = Math.round(b.x + b.w / 2);
    if (b.y <= firstTop + 1) return `M${hx} ${hy} V${busY} H${bx} V${b.y}`;
    return `M${hx} ${hy} V${busY} H${PAD / 2} V${b.y - 20} H${bx} V${b.y}`;
  };
  /** @type {{ key: string, d: string }[]} */
  const trunks = [];
  if (topo.team) {
    for (const b of bands) {
      const inside = frames.filter((f) => f.y === b.y + BAND_HEAD && f.x > b.x && f.x < b.x + b.w);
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

  return { width: W, height, hub, busY, frames, bands, sources, trunks, feeds };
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
    // What it waits for is the point: it takes the longer line.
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
 * How much of its context the seat has used (0..1), when the host reports it (#279).
 * @param {StateObject} o
 */
export function context(o) {
  const signals = /** @type {{ context?: { used?: unknown } } | undefined} */ (o["signals"]);
  const used = signals?.context?.used ?? o["context_used"];
  return typeof used === "number" && used >= 0 ? Math.min(used, 1) : null;
}

/**
 * The things waiting for a person on this line: blocked seats, then failed ones.
 * @param {Iterable<StateObject>} objects
 */
export function inbox(objects) {
  const rows = [];
  for (const o of objects) {
    if (!isSeat(o)) continue;
    if (o["state"] !== "blocked" && o["state"] !== "failed") continue;
    const attention = /** @type {{ kind?: unknown } | undefined} */ (o["attention"]);
    rows.push({
      seat: String(o["seat"]),
      kind: o["state"] === "failed" ? "failed" : (str(attention?.kind) ?? "blocked"),
      what:
        o["state"] === "failed"
          ? "stopped after repeated failures"
          : (str(o["waiting_for"]) ?? "waiting for a person"),
      where: str(o["device_name"]) ?? "this device",
    });
  }
  return rows.sort((a, b) => a.seat.localeCompare(b.seat));
}

/** `s` cut to `n` characters, with an ellipsis. @param {string} s @param {number} n */
export function clip(s, n) {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
