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

/** Another person's (whose), or this one's on `device` (null: not known); null: no other device's. */
export type Holder = { user: string } | { device: string | null };

export async function holderOf(
  o: SeatElsewhere | undefined,
  line: string,
  seat: string,
): Promise<Holder | null> {
  if (o?.isRemote(line, seat) !== true) return null;
  const user = o.user(line, seat);
  if (user !== null && user !== o.self(line)) return { user };
  return { device: await o.device(line, seat).catch(() => null) };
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
  const said =
    "user" in its
      ? `a seat of ${its.user}, on their computer: only they can ${does}`
      : `on ${its.device === null ? "another computer" : `your computer ${quoted(its.device)}`}: ${does} there`;
  return new ProtocolError("not_local", `${seat} is ${said}`);
}
