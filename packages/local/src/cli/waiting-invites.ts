// The invitations that wait for the person (5.11 "邀请"), as status and doctor say them: a line each.
// Names are checked where they came in (cloud/waiting-invites.ts), so they stand as they are.

import type { WaitingInvite } from "../cloud/waiting-invites.ts";
import { personTime } from "./person-time.ts";

/** local.status's `invites`; an earlier local process gives none. */
export const waitingInvites = (s: { invites?: unknown }): WaitingInvite[] =>
  Array.isArray(s.invites) ? (s.invites as WaitingInvite[]) : [];

export const waitingInviteLine = (i: WaitingInvite): string =>
  `${i.inviter} invites you to the line ${i.line}, until ${personTime(i.expires / 1000)}: ` +
  `batolin invite accept ${i.line} (it says what that means first), or batolin invite decline ${i.line}`;
