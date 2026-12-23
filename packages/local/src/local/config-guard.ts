// The requests that change batolin's configuration, and who may not make them (4.13 "改配置的六个
// 请求"): a caller nobody can place, and a seat batolin started read-only. Both guardrails: who
// the caller is comes from the process tree (4.2).
//
// Checked in one place, before the request's own handler, so that a new one of them is covered as
// soon as it is served.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import {
  HOST as CLAUDE_CODE,
  READ_ONLY_PERMISSION_MODES as CLAUDE_CODE_READ_ONLY,
} from "../adapters/claude-code/declaration.ts";
import {
  HOST as DSH,
  READ_ONLY_PERMISSION_MODES as DSH_READ_ONLY,
} from "../adapters/dsh/declaration.ts";
import { parseRunSpec } from "../launcher/driver.ts";
import type { AdapterDeclaration } from "../protocol/hello.ts";
import type { CallerOrigin } from "./callers.ts";
import type { PsError } from "./ps.ts";
import type { LaunchRow } from "./store/launcher.ts";

/** The six (4.13). `seat.add` is not served yet; it is covered when it is. */
export const CONFIG_REQUESTS: ReadonlySet<string> = new Set([
  "seat.add",
  "account.add",
  "account.remove",
  "line.use",
  "setup.record",
  "local.stop",
]);

/** The built-in adapters' own word, for while theirs is not online (4.13). */
const BUILTIN_READ_ONLY: Readonly<Record<string, readonly string[]>> = {
  [CLAUDE_CODE]: CLAUDE_CODE_READ_ONLY,
  [DSH]: DSH_READ_ONLY,
};

/**
 * Which permission modes of a host are read-only: as its adapter online says; with none online, a
 * built-in host's as this version knows them (one kept from an older version may not say), another
 * host's as its adapter last said. None known: none.
 */
export function readOnlyModes(
  host: string,
  online: boolean,
  declared: AdapterDeclaration | undefined,
): readonly string[] {
  if (!online && Object.hasOwn(BUILTIN_READ_ONLY, host)) return BUILTIN_READ_ONLY[host] ?? [];
  return declared?.read_only_permission_modes ?? [];
}

export interface ConfigGuardOptions {
  /** The data directory, for the message on stopping the local process by hand. */
  home: string;
  /** Why the process table could not be read the last time. */
  psFailure(): PsError["why"] | null;
  readOnlyModes(host: string): readonly string[];
  launches: {
    running(line: string, seat: string, instance: string): LaunchRow | null;
    active(): LaunchRow[];
  } | null;
}

/** Throws not_allowed when this caller may not make this request; does nothing for any other. */
export function guardConfig(
  o: ConfigGuardOptions,
  op: string,
  caller: Caller,
  origin: CallerOrigin,
): void {
  if (!CONFIG_REQUESTS.has(op)) return;
  const refusal = (why: string) =>
    new ProtocolError("not_allowed", `${op} changes batolin's configuration: ${why}`);
  if (origin.unknownOrigin === "no_table") throw refusal(noTable(o, op));
  // The rest of the sentence, what is missing, is Callers.explain's.
  if (origin.unknownOrigin !== undefined) {
    throw refusal("not for a caller of which nothing tells where it comes from");
  }
  const readOnly = (l: LaunchRow) => {
    const mode = parseRunSpec(l.runSpec)?.permission_mode ?? null;
    return mode !== null && o.readOnlyModes(l.kind).includes(mode);
  };
  if (caller.kind === "seat") {
    const l = o.launches?.running(caller.line, caller.name, caller.instance) ?? null;
    if (l !== null && readOnly(l)) {
      throw refusal(
        "not for a seat batolin started read-only; the person does it in a terminal of their own",
      );
    }
  }
  // In some session of a host, told by a process's features only: it may be that of a seat
  // started read-only, its credential left out. A marker that says otherwise is its own word.
  const { someSessionOf: host } = origin;
  const seat =
    host === undefined
      ? undefined
      : o.launches?.active().find((l) => l.kind === host && readOnly(l));
  if (seat !== undefined) {
    throw refusal(
      `this command runs in a session of ${host}, which one cannot be told for certain, and it may be that of the seat ${seat.line}:${seat.seat}, which batolin started read-only; the person does it in a terminal of their own`,
    );
  }
}

function noTable(o: ConfigGuardOptions, op: string): string {
  const base =
    "this computer's processes cannot be read, so nothing tells whether a session asks, and your own commands are refused too";
  if (o.psFailure() === "missing") {
    return `${base}: batolin needs ps, which is not on this computer; install it (on Debian and Ubuntu the package procps), then try again`;
  }
  const byHand =
    op === "local.stop"
      ? `. To stop the local process at once, look first whether ps -p <pid> -o command= shows batolin, <pid> being what ${o.home}/local.pid holds (the file may be old, and the pid another program's by now); only then kill <pid>`
      : "";
  return `${base}: try again in a while${byHand}`;
}
