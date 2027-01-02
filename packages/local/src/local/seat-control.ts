// seat.start, seat.stop and seat.clear (specification 4.8, 4.13, 4.14): a person starts, stops
// (and pauses) or clears a declared seat the launcher manages.
//
// Who may (4.13 "调用者是会话时收紧", a guardrail): operators. A seat only by 4.9's admin rights,
// over the declared seats listed for it by exact name and the seats it spawned; v1 has no admin
// rights (NamePolicy.hasAdmin is always false), so every seat is refused. Otherwise a well-meaning
// session could clear `failed` in a loop and defeat the restart breaker. Unclaimed sessions,
// sources and adapters are refused.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import type { Launcher } from "../launcher/driver.ts";
import { quoted } from "../names.ts";
import type { ConfigStore } from "./config-store.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { NamePolicy } from "./policy.ts";
import { holderOf, notHere, type SeatElsewhere } from "./seat-elsewhere.ts";
import type { Identities } from "./store/identities.ts";
import type { LauncherRecords } from "./store/launcher.ts";

export interface SeatControlOptions {
  /** Null for in-process test instances that run no launcher. */
  launcher: Launcher | null;
  config: ConfigStore | null;
  records: LauncherRecords | null;
  identities: Identities | null;
  policy: NamePolicy;
  /** `seat clear` also clears what the seat's last turn ended in (4.16). */
  clearError?: (line: string, seat: string) => void;
  elsewhere?: SeatElsewhere;
  /** Why the hub did not let this device have a declared seat's name (DeclaredSeats.lastError). */
  refused?: (line: string, seat: string) => Refused | null;
  /** Whether the hub has not been asked for the name yet, or has not answered: just declared, say. */
  unanswered?: (line: string, seat: string) => boolean;
  /** Asks the hub for the name again now, not waiting for the back-off; whether it answered. */
  tryNow?: (line: string, seat: string) => Promise<boolean>;
}

export interface Refused {
  code: string;
  device: string | null;
}

/** Shared hub-name-refusal check options for seat.start and seat.handoff (#1103). */
export type SeatNameCheckOptions = Pick<
  SeatControlOptions,
  "elsewhere" | "refused" | "unanswered" | "tryNow"
>;

/** The hub's word that the name is not this device's to have: trying again changes nothing. */
const FOR_GOOD: ReadonlySet<string> = new Set(["name_taken", "not_allowed"]);

/**
 * That a declared seat does not start here, its name refused to this device (#1103), as doctor says;
 * null when it may. The hub is asked again first: the name may have been let go since, or it has not
 * been asked yet. One it cannot be asked for now starts once it has said yes.
 */
export async function noName(
  o: SeatNameCheckOptions,
  line: string,
  seat: string,
  derived: boolean,
): Promise<ProtocolError | null> {
  const refusal = () => {
    const r = o.refused?.(line, seat) ?? null;
    return r !== null && FOR_GOOD.has(r.code) ? r : null;
  };
  if (refusal() === null && o.unanswered?.(line, seat) !== true) return null;
  // No answer: what it said earlier may be so no more. The seat starts once it has said yes.
  if ((await o.tryNow?.(line, seat)) === false) return null;
  const refused = refusal();
  if (refused === null) return null;
  const its = await holderOf(o.elsewhere, line, seat);
  const holds = (device: string | null) =>
    `${device === null ? "another computer" : `your computer ${quoted(device)}`} holds the name`;
  // Whose it is only where this device's user sees that seat (6.2).
  const why =
    its !== null && "user" in its
      ? `the name belongs to a seat of ${its.user}, on their computer`
      : refused.code === "name_taken" || its !== null
        ? holds(refused.device ?? its?.device ?? null)
        : "this computer may not register the name";
  const out = derived ? "" : `. To take the declaration out: batolin seat rm ${line}:${seat}`;
  return new ProtocolError(
    "not_registered",
    `${seat} is declared here, but ${why}: it does not start here${out}`,
    { last_error: refused.code, device: refused.device },
  );
}

/**
 * Whether a seat may control `target` by 4.9's admin rights. v1: never. When 4.9 lands, a seat
 * passes only with admin rights (policy.hasAdmin) and only for the declared seats the rules list
 * for it by exact name, or seats it spawned; hasAdmin alone must not be enough.
 */
function adminMay(caller: Caller & { kind: "seat" }, _target: string, policy: NamePolicy): boolean {
  void policy.hasAdmin(caller.line, caller.name);
  return false;
}

export function seatControlHandlers(o: SeatControlOptions): [string, RequestHandler][] {
  const handle =
    (op: "seat.start" | "seat.stop" | "seat.clear") =>
    async ({ caller, request }: RequestContext) => {
      const seat = request.frame["seat"];
      if (!isName(seat)) {
        throw new ProtocolError(
          "bad_request",
          "seat must be a name: [a-z0-9_-]+, at most 64 bytes",
        );
      }
      const allowed =
        caller.kind === "operator" || (caller.kind === "seat" && adminMay(caller, seat, o.policy));
      if (!allowed) {
        throw new ProtocolError(
          "not_allowed",
          `${op} is for operators (and, by 4.9, seats with admin rights, which this version has not)`,
        );
      }
      // 4.14: gives the seat's last conversation up. A person's to ask for, never a seat's, also
      // one with admin rights.
      const fresh = op === "seat.start" ? request.frame["new_session"] : undefined;
      if (fresh !== undefined && typeof fresh !== "boolean") {
        throw new ProtocolError("bad_request", "new_session must be true or false");
      }
      if (fresh === true && caller.kind !== "operator") {
        throw new ProtocolError("not_allowed", "seat.start with new_session is for operators");
      }
      const launcher = o.launcher;
      if (launcher === null) throw new ProtocolError("internal", "no launcher running");
      const line = caller.line;
      const its = o.config?.view().config?.seats.find((s) => s.line === line && s.name === seat);
      const declared = its !== undefined;
      // A seat removed from the configuration whose instance batolin started still runs: it can
      // be stopped (and is anyway, once idle).
      const ours = () =>
        o.records?.active().some((l) => l.line === line && l.seat === seat) ?? false;
      if (!declared && !(op === "seat.stop" && ours())) {
        if (o.identities?.seat(line, seat) == null && !ours()) {
          const does = op === "seat.clear" ? "clear it" : "start or stop it";
          const there = await notHere(o.elsewhere, line, seat, does);
          if (there !== null) throw there;
          throw new ProtocolError("not_found", `no seat ${seat} on line ${line}`);
        }
        throw new ProtocolError(
          "not_allowed",
          `${seat} is not declared in config.json: the launcher does not start or stop it`,
        );
      }
      if (op === "seat.start") {
        const refused = await noName(o, line, seat, its?.wildcard !== undefined);
        if (refused !== null) throw refused;
      }
      if (fresh === true) {
        // As it is now: it may have been started while the hub was asked.
        const live = o.identities?.seat(line, seat)?.instance;
        if (ours() || (live != null && live.ended === null)) {
          throw new ProtocolError(
            "taken",
            `${seat} has an instance: stop it first (batolin seat stop ${seat})`,
          );
        }
        launcher.startAfresh(line, seat);
      } else if (op === "seat.start") launcher.resumeSeat(line, seat);
      else if (op === "seat.stop") launcher.pauseSeat(line, seat);
      else {
        launcher.clearSeat(line, seat);
        o.clearError?.(line, seat);
      }
      return {};
    };
  return [
    ["seat.start", handle("seat.start")],
    ["seat.stop", handle("seat.stop")],
    ["seat.clear", handle("seat.clear")],
  ];
}
