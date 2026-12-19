// batolin ui's decision inbox (4.13 "页面的接口", 5.11 "人在场"; decision record 0034): the
// proposals this device's account may decide and the joins waiting, on a LAN hub only (not_lan
// otherwise). The same flows as batolin confirm and batolin device approve, through cloud.control:
//
// - proposal.show gives the content's SHA-256 computed here (JCS), and the confirmation page
//   rendered here from the content (the changes that may give more than before apart, first);
// - proposal.confirm and proposal.reject take that hash back with the proof: the content is
//   fetched again and hashed again here, and when it is not the one shown (content_changed)
//   nothing is signed. A compromised hub, or the page mixing up two proposals, cannot change what
//   is signed: what is shown and what is signed are the same content;
// - the proof of presence is the passphrase of this device's confirm key (`{kind: "passphrase",
//   passphrase}`): used for that one request (unlocking the key, signing the hub's challenge),
//   never kept, never logged, never sent on. The local process never sees it.

import { createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import type { CommandContext } from "../cli/command.ts";
import { confirmPage, confirmSummary, wideningLines } from "../cli/confirm-page.ts";
import { type Control, decide, pendingContent } from "../cli/confirming.ts";
import { RequestError } from "../client.ts";
import { readCloudFile } from "../cloud/cloud-file.ts";
import { canonicalize } from "../hub/proposals/jcs.ts";

/** The inbox's requests (4.13): the page's names. */
export const INBOX_OPS: ReadonlySet<string> = new Set([
  "proposals.list",
  "proposal.show",
  "proposal.confirm",
  "proposal.reject",
  "joins.list",
  "join.claim",
  "join.reject",
]);

/** The proofs of presence taken (ui.info's `presence`). */
export const PRESENCE: readonly string[] = ["passphrase"];

const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;
const HASH = /^[A-Za-z0-9_-]{43}$/;

const bad = (message: string) => new RequestError({ code: "bad_request", message });

export interface UiInboxOptions {
  /** The data directory (cloud.json, the confirm key); null: none, so not on a LAN hub. */
  home: string | null;
  /** cloud.control through the local process: an operation's result. */
  control: Control;
}

export class UiInbox {
  private readonly o: UiInboxOptions;

  constructor(o: UiInboxOptions) {
    this.o = o;
  }

  async request(op: string, params: Record<string, unknown>): Promise<unknown> {
    const networkId = this.lan();
    switch (op) {
      case "proposals.list":
        return this.proposals();
      case "proposal.show":
        return this.show(params);
      case "proposal.confirm":
      case "proposal.reject":
        return this.decide(op === "proposal.confirm" ? "confirm" : "reject", params, networkId);
      case "joins.list":
        return this.joins();
      case "join.claim":
        return this.o.control("join.claim", { index: indexOf(params) });
      case "join.reject":
        return this.o.control("join.reject", { index: indexOf(params) });
      default:
        throw bad(`${op} is not an inbox request`);
    }
  }

  /** The LAN hub's network id; not_lan when this device is not on one. */
  private lan(): string {
    const c = this.o.home === null ? null : readCloudFile(this.o.home);
    if (c?.kind !== "present" || c.file.mode !== "lan" || !c.file.network_id) {
      throw new RequestError({
        code: "not_lan",
        message: "the decision inbox is a LAN hub's (on a public deployment, use its web page)",
      });
    }
    return c.file.network_id;
  }

  /** proposals.list: proposal.list's entries, their fields only. */
  private async proposals(): Promise<unknown[]> {
    const listed = await this.o.control("proposal.list");
    return (Array.isArray(listed) ? listed : []).map((p: Record<string, unknown>) => ({
      proposal_id: p["proposal_id"],
      kind: p["kind"],
      created: p["created"],
      expires_at: p["expires_at"],
      may_confirm: p["may_confirm"] === true,
    }));
  }

  /** joins.list: join.list's entries, their fields only. */
  private async joins(): Promise<unknown[]> {
    const listed = await this.o.control("join.list");
    return (Array.isArray(listed) ? listed : []).map((j: Record<string, unknown>) => ({
      index: j["index"],
      device_name: j["device_name"],
      address: j["address"],
      created: j["created"],
      rejoin: j["rejoin"] === true,
    }));
  }

  /**
   * proposal.show: the pending proposal's content checked to be its own, hashed here, and its
   * page rendered here; may_confirm from proposal.list (false: it may only be withdrawn).
   */
  private async show(params: Record<string, unknown>): Promise<unknown> {
    const id = proposalId(params);
    const content = await pendingContent(this.o.control, id, "show");
    const listed = (await this.proposals()) as { proposal_id: unknown; may_confirm: boolean }[];
    const widens = wideningLines(content);
    const shown = new Set(widens);
    return {
      proposal_id: id,
      kind: content["kind"],
      may_confirm: listed.find((p) => p.proposal_id === id)?.may_confirm === true,
      expires_at: content["exp"] ?? null,
      content_sha256: contentHash(content),
      page: {
        title: confirmSummary(content),
        widens,
        lines: confirmPage(content).filter((l) => !shown.has(l)),
      },
    };
  }

  /**
   * proposal.confirm or proposal.reject: the content fetched and hashed again here; when it is not
   * the one shown (`content_sha256`), content_changed and nothing signed. Then as batolin confirm:
   * the confirm key unlocked with the proof's passphrase, the hub's challenge signed and answered.
   */
  private async decide(
    kind: "confirm" | "reject",
    params: Record<string, unknown>,
    networkId: string,
  ): Promise<unknown> {
    const id = proposalId(params);
    const given = params["content_sha256"];
    if (typeof given !== "string" || !HASH.test(given)) {
      throw bad("content_sha256 must be the hash proposal.show gave");
    }
    const passphrase = passphraseOf(params["proof"]);
    const content = await pendingContent(this.o.control, id, kind);
    if (contentHash(content) !== given) {
      throw new RequestError({
        code: "content_changed",
        message: "the proposal's content is not the one shown: nothing signed; show it again",
      });
    }
    const quiet = {
      stderr: new PassThrough().resume(),
    } as unknown as CommandContext;
    const decided = await decide(
      quiet,
      { home: this.o.home as string, networkId, control: this.o.control },
      { id, content, kind, passphraseFile: undefined, passphrase: async () => passphrase },
    );
    if (decided === null) throw bad("no passphrase: nothing sent");
    return {
      state: decided["state"],
      ...(decided["confirm_by"] === undefined ? {} : { confirm_by: decided["confirm_by"] }),
    };
  }
}

/** The content's SHA-256 in base64url, computed here (JCS): what is signed. */
export function contentHash(content: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalize(content)).digest("base64url");
}

function proposalId(params: Record<string, unknown>): string {
  const id = params["proposal_id"];
  if (typeof id !== "string" || !PROPOSAL_ID.test(id)) {
    throw bad("proposal_id must be a proposal's id (22 base64url characters)");
  }
  return id;
}

function indexOf(params: Record<string, unknown>): number {
  const index = params["index"];
  if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
    throw bad("index must be a join's index from joins.list");
  }
  return index;
}

/** The proof of presence: `{kind: "passphrase", passphrase}` (PRESENCE). */
function passphraseOf(proof: unknown): string {
  const p = proof as { kind?: unknown; passphrase?: unknown } | null;
  if (typeof p !== "object" || p === null || p.kind !== "passphrase") {
    throw bad(`proof must be one of ${PRESENCE.join(", ")}: {"kind": "passphrase", "passphrase"}`);
  }
  if (typeof p.passphrase !== "string" || p.passphrase === "") {
    throw bad("proof.passphrase must be the confirm key's passphrase");
  }
  return p.passphrase;
}
