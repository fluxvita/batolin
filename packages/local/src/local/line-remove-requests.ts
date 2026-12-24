// line.remove (4.13 "删除一条 line", 4.14; decision 0047): what would go (`check`), and the removal
// itself, on this device. For operators only (a guardrail: a session does not take a line away).

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { LineRemoval } from "./line-removal.ts";
import type { LineView } from "./store/cloud-lines.ts";

export interface LineRemoveOptions {
  removal: Pick<LineRemoval, "remove" | "isRemoving">;
  /** Whether there is such a line on this device (line.list's). */
  exists: (line: string) => boolean;
  /** Whose the line is when this device takes part in it on a hub; null when it does not. */
  joined: (line: string) => { view: LineView | null } | null;
  currentLine: () => string;
  /** Throws why the line cannot be removed as things are (config.json, its directory). */
  preflight: (line: string) => void;
  /** What is on it. */
  contents: (line: string) => {
    seats: { seat: string; state: string; started: boolean; declared: boolean }[];
    sources: string[];
    queued: number;
    declared: number;
    rules_file: string | null;
  };
}

const bad = (message: string) => new ProtocolError("bad_request", message);

export function lineRemoveHandlers(o: LineRemoveOptions): [string, RequestHandler][] {
  return [
    [
      "line.remove",
      async ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "line.remove");
        const { line, check, use, proposal_id } = request.frame as Record<string, unknown>;
        if (!isName(line)) {
          throw bad("line must be a line name: [a-z0-9_-]+, at most 64 bytes");
        }
        if (check !== undefined && typeof check !== "boolean") {
          throw bad("check must be true or false");
        }
        if (use !== undefined && !isName(use)) throw bad("use must be a line name");
        if (proposal_id !== undefined) {
          throw new ProtocolError("not_allowed", "no line of a hub is removed here yet");
        }
        // Every device has it (4.13).
        if (line === "default") {
          throw bad(
            "the line default cannot be removed: every computer has it; to empty it, use seat unregister",
          );
        }
        // One cut short goes on, whatever is left of it: the first answer was lost.
        if (check !== true && o.removal.isRemoving(line)) return o.removal.remove(line, null);
        const joined = o.joined(line);
        if (!o.exists(line) && joined === null) {
          throw new ProtocolError("not_found", `there is no line ${line} on this computer`);
        }
        const current = o.currentLine() === line;
        if (check === true) {
          return {
            line,
            joined: joined !== null,
            view: joined?.view ?? null,
            current,
            ...o.contents(line),
          };
        }
        if (joined !== null) {
          throw new ProtocolError(
            "not_allowed",
            `the line ${line} is shared: leave it on this computer first (batolin device lines remove ${line})`,
          );
        }
        if (use === line) throw bad(`${line} is the line being removed: name another with use`);
        if (use !== undefined && use !== "default" && !o.exists(use)) {
          throw bad(`there is no line ${use} on this computer`);
        }
        if (current && use === undefined) {
          throw bad(`${line} is the current line: name the one to use after it with use`);
        }
        o.preflight(line);
        return o.removal.remove(line, use ?? null);
      },
    ],
  ];
}
