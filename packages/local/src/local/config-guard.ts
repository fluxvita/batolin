// The requests that change batolin's configuration, and who may not make them (4.13 "改配置的七个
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
  HOST as CODEX,
  DEFAULT_PERMISSION_MODE as CODEX_DEFAULT_MODE,
  READ_ONLY_PERMISSION_MODES as CODEX_READ_ONLY,
} from "../adapters/codex/declaration.ts";
import {
  HOST as DSH,
  READ_ONLY_PERMISSION_MODES as DSH_READ_ONLY,
} from "../adapters/dsh/declaration.ts";
import { parseRunSpec } from "../launcher/driver.ts";
import type { AdapterDeclaration } from "../protocol/hello.ts";
import type { CallerOrigin } from "./callers.ts";
import { sameStart } from "./process-start.ts";
import type { PsError } from "./ps.ts";
import type { RecordedSession } from "./store/identities.ts";
import type { LaunchRow } from "./store/launcher.ts";

/** Those that change it (4.13). */
export const CONFIG_REQUESTS: ReadonlySet<string> = new Set([
  "seat.add",
  "seat.remove",
  "account.add",
  "account.remove",
  "hours.set",
  "hours.now",
  "line.use",
  "setup.record",
  "local.stop",
  // Changes nothing itself; the page it has opened does (4.13 "装好以后的一页").
  "setup.ask",
]);

/** The built-in adapters' own word, for while theirs is not online (4.13). */
const BUILTIN_READ_ONLY: Readonly<Record<string, readonly string[]>> = {
  [CLAUDE_CODE]: CLAUDE_CODE_READ_ONLY,
  [DSH]: DSH_READ_ONLY,
  [CODEX]: CODEX_READ_ONLY,
};

/** The mode a seat that writes none runs in, of the hosts whose adapter gives it one (4.11). */
const DEFAULT_MODE: Readonly<Record<string, string>> = { [CODEX]: CODEX_DEFAULT_MODE };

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

/** The mode a seat of `host` runs in when it writes `mode`; null: the host's own default. */
export function modeOf(host: string, mode: string | null): string | null {
  return mode ?? (Object.hasOwn(DEFAULT_MODE, host) ? (DEFAULT_MODE[host] ?? null) : null);
}

export interface ConfigGuardOptions {
  /** The data directory, for the message on stopping the local process by hand. */
  home: string;
  /** Why the process table could not be read the last time. */
  psFailure(): PsError["why"] | null;
  /** The same for a person, with how it failed. */
  psProblem?(): string | null;
  readOnlyModes(host: string): readonly string[];
  launches: {
    active(): LaunchRow[];
  } | null;
  /** What was recorded of an instance, also of one that is its seat's no more. */
  instance(name: string): RecordedSession | null;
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
    const mode = modeOf(l.kind, parseRunSpec(l.runSpec)?.permission_mode ?? null);
    return mode !== null && o.readOnlyModes(l.kind).includes(mode);
  };
  const active = (o.launches?.active() ?? []).filter(readOnly);
  // The session counts, not the seat it is now (4.13): one started read-only and then replaced
  // (seat rebind) or taken out of the configuration goes on until it is stopped.
  const own = active.find(
    (l) =>
      (caller.kind === "seat" &&
        l.line === caller.line &&
        l.seat === caller.name &&
        l.instance === caller.instance) ||
      (origin.session !== undefined && inSession(l, origin.session, o)),
  );
  if (own !== undefined) {
    throw refusal(
      `not for a session batolin started read-only (for the seat ${own.line}:${own.seat}); the person does it in a terminal of their own`,
    );
  }
  // In some session of a host, told by a process's features only: it may be that of a seat
  // started read-only, its credential left out. A marker that says otherwise is its own word.
  const { someSessionOf: host } = origin;
  const seat = host === undefined ? undefined : active.find((l) => l.kind === host);
  if (seat !== undefined) {
    throw refusal(
      `this command runs in a session of ${host}, which one cannot be told for certain, and it may be that of the seat ${seat.line}:${seat.seat}, which batolin started read-only; the person does it in a terminal of their own`,
    );
  }
}

/** Whether `session` is the one this launch started: by its id, or by the process recorded. */
function inSession(l: LaunchRow, session: RecordedSession, o: ConfigGuardOptions): boolean {
  if (session.host !== null && session.host !== l.kind) return false;
  if (session.sessionId !== null && session.sessionId === (l.sessionId ?? l.resumeSession)) {
    return true;
  }
  const recorded = l.instance === null ? null : o.instance(l.instance);
  return (
    recorded !== null &&
    recorded.hostPid !== null &&
    recorded.hostPid === session.hostPid &&
    sameStart(recorded.hostStart, session.hostStart)
  );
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
  const why = o.psProblem?.() ?? null;
  return `${base}${why === null ? "" : ` (${why})`}: try again in a while${byHand}`;
}
