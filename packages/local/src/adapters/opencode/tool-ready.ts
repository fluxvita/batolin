// Whether OpenCode has batolin's tool for a session, before it is sent a message. OpenCode connects a
// session's servers beside it, and begins a turn without those that take longer than 2 seconds
// (2.6.7, packages/core/src/mcp): its session could then neither read batolin's guide nor answer. The
// tool makes a file once it was asked what it has; that is waited for.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/** How long the tool may take: a computer just started, or with much else to do. */
export const TOOL_MS = 60_000;
const LOOK_MS = 50;
/** From the tool's answer until OpenCode has taken it in. */
const TAKEN_IN_MS = 100;

export interface ToolReady {
  /** The file, for `batolin mcp --listed`. */
  file: string;
  /** Resolves once the tool is there; throws when it is not in time, or `signal` ends it. */
  wait(signal: AbortSignal): Promise<void>;
  /** Takes the file away. */
  done(): void;
}

export function toolReady(most: number = TOOL_MS): ToolReady {
  const dir = mkdtempSync(join(tmpdir(), "batolin-tool-"));
  const file = join(dir, "listed");
  return {
    file,
    async wait(signal) {
      for (const until = Date.now() + most; !existsSync(file); ) {
        if (Date.now() > until)
          throw new Error(
            `OpenCode did not have batolin's tool within ${most / 1000} s, so nothing was sent`,
          );
        await wait(LOOK_MS, undefined, { signal });
      }
      await wait(TAKEN_IN_MS, undefined, { signal });
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}
