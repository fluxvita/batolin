// A seat's session's own record, read-only, for the operator (4.14 `seat.transcript.follow`,
// `adapter.transcript`, decision record 0036). The local process does not read the host's files:
// it asks the seat's adapter (a `transcript.open` event on its attach stream, `transcript.close`
// once the follower is gone) and passes what the adapter hands back (`adapter.transcript`) to the
// stream, checking each entry again. Nothing is ever written into the session.
//
// Only this device's seats, only for operators: the record may hold what a person typed into the
// session, keys included (8.2: a guardrail, not a boundary; the same user can read the files).

import { randomBytes } from "node:crypto";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { clip, clipEntry } from "../adapters/transcript.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext, RequestHandler, Stream, StreamHandler } from "./connections.ts";
import type { Identities, InstanceRecord } from "./store/identities.ts";

/** `tail`'s bounds and default (4.14). */
export const TAIL_MAX = 200;
export const TAIL_DEFAULT = 50;

const KINDS = new Set(["user", "assistant", "tool_call", "tool_result", "batolin"]);
const END_REASONS = new Set(["gone", "unreadable"]);
/** How many entries one adapter.transcript may carry (a guardrail on the frame's work). */
const ENTRIES_MAX = 500;

export interface TranscriptsOptions {
  identities: Pick<Identities, "seat" | "onInstanceEnded">;
  /** Whether the host's adapter declared `transcript` (4.14 hello). */
  declares(host: string): boolean;
  /** Sends an event on the host's adapter.attach stream; false when it is not attached. */
  toAdapter(host: string, event: string, fields: Record<string, unknown>): boolean;
  /** Whether a seat of `line` is on another device (5.10); not_local. */
  isRemote?(line: string, seat: string): boolean;
  log?(line: string): void;
}

interface Follow {
  tid: string;
  host: string;
  line: string;
  seat: string;
  /** The instance it follows: its ending (a new one taking the seat too) ends it (instance_changed). */
  seq: number;
  stream: Stream;
  /** Asked for with line breaks, and longer replies (4.14 `line_breaks`). */
  lineBreaks: boolean;
}

export class Transcripts {
  private readonly o: TranscriptsOptions;
  private readonly follows = new Map<string, Follow>();

  constructor(o: TranscriptsOptions) {
    this.o = o;
    o.identities.onInstanceEnded((seq) => {
      for (const f of [...this.follows.values()])
        if (f.seq === seq) this.end(f, "instance_changed");
    });
  }

  streams(): [string, StreamHandler][] {
    return [
      [
        "seat.transcript.follow",
        { policy: "lossy", open: (ctx, stream) => this.open(ctx, stream) },
      ],
    ];
  }

  handlers(): [string, RequestHandler][] {
    return [["adapter.transcript", (ctx) => this.fromAdapter(ctx)]];
  }

  /** The host's adapter went: what it was reading for the followers ends (adapter_offline). */
  adapterGone(host: string): void {
    for (const f of [...this.follows.values()]) {
      if (f.host === host) this.end(f, "adapter_offline", false);
    }
  }

  // ---- seat.transcript.follow ----

  private open(ctx: RequestContext, stream: Stream): unknown {
    operatorOnly(ctx.caller, "seat.transcript.follow");
    const p = ctx.request.frame;
    const seat = p["seat"];
    if (!isName(seat)) throw new ProtocolError("bad_request", "seat must be a seat's name");
    const tail = p["tail"] ?? TAIL_DEFAULT;
    if (typeof tail !== "number" || !Number.isInteger(tail) || tail < 1 || tail > TAIL_MAX) {
      throw new ProtocolError("bad_request", `tail must be an integer from 1 to ${TAIL_MAX}`);
    }
    const lineBreaks = p["line_breaks"] ?? false;
    if (typeof lineBreaks !== "boolean") {
      throw new ProtocolError("bad_request", "line_breaks must be true or false");
    }
    const line = lineOf(ctx.caller);
    if (this.o.isRemote?.(line, seat) === true) {
      throw new ProtocolError(
        "not_local",
        `${seat} is on another device: its record is read there (batolin seat show on that device)`,
      );
    }
    const instance = live(this.o.identities.seat(line, seat)?.instance ?? null);
    if (instance === null || instance.host === null) {
      throw new ProtocolError("no_instance", `${seat} on line ${line} has no instance now`);
    }
    const host = instance.host;
    if (!this.o.declares(host)) {
      throw new ProtocolError(
        "not_available",
        `the ${host} adapter does not read its sessions' records`,
        { reason: "not_declared" },
      );
    }
    if (instance.sessionId === null) {
      throw new ProtocolError(
        "not_available",
        `${seat}'s instance has no session id known: its record cannot be found`,
        { reason: "no_session" },
      );
    }
    if (instance.hostEnv === null) {
      throw new ProtocolError(
        "not_available",
        `${seat}'s session is not served by the ${host} adapter: its record cannot be read`,
        { reason: "not_served" },
      );
    }
    const tid = randomBytes(12).toString("base64url");
    const f: Follow = { tid, host, line, seat, seq: instance.seq, stream, lineBreaks };
    const sent = this.o.toAdapter(host, "transcript.open", {
      tid,
      instance: instance.instance,
      session_id: instance.sessionId,
      tail,
      ...(lineBreaks ? { line_breaks: true } : {}),
    });
    if (!sent) {
      throw new ProtocolError("not_available", `the ${host} adapter is not online`, {
        reason: "offline",
      });
    }
    this.follows.set(tid, f);
    stream.onClose(() => {
      if (this.follows.get(tid) !== f) return;
      this.follows.delete(tid);
      this.o.toAdapter(host, "transcript.close", { tid });
    });
    // Said, as a caller cannot tell otherwise: a local process before this one ignores it.
    return lineBreaks ? { line_breaks: true } : null;
  }

  /** Ends a follow: the stream with `reason`, and the adapter told to stop when it is there. */
  private end(f: Follow, reason: string, tell = true): void {
    if (this.follows.get(f.tid) !== f) return;
    this.follows.delete(f.tid);
    if (tell) this.o.toAdapter(f.host, "transcript.close", { tid: f.tid });
    f.stream.end(reason);
  }

  // ---- adapter.transcript ----

  private fromAdapter(ctx: RequestContext): unknown {
    const caller = ctx.caller;
    if (caller.kind !== "adapter") {
      throw new ProtocolError("not_allowed", "only an adapter can use this request");
    }
    const p = ctx.request.frame;
    const tid = p["tid"];
    const f = typeof tid === "string" ? this.follows.get(tid) : undefined;
    // Not one this adapter has open (or one closed meanwhile): not_found, as 4.14 says.
    if (f === undefined || f.host !== caller.host) {
      throw new ProtocolError("not_found", `no record ${String(tid)} is open for this adapter`);
    }
    let given: { checked: Record<string, unknown>[]; synced: boolean; reason: string | null };
    try {
      given = handedBack(p, f.lineBreaks);
    } catch (err) {
      // Refused for an open record (too many entries at once, one not valid): the follower would
      // otherwise wait on with nothing coming and no word why. Its stream ends as unreadable and
      // the adapter is told to stop.
      this.end(f, "unreadable");
      throw err;
    }
    const { checked, synced, reason } = given;
    for (const entry of checked) f.stream.emit("entry", { entry });
    if (synced) f.stream.emit("synced");
    // The adapter has stopped reading: nothing to close there.
    if (reason !== null) this.end(f, reason, false);
    return {};
  }
}

/** What an adapter.transcript hands back, checked (4.14); throws bad_request. */
function handedBack(
  p: Record<string, unknown>,
  lineBreaks: boolean,
): {
  checked: Record<string, unknown>[];
  synced: boolean;
  reason: string | null;
} {
  const entries = p["entries"] ?? [];
  if (!Array.isArray(entries) || entries.length > ENTRIES_MAX) {
    throw new ProtocolError("bad_request", `entries must be an array of at most ${ENTRIES_MAX}`);
  }
  const checked = entries.map((e, i) => entryOf(e, i, lineBreaks));
  const synced = p["synced"];
  if (synced !== undefined && typeof synced !== "boolean") {
    throw new ProtocolError("bad_request", "synced must be true or false");
  }
  const end = p["end"];
  let reason: string | null = null;
  if (end !== undefined && end !== null) {
    const r = (end as { reason?: unknown }).reason;
    if (typeof r !== "string" || !END_REASONS.has(r)) {
      throw new ProtocolError("bad_request", "end.reason must be gone or unreadable");
    }
    reason = r;
  }
  return { checked, synced: synced === true, reason };
}

/** An instance that has not ended, or null. */
function live(instance: InstanceRecord | null): InstanceRecord | null {
  return instance === null || instance.ended !== null ? null : instance;
}

function lineOf(caller: Caller): string {
  return (caller as { line: string }).line;
}

/**
 * One entry checked again (4.14: the adapter cuts, the local process checks): a known kind or
 * `unknown`, `at` an RFC 3339 time or null, `text` made visible and cut as this stream has it
 * (clipEntry), `tool` only on tool_call and tool_result.
 */
function entryOf(e: unknown, i: number, lineBreaks: boolean): Record<string, unknown> {
  if (e === null || typeof e !== "object" || Array.isArray(e)) {
    throw new ProtocolError("bad_request", `entries[${i}] must be an object`);
  }
  const o = e as Record<string, unknown>;
  if (typeof o["text"] !== "string") {
    throw new ProtocolError("bad_request", `entries[${i}].text must be a string`);
  }
  const at = o["at"] ?? null;
  if (at !== null && (typeof at !== "string" || Number.isNaN(Date.parse(at)))) {
    throw new ProtocolError("bad_request", `entries[${i}].at must be a time or null`);
  }
  const kind = typeof o["kind"] === "string" && KINDS.has(o["kind"]) ? o["kind"] : "unknown";
  const { text, truncated } = clipEntry(kind, o["text"], lineBreaks);
  const tool =
    (kind === "tool_call" || kind === "tool_result") && typeof o["tool"] === "string"
      ? clip(o["tool"]).text
      : undefined;
  return {
    at: at === null ? null : new Date(at).toISOString(),
    kind,
    text,
    ...(tool === undefined ? {} : { tool }),
    ...(truncated || o["truncated"] === true ? { truncated: true } : {}),
  };
}
