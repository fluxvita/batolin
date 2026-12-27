// Confirming proposals on a LAN hub's devices (5.11 "人在场", "控制通道里多出来的操作"): the
// control channel's proposal.list, proposal.show, proposal.challenge, proposal.confirm and
// proposal.reject. A public deployment confirms on its web pages with a passkey; a LAN hub with
// the confirm key on a person's device. The proposals' state machine is the same (5.10): this
// checks who confirms and with what, then hands the proposal to it.
//
// proposal.confirm and proposal.reject are taken in 5.11's order: the key is the one in force of
// the device this connection was identified as, not revoked; that device's account is the one
// that may confirm the proposal now (not_allowed otherwise); the nonce is this connection's for
// this proposal, unexpired and unused (bad_request); the signature is over 5.11's preimage, made
// here from the content as stored (JCS) and this hub's network id (bad_credential). Nonces live
// in memory only, bound to the connection: a reconnection, or a restart, asks for a new one.

import { createHash, randomBytes, verify } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { quoted } from "../../names.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";
import { b64url, publicKey } from "../jws.ts";
import { canonicalize } from "../proposals/jcs.ts";
import {
  type HandoverParams,
  joiningDevice,
  type Proposals,
  type StoredProposal,
} from "../proposals/proposals.ts";
import { currentConfirmKey } from "./confirm-keys.ts";
import { type ConfirmKind, confirmationPreimage } from "./confirm-preimage.ts";

/** A challenge's nonce: 32 bytes, 5 minutes (5.11's initial values). */
const NONCE_BYTES = 32;
export const CHALLENGE_MS = 5 * 60_000;

/** A proposal id as proposals makes them. */
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

export const CONFIRMING_OPS: ReadonlySet<string> = new Set([
  "proposal.list",
  "proposal.show",
  "proposal.challenge",
  "proposal.confirm",
  "proposal.reject",
]);

/**
 * hub.handover's two confirmations (5.11 "移交中枢", handover.ts): who confirms now, the first
 * recorded, the proposals the target's account is to confirm second.
 */
export interface HandoverConfirmations {
  confirmer(proposalId: string, initiatorUser: string): { user: string; first: boolean } | null;
  confirmFirst(proposalId: string, params: HandoverParams): void;
  /** Rejected while staged (withdrawn, or not taken): the staged record goes. */
  withdrawn(proposalId: string): void;
  awaiting(user: string): string[];
}

export interface ConfirmingOptions {
  db: DatabaseSync;
  proposals: Proposals;
  /** This hub's network id (hub.json), in the preimage it checks. */
  networkId: string;
  /** hub.handover's staged confirmations; without them it is confirmed as any other. */
  handover?: HandoverConfirmations;
  /** A hub.rekey confirmed, once its reply is on its way (rekey.ts). */
  rekeyed?: (proposalId: string) => void;
  now?: () => number;
}

interface Challenge {
  nonce: string;
  expires: number;
}

const notFound = (id: unknown) =>
  new ProtocolError("not_found", `no proposal ${typeof id === "string" ? id : ""} to act on`);

export class Confirming implements LanOps {
  readonly ops = CONFIRMING_OPS;
  private readonly o: ConfirmingOptions;
  private readonly now: () => number;
  /** Per connection: the challenge given for each proposal, until used, replaced or expired. */
  private readonly challenges = new WeakMap<DeviceConnection, Map<string, Challenge>>();

  constructor(o: ConfirmingOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  handle(c: DeviceConnection, op: string, p: Record<string, unknown>): unknown {
    switch (op) {
      case "proposal.list":
        return this.list(c);
      case "proposal.show":
        return this.show(c, p["proposal_id"]);
      case "proposal.challenge":
        return this.challenge(c, p["proposal_id"]);
      case "proposal.confirm":
        return this.decide(c, "confirm", p);
      case "proposal.reject":
        return this.decide(c, "reject", p);
      default:
        throw new ProtocolError("unknown_op", `unknown request ${JSON.stringify(op)}`);
    }
  }

  closed(c: DeviceConnection): void {
    this.challenges.delete(c);
  }

  /**
   * The proposal connection `c`'s account may decide now (`kind`: a confirmation or a
   * rejection; neither said, either), or null: its own pending proposal, but for a hub.handover:
   * the administrator (its initiator) first, then the target's account, never the other way
   * round nor one for the other. Its second confirmation comes from the target device itself
   * (the one that then takes the hub over); the target's account may turn it down from any of its
   * devices. Once the administrator has confirmed, until the target confirms, the administrator
   * may still reject it (5.11 "撤回": withdraw it), never confirm it again. An invite.accept with
   * which a device joins the line is confirmed on that device alone (joiningDevice), and may be
   * rejected on any of the account's.
   */
  private decidable(
    c: Pick<DeviceConnection, "user" | "device">,
    id: string,
    kind?: ConfirmKind,
  ): StoredProposal | null {
    const user = c.user;
    const p = this.o.proposals.get(id);
    if (p !== null && p.content.kind === "hub.handover" && this.o.handover !== undefined) {
      // Who made it as the hub recorded it (the content names them by their stable identifier).
      const initiator = p.userId;
      const who = this.o.handover.confirmer(id, initiator);
      if (who === null) return null;
      const first = who.first && who.user === user;
      const target = (p.content.params as { device?: unknown }).device;
      const second = !who.first && who.user === user && (kind !== "confirm" || c.device === target);
      const withdrawing = !who.first && user === initiator && kind !== "confirm";
      if (!first && !second && !withdrawing) return null;
      return this.o.proposals.confirmable(initiator, id);
    }
    const joining = p === null ? null : joiningDevice(p.content);
    if (kind === "confirm" && joining !== null && joining.device !== c.device) return null;
    return this.o.proposals.confirmable(user, id);
  }

  /** The proposals the caller's account may confirm now: pending, theirs, not expired. */
  private list(c: DeviceConnection): Record<string, unknown>[] {
    // user_id: the column Proposals.confirmerOf reads; changing one changes the other. Each row
    // is then checked by decidable (through confirmable).
    const rows = this.o.db
      .prepare(
        "SELECT id FROM proposals WHERE user_id = ? AND state = 'pending' AND expires > ? ORDER BY created",
      )
      .all(c.user, this.now()) as { id: string }[];
    const ids = [...rows.map((r) => r.id), ...(this.o.handover?.awaiting(c.user) ?? [])];
    return [...new Set(ids)]
      .map((id) => this.decidable(c, id))
      .filter((p): p is StoredProposal => p !== null)
      .map((p) => ({
        proposal_id: p.id,
        kind: p.content.kind,
        // Unix milliseconds, as the channel's other times; the content's are seconds (5.11).
        created: p.content.created * 1000,
        expires_at: p.expires,
        // Whether the caller may confirm it now; listed all the same when it may only reject it
        // (a staged hand-over its administrator may withdraw, 5.11).
        may_confirm: this.decidable(c, p.id, "confirm") !== null,
      }));
  }

  /**
   * The proposal, for its confirmation page's contents (5.10 "确认页") and its content itself:
   * to the account that may confirm it, or the device that submitted it; not_found otherwise.
   */
  private show(c: DeviceConnection, id: unknown): Record<string, unknown> {
    if (typeof id !== "string" || !PROPOSAL_ID.test(id)) throw notFound(id);
    const p = this.o.proposals.get(id);
    if (p === null) throw notFound(id);
    const mine = this.o.proposals.viewable(c.user, id) ?? this.decidable(c, id);
    const submitted = p.initiatorDevice === c.device;
    // A hand-over's target device sees it in any state (5.11 "放弃接手": whether it unfroze).
    const target =
      p.content.kind === "hub.handover" &&
      (p.content.params as { device?: unknown }).device === c.device;
    if (mine === null && !submitted && !target) throw notFound(id);
    const seen = mine ?? p;
    return {
      proposal_id: id,
      kind: seen.content.kind,
      state: seen.state,
      ...(seen.reason === null ? {} : { reason: seen.reason }),
      expires_at: seen.expires,
      content: seen.content,
    };
  }

  /** A nonce bound to this proposal and this connection; an earlier one for both void. */
  private challenge(c: DeviceConnection, id: unknown): Record<string, unknown> {
    if (typeof id !== "string" || !PROPOSAL_ID.test(id)) throw notFound(id);
    if (this.decidable(c, id) === null) throw notFound(id);
    const nonce = randomBytes(NONCE_BYTES).toString("base64url");
    let mine = this.challenges.get(c);
    if (mine === undefined) {
      mine = new Map();
      this.challenges.set(c, mine);
    }
    mine.set(id, { nonce, expires: this.now() + CHALLENGE_MS });
    return { nonce, expires_in: Math.floor(CHALLENGE_MS / 1000) };
  }

  /** proposal.confirm or proposal.reject, checked in 5.11's order. */
  private decide(
    c: DeviceConnection,
    kind: ConfirmKind,
    p: Record<string, unknown>,
  ): Record<string, unknown> {
    const id = p["proposal_id"];
    const nonce = p["nonce"];
    const signature = p["signature"];
    if (typeof id !== "string" || !PROPOSAL_ID.test(id)) throw notFound(id);
    if (typeof nonce !== "string" || typeof signature !== "string") {
      throw new ProtocolError("bad_request", "nonce and signature are base64url strings");
    }
    // The key: the one in force of the device this connection is, which is not revoked.
    const live = this.o.db.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(c.device) as
      | { revoked_at: string | null }
      | undefined;
    const key =
      live === undefined || live.revoked_at !== null
        ? null
        : currentConfirmKey(this.o.db, c.device);
    if (key === null) {
      throw new ProtocolError("not_allowed", "this device has no confirm key in force");
    }
    // Its account must be the one that may decide this proposal so now.
    const proposal = this.decidable(c, id, kind);
    if (proposal === null) {
      const there = this.decidable(c, id);
      const joining = there === null ? null : joiningDevice(there.content);
      if (joining !== null) {
        throw new ProtocolError(
          "not_allowed",
          `confirm this on ${quoted(joining.name)}, the computer that is to take part: batolin confirm ${id} there`,
        );
      }
      throw new ProtocolError("not_allowed", `this device's account may not decide ${id} now`);
    }
    // The nonce: this connection's for this proposal, unexpired, used once (either way).
    const mine = this.challenges.get(c);
    const given = mine?.get(id);
    if (given === undefined || given.nonce !== nonce || given.expires <= this.now()) {
      throw new ProtocolError(
        "bad_request",
        "the nonce is not this connection's for this proposal, or has expired: ask for a new one",
      );
    }
    mine?.delete(id);
    // The signature over 5.11's preimage, made here from the content as stored and this hub's id.
    const hash = createHash("sha256").update(canonicalize(proposal.content)).digest();
    let ok = false;
    try {
      const sig = b64url(signature);
      ok =
        sig.length === 64 &&
        verify(
          "sha256",
          confirmationPreimage(kind, this.o.networkId, hash, nonce),
          { key: publicKey(key.jwk).key, dsaEncoding: "ieee-p1363" },
          sig,
        );
    } catch {
      ok = false;
    }
    if (!ok) throw new ProtocolError("bad_credential", "the signature does not verify");
    // hub.handover: decided on its initiator's behalf once this account's turn is checked; the
    // administrator's confirmation only recorded, the target's account's carrying it out.
    const owner = proposal.userId;
    if (proposal.content.kind === "hub.handover" && this.o.handover !== undefined) {
      const who = this.o.handover.confirmer(id, owner);
      if (kind === "confirm" && who?.first === true) {
        this.o.handover.confirmFirst(id, proposal.content.params);
        // Who confirms next (5.11 confirm_by): the target device itself, of the target's account.
        const target = this.o.db
          .prepare(
            `SELECT d.name, a.name AS account FROM devices d
             JOIN lan_accounts a ON a.user_id = d.user WHERE d.id = ?`,
          )
          .get(proposal.content.params.device) as { name: string; account: string } | undefined;
        return target === undefined
          ? { state: "pending" }
          : {
              state: "pending",
              confirm_by: { account: `lan:${target.account}`, device_name: target.name },
            };
      }
    }
    const as = proposal.content.kind === "hub.handover" ? owner : c.user;
    if (kind === "reject") {
      // A staged hand-over withdrawn or not taken: its staged record goes with it, in the one
      // transaction (never a rejected proposal with a staged record left, nor the other way).
      let rejected = false;
      this.o.db.exec("BEGIN IMMEDIATE");
      try {
        rejected = this.o.proposals.reject(as, id);
        if (rejected && proposal.content.kind === "hub.handover") this.o.handover?.withdrawn(id);
        this.o.db.exec("COMMIT");
      } catch (err) {
        if (this.o.db.isTransaction) this.o.db.exec("ROLLBACK");
        throw err;
      }
      return { state: rejected ? "rejected" : "not_pending" };
    }
    // The device it is confirmed on, by its name: notices' `by` (5.11).
    const on = this.o.db.prepare("SELECT name FROM devices WHERE id = ?").get(c.device) as
      | { name: string }
      | undefined;
    const r = this.o.proposals.confirm(as, id, on?.name ?? null);
    if (r.ok && proposal.content.kind === "hub.rekey") {
      // After this reply is out.
      setImmediate(() => this.o.rekeyed?.(id));
    }
    if (r.ok) {
      // A pairing or reset code goes to who confirmed, in this reply alone (5.11): nothing else says it.
      return {
        state: "confirmed",
        ...(r.pair_code === undefined ? {} : { pair_code: r.pair_code }),
        ...(r.reset_code === undefined ? {} : { reset_code: r.reset_code }),
        // What went with an account (5.11 "删除账号"): it may be more than the page showed.
        ...(r.removed === undefined ? {} : { removed: r.removed }),
      };
    }
    return r.state === "failed" ? { state: "failed", reason: r.reason } : { state: "not_pending" };
  }
}
