// What a person is told who does here to a seat what is done where it is (4.13; #1135): that it is
// another person's, or which computer of theirs has it. It is there, `status` lists it: that there
// is no such seat would not be so. Only of names this device's cache of the line has, which are
// those its user may see (6.2): of any other the answer stays that there is none.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { quoted } from "../names.ts";

export interface SeatElsewhere {
  /** Whether another device has the name (5.10). */
  isRemote: (line: string, seat: string) => boolean;
  /** Whose it is, and whose this device is; null when not known. */
  user: (line: string, seat: string) => string | null;
  self: (line: string) => string | null;
  /** The name of the device that has it, asked of the hub. */
  device: (line: string, seat: string) => Promise<string | null>;
}

/** Who has the seat: "a seat of lan:alice, on their computer"; null: no other device has. */
export async function holderOf(
  o: SeatElsewhere | undefined,
  line: string,
  seat: string,
): Promise<{ who: string; theirs: boolean } | null> {
  if (o?.isRemote(line, seat) !== true) return null;
  const user = o.user(line, seat);
  if (user !== null && user !== o.self(line)) {
    return { who: `a seat of ${user}, on their computer`, theirs: true };
  }
  const device = await o.device(line, seat).catch(() => null);
  return {
    who: device === null ? "on another computer" : `on your computer ${quoted(device)}`,
    theirs: false,
  };
}

/** The refusal to `does` ("start or stop it") the seat here; null when no other device has it. */
export async function notHere(
  o: SeatElsewhere | undefined,
  line: string,
  seat: string,
  does: string,
): Promise<ProtocolError | null> {
  const its = await holderOf(o, line, seat);
  if (its === null) return null;
  return new ProtocolError(
    "not_local",
    its.theirs
      ? `${seat} is ${its.who}: only they ${does}`
      : `${seat} is ${its.who}: ${does} there`,
  );
}
