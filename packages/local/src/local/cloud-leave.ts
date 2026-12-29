// cloud.leave (4.14; 4.13 `device lines remove`, decision record 0035): this device leaves a line
// on the cloud at once, without the hub and without a passphrase, and tells the hub when it can
// (5.10 device.lines.leave). Recorded first (LeavingLines), then left here (CloudSync.leave: the
// line's cache and what hangs on it go, as when the hub takes the device off it). Operators only:
// a session cannot make the device leave a line (a guardrail). And cloud.take (5.0), the other way
// round: a line of this computer's own that the hub lists for it takes part, as its person says.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";

export interface CloudLeaveOptions {
  leaving: { has(line: string): boolean; add(line: string): void };
  /** Whether the device takes part in `line` on the cloud now (the cache). */
  isJoined(line: string): boolean;
  /** Leaves `line` here and tells the hub if it is there; whether the hub has it. */
  leave(line: string): Promise<boolean>;
  /** Whether the hub lists `line` for this computer, which has one of its own (5.0). */
  isRefused(line: string): boolean;
  /** That line takes part from now on (CloudSync.agree); false: the hub cannot be reached. */
  take(line: string): boolean;
  /** The person was told of the lines the hub had this computer take part in (5.0). */
  told(lines: readonly string[]): void;
  log?: (line: string) => void;
}

export function cloudLeaveHandlers(o: CloudLeaveOptions): [string, RequestHandler][] {
  return [
    [
      "cloud.leave",
      async ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "cloud.leave");
        const line = request.frame["line"];
        if (!isName(line)) {
          throw new ProtocolError(
            "bad_request",
            "line must be a line name: [a-z0-9_-]+, at most 64 bytes",
          );
        }
        // Being left already: the same answer again, the hub told when it can be.
        if (!o.leaving.has(line)) {
          if (!o.isJoined(line) && !o.isRefused(line)) {
            // Also with no hub joined at all (no cloud.json): there is no line on one to leave.
            throw new ProtocolError("not_joined", `this device does not take part in ${line}`);
          }
          try {
            o.leaving.add(line);
          } catch (err) {
            // leaving.json cannot be read (local.status cloud.leaving_problem): nothing is done.
            throw new ProtocolError(
              "internal",
              `${(err as Error).message}; batolin doctor says more`,
            );
          }
        }
        let told = false;
        try {
          told = await o.leave(line);
        } catch (err) {
          o.log?.(`cloud.leave ${line}: ${(err as Error).message}`);
        }
        return { line, told };
      },
    ],
    [
      "cloud.take",
      ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "cloud.take");
        const line = request.frame["line"];
        if (!isName(line)) throw new ProtocolError("bad_request", "line must be a line name");
        if (!o.isRefused(line)) {
          throw new ProtocolError("bad_request", `the hub does not list ${line} for this computer`);
        }
        if (!o.take(line)) {
          throw new ProtocolError("offline", `the hub cannot be reached: ${line} is as it was`);
        }
        return { line };
      },
    ],
    [
      "cloud.told",
      ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "cloud.told");
        const lines = request.frame["lines"];
        if (!Array.isArray(lines) || !lines.every(isName)) {
          throw new ProtocolError("bad_request", "lines must be line names");
        }
        o.told(lines);
        return {};
      },
    ],
  ];
}
