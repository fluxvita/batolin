// person.inbox and person.mark (4.14, decision 0055): what the seats wrote to the person here, over
// every line, for batolin's page and the command line; and what the person has read of it. An
// operator's only: no seat learns whether its message was read.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isCanonicalUlid } from "@fluxvita/batolin-protocol/names.ts";
import type { RequestContext } from "./connections.ts";
import { count } from "./queries.ts";
import type { InboxState } from "./store/for-person.ts";
import type { Store, StoredMessage } from "./store/store.ts";

/** Messages a page of person.inbox gives (4.14): unless asked otherwise, and at most. */
export const INBOX_DEFAULT = 50;
export const INBOX_MAX = 200;
/** Messages one person.mark takes at most. */
export const MARK_MAX = 100;

const bad = (message: string) => new ProtocolError("bad_request", message);

export class PersonInbox {
  private readonly store: Store;
  /** How many bytes of messages a page takes at most (the frame's limit). */
  private readonly budget: () => number;

  constructor(store: Store, budget: () => number) {
    this.store = store;
    this.budget = budget;
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["person.inbox", (ctx) => this.inbox(ctx)],
      ["person.mark", (ctx) => this.mark(ctx)],
    ];
  }

  private inbox(ctx: RequestContext): unknown {
    operator(ctx, "person.inbox");
    const { waiting = false, limit, before } = ctx.request.frame;
    if (typeof waiting !== "boolean") throw bad("waiting must be true or false");
    if (before !== undefined && !isCanonicalUlid(before)) {
      throw bad("before must be a next from person.inbox");
    }
    const most = count(limit, INBOX_DEFAULT, INBOX_MAX, "limit");
    const messages: ({ message: StoredMessage } & InboxState)[] = [];
    let bytes = 0;
    // One more than asked for: whether there is a next page.
    const page = this.store.forPerson.page({
      ...{ waiting, limit: most + 1 },
      ...(before === undefined ? {} : { before: before as string }),
    });
    for (const { id, ...state } of page) {
      const message = this.store.getMessage(id);
      if (message === null) continue;
      const item = { message, ...state };
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (messages.length === most || (messages.length > 0 && bytes > this.budget())) {
        return { messages, next: messages.at(-1)?.message.id ?? null };
      }
      messages.push(item);
    }
    return { messages, next: null };
  }

  private mark(ctx: RequestContext): Record<string, never> {
    operator(ctx, "person.mark");
    const { message_ids: ids, as } = ctx.request.frame;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MARK_MAX) {
      throw bad(`message_ids is a list of 1 to ${MARK_MAX} messages' ids`);
    }
    if (!ids.every((id): id is string => isCanonicalUlid(id))) {
      throw bad("message_ids are messages' whole ids");
    }
    if (as !== "read" && as !== "dismissed") throw bad('as must be "read" or "dismissed"');
    const done = this.store.transaction(() => this.store.forPerson.mark(ids, as));
    if (!done) throw new ProtocolError("not_found", "one of them is no message to you here");
    return {};
  }
}

function operator(ctx: RequestContext, op: string): void {
  if (ctx.caller.kind !== "operator") {
    throw new ProtocolError("not_allowed", `${op} is an operator's`);
  }
}
