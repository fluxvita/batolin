// Whether OpenCode has batolin's tool for a session, before it is sent a message. Where the tool
// fails to start, OpenCode says nothing of it and begins the turn without it (seen on 2.6.7): its
// session could then neither read batolin's guide nor answer. The tool makes a file once it was
// asked what it has; that is waited for.

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/**
 * How long the tool may take, from when the session is asked for. Shorter than OpenCode waits for a
 * session's server: seen on 2.6.7, one that took 25 s was there, one that took 35 s was not. A file
 * made after OpenCode gave up would tell of a tool the session does not have.
 */
export const TOOL_MS = 25_000;
const LOOK_MS = 50;
/** From the tool's answer until OpenCode has taken it in. */
const TAKEN_IN_MS = 100;

export interface ToolReady {
  /** The file, for `batolin mcp --listed`. */
  file: string;
  /** Resolves once the tool is there; throws when it is not in time, or `signal` or `done` ends it. */
  wait(signal: AbortSignal): Promise<void>;
  /** Takes the file away. */
  done(): void;
}

export function toolReady(most: number = TOOL_MS): ToolReady {
  const dir = mkdtempSync(join(tmpdir(), "batolin-tool-"));
  const file = join(dir, "listed");
  const over = new AbortController();
  const listedAt = () => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null;
  return {
    file,
    async wait(stop) {
      const signal = AbortSignal.any([stop, over.signal]);
      const until = Date.now() + most;
      for (;;) {
        signal.throwIfAborted();
        const at = listedAt();
        // By when it was made: this may look late, on a computer with much to do.
        if (at === null ? Date.now() > until : at > until)
          throw new Error(
            `OpenCode did not have batolin's tool within ${most / 1000} s, so nothing was sent`,
          );
        if (at !== null) break;
        await wait(LOOK_MS, undefined, { signal });
      }
      await wait(TAKEN_IN_MS, undefined, { signal });
    },
    done: () => {
      over.abort();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Left behind: what became of the batch is not lost for it.
      }
    },
  };
}
