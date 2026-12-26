// The invitations that wait for the person (5.11 "邀请"), as status and doctor say them: a line each.
// Names are checked where they came in (cloud/waiting-invites.ts), so they stand as they are.

import type { WaitingInvite } from "../cloud/waiting-invites.ts";
import { personTime } from "./person-time.ts";
import type { Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

/** local.status's `invites`; an earlier local process gives none. */
export const waitingInvites = (s: { invites?: unknown }): WaitingInvite[] =>
  Array.isArray(s.invites) ? (s.invites as WaitingInvite[]) : [];

export const waitingInviteLine = (i: WaitingInvite, language: Language): string =>
  sharedWords(language)("invites_you", {
    ...{ who: i.inviter, line: i.line, time: personTime(i.expires / 1000) },
  });
