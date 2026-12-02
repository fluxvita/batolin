// Requests about the local process itself and its files (specification 4.13, 4.14):
// local.status, local.stop, rules.check, rules.explain and rules.forget.

import { ProtocolError } from "../protocol/errors.ts";
import { isName } from "../protocol/names.ts";
import { explain, type Problem } from "../protocol/rules.ts";
import type { Caller } from "../protocol/wire.ts";
import type { ConfigStore } from "./config-store.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { RulesStore } from "./rules-store.ts";

/** 4.14 `local.status`. */
export interface LocalStatus {
  pid: number;
  version: string;
  protocols: number[];
  data_dir: string;
  started_at: string;
}

export interface AdminOptions {
  /** The rules; null for in-process test instances that do not load them. */
  rules: RulesStore | null;
  /** The local configuration; null likewise. */
  config: ConfigStore | null;
  status: () => LocalStatus;
  /** Stops the local process once the reply has been sent (4.13). */
  stop: () => void;
}

/** Seats, unclaimed sessions and operators: "S、U、O" in 4.14's table. */
function sessionOrOperator(caller: Caller, op: string): void {
  if (caller.kind === "seat" || caller.kind === "unclaimed" || caller.kind === "operator") return;
  throw new ProtocolError("not_allowed", `${op} is for seats, sessions and operators`);
}

function operatorOnly(caller: Caller, op: string): void {
  if (caller.kind !== "operator") throw new ProtocolError("not_allowed", `${op} is for operators`);
}

function lineOf(caller: Caller): string {
  return caller.kind === "adapter" ? "default" : caller.line;
}

export function adminHandlers(o: AdminOptions): [string, RequestHandler][] {
  const rules = (): RulesStore => {
    if (o.rules === null) throw new ProtocolError("internal", "no rules loaded");
    return o.rules;
  };
  return [
    [
      "local.status",
      ({ caller }: RequestContext) => {
        sessionOrOperator(caller, "local.status");
        return o.status();
      },
    ],
    [
      "local.stop",
      ({ caller }: RequestContext) => {
        operatorOnly(caller, "local.stop");
        // After the reply is written: the caller gets its answer before the streams end.
        setImmediate(o.stop);
        return {};
      },
    ],
    [
      "rules.check",
      ({ caller }: RequestContext) => {
        sessionOrOperator(caller, "rules.check");
        // Both files (4.14): every rules file and the local configuration. A problem both stores
        // report (the record of adopted files) is listed once.
        const all: Problem[] = [...rules().check().problems, ...(o.config?.check().problems ?? [])];
        const seen = new Set<string>();
        const problems = all.filter((p) => {
          const key = JSON.stringify([p.file, p.severity, p.path, p.message]);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return { ok: !problems.some((p) => p.severity === "error"), problems };
      },
    ],
    [
      "rules.explain",
      ({ caller, request }: RequestContext) => {
        sessionOrOperator(caller, "rules.explain");
        const seat = request.frame["seat"];
        if (!isName(seat)) {
          throw new ProtocolError(
            "bad_request",
            "seat must be a name: [a-z0-9_-]+, at most 64 bytes",
          );
        }
        const line = lineOf(caller);
        const view = rules().view(line);
        if (view.rules === null) {
          return {
            text: `The rules of line ${line} have no valid version: no seat may publish, subscribe or register by name there; see batolin rules check.`,
          };
        }
        return { text: explain(view.rules, line, seat) };
      },
    ],
    [
      "rules.forget",
      ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "rules.forget");
        const line = request.frame["line"];
        if (!isName(line)) {
          throw new ProtocolError(
            "bad_request",
            "line must be a name: [a-z0-9_-]+, at most 64 bytes",
          );
        }
        try {
          rules().forget(line);
        } catch (error) {
          // The record of adopted files cannot be read (adopted.json): nothing was forgotten.
          throw new ProtocolError("internal", (error as Error).message);
        }
        return {};
      },
    ],
  ];
}
