// cloud.leave (4.14; 4.13 `device lines remove`, decision record 0035): this device leaves a line
// on the cloud at once, without the hub and without a passphrase, and tells the hub when it can
// (5.10 device.lines.leave). Recorded first (LeavingLines), then left here (CloudSync.leave: the
// line's cache and what hangs on it go, as when the hub takes the device off it). Operators only:
// a session cannot make the device leave a line (a guardrail).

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
          if (!o.isJoined(line)) {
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
  ];
}
