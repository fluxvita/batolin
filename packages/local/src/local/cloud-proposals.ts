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

import { isErrorCode, ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { type CloudFile, readCloudFile } from "../cloud/cloud-file.ts";
import { proposalSubmission } from "../cloud/proofs.ts";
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
];

const PROPOSAL_STATES: readonly string[] = [
  "pending",
  "confirmed",
  "rejected",
  "expired",
  "failed",
  "cancelled",
];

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
    if (op === "proposal.submit" && err.extra["sent"] === true) {
      // It may have been created: submitting again could make a second one.
      throw new ProtocolError(
        "offline",
        `${err.message}. The proposal may have been submitted already: look on the cloud's ` +
          "pages before submitting it again",
        err.extra,
      );
    }
    throw new ProtocolError("offline", `this needs the cloud: ${err.message}`, err.extra);
  }
  if (reply["ok"] === true) {
    const result = reply["result"];
    return result !== null && typeof result === "object" ? (result as Record<string, unknown>) : {};
  }
  const error = (reply["error"] ?? {}) as Record<string, unknown>;
  const code = typeof error["code"] === "string" ? error["code"] : "internal";
  const message = typeof error["message"] === "string" ? error["message"] : code;
  if (isErrorCode(code) && code !== "internal") throw new ProtocolError(code, message);
  throw new ProtocolError("internal", `the cloud refused ${op}: ${code}: ${message}`, {
    cloud_code: code,
  });
}

export interface ProposalOptions {
  /** The checked data directory (cloud.json, the device key). */
  home: string;
  /** The control channel; null when this local process has no cloud link (not_found). */
  channel: ProposalChannel | null;
  now?: () => number;
  /** The cache of the lines on the cloud (collaborator.list); absent: no store. */
  lines?: Pick<CloudLines, "get" | "selfUser">;
  /** Whether the control channel is connected (collaborator.list's `stale`). */
  connected?: () => boolean;
}

export function operatorOnly(caller: Caller, op: string): void {
  if (caller.kind !== "operator") throw new ProtocolError("not_allowed", `${op} is for operators`);
}

/** The cloud this device joined and its key; not_found when it has not, or they are refused. */
export function joined(home: string): { file: CloudFile; key: DeviceKey } {
  const cloud = readCloudFile(home);
  if (cloud.kind === "absent") {
    throw new ProtocolError("not_found", "this device has not joined a cloud (no cloud.json)");
  }
  const key = readDeviceKey(home);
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
    throw new ProtocolError("not_found", "this local process has no connection to a cloud");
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
): Promise<{ proposal_id: string; confirm_url: string }> {
  const proposal = proposalSubmission(key, { kind, params, origin: file.origin, now });
  const r = await ask(channel, "proposal.submit", { proposal });
  const id = r["proposal_id"];
  const url = r["confirm_url"];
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

export function proposalHandlers(o: ProposalOptions): [string, RequestHandler][] {
  const now = o.now ?? Date.now;
  return [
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
        const { file, key } = joined(o.home);
        return submitProposal(
          linked(o.channel),
          file,
          key,
          kind,
          params as Record<string, unknown>,
          now(),
        );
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
        joined(o.home);
        const cached = o.lines?.get(line) ?? null;
        if (cached === null) {
          throw new ProtocolError(
            "not_found",
            `${line} is not a line on the cloud taken part in: it has no collaborators`,
          );
        }
        if (cached.pulledAt === null) {
          throw new ProtocolError("offline", `${line} has not been pulled from the cloud yet`);
        }
        return {
          line,
          // A cloud before collaborators says neither: the line is this device's user's.
          view: cached.view ?? "owner",
          owner: cached.owner,
          self: o.lines?.selfUser() ?? null,
          collaborators: cached.collaborators,
          stale: o.connected?.() !== true,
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
        joined(o.home);
        const r = await ask(linked(o.channel), "proposal.get", { proposal_id: id });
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
      },
    ],
  ];
}
