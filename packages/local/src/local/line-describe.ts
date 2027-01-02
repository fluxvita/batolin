// line.describe (4.14, decision 0058): a line's name and what it is for, read and changed. They are
// the whole line's: on the hub when it is there, where only its owner's devices change them; here
// when it is only here. A session reads them and does not change them: every session of the line,
// other people's too, reads what they say.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { HubOp } from "../cloud/line-names.ts";
import { hubWords } from "../cloud/line-words.ts";
import { describeProblem } from "../protocol/description.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { HubDescription } from "./store/cloud-lines.ts";
import { LINE_NOT_DESCRIBED, type LineDescription } from "./store/line-descriptions.ts";
import type { Store } from "./store/store.ts";

export type LineDescribed = LineDescription & {
  /** The line is on the hub, which does not have these words yet: only this computer shows them. */
  pending: boolean;
};

/** What the hub refuses that is said here as it is; anything else is `internal`. */
const REFUSALS = ["not_allowed", "bad_request", "hub_moving"] as const;

export interface LineDescribeOptions {
  store: Store;
  /** Whether the line is one of this computer's (line.list). */
  listed(line: string): boolean;
  /** Asks the hub (CloudLink.request: throws offline); null without one. */
  request: ((op: HubOp, p: Record<string, unknown>) => Promise<Record<string, unknown>>) | null;
  now?: () => number;
}

export class LineDescribe {
  private readonly o: LineDescribeOptions;
  private readonly now: () => number;

  constructor(o: LineDescribeOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    // Changed on another device, as the hub's snapshot says: each device's run log has it (0058).
    o.store.cloudLines.onDescribed((line, was, is) => {
      this.log(line, was, is, is.by === null ? {} : { message: is.by });
    });
  }

  handlers(): [string, RequestHandler][] {
    return [["line.describe", (ctx) => this.describe(ctx)]];
  }

  /** What this computer shows as the line's: the hub's when it is there, else its own. */
  of(line: string): LineDescribed {
    const { cloudLines, lineDescriptions } = this.o.store;
    const kept = lineDescriptions.get(line);
    const { toSend, ...own } = kept ?? { ...LINE_NOT_DESCRIBED, toSend: false };
    if (!cloudLines.isJoined(line)) return { ...own, pending: false };
    const hubs = cloudLines.describedOf(line);
    if (hubs !== null) return { ...hubs, pending: false };
    // Not this computer's words for a line of the same name that others made (0058).
    return toSend ? { ...own, pending: true } : { ...LINE_NOT_DESCRIBED, pending: false };
  }

  private async describe(ctx: RequestContext): Promise<LineDescribed> {
    const { caller } = ctx;
    const p = ctx.request.frame;
    if (caller.kind === "source" || !("line" in caller)) {
      throw new ProtocolError("not_allowed", "a source cannot use line.describe");
    }
    const line = p["line"] ?? caller.line;
    if (!isName(line)) throw bad("line must be a line's name");
    if (caller.kind !== "operator" && line !== caller.line) {
      throw new ProtocolError("not_allowed", `a session reads its own line's only: ${caller.line}`);
    }
    if (!this.o.listed(line)) throw new ProtocolError("not_found", `no line ${line} here`);
    const change: { title?: string | null; about?: string | null } = {};
    for (const what of ["title", "about"] as const) {
      const v = p[what];
      if (v === undefined) continue;
      if (v !== null && typeof v !== "string") throw bad(`${what} must be a string or null`);
      const problem = v === null ? null : describeProblem(what, v);
      if (problem !== null) throw bad(problem);
      change[what] = v;
    }
    if (Object.keys(change).length === 0) return this.of(line);
    if (caller.kind !== "operator") {
      throw new ProtocolError(
        "not_allowed",
        `every session on ${line} reads its name and description, so only your user changes them, in their own terminal: batolin line describe ${line}`,
      );
    }
    const { store } = this.o;
    if (store.cloudLines.isJoined(line)) {
      return store.lineDescriptions.inTurn(line, () => this.onHub(line, change));
    }
    const was = this.of(line);
    const is = { title: was.title, about: was.about, ...change };
    if (is.title === was.title && is.about === was.about) return was;
    const at = new Date(this.now()).toISOString();
    store.transaction(() => {
      store.lineDescriptions.set(line, { ...is, by: null, at });
      this.log(line, was, is, PERSON);
    });
    return this.of(line);
  }

  /** The change made on the hub, alone among those of the line (inTurn). */
  private async onHub(
    line: string,
    change: { title?: string | null; about?: string | null },
  ): Promise<LineDescribed> {
    const { store } = this.o;
    const was = this.of(line);
    // Words not sent yet go along with the change, or the hub would have only half of them; but
    // not over what the hub has had meanwhile from another computer: then the change alone.
    const along = was.pending && (await this.ask(line, {})) === null;
    const all = along ? { title: was.title, about: was.about, ...change } : change;
    const is = await this.ask(line, all);
    if (is === null) return this.of(line);
    // Kept as the hub's now, before its snapshot comes: that is then no news here.
    store.transaction(() => {
      store.cloudLines.setDescribed(line, is);
      this.log(line, was.pending ? LINE_NOT_DESCRIBED : was, is, PERSON);
    });
    return this.of(line);
  }

  /** The hub's line.describe: what it has after it. */
  private async ask(line: string, change: object): Promise<HubDescription | null> {
    const { request } = this.o;
    if (request === null) throw new ProtocolError("offline", "not connected to the hub");
    const reply = await request("line.describe", { line, ...change });
    if (reply["ok"] !== true) {
      const error = (reply["error"] ?? {}) as Record<string, unknown>;
      const code = String(error["code"] ?? "internal");
      const message = String(error["message"] ?? code);
      if (code === "unknown_op") {
        throw new ProtocolError(
          "unknown_op",
          `the batolin on the hub's computer is too old to keep a line's name and description: upgrade it there`,
        );
      }
      const known = REFUSALS.find((c) => c === code);
      throw new ProtocolError(known ?? "internal", message, known ? {} : { cloud_code: code });
    }
    const result = (reply["result"] ?? {}) as Record<string, unknown>;
    const is = hubWords(result, result);
    // None still: taken away from a line that never had any.
    if (is === null && result["at"] !== null) {
      throw new ProtocolError("internal", "the hub's answer to line.describe is not one");
    }
    return is;
  }

  /** The run log: which of the two changed, never the text (4.14). */
  private log(line: string, was: Said, is: Said, more: object): void {
    const changed = (["title", "about"] as const).filter((what) => was[what] !== is[what]);
    if (changed.length === 0) return;
    this.o.store.appendEvent({
      ts: new Date(this.now()).toISOString(),
      ...{ type: "described", line, action: changed.join(" "), ...more },
    });
  }
}

type Said = Pick<LineDescription, "title" | "about">;

const PERSON = { from: { kind: "person", user: null } } as const;

const bad = (message: string) => new ProtocolError("bad_request", message);
