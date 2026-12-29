// The name and description of a line shared from this computer, sent to the hub once the line is
// there (4.13, decision 0058). Only of one that `line share` showed to the person before it was
// confirmed: the proposal is remembered, not the line, so that a line of the same name that others
// made, taken part in some other way, never gets what this computer had for its own.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { hubWords } from "../cloud/line-words.ts";
import type { HubDescription } from "./store/cloud-lines.ts";
import type { Store } from "./store/store.ts";

export interface LineSenderOptions {
  store: Store;
  /** The registration it sends to: of its lines and of what was submitted to it, nothing else. */
  hub: string;
  /** What became of a proposal of this computer's (5.10 proposal.get); throws offline. */
  proposalState(id: string): Promise<{ state: string }>;
  /** Asks the hub (CloudLink.request: throws offline). */
  request(op: string, p: Record<string, unknown>): Promise<Record<string, unknown>>;
  log(line: string): void;
}

export class LineSender {
  private readonly o: LineSenderOptions;
  private chain: Promise<void> = Promise.resolve();

  constructor(o: LineSenderOptions) {
    this.o = o;
    // One left before its words went: they are for that line, not for the next of its name.
    o.store.cloudLines.onLineChanged((line) => {
      if (!o.store.cloudLines.isJoined(line)) o.store.lineDescriptions.notToSend(line);
      else if (this.waits(line)) void this.look();
    });
  }

  private waits(line: string): boolean {
    const { lineDescriptions } = this.o.store;
    return (
      (lineDescriptions.get(line)?.toSend === true && this.isMine(line)) ||
      lineDescriptions.shares(this.o.hub).some((s) => s.line === line)
    );
  }

  /** Whether `line` is taken part in at this hub: another's of that name is not. */
  private isMine(line: string): boolean {
    return this.o.store.cloudLines.of(this.o.hub).isJoined(line);
  }

  /** Looks at what is to be sent: at each connection, and when a line's snapshot came. */
  look(): Promise<void> {
    this.chain = this.chain
      .then(() => this.lookNow())
      .catch((err: Error) => this.o.log(`the lines' names and descriptions: ${err.message}`));
    return this.chain;
  }

  private async lookNow(): Promise<void> {
    const { cloudLines, lineDescriptions } = this.o.store;
    for (const line of lineDescriptions.toSend()) {
      if (!cloudLines.isJoined(line)) lineDescriptions.notToSend(line);
    }
    for (const { proposal, line } of lineDescriptions.shares(this.o.hub)) {
      const state = await this.stateOf(proposal);
      if (state === "pending") continue;
      // Confirmed, and not on this computer yet: its snapshot is on the way.
      if (state === "confirmed" && !this.isMine(line)) continue;
      lineDescriptions.decided(proposal, state === "confirmed" ? line : null);
    }
    for (const line of lineDescriptions.toSend().filter((l) => this.isMine(l))) {
      await lineDescriptions.inTurn(line, () => this.send(line));
    }
  }

  /**
   * What became of a proposal. One the hub does not know (cleared there, or another hub's) will not
   * be confirmed any more; one it could not say of is asked for again, and holds up no other. Only
   * without the hub nothing goes on.
   */
  private async stateOf(proposal: string): Promise<string> {
    try {
      return (await this.o.proposalState(proposal)).state;
    } catch (err) {
      if (!(err instanceof ProtocolError) || err.code === "offline") throw err;
      if (err.code === "not_found") return "gone";
      this.o.log(`the proposal ${proposal} to share a line: ${err.message}`);
      return "pending";
    }
  }

  /** Asks first: what the hub has had, from another computer or taken away there, stands. */
  private async send(line: string): Promise<void> {
    const { cloudLines, lineDescriptions } = this.o.store;
    const has = await this.o.request("line.describe", { line });
    if (!this.taken(line, has)) return;
    const there = described(has);
    // Read only now: changed by the person while this waited its turn (they went with that), or the
    // line left meanwhile.
    const own = lineDescriptions.get(line);
    if (own?.toSend !== true || !this.isMine(line)) return;
    if (there !== null) return cloudLines.setDescribed(line, there);
    const reply = await this.o.request("line.describe", {
      ...{ line, title: own.title, about: own.about },
    });
    const now = this.taken(line, reply) ? described(reply) : null;
    if (now !== null) cloudLines.setDescribed(line, now);
  }

  /** Whether the hub took the request. A hub too old for it: asked again at the next connection. */
  private taken(line: string, reply: Record<string, unknown>): boolean {
    if (reply["ok"] === true) return true;
    const code = String((reply["error"] as { code?: unknown } | undefined)?.code ?? "?");
    this.o.log(`the name and description of ${line} are not on the hub yet: ${code}`);
    return false;
  }
}

/** What the hub has, from its answer; null when it never had any. */
function described(reply: Record<string, unknown>): HubDescription | null {
  const result = (reply["result"] ?? {}) as Record<string, unknown>;
  return hubWords(result, result);
}
