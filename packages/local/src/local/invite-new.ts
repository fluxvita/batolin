// `invite.new` (4.14; 5.11 "一段话加入", decision record 0063): an invitation asked of the hub, by its
// owner or by a seat of theirs. A request of its own, so that sessions get nothing else of
// cloud.control, where things are confirmed. What a seat asks for is the default on its own line:
// it says neither the line, nor what is opened, nor who asks. A line that is not on the hub is
// never put there on the way: with no passphrase asked for that (0064), a session could share this
// computer's lines and nobody would have agreed.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { hubOrigin } from "../cloud/own-hub.ts";
import { LAN_NAME } from "../hub/lan/account-name.ts";
import {
  type AdmissionCreate,
  type Invitation,
  InviteError,
  isAdmissionOpen,
  isAdmissionPrefix,
  readInvite,
  writeInvite,
} from "../protocol/admission.ts";
import { ask, joined, linked, type ProposalChannel } from "./cloud-proposals.ts";
import type { RequestContext } from "./connections.ts";

export interface InviteNewOptions {
  home: string;
  channel: ProposalChannel | null;
  /** Whether this computer takes part in that line on its hub. */
  takesPart: (line: string) => boolean;
}

const denied = (message: string) => new ProtocolError("not_allowed", message);
const bad = (message: string) => new ProtocolError("bad_request", message);

export function inviteNewHandlers(
  o: InviteNewOptions,
): [string, (ctx: RequestContext) => Promise<Invitation>][] {
  return [
    [
      "invite.new",
      async ({ caller, request }) => {
        const { name, line, prefix, open } = request.frame;
        if (typeof name !== "string" || !LAN_NAME.test(name))
          throw bad("name is an account's name");
        const asked =
          caller.kind === "operator"
            ? byOperator(name, line, prefix, open)
            : caller.kind === "seat"
              ? bySeat(caller, name, line, prefix, open)
              : null;
        if (asked === null) {
          throw denied(
            "only a seat asks for an invitation, to its own line: your user runs batolin invite new in their own terminal",
          );
        }
        const { file } = joined(o.home);
        if (file.mode !== "lan") {
          throw denied(
            "invitations of this kind are a LAN hub's: this device is on a public cloud",
          );
        }
        if (!o.takesPart(asked.line)) {
          throw caller.kind === "seat"
            ? denied(
                `the line ${asked.line} is not on the hub: whether it goes there is your user's to say. They run this in their own terminal: batolin invite new ${name} --line ${asked.line}`,
              )
            : new ProtocolError("not_joined", `this device does not take part in ${asked.line}`);
        }
        // Looked at before anything is asked for: an invitation nobody can use is not made.
        const origin = hubOrigin(o.home, file);
        if (origin === null) {
          throw new ProtocolError(
            "not_allowed",
            "the hub listens on this computer only, and no other can connect to it: batolin hub stop, then batolin hub start --listen <address>",
            { reason: "loopback" },
          );
        }
        const made = await ask(linked(o.channel), "admission.create", { ...asked });
        const { id, fingerprint, from, expires } = made as unknown as Invitation;
        const is = { id, fingerprint, from, expires, origin };
        const { name: n, line: l, prefix: p, open: op } = made as unknown as Invitation;
        try {
          // As the other side will read it: what the hub answers is looked at like anybody's text.
          const invitation = readInvite(
            writeInvite({ ...is, name: n, line: l, prefix: p, open: op }),
          );
          // The line by the hub's name, as it will be on the other computer.
          const line = linked(o.channel).names.there(asked.line);
          if (n === name && l === line && fingerprint === file.fingerprint) return invitation;
        } catch (err) {
          if (!(err instanceof InviteError)) throw err;
        }
        throw new ProtocolError("internal", "the hub's reply to admission.create is not one");
      },
    ],
  ];
}

function byOperator(name: string, line: unknown, prefix: unknown, open: unknown): AdmissionCreate {
  if (!isName(line)) throw bad("line is a line's name");
  if (prefix !== undefined && !isAdmissionPrefix(prefix)) throw bad("prefix is a name's beginning");
  if (open !== undefined) {
    const to = typeof prefix === "string" ? prefix : null;
    if (to === null || !isAdmissionOpen(open, to))
      throw bad("open comes with prefix, and is {match, to, wake}");
  }
  return {
    ...{ name, line },
    ...(prefix === undefined ? {} : { prefix }),
    ...(open === undefined ? {} : { open: open as NonNullable<AdmissionCreate["open"]> }),
  };
}

function bySeat(
  seat: { line: string; name: string },
  name: string,
  line: unknown,
  prefix: unknown,
  open: unknown,
): AdmissionCreate {
  if (line !== undefined && line !== seat.line) {
    throw denied(`a seat asks for its own line alone, ${seat.line}`);
  }
  if (prefix !== undefined || open !== undefined) {
    throw denied("what is opened is your user's to say, as they let somebody in");
  }
  return { name, line: seat.line, by_session: true, seat: seat.name };
}
