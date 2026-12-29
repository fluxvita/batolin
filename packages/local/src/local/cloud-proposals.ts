// cloud.propose and cloud.proposal (4.14, 5.10 "提案"): proposals a device submits, for the
// command line (`batolin device reset-key` and the like). The local process signs the proposal
// with the device key and submits it on its own control channel (`proposal.submit`); the command
// line never opens a connection of its own to the cloud, which would replace the local
// process's. cloud.proposal forwards `proposal.get`. Operators only.
//
// The device name in a proposal's content is the cloud's to fill in when it creates it; params
// go as given and the cloud checks them.
//
// collaborator.list (4.14, 6.1) reads the collaborators of a line on the cloud from the cache
// (sync.pull's: all of them on the owner's device, its own entry on a collaborator's).
//
// cloud.control (4.14, 5.11) forwards a fixed list of a LAN hub's control channel operations for
// the command line (device approve, confirm): the local process never touches a passphrase or
// a confirm key; what it forwards for a confirmation is the signature made on the command
// line's side. A challenge's nonce is bound to the control connection it came on, so the number
// of that connection is kept per proposal: a confirm or reject after a reconnection is refused
// here (bad_request, the command line starts again from proposal.challenge), not forwarded.

import { isErrorCode, ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import type { CloudFile } from "../cloud/cloud-file.ts";
import { confirmByOf } from "../cloud/confirm-by.ts";
import { lookForIt, type Upstream, upstreamIn } from "../cloud/deployment.ts";
import { proposalSubmission } from "../cloud/proofs.ts";
import { type Registration, registrationIn, theRegistration } from "../cloud/registrations.ts";
import { type DeviceKey, readDeviceKey } from "../device-key.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import type { CloudLines } from "./store/cloud-lines.ts";

/** The kinds a device may submit (5.10's table: "设备的 proposal.submit"). */
export const DEVICE_PROPOSAL_KINDS: readonly string[] = [
  "device.revoke",
  "join_key.issue",
  "line.create",
  "device.lines",
  "invite.create",
  "collaborator.remove",
  "line.remove",
  // A LAN hub's (5.11 "移交中枢"); a public deployment refuses them.
  "device.rejoin",
  "user.add",
  "user.reset",
  "user.remove",
  "hub.handover",
  "hub.rekey",
  "invite.revoke",
  "invite.accept",
  "invite.open",
];

const PROPOSAL_STATES: readonly string[] = [
  "pending",
  "confirmed",
  "rejected",
  "expired",
  "failed",
  "cancelled",
];

/** The operations cloud.control forwards (4.14): a LAN hub's, nothing else. */
export const CONTROL_OPS: readonly string[] = [
  "join.list",
  "join.reject",
  "join.claim",
  "proposal.list",
  "proposal.show",
  "proposal.challenge",
  "proposal.confirm",
  "proposal.reject",
  "line.available",
  "line.contents",
  "user.list",
  "invite.list",
  "invite.decline",
  "confirm_key.reset",
];

/** The operations that answer a challenge: on the connection it was given on only. */
const ANSWERS: readonly string[] = ["proposal.confirm", "proposal.reject"];

/** How long a challenge's connection is remembered (the hub's nonces live 5 minutes). */
const CHALLENGE_KEPT_MS = 5 * 60_000;
/** How long what a proposal was shown with is remembered: past its own life (5.10). */
const SHOWN_KEPT_MS = 30 * 60_000;
/** At most this many challenges remembered at once (the oldest go first). */
const CHALLENGES_KEPT = 256;

/** A proposal id as the cloud makes them. */
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

/** The control channel to the cloud, as far as proposals need it (CloudLink.request). */
export interface ProposalChannel {
  /**
   * Sends a request on the control channel; resolves with the reply frame (`{ok: true,
   * result}` or `{ok: false, error}`). Without an answer, rejects with ProtocolError offline
   * whose `sent` says whether the request went out.
   */
  request(op: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The control connection's number now (CloudLink.connectionId); null: not connected. */
  connectionId?(): number | null;
  /** What it reaches, as a person is told (CloudLink.upstream); absent: "the cloud". */
  upstream?(): Upstream;
}

/**
 * The result of a request on the control channel: the reply's result, or its error as the
 * local protocol's (a code 4.14 does not have becomes internal, with the cloud's code).
 */
export async function ask(
  channel: ProposalChannel,
  op: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let reply: Record<string, unknown>;
  try {
    reply = await channel.request(op, params);
  } catch (err) {
    if (!(err instanceof ProtocolError && err.code === "offline")) throw err;
    const up = channel.upstream?.() ?? "the cloud";
    if (op === "proposal.submit" && err.extra["sent"] === true) {
      // It may have been created: submitting again could make a second one.
      throw new ProtocolError(
        "offline",
        `${err.message}. The proposal may have been submitted already: ${lookForIt(up)} ` +
          "before submitting it again",
        err.extra,
      );
    }
    throw new ProtocolError("offline", `this needs ${up}: ${err.message}`, err.extra);
  }
  if (reply["ok"] === true) {
    const result = reply["result"];
    return result !== null && typeof result === "object" ? (result as Record<string, unknown>) : {};
  }
  const error = (reply["error"] ?? {}) as Record<string, unknown>;
  const code = typeof error["code"] === "string" ? error["code"] : "internal";
  const message = typeof error["message"] === "string" ? error["message"] : code;
  // Of what a refusal has besides, only what a command here goes by, and only as it should be.
  const { in_use: n, why, lines } = error;
  const more = {
    ...(typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? { in_use: n } : {}),
    ...(typeof why === "string" && /^[a-z_]{1,40}$/.test(why) ? { why } : {}),
    ...(Array.isArray(lines) && lines.every(isName) ? { lines } : {}),
  };
  if (isErrorCode(code) && code !== "internal") throw new ProtocolError(code, message, more);
  throw new ProtocolError(
    "internal",
    `${channel.upstream?.() ?? "the cloud"} refused ${op}: ${code}: ${message}`,
    {
      cloud_code: code,
    },
  );
}

/** A device a device.approve registers, and its confirm key's thumbprint. */
interface Approved {
  device: string;
  confirmKey: string;
}

/** One registration, as far as proposals go: its hub's channel, and what is signed for it. */
export interface ProposalHub {
  /** Its place (registrations.ts), which what is kept of its proposals is kept under. */
  hub: string;
  /** Where its cloud.json and device key are. */
  dir: string;
  /** Null when this local process has no cloud link (not_found). */
  channel: ProposalChannel | null;
}

export interface ProposalOptions {
  /** The registration asked where no line and no proposal says which (Hubs.unnamed). */
  unnamed: () => ProposalHub;
  /** The one `line` is on; throws not_joined when it is on none. */
  at: (line: string) => ProposalHub;
  /** The one `line` is on, or null; for those of a list, which need not be here. */
  on: (line: string) => ProposalHub | null;
  now?: () => number;
  /** The cache of the lines on the cloud (collaborator.list); absent: no store. */
  lines?: Pick<CloudLines, "get" | "selfUserOn">;
  /** Whether the hub `line` is on is connected (collaborator.list's `stale`). */
  connected?: (line: string) => boolean;
  /** A device was approved by `proposal`, confirmed on this device just now (5.11). */
  approved?: (proposal: string, a: Approved) => void;
  /** `proposal` was confirmed or rejected through here just now; its state by the hub's answer. */
  decided?: (proposal: string, state: unknown, hub: string) => void;
  /** `proposal`, submitted here just now, asks the hub to remove `line` (5.10 line.remove). */
  removing?: (proposal: string, line: string) => void;
  /** When this computer's words for a line of its own were last changed; null: none (0058). */
  describedAt?: (line: string) => string | null;
  /** A line shared with `hub`, its words shown before it (0058). */
  shared?: (proposal: string, line: string, hub: string) => void;
  /**
   * A person asks on this computer to take part in lines (5.0), said before it is submitted;
   * then its proposal, or null: it was not submitted. And one that came to nothing.
   */
  asking?: {
    lines(lines: readonly string[], hub: string): void;
    submitted(lines: readonly string[], proposal: string | null, hub: string): void;
    ended(proposal: string): void;
  };
  /** Whether a line of this name is here, whoever's (4.15): one accepted would take its place. */
  lineHere?: (line: string) => boolean;
  /** An invitation was answered here: those that wait are asked for again. */
  invitesChanged?: (hub: string) => void;
  /** Whether this device is leaving a line, its leave not with the hub yet (0035). */
  leaving?: (line: string) => boolean;
}

export function operatorOnly(caller: Caller, op: string): void {
  if (caller.kind !== "operator") throw new ProtocolError("not_allowed", `${op} is for operators`);
}

/** The cloud this device joined and its key; not_found when it has not, or they are refused. */
export function joined(home: string): { file: CloudFile; key: DeviceKey } {
  return usable(theRegistration(home));
}

/**
 * That of the registration whose files are in `dir`: what is sent to one hub is signed with the key
 * this computer has there, and names that hub (0043).
 */
export function joinedIn(dir: string): { file: CloudFile; key: DeviceKey } {
  return usable(registrationIn(dir));
}

function usable({ dir, cloud }: Registration): { file: CloudFile; key: DeviceKey } {
  if (cloud.kind === "absent") {
    throw new ProtocolError(
      "not_found",
      "this device has not joined a cloud or a LAN hub (no cloud.json)",
    );
  }
  const key = readDeviceKey(dir);
  if (
    cloud.kind === "unusable" ||
    key.kind !== "present" ||
    key.key.thumbprint !== cloud.file.device_id
  ) {
    throw new ProtocolError(
      "not_found",
      "cloud.json or the device key cannot be used; see batolin doctor",
    );
  }
  return { file: cloud.file, key: key.key };
}

/** The channel, or not_found when this local process has no cloud link. */
export function linked(channel: ProposalChannel | null): ProposalChannel {
  if (channel === null) {
    throw new ProtocolError(
      "not_found",
      "this local process has no connection to a cloud or a LAN hub",
    );
  }
  return channel;
}

/** A URL's origin, or null when it is not one. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Signs a proposal of `kind` with the device key and submits it on the control channel
 * (proposal.submit); its id and confirmation address, checked to be the cloud's own page. Throws
 * ProtocolError: the cloud's refusal (ask), or internal for a reply that is not one.
 */
export async function submitProposal(
  channel: ProposalChannel,
  file: CloudFile,
  key: DeviceKey,
  kind: string,
  params: Record<string, unknown>,
  now: number,
): Promise<{
  proposal_id: string;
  confirm_url: string | null;
  confirm_by?: { account: string; device_name: string | null } | null;
}> {
  // A LAN hub's proposals name its network, not an address (5.11), and it has no pages: its
  // confirm_url is null, confirmed with batolin confirm on a device.
  const lan = file.mode === "lan";
  const aud = lan ? `lan:${file.network_id}` : file.origin;
  const proposal = proposalSubmission(key, { kind, params, origin: aud, now });
  const r = await ask(channel, "proposal.submit", { proposal });
  const id = r["proposal_id"];
  const url = r["confirm_url"];
  if (lan) {
    if (typeof id !== "string" || !PROPOSAL_ID.test(id) || url !== null) {
      throw new ProtocolError("internal", "the hub's reply to proposal.submit is not one");
    }
    // Who confirms it (5.11), passed on only as text a terminal shows as it is; a hub that
    // does not say: null.
    const confirmBy = confirmByOf(r["confirm_by"]);
    return { proposal_id: id, confirm_url: null, confirm_by: confirmBy };
  }
  // The address the person is sent to: the cloud's own confirmation page, nothing else, and
  // nothing a terminal would take for more than text.
  if (
    typeof id !== "string" ||
    !PROPOSAL_ID.test(id) ||
    typeof url !== "string" ||
    !url.startsWith(`${file.origin}/`) ||
    /[\s\p{Cc}\p{Cf}]/u.test(url) ||
    originOf(url) !== file.origin
  ) {
    throw new ProtocolError("internal", "the cloud's reply to proposal.submit is not one");
  }
  return { proposal_id: id, confirm_url: url };
}

/**
 * What became of a proposal of this device's, asked of the hub now (5.10 proposal.get). `dir`: the
 * files of the registration it was submitted by.
 */
export async function proposalState(
  dir: string,
  channel: ProposalChannel | null,
  id: string,
): Promise<{ state: string; reason?: string }> {
  joinedIn(dir);
  const r = await ask(linked(channel), "proposal.get", { proposal_id: id });
  const state = r["state"];
  const reason = r["reason"];
  if (
    typeof state !== "string" ||
    !PROPOSAL_STATES.includes(state) ||
    (reason !== undefined && typeof reason !== "string")
  ) {
    throw new ProtocolError("internal", "the cloud's reply to proposal.get is not one");
  }
  return reason === undefined ? { state } : { state, reason };
}

/** What a proposal shown would register (device.approve); null for any other, or a rejoin. */
function approvedBy(shown: unknown): Approved | null {
  const { content } = (shown ?? {}) as { content?: { kind?: unknown; params?: unknown } };
  if (content?.kind !== "device.approve") return null;
  const p = (content.params ?? {}) as Record<string, unknown>;
  const { device, confirm_key: confirmKey } = p;
  if (typeof device !== "string" || typeof confirmKey !== "string") return null;
  return p["rejoin"] === true ? null : { device, confirmKey };
}

/**
 * The lines this computer takes part in once a proposal it submits is confirmed (5.0): those new to
 * it, for device.lines gives them all.
 */
function linesAsked(kind: string, p: Record<string, unknown>, device: string): string[] {
  const names = (v: unknown) => (Array.isArray(v) ? v : [v]).filter((l) => isName(l)) as string[];
  if (kind === "line.create") return names(p["name"]);
  if (kind === "invite.accept") return p["join"] === true ? names(p["line"]) : [];
  if (kind !== "device.lines" || p["device"] !== device) return [];
  const had = names(p["base"]);
  return names(p["lines"]).filter((l) => !had.includes(l));
}

/** The kinds about a line taken part in here: its hub's, whatever others there are. */
const OF_A_LINE: readonly string[] = [
  "invite.create",
  "invite.revoke",
  "invite.open",
  "collaborator.remove",
  "line.remove",
];

/**
 * The registration a proposal of `kind` is submitted to. device.lines: that of the lines it was made
 * against, as far as this computer takes part in them; of two hubs' it is no one's.
 */
function hubOf(o: ProposalOptions, kind: string, p: Record<string, unknown>): ProposalHub {
  if (OF_A_LINE.includes(kind) && isName(p["line"])) return o.at(p["line"]);
  if (kind !== "device.lines" || !Array.isArray(p["base"])) return o.unnamed();
  const its = p["base"].flatMap((l) => (isName(l) ? (o.on(l) ?? []) : []));
  const [one] = its;
  if (one === undefined) return o.unnamed();
  if (its.some((h) => h.hub !== one.hub)) {
    throw new ProtocolError("bad_request", "base has lines of more than one hub");
  }
  return one;
}

/** The line this device joins with an invite.accept shown to it; null for any other proposal. */
function joinedBy(shown: unknown, device: string): string | null {
  const { content } = (shown ?? {}) as { content?: { kind?: unknown; params?: unknown } };
  if (content?.kind !== "invite.accept") return null;
  const { line, joining } = (content.params ?? {}) as { line?: unknown; joining?: unknown };
  const joins = (joining as { device?: unknown } | null | undefined)?.device === device;
  return joins && typeof line === "string" ? line : null;
}

export function proposalHandlers(o: ProposalOptions): [string, RequestHandler][] {
  const now = o.now ?? Date.now;
  // proposal_id → the connection its last challenge was given on, and when.
  const challenges = new Map<string, { connection: number | null; at: number }>();
  // proposal_id → the device a device.approve was last shown with here: what is confirmed.
  const approving = new Map<string, Approved & { at: number }>();
  // proposal_id → the line this device joins with it, as last shown here; null: none.
  const joining = new Map<string, { line: string | null; at: number }>();
  // proposal_id → the registration it was submitted to from here: no other hub knows it.
  const submittedTo = new Map<string, ProposalHub & { at: number }>();
  /** Not submitted here since this started: as one that nothing says the hub of. */
  const hubOfProposal = (id: unknown): ProposalHub =>
    (typeof id === "string" ? submittedTo.get(id) : undefined) ?? o.unnamed();
  const forget = (t: number) => {
    for (const [id, j] of joining) if (t - j.at > SHOWN_KEPT_MS) joining.delete(id);
    while (joining.size > CHALLENGES_KEPT) joining.delete(joining.keys().next().value as string);
    for (const [id, s] of submittedTo) if (t - s.at > SHOWN_KEPT_MS) submittedTo.delete(id);
    for (const [id, c] of challenges) {
      if (t - c.at > CHALLENGE_KEPT_MS) challenges.delete(id);
    }
    for (const [id, a] of approving) if (t - a.at > SHOWN_KEPT_MS) approving.delete(id);
    while (approving.size > CHALLENGES_KEPT) {
      approving.delete(approving.keys().next().value as string);
    }
    while (challenges.size > CHALLENGES_KEPT) {
      const oldest = challenges.keys().next().value as string;
      challenges.delete(oldest);
    }
  };
  return [
    [
      "cloud.control",
      async ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "cloud.control");
        const op = request.frame["operation"];
        if (typeof op !== "string" || !CONTROL_OPS.includes(op)) {
          throw new ProtocolError(
            "not_allowed",
            `cloud.control forwards only ${CONTROL_OPS.join(", ")}`,
          );
        }
        const given = request.frame["params"] ?? {};
        if (given === null || typeof given !== "object" || Array.isArray(given)) {
          throw new ProtocolError("bad_request", "params must be an object");
        }
        const params = given as Record<string, unknown>;
        const { line } = params;
        const its =
          op === "line.contents" && isName(line)
            ? o.at(line)
            : hubOfProposal(params["proposal_id"]);
        const { file } = joinedIn(its.dir);
        if ((file.mode ?? "cloud") !== "lan") {
          throw new ProtocolError(
            "not_allowed",
            `${op} is a LAN hub's: this device is joined to a public cloud`,
          );
        }
        const channel = linked(its.channel);
        const t = now();
        forget(t);
        const id = params["proposal_id"];
        const connection = channel.connectionId?.() ?? null;
        if (ANSWERS.includes(op) && typeof id === "string") {
          const challenged = challenges.get(id);
          if (challenged !== undefined && challenged.connection !== connection) {
            challenges.delete(id);
            throw new ProtocolError(
              "bad_request",
              "the connection to the hub changed since the challenge: ask for a new one (proposal.challenge) and sign again",
            );
          }
        }
        // Looked at again as it is confirmed: a session may have made the line since it was asked.
        // Whoever confirms, the page too, comes through here; the hub cannot know.
        if (op === "proposal.confirm" && typeof id === "string") {
          const line = joining.has(id)
            ? (joining.get(id)?.line ?? null)
            : joinedBy(await ask(channel, "proposal.show", { proposal_id: id }), file.device_id);
          if (line !== null && o.lineHere?.(line) === true) {
            throw new ProtocolError(
              "bad_request",
              `not accepted: this computer has a line ${line} of its own since. Run it again to see what that means`,
              { line_here: true },
            );
          }
        }
        const result = await ask(channel, op, params);
        if (op === "invite.decline") o.invitesChanged?.(its.hub);
        if (typeof id === "string") {
          // Kept by the connection it was asked on: one that changed meanwhile has the hub's
          // nonce bound to the old one.
          if (op === "proposal.challenge") challenges.set(id, { connection, at: t });
          else if (ANSWERS.includes(op)) {
            challenges.delete(id);
            o.decided?.(id, (result as { state?: unknown } | null)?.state, its.hub);
          }
          if (op === "proposal.show") {
            joining.set(id, { line: joinedBy(result, file.device_id), at: t });
            const a = approvedBy(result);
            if (a === null) approving.delete(id);
            else approving.set(id, { ...a, at: t });
          } else if (op === "proposal.confirm") {
            const a = approving.get(id);
            const { state } = (result ?? {}) as { state?: unknown };
            if (a !== undefined && state === "confirmed") o.approved?.(id, a);
          }
        }
        return result;
      },
    ],
    [
      "cloud.propose",
      async ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "cloud.propose");
        const { kind, params } = request.frame;
        if (typeof kind !== "string")
          throw new ProtocolError("bad_request", "kind must be a string");
        // Rules change only through rules.push: the draft checked, with its base (4.14).
        if (kind === "line.rules") {
          throw new ProtocolError(
            "bad_request",
            "line.rules is submitted with rules.push (batolin rules push), not cloud.propose",
          );
        }
        if (!DEVICE_PROPOSAL_KINDS.includes(kind)) {
          throw new ProtocolError(
            "not_allowed",
            `a device may submit only ${DEVICE_PROPOSAL_KINDS.join(", ")}`,
          );
        }
        if (params === null || typeof params !== "object" || Array.isArray(params)) {
          throw new ProtocolError("bad_request", "params must be an object");
        }
        // Taking part again in a line being left (0035): only once the hub has the leave.
        if (kind === "device.lines" && o.leaving !== undefined) {
          // Any line being left in `lines`, whatever `base` says.
          const p = params as Record<string, unknown>;
          const back = (Array.isArray(p["lines"]) ? p["lines"] : []).find(
            (l) => typeof l === "string" && o.leaving?.(l) === true,
          );
          if (back !== undefined) {
            throw new ProtocolError(
              "bad_request",
              `this device is leaving ${String(back)}, and the hub does not have it yet: add it again once connected to the hub`,
            );
          }
        }
        const p = params as Record<string, unknown>;
        const its = hubOf(o, kind, p);
        const { file, key } = joinedIn(its.dir);
        if (kind === "invite.accept" && p["join"] === true) {
          const line = String(p["line"]);
          if (o.lineHere?.(line) === true) {
            throw new ProtocolError(
              "bad_request",
              `this computer has a line ${line} of its own, so it cannot take part in the one you are invited to`,
              { line_here: true },
            );
          }
        }
        // A line shared with the name and description the person was shown (0058): those, or none.
        const shown = request.frame["described"];
        const named = p["name"];
        if (shown !== undefined) {
          if (kind !== "line.create" || typeof shown !== "string" || typeof named !== "string") {
            throw new ProtocolError(
              "bad_request",
              "described goes with line.create: when the words shown were last changed",
            );
          }
          if (o.describedAt?.(named) !== shown) {
            throw new ProtocolError(
              "bad_request",
              `the name or description of ${named} changed since it was shown: nothing submitted, run it again`,
            );
          }
        }
        const channel = linked(its.channel);
        const lines = linesAsked(kind, p, file.device_id);
        if (lines.length > 0) o.asking?.lines(lines, its.hub);
        let made: Awaited<ReturnType<typeof submitProposal>>;
        try {
          made = await submitProposal(channel, file, key, kind, p, now());
        } catch (err) {
          // It may be with the hub all the same, and be confirmed: asked for still.
          const sent = err instanceof ProtocolError && err.extra["sent"] === true;
          if (lines.length > 0 && !sent) o.asking?.submitted(lines, null, its.hub);
          throw err;
        }
        const t = now();
        forget(t);
        submittedTo.set(made.proposal_id, { ...its, at: t });
        if (lines.length > 0) o.asking?.submitted(lines, made.proposal_id, its.hub);
        const line = p["line"];
        if (kind === "line.remove" && typeof line === "string") {
          o.removing?.(made.proposal_id, line);
        }
        if (shown !== undefined) o.shared?.(made.proposal_id, named as string, its.hub);
        return made;
      },
    ],
    [
      "collaborator.list",
      ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "collaborator.list");
        const given = request.frame["line"];
        if (given !== undefined && !isName(given)) {
          throw new ProtocolError("bad_request", "line must be a line name");
        }
        // Not given: the current line (an operator's connection is on it unless --line).
        const line = given ?? ("line" in caller ? caller.line : "default");
        const its = o.on(line) ?? o.unnamed();
        joinedIn(its.dir);
        const up = its.channel?.upstream?.() ?? upstreamIn(its.dir);
        const cached = o.lines?.get(line) ?? null;
        if (cached === null) {
          throw new ProtocolError(
            "not_found",
            `${line} is not a line on ${up} taken part in: it has no collaborators`,
          );
        }
        if (cached.pulledAt === null) {
          throw new ProtocolError("offline", `${line} has not been pulled from ${up} yet`);
        }
        return {
          line,
          // A cloud before collaborators says neither: the line is this device's user's.
          view: cached.view ?? "owner",
          owner: cached.owner,
          self: o.lines?.selfUserOn(line) ?? null,
          collaborators: cached.collaborators,
          stale: o.connected?.(line) !== true,
        };
      },
    ],
    [
      "cloud.proposal",
      async ({ caller, request }: RequestContext) => {
        operatorOnly(caller, "cloud.proposal");
        const id = request.frame["proposal_id"];
        if (typeof id !== "string" || !PROPOSAL_ID.test(id)) {
          throw new ProtocolError("bad_request", "proposal_id must be a proposal's id");
        }
        const its = hubOfProposal(id);
        const is = await proposalState(its.dir, its.channel, id);
        if (is.state !== "pending" && is.state !== "confirmed") o.asking?.ended(id);
        return is;
      },
    ],
    [
      // 4.14 cloud.devices: device.list (5.10) through the control channel, its reply as it is.
      "cloud.devices",
      async ({ caller }: RequestContext) => {
        operatorOnly(caller, "cloud.devices");
        const its = o.unnamed();
        joinedIn(its.dir);
        const r = await ask(linked(its.channel), "device.list", {});
        if (!Array.isArray(r)) {
          throw new ProtocolError("internal", "the cloud's reply to device.list is not a list");
        }
        return r;
      },
    ],
  ];
}
