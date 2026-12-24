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
  /** Keeps a line that was removed on another computer; false when there is no such. */
  keep: (line: string) => boolean;
  /** Whether there is such a line on this device (line.list's). */
  exists: (line: string) => boolean;
  /** Whose the line is when this device takes part in it on a hub; null when it does not. */
  joined: (line: string) => { view: LineView | null } | null;
  currentLine: () => string;
  /** Throws why the line cannot be removed as things are (config.json, its directory). */
  preflight: (line: string) => void;
  /**
   * The line that `proposal`, submitted on this device, asks to remove; null for any other, and
   * for one the line has been cleared by already.
   */
  proposedFor: (proposal: string) => string | null;
  /** What became of it, asked of the hub now; offline when the hub cannot be asked. */
  proposalState: (proposal: string) => Promise<{ state: string; reason?: string }>;
  /** The hub removed the line: this device takes part in it no more. */
  gone: (line: string) => void;
  /** This device leaves the line, without the hub if need be (cloud.leave's). */
  leave: (line: string) => Promise<void>;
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
  /**
   * The hub says that `proposal` was confirmed (and so carried out), and it was one of this
   * device's to remove `line`: the hub says only the first, so another confirmed proposal, for
   * something else, would pass for leave to remove any line.
   */
  const confirmed = async (line: string, proposal: string) => {
    if (o.proposedFor(proposal) !== line) {
      throw new ProtocolError(
        "not_allowed",
        `this is not a proposal of this computer's to remove the line ${line}`,
      );
    }
    const { state, reason } = await o.proposalState(proposal);
    if (state === "confirmed") return;
    throw new ProtocolError(
      "not_allowed",
      `the proposal to remove the line ${line} is not confirmed: ${reason === undefined ? state : `${state} (${reason})`}`,
    );
  };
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
        if (proposal_id !== undefined && typeof proposal_id !== "string") {
          throw bad("proposal_id must be a proposal's id");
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
        // All that would stop it here is said by the check too: an owner's command has the hub
        // remove its half between the two, and that cannot be taken back.
        if (use === line) throw bad(`${line} is the line being removed: name another with use`);
        if (use !== undefined && use !== "default" && !o.exists(use)) {
          throw bad(`there is no line ${use} on this computer`);
        }
        o.preflight(line);
        if (check === true) {
          return {
            line,
            joined: joined !== null,
            view: joined?.view ?? null,
            current,
            ...o.contents(line),
          };
        }
        if (current && use === undefined) {
          throw bad(`${line} is the current line: name the one to use after it with use`);
        }
        if (proposal_id !== undefined) await confirmed(line, proposal_id);
        else if (joined !== null && joined.view !== "collaborator") {
          throw new ProtocolError(
            "not_allowed",
            `the line ${line} is on the hub, for its owner to remove: this needs the confirmed proposal (batolin line remove ${line})`,
          );
        }
        // Off it here first, or what the hub still sends would come to a line being cleared. The
        // hub hears of a collaborator's leave now or once it can be reached (0035).
        if (proposal_id !== undefined) o.gone(line);
        else if (joined !== null) await o.leave(line);
        return o.removal.remove(line, use ?? null);
      },
    ],
    [
      "line.keep",
      ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "line.keep");
        const line = request.frame["line"];
        if (!isName(line)) throw bad("line must be a line name: [a-z0-9_-]+, at most 64 bytes");
        if (!o.keep(line)) {
          throw new ProtocolError(
            "not_found",
            `the line ${line} is not one removed on another computer and still here`,
          );
        }
        return {};
      },
    ],
  ];
}
