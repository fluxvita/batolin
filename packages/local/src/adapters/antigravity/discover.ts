// Which Antigravity conversations the adapter may claim, and which of its instances are gone
// (specification 4.2, 4.14; research/antigravity-probes §3).
//
// Each program keeps its own conversation index: the desktop app under `~/.gemini/antigravity`,
// the CLI under `~/.gemini/antigravity-cli`. The CLI's index also holds some of the app's
// conversations, not all of them, so both are read and merged by conversation id. A conversation
// in both is taken from the index of the program it belongs to (`app_data_dir`).
//
// An instance is a conversation, not a process: between two batches nothing runs, and the
// instance stays (per_batch). It ends when the host marks the conversation killed, or when the
// conversation is no longer in a listing that was read in full. A listing with an index that could
// not be read says nothing about which conversations are gone.

import { join } from "node:path";
import { parseSeatName } from "../claude-code/discover.ts";
import { type Conversation, readConversations } from "./summaries.ts";

/** The data directory names, which are also the values of `app_data_dir`. */
export const APP_DIR = "antigravity";
export const CLI_DIR = "antigravity-cli";
const INDEX = "conversation_summaries.db";

export type Listing =
  | { listed: true; conversations: Conversation[] }
  | { listed: false; error: string };

/**
 * Both programs' conversations under `geminiDir` (`~/.gemini`). An index that is not there counts
 * as empty (that program was never used); one that cannot be read makes the listing not listed.
 */
export function listConversations(
  geminiDir: string,
  read: (path: string) => Conversation[] | null = readConversations,
): Listing {
  const byId = new Map<string, Conversation>();
  for (const dir of [CLI_DIR, APP_DIR]) {
    let rows: Conversation[] | null;
    try {
      rows = read(join(geminiDir, dir, INDEX));
    } catch (e) {
      return { listed: false, error: `${dir}/${INDEX}: ${(e as Error).message}` };
    }
    for (const row of rows ?? []) {
      // The owning program's own index wins; the other one only fills in what it lacks.
      if (row.appDataDir === dir || !byId.has(row.id)) byId.set(row.id, row);
    }
  }
  return { listed: true, conversations: [...byId.values()] };
}

/** An instance the adapter is responsible for: a conversation bound to a seat. */
export interface ConversationInstance {
  line: string;
  seat: string;
  instance: string;
  session_id: string;
}

export interface ConversationCandidate {
  line: string;
  seat: string;
  session_id: string;
  /** Which program the conversation belongs to: only CLI conversations can be attached to. */
  appDataDir: string;
}

export interface ConversationReconciliation {
  alive: ConversationInstance[];
  /** Instances whose conversation was killed or is gone from the listing. */
  exited: ConversationInstance[];
  /** Conversations nobody is responsible for whose title is `<line>:<seat>`. */
  candidates: ConversationCandidate[];
}

/**
 * Compares the adapter's instances with a listing that was read in full. Call it only with
 * `listed: true`: an unread index must not end instances.
 */
export function reconcileConversations(
  instances: readonly ConversationInstance[],
  conversations: readonly Conversation[],
): ConversationReconciliation {
  const live = new Map<string, Conversation>();
  for (const c of conversations) if (!c.killed) live.set(c.id, c);
  const alive: ConversationInstance[] = [];
  const exited: ConversationInstance[] = [];
  for (const instance of instances) {
    (live.has(instance.session_id) ? alive : exited).push(instance);
  }
  const owned = new Set(alive.map((i) => i.session_id));
  const candidates: ConversationCandidate[] = [];
  for (const c of live.values()) {
    if (owned.has(c.id)) continue;
    const parsed = parseSeatName(c.title);
    if (parsed) candidates.push({ ...parsed, session_id: c.id, appDataDir: c.appDataDir });
  }
  return { alive, exited, candidates };
}
