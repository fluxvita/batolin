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
//   passphrase}`; another kind: bad_proof): used for that one request, unlocking the key under
//   the guardrails of Presence (one process-wide), and the hub's challenge signed as batolin
//   confirm signs it (answerChallenge). Never kept, never logged, never sent on; the local process
//   never sees it.
// - what the hub lists that someone else wrote (a joining device's name and address, a kind) is
//   given with its control characters replaced (visible), as the command line shows it.
// - hub.accept is batolin hub accept's: the second confirmation of a hand-over of the hub to this
//   very device (as proposal.confirm, and only of that kind and target), then the local process's
//   hub.accept, listening on one of hub.addresses (the candidates hub start chooses among).

import { createHash } from "node:crypto";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { confirmPage, confirmSummary, proposalWhat, wideningLines } from "../cli/confirm-page.ts";
import {
  answerChallenge,
  type Control,
  LISTED_MAX,
  listedContent,
  pendingContent,
  refuseHandoverHere,
  refuseUnknown,
} from "../cli/confirming.ts";
import { oldHubWithin, onceConnected } from "../cli/hub-connection.ts";
import { visible } from "../cli/picker.ts";
import { RequestError } from "../client.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { type Candidate, candidates, DEFAULT_PORT } from "../hub/lan/addresses.ts";
import { canonicalize } from "../hub/proposals/jcs.ts";
import type { Presence } from "./presence.ts";

/** The inbox's requests (4.13): the page's names. */
export const INBOX_OPS: ReadonlySet<string> = new Set([
  "proposals.list",
  "proposal.show",
  "proposal.confirm",
  "proposal.reject",
  "joins.list",
  "join.claim",
  "join.reject",
  "hub.addresses",
  "hub.accept",
]);

/** The proofs of presence taken (ui.info's `presence`). */
export const PRESENCE: readonly string[] = ["passphrase"];

/**
 * The page's other words are English only so far: this one's too, wherever batolin ui was started
 * from (decision 0054). One for all that is drawn of a proposal: what is listed apart is told from
 * the rest by its lines being the same.
 */
const LANGUAGE = "en";

const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;
const HASH = /^[A-Za-z0-9_-]{43}$/;

const bad = (message: string) => new RequestError({ code: "bad_request", message });

export interface UiInboxOptions {
  /** The data directory (cloud.json, the confirm key); null: none, so not on a LAN hub. */
  home: string | null;
  /** cloud.control through the local process: an operation's result. */
  control: Control;
  /** The process's proof-of-presence guardrails (one for the whole batolin ui). */
  presence: Presence;
  /** What each proposal listed does, by its id: the process's too, so each is asked for once. */
  titles?: Map<string, string>;
  /** The page's session the request came in (its wrong passphrases are counted by it). */
  session: string;
  /** A request to the local process itself (hub.accept, local.status). */
  local: (op: string, params: Record<string, unknown>) => Promise<unknown>;
  /** This machine's interfaces (os.networkInterfaces); tests give their own. */
  interfaces?: () => Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;
  /** Why an address and port cannot be listened on now, or null (listenProblemNow). */
  probe: (address: string, port: number) => Promise<string | null>;
}

/** Nobody is let in from the page: it has no place yet where their check code is compared. */
const inTerminal = () =>
  new RequestError({
    code: "not_allowed",
    message:
      "somebody is let in in a terminal, where their check code is compared: batolin invite admit",
  });

const isAdmission = (v: unknown): v is { name: unknown; line: unknown } =>
  typeof v === "object" && v !== null;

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
        return this.claim(indexOf(params));
      case "join.reject":
        return this.o.control("join.reject", { index: indexOf(params) });
      case "hub.addresses":
        return this.addresses().map((c) => ({
          address: `${c.address}:${DEFAULT_PORT}`,
          interface: c.interface,
        }));
      case "hub.accept":
        return this.accept(params, networkId);
      default:
        throw bad(`${op} is not an inbox request`);
    }
  }

  /** The LAN hub's network id; not_lan when this device is not on one. */
  private lan(): string {
    const c = this.o.home === null ? null : theRegistration(this.o.home).cloud;
    if (c?.kind !== "present" || c.file.mode !== "lan" || !c.file.network_id) {
      throw new RequestError({
        code: "not_lan",
        message: "the decision inbox is a LAN hub's (on a public deployment, use its web page)",
      });
    }
    return c.file.network_id;
  }

  /** The private addresses hub start chooses among (hub.addresses). */
  private addresses(): Candidate[] {
    return candidates((this.o.interfaces ?? networkInterfaces)());
  }

  /**
   * hub.accept (4.13, as batolin hub accept): `listen` one of hub.addresses' (none given: the only
   * one); the same-user consequence acknowledged when it applies (`same_user`); the local process
   * asked first (`check`). A hand-over under way for this proposal goes on without confirming
   * again; otherwise the content checked to be a hand-over of the hub to this very device and the
   * one shown, the port probed free, the second confirmation signed. Then the local process's
   * hub.accept.
   */
  private async accept(params: Record<string, unknown>, networkId: string): Promise<unknown> {
    const id = proposalId(params);
    const given = hashOf(params);
    const passphrase = passphraseOf(params["proof"]);
    const found = this.addresses();
    const listen = params["listen"];
    const pick =
      listen === undefined
        ? found.length === 1
          ? found[0]
          : undefined
        : found.find((c) => `${c.address}:${DEFAULT_PORT}` === listen);
    if (pick === undefined) {
      throw bad(
        listen === undefined
          ? `listen must be one of hub.addresses (${found.length} of them)`
          : "listen must be one of hub.addresses' addresses",
      );
    }
    if (params["same_user"] !== undefined && params["same_user"] !== true) {
      throw bad("same_user is true or absent");
    }
    if (params["same_user"] !== true && (await this.attachedToHost())) {
      throw new RequestError({
        code: "not_allowed",
        message:
          "the hub's data will be in this user's data directory, and this user's sessions (attached to a host account) can change it directly: give same_user once the person has seen this",
      });
    }
    const me = this.deviceId();
    const { under_way: under } = (await this.o.local("hub.accept", {
      check: true,
      proposal_id: id,
    })) as { under_way: { proposal_id: string; stage: string } | null };
    // Gone on with only for this very proposal (the local process checks it too).
    if (under !== null && under.proposal_id !== id) {
      throw new RequestError({
        code: "not_allowed",
        message: "a hand-over of another proposal is under way here: nothing sent",
      });
    }
    // The connection just gone: waited for, as batolin hub accept does, not said at once.
    if (under !== null) await oldHubWithin(this.o.local, under);
    if (under === null) {
      const control: Control = (operation, p) =>
        onceConnected(this.o.local, () => this.o.control(operation, p));
      const content = await pendingContent(control, id, "confirm", LANGUAGE);
      // Only a hand-over of the hub to this very device: anything else refused, nothing sent.
      const refused =
        content["kind"] !== "hub.handover"
          ? "not a hand-over of the hub"
          : (content["params"] as { device?: unknown } | undefined)?.device !== me
            ? "a hand-over to another device than this one"
            : null;
      if (refused !== null) {
        throw new RequestError({ code: "not_allowed", message: `${refused}: nothing sent` });
      }
      changed(content, given);
      // Free now: once confirmed, the old hub freezes; a port taken is said, nothing done.
      const busy = await this.o.probe(pick.address, DEFAULT_PORT);
      if (busy !== null) {
        throw new RequestError({ code: "not_allowed", message: `${busy}: nothing sent` });
      }
      const decided = await this.signed(id, content, "confirm", passphrase, networkId, control);
      if (decided["state"] !== "confirmed") {
        throw new RequestError({
          code: "not_allowed",
          message: `the hand-over is ${String(decided["state"])}: not taken over`,
        });
      }
    }
    const r = (await this.o.local("hub.accept", {
      proposal_id: id,
      listen: {
        address: pick.address,
        explicit: false,
        interface: pick.interface,
        network: pick.network,
        gateway: null,
      },
      port: DEFAULT_PORT,
    })) as { address: unknown; fingerprint: unknown; epoch: unknown };
    return { address: r.address, fingerprint: r.fingerprint, epoch: r.epoch };
  }

  /** As hub start asks it: a host account configured, or nothing known (taken as attached). */
  private async attachedToHost(): Promise<boolean> {
    try {
      const s = (await this.o.local("local.status", {})) as { configured_accounts?: unknown };
      return !Array.isArray(s.configured_accounts) || s.configured_accounts.length > 0;
    } catch {
      return true;
    }
  }

  private deviceId(): string {
    const c = theRegistration(this.o.home as string).cloud;
    return c.kind === "present" ? c.file.device_id : "";
  }

  /** proposals.list: proposal.list's entries, their fields only, each with what it does. */
  private async proposals(): Promise<unknown[]> {
    const listed = await this.listed();
    const titles = this.o.titles ?? new Map<string, string>();
    for (const id of titles.keys()) {
      if (!listed.some((p) => p.proposal_id === id)) titles.delete(id);
    }
    const unknown = listed
      .map((p) => p.proposal_id)
      .filter((id): id is string => typeof id === "string" && PROPOSAL_ID.test(id))
      .filter((id) => !titles.has(id));
    await Promise.all(
      unknown.slice(0, LISTED_MAX).map(async (id) => {
        // A proposal's content does not change. What is signed is fetched again all the same. One
        // not to be had now is listed by its kind: the list is there without it.
        const content = await listedContent(this.o.control, id, "show", LANGUAGE);
        if (content !== null) titles.set(id, proposalWhat(content, LANGUAGE));
      }),
    );
    return listed.map((p) => {
      const title = titles.get(String(p.proposal_id));
      return title === undefined ? p : { ...p, title };
    });
  }

  private async listed() {
    const listed = await this.o.control("proposal.list");
    return (Array.isArray(listed) ? listed : []).map((p: Record<string, unknown>) => ({
      proposal_id: shown(p["proposal_id"]),
      kind: shown(p["kind"]),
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
      device_name: shown(j["device_name"]),
      address: shown(j["address"]),
      created: j["created"],
      rejoin: j["rejoin"] === true,
      // Somebody else's, who asked with an invitation: let in in a terminal (claim, below).
      ...(isAdmission(j["admission"])
        ? { admission: { name: shown(j["admission"].name), line: shown(j["admission"].line) } }
        : {}),
    }));
  }

  /** join.claim of a computer of one's own; never of somebody's who asked with an invitation. */
  private async claim(index: number): Promise<unknown> {
    const listed = await this.o.control("join.list");
    const its = (Array.isArray(listed) ? listed : []).find(
      (j: Record<string, unknown>) => j["index"] === index,
    ) as Record<string, unknown> | undefined;
    if (its !== undefined && its["admission"] !== undefined) throw inTerminal();
    return this.o.control("join.claim", { index });
  }

  /**
   * proposal.show: the pending proposal's content checked to be its own, hashed here, and its
   * page rendered here; may_confirm from proposal.list (false: it may only be withdrawn).
   */
  private async show(params: Record<string, unknown>): Promise<unknown> {
    const id = proposalId(params);
    const content = await pendingContent(this.o.control, id, "show", LANGUAGE);
    const listed = await this.listed();
    const widens = wideningLines(content, LANGUAGE);
    const apart = new Set(widens);
    return {
      proposal_id: id,
      kind: shown(content["kind"]),
      may_confirm: listed.find((p) => p.proposal_id === id)?.may_confirm === true,
      target_here: this.targetHere(content),
      rejoin: this.rejoinOf(content),
      expires_at: content["exp"] ?? null,
      content_sha256: contentHash(content),
      page: {
        title: confirmSummary(content, LANGUAGE),
        widens,
        // Its first is what the title says.
        lines: confirmPage(content, LANGUAGE)
          .slice(1)
          .filter((l) => !apart.has(l)),
      },
    };
  }

  /**
   * hub.handover: whether its target is this device, which confirms by hub.accept (another by
   * proposal.confirm, 5.11); null for another kind (4.13 `target_here`).
   */
  private targetHere(content: Record<string, unknown>): boolean | null {
    if (content["kind"] !== "hub.handover") return null;
    return (content["params"] as { device?: unknown } | undefined)?.device === this.deviceId();
  }

  /**
   * device.approve: whether it is a rejoin of an existing device (5.11), rather than a new
   * computer joining; null for another kind (4.13 `rejoin`).
   */
  private rejoinOf(content: Record<string, unknown>): boolean | null {
    if (content["kind"] !== "device.approve") return null;
    return (content["params"] as { rejoin?: unknown } | null | undefined)?.rejoin === true;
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
    const given = hashOf(params);
    const passphrase = passphraseOf(params["proof"]);
    const content = await pendingContent(this.o.control, id, kind, LANGUAGE);
    if (kind === "confirm") refuseHandoverHere(content, this.deviceId(), "hub.accept", LANGUAGE);
    // Its code is in the answer alone (5.11), which the page has no place to show yet.
    if (
      kind === "confirm" &&
      (content["kind"] === "user.add" || content["kind"] === "user.reset")
    ) {
      throw new RequestError({
        code: "not_allowed",
        message:
          "an account is added or reset in a terminal, where its code is shown: batolin confirm",
      });
    }
    // Letting somebody in is comparing the check code they read out: the page does not ask it yet.
    if (kind === "confirm" && content["kind"] === "user.admit") {
      throw inTerminal();
    }
    if (kind === "confirm") refuseUnknown(content, LANGUAGE);
    changed(content, given);
    const decided = await this.signed(id, content, kind, passphrase, networkId);
    return {
      state: decided["state"],
      ...(decided["confirm_by"] === undefined ? {} : { confirm_by: decided["confirm_by"] }),
    };
  }

  /**
   * As batolin confirm: the confirm key unlocked under Presence's guardrails for this session,
   * the hub's challenge signed over the content's hash (computed here) and answered.
   */
  private async signed(
    id: string,
    content: Record<string, unknown>,
    kind: "confirm" | "reject",
    passphrase: string,
    networkId: string,
    control: Control = this.o.control,
  ): Promise<Record<string, unknown>> {
    const key = await this.o.presence.unlock(
      this.o.session,
      theRegistration(this.o.home as string).dir,
      passphrase,
    );
    const hash = createHash("sha256").update(canonicalize(content)).digest();
    return answerChallenge({ networkId, control }, { id, kind, hash, key, language: LANGUAGE });
  }
}

/** The content's SHA-256 in base64url, computed here (JCS): what is signed. */
export function contentHash(content: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalize(content)).digest("base64url");
}

function hashOf(params: Record<string, unknown>): string {
  const given = params["content_sha256"];
  if (typeof given !== "string" || !HASH.test(given)) {
    throw bad("content_sha256 must be the hash proposal.show gave");
  }
  return given;
}

/** content_changed when `content` is not the one shown (its hash `given`): nothing signed. */
function changed(content: Record<string, unknown>, given: string): void {
  if (contentHash(content) !== given) {
    throw new RequestError({
      code: "content_changed",
      message: "the proposal's content is not the one shown: nothing signed; show it again",
    });
  }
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

/** The proof of presence: `{kind: "passphrase", passphrase}` (PRESENCE); else bad_proof. */
function passphraseOf(proof: unknown): string {
  const p = proof as { kind?: unknown; passphrase?: unknown } | null;
  if (
    typeof p !== "object" ||
    p === null ||
    !PRESENCE.includes(p.kind as string) ||
    typeof p.passphrase !== "string"
  ) {
    throw new RequestError({
      code: "bad_proof",
      message: `proof must be one of the kinds ui.info gives (${PRESENCE.join(", ")}): {"kind": "passphrase", "passphrase"}`,
    });
  }
  return p.passphrase;
}

/** A string someone else wrote, its control characters replaced; anything else as it is. */
function shown(v: unknown): unknown {
  return typeof v === "string" ? visible(v) : v;
}
