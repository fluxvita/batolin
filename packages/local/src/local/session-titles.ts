// The titles of the sessions a host keeps to itself (4.14 `session_titles`): asked of its adapter
// when a person lists the sessions here, to choose one of them by, and kept nowhere. What a person
// or a model wrote as a title is content: not stored, not in the run log, not in a seat's state, not
// told to a session or a hub (4.11 "dsh").

import { randomBytes } from "node:crypto";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { seen } from "../seen.ts";

/** How long the list waits for them (4.14, initial); without them their names are null. */
export const TITLES_WAIT_MS = 1_000;
/** The most of a title shown, in characters (4.14, initial). */
export const TITLE_MAX = 100;
/** The most taken of one answer. */
const TITLES_MAX = 1_000;

/** Titles by session id. */
export type Titles = ReadonlyMap<string, string>;

interface Asked {
  id: string;
  answered: Promise<Titles>;
  done: (titles: Titles) => void;
}

/** On one line, as it may be shown; null when nothing of it is left. */
function shown(title: string): string | null {
  const chars = [...seen(title).trim()];
  if (chars.length === 0) return null;
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join("")}…` : chars.join("");
}

export class SessionTitles {
  /** By host: the question that waits for its answer; asked meanwhile, the same one serves. */
  private readonly asked = new Map<string, Asked>();
  /** To the adapter's stream; whether one is attached. */
  private readonly emit: (host: string, event: { request_id: string }) => boolean;
  private readonly waitMs: number;

  constructor(
    emit: (host: string, event: { request_id: string }) => boolean,
    waitMs = TITLES_WAIT_MS,
  ) {
    this.emit = emit;
    this.waitMs = waitMs;
  }

  /** The titles `host`'s adapter has now; none when it does not say in time. */
  ask(host: string): Promise<Titles> {
    const before = this.asked.get(host);
    if (before !== undefined) return before.answered;
    const id = randomBytes(12).toString("base64url");
    let done: Asked["done"] = () => {};
    const answered = new Promise<Titles>((resolve) => {
      const timer = setTimeout(() => done(new Map()), this.waitMs);
      done = (titles) => {
        clearTimeout(timer);
        if (this.asked.get(host)?.id === id) this.asked.delete(host);
        resolve(titles);
      };
    });
    this.asked.set(host, { id, answered, done });
    if (!this.emit(host, { request_id: id })) done(new Map());
    return answered;
  }

  /** adapter.titles: the answer; one too late, or to nothing asked, goes nowhere. */
  answer(host: string, frame: Readonly<Record<string, unknown>>): void {
    const { request_id: id, titles } = frame;
    // Never with what was given in the message: an error may be logged.
    if (typeof id !== "string") throw new ProtocolError("bad_request", "request_id is required");
    if (!Array.isArray(titles)) throw new ProtocolError("bad_request", "titles must be an array");
    const asked = this.asked.get(host);
    if (asked === undefined || asked.id !== id) return;
    const taken = new Map<string, string>();
    for (const t of titles.slice(0, TITLES_MAX) as unknown[]) {
      const { session_id, title } = (t ?? {}) as { session_id?: unknown; title?: unknown };
      const text = typeof title === "string" ? shown(title) : null;
      if (typeof session_id === "string" && text !== null) taken.set(session_id, text);
    }
    asked.done(taken);
  }
}
