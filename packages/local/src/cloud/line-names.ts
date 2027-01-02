// A line may have one name on this computer and another on a hub (decision 0043, 2: an alias; 5.10
// "line 的两个名字"). Inside the local process there is only the name it has here. It is changed in
// one place, as a frame goes out to that hub or comes in from it: here.
//
// Where a frame names a line is written down below, for every request, its reply, every event and
// every kind of proposal. A request that is not there does not compile (HubOp); a place that is not
// is found by the tests, which look through every frame between a local process and a hub for one
// (unlistedForTests). One missed would send a message to the wrong line, or lose it.
//
// The content of a proposal is never changed as it comes in: it is what is signed, and names the
// line as the hub does. Nor is what people write: messages, rules, names and descriptions.

import type { CloudHandler, LinkHandler } from "./cloud-link.ts";

/** Where: keys from the frame's part on, `[]` for each of a list; the last is the name itself. */
type Places = readonly string[];
interface Frame {
  params?: Places;
  result?: Places;
  /** In the reply, left as the hub names it: it goes on to another computer. */
  there?: Places;
}

const LINE: Frame = { params: ["line"] };
const NONE: Frame = {};

/** Every request a local process makes of a hub or a cloud. */
export const HUB_REQUESTS = {
  "sync.pull": { params: ["lines[]"], result: ["snapshots[].line"] },
  "sync.ready": NONE,
  "line.describe": LINE,
  "name.register": LINE,
  "name.unregister": LINE,
  "name.hold": LINE,
  "name.unhold": LINE,
  "sub.add": LINE,
  "sub.remove": LINE,
  "status.report": LINE,
  "status.list": { params: ["line"], result: ["[].line"] },
  "status.get": { params: ["line"], result: ["line"] },
  "status.follow": LINE,
  "stream.close": NONE,
  "account.report": NONE,
  "account.list": NONE,
  "msg.send": { params: ["envelope.line"] },
  "msg.ack": NONE,
  "msg.reject": NONE,
  "notice.ack": NONE,
  "device.list": NONE,
  "device.lines.leave": LINE,
  "device.withdraw": NONE,
  // Its content is signed: changed before that (proposalParams).
  "proposal.submit": NONE,
  "proposal.get": NONE,
  "proposal.list": NONE,
  "proposal.show": NONE,
  "proposal.challenge": NONE,
  "proposal.confirm": NONE,
  "proposal.reject": NONE,
  "join.list": { result: ["[].admission.line"] },
  "join.reject": NONE,
  "join.claim": NONE,
  "line.available": { result: ["[].line"] },
  "line.contents": { params: ["line"], result: ["line"] },
  "line.leave": LINE,
  "user.list": NONE,
  "hub.kept": NONE,
  "invite.list": { result: ["sent[].line", "received[].line", "opening[].line"] },
  "invite.decline": LINE,
  // For the text a colleague is given: on their computer the line has the hub's name.
  "admission.create": { params: ["line"], there: ["line"] },
  "admission.list": { result: ["[].line"] },
  "admission.cancel": NONE,
  "confirm_key.reset": NONE,
  "confirm_key.first": NONE,
  "hub.transfer": NONE,
  "hub.transfer.commit": NONE,
} as const satisfies Record<string, Frame>;

export type HubOp = keyof typeof HUB_REQUESTS;

/** What comes of a hub's own accord; an event that is not here names no line. */
const NOTICE: Places = ["line", "lines[]"];
/** A hub's whole state, to the computer that takes it over: named as the hub names them. */
const AS_THERE: ReadonlySet<string> = new Set(["hub.chunk"]);
export const HUB_EVENTS: Readonly<Record<string, Places>> = {
  "lines.changed": ["lines[]"],
  "sync.changed": ["line"],
  "msg.deliver": ["envelope.line"],
  state: ["status.line"],
};

/** hello's reply. */
export const HUB_HELLO: Places = ["lines[]", "notices[].line", "notices[].lines[]"];

/** The parameters of every kind of proposal a device submits. */
export const PROPOSALS: Readonly<Record<string, Places>> = {
  "line.create": ["name"],
  "line.rules": ["line"],
  "line.remove": ["line"],
  "device.lines": ["lines[]", "base[]"],
  "invite.create": ["line"],
  "invite.revoke": ["line"],
  "invite.accept": ["line"],
  "invite.open": ["line"],
  "collaborator.remove": ["line"],
};

declare const THERE: unique symbol;
/**
 * A frame, or a part of one, in which lines are named as the hub names them. Made here alone, or come
 * from a hub: so what is sent or read past this file does not compile.
 */
export type Outgoing = Record<string, unknown> & { readonly [THERE]: "out" };
export type Incoming = Record<string, unknown> & { readonly [THERE]: "in" };

/** A line's two names. */
export interface TwoNames {
  here: string;
  there: string;
}

/** A name that would be taken for another line's: the frame does not go out. */
export class NotThatLine extends Error {}

export class LineNames {
  private readonly all: () => readonly TwoNames[];

  constructor(all: () => readonly TwoNames[]) {
    this.all = all;
  }

  /** What the hub calls this computer's `line`. */
  there(line: string): string {
    const all = this.all();
    const own = all.find((n) => n.here === line);
    if (own !== undefined) return own.there;
    // A line of this computer's own that has the name another one has on the hub.
    if (all.some((n) => n.there === line)) {
      throw new NotThatLine(`line ${line} here is not the hub's ${line}`);
    }
    return line;
  }

  /** What this computer calls the hub's `line`; null: it has that name for another one. */
  here(line: string): string | null {
    const all = this.all();
    const own = all.find((n) => n.there === line);
    if (own !== undefined) return own.here;
    return all.some((n) => n.here === line) ? null : line;
  }

  private get none(): boolean {
    return this.all().length === 0;
  }

  /** The parameters of `op`, as the hub takes them. */
  out(op: HubOp, params: Record<string, unknown>): Outgoing {
    const places = (HUB_REQUESTS[op] as Frame).params ?? [];
    look(`${op} params`, params, places);
    return (this.none ? params : changed(params, places, (l) => this.there(l))) as Outgoing;
  }

  /** The reply to `op`, as it is read here. */
  reply(op: HubOp, frame: Incoming): Record<string, unknown> {
    const { result: places = [], there = [] } = HUB_REQUESTS[op] as Frame;
    // What is signed stays as it is.
    if (op !== "proposal.show") look(`${op} result`, frame["result"], [...places, ...there]);
    if (this.none || frame["ok"] !== true || places.length === 0) return frame;
    const result = changed(frame["result"], places, (l) => this.here(l));
    return { ...frame, result: result === GONE ? null : result };
  }

  /**
   * An event, or null where it is of a line that has no name here. One of the relay's queue is
   * never null: it has to be answered, or the next one's acknowledgement would take it along, its
   * sender none the wiser. It is marked (NOT_HERE), and refused where the others are (inbox.ts).
   */
  event(frame: Incoming): Record<string, unknown> | null {
    if (AS_THERE.has(String(frame["event"]))) return frame;
    const places = HUB_EVENTS[String(frame["event"])] ?? NOTICE;
    look(`event ${String(frame["event"])}`, frame, places);
    if (this.none) return frame;
    const mine = changed(frame, places, (l) => this.here(l));
    if (mine !== GONE) return mine as typeof frame;
    return frame["queue"] === undefined ? null : { ...frame, [NOT_HERE]: true };
  }

  hello(reply: Incoming): Record<string, unknown> {
    look("hello", reply, HUB_HELLO);
    return this.none ? reply : (changed(reply, HUB_HELLO, (l) => this.here(l)) as typeof reply);
  }

  /** The parameters of a proposal of `kind`, as they are signed. */
  proposal(kind: string, params: Record<string, unknown>): Outgoing {
    const places = PROPOSALS[kind] ?? [];
    look(`proposal ${kind}`, params, places);
    return (this.none ? params : changed(params, places, (l) => this.there(l))) as Outgoing;
  }
}

/** In a frame of the relay's queue: its line has no name here. */
export const NOT_HERE = "line_not_here";

/** Of a value that names a line with no name here: it is left out of the list it is in. */
const GONE = Symbol("gone");

/** `value` with the names at `places` changed by `to`; what is not as expected stays as it is. */
function changed(value: unknown, places: Places, to: (line: string) => string | null): unknown {
  let out = value;
  for (const place of places) {
    out = at(out, place.split(/\.|(?=\[\])/), to);
    if (out === GONE) return GONE;
  }
  return out;
}

function at(value: unknown, path: readonly string[], to: (line: string) => string | null): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return typeof value === "string" ? (to(value) ?? GONE) : value;
  if (key === "[]") {
    if (!Array.isArray(value)) return value;
    return value.map((v) => at(v, rest, to)).filter((v) => v !== GONE);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const o = value as Record<string, unknown>;
  if (!(key in o)) return value;
  const v = at(o[key], rest, to);
  return v === GONE ? GONE : { ...o, [key]: v };
}

/** Tests only: told of a `line` or `lines` in a frame that no place above names. */
export const unlistedForTests: { found: ((where: string) => void) | null } = { found: null };

function look(what: string, value: unknown, places: Places): void {
  const { found } = unlistedForTests;
  if (found === null) return;
  const known = new Set(places);
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) for (const x of v) walk(x, `${path}[]`);
    else if (typeof v === "object" && v !== null) {
      for (const [k, x] of Object.entries(v)) {
        const here = path === "" ? k : `${path}.${k}`;
        const named =
          (k === "line" && typeof x === "string") ||
          (k === "lines" && Array.isArray(x) && x.some((y) => typeof y === "string"));
        if (named && !known.has(k === "lines" ? `${here}[]` : here)) found(`${what}: ${here}`);
        walk(x, here);
      }
    }
  };
  walk(value, "");
}

/** `handler`, given what comes in by the names here, and asking by them. */
export function byNamesHere(
  names: LineNames,
  handler: CloudHandler,
  refused: (frame: Incoming) => void,
): LinkHandler {
  const { hello, event, state } = handler;
  return {
    ...(hello === undefined
      ? {}
      : {
          hello: (reply, port) =>
            hello.call(handler, names.hello(reply), {
              request: async (op, params = {}) =>
                names.reply(op, await port.request(op, names.out(op, params))),
            }),
        }),
    ...(event === undefined
      ? {}
      : {
          event: (frame) => {
            const mine = names.event(frame);
            if (mine !== null) return event.call(handler, mine);
            // Of a line that has no name here: nobody's, and no other handler is asked.
            refused(frame);
            return true;
          },
        }),
    ...(state === undefined ? {} : { state: (now) => state.call(handler, now) }),
  };
}
