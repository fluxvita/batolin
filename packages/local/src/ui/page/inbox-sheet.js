// 0034 Decision Inbox confirmation sheet (spec §4.13, `packages/local/src/ui/inbox.ts`):
//   - Opening a proposal ALWAYS calls `proposal.show` and renders `page.title`, `page.widens`
//     (highlighted first), and `page.lines` exclusively from that response.
//   - Submitting `proposal.confirm`, `proposal.reject`, or `hub.accept` sends the exact
//     `content_sha256` returned by `proposal.show` and a passphrase proof (`type="password"`,
//     `autocomplete="off"`, cleared immediately after the request).
//   - On `content_changed`, informs the operator and re-fetches `proposal.show`.
//   - Claiming a pending join calls `join.claim`, then passes its returned `proposal_id` to
//     `proposal.show` so the hub's real verification code is shown for device comparison.
//   - Zero synthetic IDs, hashes, or verification codes; zero demo bypasses.
// Pure DOM nodes only; 100% CSP safe.

import { WRITE_FROM_DETAILS_MESSAGE } from "./capabilities.js";
import { hostCapabilities, isForeignSeat } from "./graph.js";
import { iconEl } from "./icons.js";
import { hideOverlaySurface, showOverlaySurface } from "./motion.js";
import { quoted, textElement, visible } from "./text.js";
import { formatExpiryShort, parseTimestampMs } from "./threads.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * Security-critical answers for approving a new computer (Issue #1132 / #1131).
 * Kept verbatim from `packages/local/src/cli/words/device-approve.ts`; the third option
 * (`"no"`) MUST be selected initially and only `"mine"` unlocks passphrase + approval.
 */
export const DEVICE_APPROVE_OWNER_OPTIONS = Object.freeze([
  Object.freeze({ value: /** @type {const} */ ("mine"), label: "The same, and it is mine" }),
  Object.freeze({ value: /** @type {const} */ ("theirs"), label: "It is somebody else's" }),
  Object.freeze({
    value: /** @type {const} */ ("no"),
    label: "It is not the same, or I am not adding a computer",
  }),
]);

export const DEVICE_APPROVE_SOMEBODY_ELSE_NOTE =
  "Not approved. To let somebody else in, the hub's administrator (you, it may be) runs: batolin hub user add <name>, and gives them the pairing code";

/**
 * Proposal kinds this version knows how to display and confirm on the page
 * (kept in lockstep with `packages/local/src/cli/confirm-page.ts` minus terminal-only kinds).
 * Any kind outside this set and `TERMINAL_ONLY_PROPOSAL_KINDS` is treated as unknown from a
 * newer hub: shown and rejectable, never offered Confirm or a confirm passphrase (#1304).
 * @type {ReadonlySet<string>}
 */
export const UI_CONFIRMABLE_PROPOSAL_KINDS = new Set([
  "device.approve",
  "device.rejoin",
  "device.revoke",
  "device.lines",
  "hub.handover",
  "hub.rekey",
  "user.remove",
  "invite.create",
  "invite.open",
  "invite.accept",
  "invite.revoke",
  "collaborator.remove",
  "line.create",
  "line.rules",
  "line.remove",
]);

/**
 * Known proposal kinds that the UI process refuses to confirm (`not_allowed`) because confirming
 * them requires a terminal flow (comparing a check code or reading a one-time pairing/reset code).
 * Rejecting them on the page remains allowed (#1304).
 * @type {ReadonlyMap<string, { reason: "admit" | "account", command: string, summary: string }>}
 */
export const TERMINAL_ONLY_PROPOSAL_KINDS = new Map([
  [
    "user.admit",
    {
      reason: "admit",
      command: "batolin invite admit",
      summary:
        "Letting somebody in happens in a terminal, where their check code is compared: batolin invite admit",
    },
  ],
  [
    "user.add",
    {
      reason: "account",
      command: "batolin confirm",
      summary:
        "Adding an account happens in a terminal, where its pairing code is shown: batolin confirm",
    },
  ],
  [
    "user.reset",
    {
      reason: "account",
      command: "batolin confirm",
      summary:
        "Resetting an account happens in a terminal, where its code is shown: batolin confirm",
    },
  ],
]);

export const UNKNOWN_PROPOSAL_UPGRADE_NOTE =
  "This version of batolin does not know this kind of proposal. Upgrade batolin on this computer first to confirm it.";

/**
 * Classifies whether a proposal kind can be confirmed in this page, must be confirmed in a
 * terminal, or is an unknown kind from a newer hub that requires upgrading batolin first (#1304).
 * @param {unknown} kind
 * @returns {
 *   | { mode: "confirmable" }
 *   | { mode: "terminal_only", reason: "admit" | "account", command: string, summary: string }
 *   | { mode: "unknown_kind" }
 * }
 */
export function classifyProposalConfirmability(kind) {
  if (typeof kind === "string" && UI_CONFIRMABLE_PROPOSAL_KINDS.has(kind)) {
    return { mode: "confirmable" };
  }
  if (typeof kind === "string") {
    const term = TERMINAL_ONLY_PROPOSAL_KINDS.get(kind);
    if (term !== undefined) {
      return { mode: "terminal_only", ...term };
    }
  }
  return { mode: "unknown_kind" };
}

/**
 * @typedef {{
 *   proposal_id: string,
 *   kind: string,
 *   may_confirm: boolean,
 *   target_here: boolean | null,
 *   rejoin: boolean | null,
 *   expires_at: string | null,
 *   expires_at_ms: number | null,
 *   content_sha256: string,
 *   page: { title: string, widens: string[], lines: string[] },
 * }} ProposalDetail
 *
 * @typedef {{ address: string, interface: string }} HubAddressCandidate
 *
 * @typedef {(op: string, params?: Record<string, unknown>, line?: string | null) => Promise<{ ok: true, result: unknown } | { ok: false, status?: number, error: { code: string, message?: string } }>} AskFn
 */

/**
 * Calls `proposal.show` and normalizes the confirmation page and `content_sha256`.
 * @param {AskFn} askFn
 * @param {string} proposalId
 * @returns {Promise<{ ok: true, detail: ProposalDetail } | { ok: false, error: { code: string, message?: string } }>}
 */
export async function fetchProposalDetail(askFn, proposalId) {
  const r = await askFn("proposal.show", { proposal_id: proposalId });
  if (!r.ok) return { ok: false, error: r.error };
  const raw = /** @type {Record<string, unknown> | null} */ (
    r.result !== null && typeof r.result === "object" ? r.result : null
  );
  if (raw === null) {
    return { ok: false, error: { code: "bad_response", message: "proposal.show returned empty" } };
  }
  const pageRaw =
    raw["page"] !== null && typeof raw["page"] === "object"
      ? /** @type {Record<string, unknown>} */ (raw["page"])
      : {};
  const title = typeof pageRaw["title"] === "string" ? pageRaw["title"] : String(raw["kind"] ?? "");
  const widens = Array.isArray(pageRaw["widens"])
    ? pageRaw["widens"].filter((x) => typeof x === "string")
    : [];
  const lines = Array.isArray(pageRaw["lines"])
    ? pageRaw["lines"].filter((x) => typeof x === "string")
    : [];
  const content_sha256 = typeof raw["content_sha256"] === "string" ? raw["content_sha256"] : "";
  if (content_sha256 === "") {
    return {
      ok: false,
      error: { code: "bad_response", message: "proposal.show did not return content_sha256" },
    };
  }
  const expiresAtMs = parseTimestampMs(raw["expires_at"], "s");
  const targetHere =
    raw["target_here"] === true ? true : raw["target_here"] === false ? false : null;
  const rejoin = raw["rejoin"] === true ? true : raw["rejoin"] === false ? false : null;
  return {
    ok: true,
    detail: {
      proposal_id: typeof raw["proposal_id"] === "string" ? raw["proposal_id"] : proposalId,
      kind: typeof raw["kind"] === "string" ? raw["kind"] : "proposal",
      may_confirm: raw["may_confirm"] === true,
      target_here: targetHere,
      rejoin,
      expires_at: expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null,
      expires_at_ms: expiresAtMs,
      content_sha256,
      page: { title, widens, lines },
    },
  };
}

/**
 * Calls `proposal.confirm` or `proposal.reject` with the exact `content_sha256` from `proposal.show`.
 * @param {AskFn} askFn
 * @param {{ proposalId: string, contentSha256: string, action: "confirm" | "reject", passphrase: string }} opts
 */
export async function submitProposalDecision(askFn, opts) {
  const op = opts.action === "confirm" ? "proposal.confirm" : "proposal.reject";
  return askFn(op, {
    proposal_id: opts.proposalId,
    content_sha256: opts.contentSha256,
    proof: { kind: "passphrase", passphrase: opts.passphrase },
  });
}

/**
 * Calls `hub.addresses` for `hub.handover` second-confirmation address selection.
 * @param {AskFn} askFn
 * @returns {Promise<{ ok: true, addresses: HubAddressCandidate[] } | { ok: false, error: { code: string, message?: string } }>}
 */
export async function fetchHubAddresses(askFn) {
  const r = await askFn("hub.addresses", {});
  if (!r.ok) return { ok: false, error: r.error };
  const list = Array.isArray(r.result) ? r.result : [];
  /** @type {HubAddressCandidate[]} */
  const addresses = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (item);
    if (typeof rec["address"] === "string" && rec["address"] !== "") {
      addresses.push({
        address: rec["address"],
        interface: typeof rec["interface"] === "string" ? rec["interface"] : "",
      });
    }
  }
  return { ok: true, addresses };
}

/**
 * Calls `hub.accept` for a `hub.handover` proposal targeting this device.
 * @param {AskFn} askFn
 * @param {{ proposalId: string, contentSha256: string, listen?: string, sameUser?: boolean, passphrase: string }} opts
 */
export async function submitHubAccept(askFn, opts) {
  return askFn("hub.accept", {
    proposal_id: opts.proposalId,
    content_sha256: opts.contentSha256,
    ...(opts.listen ? { listen: opts.listen } : {}),
    ...(opts.sameUser === true ? { same_user: true } : {}),
    proof: { kind: "passphrase", passphrase: opts.passphrase },
  });
}

/**
 * Claims a pending join via `join.claim` and returns the hub's real `proposal_id` for `proposal.show`.
 * Never fabricates a proposal ID, hash, or verification code.
 * @param {AskFn} askFn
 * @param {number} index
 * @returns {Promise<{ ok: true, proposal_id: string } | { ok: false, error: { code: string, message?: string } }>}
 */
export async function claimPendingJoin(askFn, index) {
  const r = await askFn("join.claim", { index });
  if (!r.ok) return { ok: false, error: r.error };
  const raw = /** @type {Record<string, unknown> | null} */ (
    r.result !== null && typeof r.result === "object" ? r.result : null
  );
  const pid = typeof raw?.["proposal_id"] === "string" ? raw["proposal_id"] : "";
  if (pid === "") {
    return {
      ok: false,
      error: { code: "bad_response", message: "join.claim did not return proposal_id" },
    };
  }
  return { ok: true, proposal_id: pid };
}

/**
 * Rejects a pending join via `join.reject`.
 * @param {AskFn} askFn
 * @param {number} index
 */
export async function rejectPendingJoin(askFn, index) {
  return askFn("join.reject", { index });
}

/**
 * Maps internal proposal kind codes (`device.approve`, `hub.handover`, etc.) to calm human labels.
 * @param {string} kind
 */
export function humanProposalKind(kind) {
  switch (kind) {
    case "device.approve":
    case "device.join":
      return "Approve device";
    case "device.rejoin":
      return "Rejoin device";
    case "device.revoke":
      return "Revoke device";
    case "device.lines":
      return "Device lines";
    case "line.rules":
      return "Line rules";
    case "line.create":
      return "Create line";
    case "line.remove":
      return "Remove line";
    case "hub.handover":
      return "Hub handover";
    case "hub.rekey":
      return "Hub rekey";
    case "invite.create":
      return "Send invite";
    case "invite.open":
      return "Open seats";
    case "invite.accept":
      return "Accept invite";
    case "invite.revoke":
      return "Revoke invite";
    case "collaborator.remove":
      return "Remove collaborator";
    case "user.admit":
      return "Admit collaborator";
    case "user.add":
    case "user.remove":
    case "user.reset":
      return "Account access";
    default:
      return kind === "" ? "Proposal" : "Unknown proposal";
  }
}

/**
 * Formats an ISO / epoch timestamp into a concise local clock string + relative cue.
 * @param {string | number | null | undefined} raw
 */
function formatLocalWhen(raw) {
  const ms = parseTimestampMs(raw, "ms");
  if (ms === null) return "";
  const d = new Date(ms);
  const clock = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const diffMin = Math.round((Date.now() - ms) / 60_000);
  if (diffMin >= 0 && diffMin < 1) return `${clock} · just now`;
  if (diffMin >= 1 && diffMin < 60) return `${clock} · ${diffMin}m ago`;
  return clock;
}

/**
 * Formats expiry time with remaining minutes when soon.
 * @param {number | null} expiresAtMs
 */
function formatExpiryFriendly(expiresAtMs) {
  const clock = formatExpiryShort(expiresAtMs);
  if (!clock || expiresAtMs === null) return "";
  const remMin = Math.ceil((expiresAtMs - Date.now()) / 60_000);
  if (remMin <= 0) return `Expired (${clock})`;
  if (remMin <= 60) return `Expires ${clock} · ${remMin}m left`;
  return `Expires ${clock}`;
}

/**
 * Extracts structured check code and self-reported device name from signed `proposal.show` lines
 * so the check code can be highlighted prominently without hiding any verbatim signed lines.
 * @param {readonly string[]} lines
 */
export function parseProposalPageLines(lines) {
  /** @type {{ code: string, note: string } | null} */
  let checkCode = null;
  /** @type {string | null} */
  let claimedName = null;
  /** @type {string[]} */
  const summaryLines = [];
  /** @type {string[]} */
  const techLines = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = String(lines[i] ?? "");
    const trimmed = raw.trim();
    if (trimmed === "") continue;

    const codeMatch =
      /^(?:check code|verification[_ ]code)\s*:\s*([A-Z0-9]{4,6}-[A-Z0-9]{4,6})(?:\s*\(([^)]+)\))?/i.exec(
        trimmed,
      );
    if (codeMatch !== null) {
      checkCode = {
        code: (codeMatch[1] ?? "").toUpperCase(),
        note: (codeMatch[2] ?? "").trim(),
      };
      techLines.push(raw);
      continue;
    }

    if (/^the name it gives itself\s*:?$/i.test(trimmed)) {
      const next = String(lines[i + 1] ?? "").trim();
      if (next.startsWith("|")) {
        claimedName = next.replace(/^\|\s*/, "").trim();
        i += 1;
        continue;
      }
    }

    if (
      /^(?:its key|its confirm key|key|confirm key|fingerprint)\s*:/i.test(trimmed) ||
      /^Id\s+[A-Za-z0-9_-]{8,}(?:\s+\([^)]+\))?$/i.test(trimmed)
    ) {
      techLines.push(raw);
      continue;
    }

    summaryLines.push(trimmed);
  }

  return { checkCode, claimedName, summaryLines, techLines };
}

/**
 * Creates the controller managing `#proposal-sheet` (0034 proposals, joins, and read-only question inspection).
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   ask: AskFn,
 *   isOverlaySurface: boolean,
 *   captureFocusTarget: () => HTMLElement | null,
 *   restoreFocusTarget: (node: HTMLElement | null) => void,
 *   closeMenus: () => void,
 *   draw: () => void,
 *   renderOverlay: (force?: boolean) => void,
 *   refreshInbox: () => Promise<void>,
 *   recordHistory: (entry: { kind: "gov" | "seat" | "snooze", line: string, seat: string, summary: string }) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   enterSeatAction: (seat: string, line: string, btn?: HTMLButtonElement | null) => Promise<void>,
 *   openSeatDrawer: (seat: string, opts?: { line?: string, tab?: "overview" | "transcript" }) => void,
 *   snoozeBlocker: (key: string, seat: string, line: string, detail: string) => void,
 * }} deps
 */
export function createInboxSheetController(deps) {
  const { page, el } = deps;
  /** @type {HTMLElement | null} */
  let lastFocusBeforeSheet = null;
  let loadSeq = 0;

  function syncOverlaySheetBodyClass() {
    if (!deps.isOverlaySurface) return;
    const open =
      page.activeProposal !== null || page.activeJoin !== null || page.activeDecision !== null;
    document.body.classList.toggle("has-ov-sheet", open);
  }

  function focusModalSheet() {
    const sheet = el("proposal-sheet");
    sheet.tabIndex = -1;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !sheet.contains(active)) active.blur();
    requestAnimationFrame(() => {
      if (!sheet.hidden && !sheet.contains(document.activeElement)) {
        sheet.focus({ preventScroll: true });
      }
    });
  }

  function clearPassphraseInput() {
    const passEl = /** @type {HTMLInputElement | null} */ (
      document.getElementById("prop-passphrase")
    );
    if (passEl !== null) passEl.value = "";
  }

  /** Renders `hub.addresses` options inside `#prop-hub-addr-host` without redrawing the form.
   * @param {HTMLElement} host
   * @param {any} pState
   */
  function renderHubAddressHost(host, pState) {
    host.replaceChildren();
    const addrs = /** @type {HubAddressCandidate[]} */ (pState?.hubAddresses ?? []);
    if (addrs.length > 0) {
      host.className = "prop-summary";
      host.append(t("span", "Hub listen address", { className: "drawer-subhead" }));
      const listenSelect = document.createElement("select");
      listenSelect.id = "prop-hub-listen";
      listenSelect.className = "prop-pass";
      for (const c of addrs) {
        const opt = document.createElement("option");
        opt.value = c.address;
        opt.textContent = visible(c.interface ? `${c.address} (${c.interface})` : c.address);
        listenSelect.append(opt);
      }
      host.append(listenSelect);
    } else if (pState?.hubAddressesError !== null && pState?.hubAddressesError !== undefined) {
      host.className = "";
      host.append(
        t("p", `Unable to list local listen addresses (${pState.hubAddressesError.code}).`, {
          className: "hint",
        }),
      );
    } else if (pState?.hubAddressesLoaded === true) {
      host.className = "";
      host.append(
        t(
          "p",
          "No usable local LAN listen addresses were found. Check your network interfaces, or accept the handover from a terminal with batolin hub accept.",
          { className: "hint" },
        ),
      );
    } else {
      host.className = "";
      host.append(t("p", "Loading local listen addresses…", { className: "hint" }));
    }
  }

  function closeProposalSheet() {
    loadSeq++;
    clearPassphraseInput();
    page.activeProposal = null;
    page.activeJoin = null;
    page.activeDecision = null;
    syncOverlaySheetBodyClass();
    hideOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"));
    const prev = lastFocusBeforeSheet;
    lastFocusBeforeSheet = null;
    deps.restoreFocusTarget(prev);
    if (deps.isOverlaySurface) requestAnimationFrame(() => deps.renderOverlay(true));
  }

  /**
   * Opens a proposal sheet by fetching `proposal.show` from the server.
   * @param {import("./threads.js").DecisionProposal | string} proposalOrId
   * @param {{ fromJoin?: boolean, joinRejoin?: boolean | null, banner?: string }} [opts]
   */
  async function openProposalSheet(proposalOrId, opts = {}) {
    const proposalId = typeof proposalOrId === "string" ? proposalOrId : proposalOrId.proposal_id;
    const mySeq = ++loadSeq;
    clearPassphraseInput();
    lastFocusBeforeSheet = deps.captureFocusTarget();
    deps.closeMenus();
    page.activeProposal = {
      proposal_id: proposalId,
      loading: true,
      error: null,
      detail: null,
      hubAddresses: [],
      hubAddressesLoaded: false,
      hubAddressesError: null,
      fromJoin: opts.fromJoin === true,
      joinRejoin: typeof opts.joinRejoin === "boolean" ? opts.joinRejoin : null,
      banner: opts.banner ?? "",
    };
    page.activeJoin = null;
    page.activeDecision = null;
    syncOverlaySheetBodyClass();
    showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"));
    renderProposalSheet();
    focusModalSheet();

    const res = await fetchProposalDetail(deps.ask, proposalId);
    if (mySeq !== loadSeq || page.activeProposal === null) return;
    if (!res.ok) {
      page.activeProposal.loading = false;
      page.activeProposal.error = res.error;
      renderProposalSheet();
      return;
    }

    page.activeProposal.loading = false;
    page.activeProposal.detail = res.detail;
    renderProposalSheet();

    // Spec §4.13 (#439/#441): only fetch hub.addresses when target_here === true (hub.accept).
    if (
      res.detail.kind === "hub.handover" &&
      res.detail.may_confirm &&
      res.detail.target_here === true
    ) {
      const addrRes = await fetchHubAddresses(deps.ask);
      if (mySeq !== loadSeq || page.activeProposal === null) return;
      if (addrRes.ok) {
        page.activeProposal.hubAddresses = addrRes.addresses;
        page.activeProposal.hubAddressesLoaded = true;
      } else {
        page.activeProposal.hubAddressesError = addrRes.error;
        page.activeProposal.hubAddressesLoaded = true;
      }
      // Patch only the address picker container so any typed passphrase stays intact (#10).
      const host = document.getElementById("prop-hub-addr-host");
      if (host !== null) {
        renderHubAddressHost(host, page.activeProposal);
      } else {
        renderProposalSheet();
      }
    }
  }

  /** @param {import("./threads.js").DecisionJoin} j */
  function openJoinSheet(j) {
    loadSeq++;
    lastFocusBeforeSheet = deps.captureFocusTarget();
    deps.closeMenus();
    page.activeJoin = j;
    page.activeProposal = null;
    page.activeDecision = null;
    syncOverlaySheetBodyClass();
    showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"));
    renderProposalSheet();
    focusModalSheet();
  }

  /**
   * Opens a read-only question detail sheet for `signals.question` (sending disabled; directs to `seat.enter`).
   * @param {{ key: string, overlayKey?: string, line: string, seat: string, priority: "P0" | "P1" | "P2", title: string, detail: string, threadId?: string, question: import("./graph.js").SeatQuestion }} dec
   */
  function openDecisionSheet(dec) {
    loadSeq++;
    lastFocusBeforeSheet = deps.captureFocusTarget();
    deps.closeMenus();
    page.activeDecision = dec;
    page.activeProposal = null;
    page.activeJoin = null;
    page.decisionCtxExpanded = false;
    syncOverlaySheetBodyClass();
    showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"));
    renderProposalSheet();
    focusModalSheet();
  }

  /** @param {HTMLElement} sheet @param {NonNullable<typeof page.activeDecision>} d */
  function renderDecisionReadonlySheet(sheet, d) {
    const head = document.createElement("div");
    head.className = "prop-head";
    const headInfo = document.createElement("div");
    headInfo.append(
      t("p", `${d.priority} · @${d.seat} (${d.line})`, { className: "eyebrow" }),
      t("h2", d.title || "Seat question", { className: "prop-title" }),
    );
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.append(iconEl(document, "close", { size: 14 }));
    closeBtn.addEventListener("click", closeProposalSheet);
    head.append(headInfo, closeBtn);
    sheet.append(head);

    const titleNorm = visible(d.title || "Seat question").trim();
    const detailNorm = visible(d.detail || "").trim();
    if (detailNorm !== "" && detailNorm !== titleNorm) {
      const box = document.createElement("div");
      box.className = "prop-lines";
      box.append(t("p", d.detail, { multiline: true }));
      sheet.append(box);
    }

    if (d.question.optionItems.length > 0) {
      const lBox = document.createElement("div");
      lBox.className = "prop-lines";
      lBox.append(t("span", "Options (read-only)", { className: "drawer-subhead" }));
      const ul = document.createElement("ul");
      for (const opt of d.question.optionItems) {
        const li = t("li", "");
        // The page's own mark stands before what the session wrote, apart from it.
        if (opt.recommended) li.append(t("span", "Recommended", { className: "prop-rec" }));
        li.append(t("span", opt.desc ? `${opt.label} — ${opt.desc}` : opt.label));
        ul.append(li);
      }
      lBox.append(ul);
      sheet.append(lBox);
    }

    const seatObj =
      d.line === page.line
        ? page.status?.objects?.get?.(d.seat)
        : page.allLines?.get?.(d.line)?.objects?.get?.(d.seat);
    const foreignSeat = isForeignSeat(seatObj, page.me ?? "", page.localDevice ?? null);
    const seatDevice =
      typeof seatObj?.["device_name"] === "string" && seatObj["device_name"].trim() !== ""
        ? seatObj["device_name"].trim()
        : null;
    const localDevice =
      typeof page.localDevice === "string" && page.localDevice.trim() !== ""
        ? page.localDevice.trim()
        : "";
    const isRemoteOwnDevice =
      !foreignSeat &&
      seatDevice !== null &&
      (localDevice !== "" ? seatDevice !== localDevice : "remote_reason" in (seatObj ?? {}));
    const isHostPrompt = d.question.hostOnly === true || d.question.kind === "permission";
    const hintText = foreignSeat
      ? "This seat belongs to another user. You can only answer prompts on your own seats."
      : isRemoteOwnDevice
        ? `Answer this prompt in the host session window on your computer ${quoted(seatDevice)}.`
        : isHostPrompt
          ? "Answer this prompt directly in the host session window."
          : WRITE_FROM_DETAILS_MESSAGE;
    sheet.append(t("p", hintText, { className: "hint" }));

    const foot = document.createElement("div");
    foot.className = "prop-foot";
    const snoozeBtn = document.createElement("button");
    snoozeBtn.type = "button";
    snoozeBtn.className = "btn-subtle sm";
    snoozeBtn.textContent = "Snooze 15m";
    snoozeBtn.addEventListener("click", () => {
      deps.snoozeBlocker(d.overlayKey ?? d.key, d.seat, d.line, d.title);
      closeProposalSheet();
    });
    const inspBtn = document.createElement("button");
    inspBtn.type = "button";
    inspBtn.className = "btn-subtle sm";
    inspBtn.textContent = "View seat details";
    inspBtn.addEventListener("click", () => {
      const seat = d.seat;
      const line = d.line;
      closeProposalSheet();
      deps.openSeatDrawer(seat, { line });
    });
    foot.append(snoozeBtn, inspBtn);
    const adapters = Array.isArray(page.localRawStatus?.["adapters"])
      ? page.localRawStatus["adapters"]
      : [];
    if (!foreignSeat && (seatObj === undefined || hostCapabilities(seatObj, adapters).canAttach)) {
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-gold sm";
      enterBtn.append(iconEl(document, "terminal", { size: 12 }), t("span", "Open terminal"));
      enterBtn.addEventListener("click", () => {
        void deps.enterSeatAction(d.seat, d.line, enterBtn);
      });
      foot.append(enterBtn);
    }
    sheet.append(foot);
  }

  function renderProposalSheet() {
    const sheet = el("proposal-sheet");
    sheet.classList.remove("has-dec-scroll");
    sheet.scrollTop = 0;
    sheet.replaceChildren();

    if (page.activeDecision !== null) {
      renderDecisionReadonlySheet(sheet, page.activeDecision);
      if (deps.isOverlaySurface) requestAnimationFrame(() => deps.renderOverlay(true));
      return;
    }

    const pState = page.activeProposal;
    const j = page.activeJoin;
    if (pState === null && j === null) return;

    const head = document.createElement("div");
    head.className = "prop-head";
    const headInfo = document.createElement("div");
    const detail = /** @type {ProposalDetail | null} */ (pState?.detail ?? null);
    const scopeRow = document.createElement("div");
    scopeRow.className = "prop-scope-row";
    scopeRow.append(
      t("span", "Account & LAN", { className: "prop-scope-pill" }),
      t(
        "span",
        pState !== null
          ? humanProposalKind(detail?.kind ?? "")
          : j?.rejoin
            ? "LAN broadcast · Rejoin"
            : "LAN broadcast",
        { className: "prop-scope-kind" },
      ),
    );
    headInfo.append(
      scopeRow,
      t(
        "h2",
        pState !== null
          ? (detail?.page.title ??
              (pState.loading ? "Loading approval request…" : "Unable to load approval request"))
          : j?.rejoin
            ? "A device asks to join again"
            : "A new device asks to join",
        { className: "prop-title" },
      ),
    );
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.append(iconEl(document, "close", { size: 14 }));
    closeBtn.addEventListener("click", closeProposalSheet);
    head.append(headInfo, closeBtn);
    sheet.append(head);

    if (pState !== null) {
      if (pState.banner) {
        const notice = t("p", pState.banner, { className: "prop-err" });
        sheet.append(notice);
      }
      if (pState.loading) {
        sheet.append(t("p", "Loading approval details from the hub…", { className: "hint" }));
        if (deps.isOverlaySurface) requestAnimationFrame(() => deps.renderOverlay(true));
        return;
      }
      if (pState.error !== null || detail === null) {
        const errCode = pState.error?.code ?? "error";
        const errMsg = pState.error?.message ? `: ${pState.error.message}` : "";
        sheet.append(
          t("p", `Failed to load proposal (${errCode}${errMsg}).`, { className: "prop-err" }),
        );
        const foot = document.createElement("div");
        foot.className = "prop-foot";
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "btn-gold sm";
        retryBtn.textContent = "Retry";
        retryBtn.addEventListener("click", () => {
          void openProposalSheet(pState.proposal_id, {
            fromJoin: pState.fromJoin,
            joinRejoin: pState.joinRejoin,
          });
        });
        foot.append(retryBtn);
        sheet.append(foot);
        if (deps.isOverlaySurface) requestAnimationFrame(() => deps.renderOverlay(true));
        return;
      }

      const isDeviceApproval = detail.kind === "device.approve" || detail.kind === "device.join";
      // Prefer the authoritative `rejoin` field from `proposal.show` when present; otherwise fall
      // back to `joins.list` when claimed from this sheet, and fail-safe to treating unknown
      // `device.approve` proposals as a new computer so the ownership gate is never bypassed.
      const isRejoin =
        detail.rejoin !== null ? detail.rejoin : pState.fromJoin && pState.joinRejoin === true;

      if (pState.fromJoin || isDeviceApproval) {
        const verifyNotice = document.createElement("div");
        verifyNotice.className = "prop-verify";
        verifyNotice.append(
          t(
            "span",
            isRejoin
              ? "Compare the check code below on both screens before signing."
              : "A check code proves that the two computers are talking to each other, with nobody in between. Compare it on both screens, all of it.",
            {
              className: "hint",
            },
          ),
        );
        sheet.append(verifyNotice);
      }

      const parsedLines = parseProposalPageLines(detail.page.lines);
      if (detail.kind === "device.approve" && parsedLines.checkCode !== null) {
        const codeCard = document.createElement("div");
        codeCard.className = "prop-code-card";
        codeCard.append(
          t("span", "Check code · compare with the new device screen", {
            className: "prop-code-eyebrow",
          }),
          t("div", parsedLines.checkCode.code, { className: "prop-verify-code" }),
          t(
            "p",
            parsedLines.checkCode.note
              ? `${parsedLines.checkCode.note.charAt(0).toUpperCase()}${parsedLines.checkCode.note.slice(1)}.`
              : "Only continue if this code matches the device right in front of you.",
            { className: "prop-code-note" },
          ),
        );
        sheet.append(codeCard);
      }

      if (detail.page.widens.length > 0) {
        const wBox = document.createElement("div");
        wBox.className = "prop-widens";
        const wHead = document.createElement("div");
        wHead.className = "prop-widens-head";
        wHead.append(
          iconEl(document, "alert", { size: 13 }),
          t(
            "span",
            `Changes that may widen access (${detail.page.widens.length}) — review carefully`,
          ),
        );
        const ul = document.createElement("ul");
        for (const line of detail.page.widens) ul.append(t("li", line));
        wBox.append(wHead, ul);
        sheet.append(wBox);
      }

      if (detail.page.lines.length > 0) {
        const lBox = document.createElement("div");
        lBox.className = "prop-lines";
        lBox.append(t("span", "Signed proposal statement", { className: "drawer-subhead" }));
        const ul = document.createElement("ul");
        for (const line of detail.page.lines) ul.append(t("li", line));
        lBox.append(ul);
        sheet.append(lBox);
      }

      const techDet = document.createElement("details");
      techDet.className = "prop-tech";
      const techSum = document.createElement("summary");
      techSum.className = "prop-tech-sum";
      const sumLeft = document.createElement("span");
      sumLeft.className = "prop-tech-left";
      sumLeft.append(iconEl(document, "lock", { size: 11 }), t("span", "Technical details"));
      const expFriendly = formatExpiryFriendly(detail.expires_at_ms);
      techSum.append(sumLeft);
      if (expFriendly !== "") {
        techSum.append(t("span", expFriendly, { className: "prop-tech-exp" }));
      }
      techDet.append(techSum);

      const techBody = document.createElement("div");
      techBody.className = "prop-tech-body";
      const techKv = document.createElement("dl");
      techKv.className = "prop-kv is-tech";
      techKv.append(
        t("dt", "Kind"),
        t("dd", detail.kind, { className: "mono" }),
        t("dt", "Proposal ID"),
        t("dd", detail.proposal_id, { className: "mono" }),
        t("dt", "Signed SHA-256"),
        t("dd", detail.content_sha256, { className: "mono" }),
      );
      techBody.append(techKv);
      techDet.append(techBody);
      sheet.append(techDet);

      const errP = t("p", "", { className: "prop-err" });
      errP.hidden = true;

      const form = document.createElement("form");
      form.className = "prop-proof";
      const confirmGuard = classifyProposalConfirmability(detail.kind);
      const isConfirmGuardBlocked = confirmGuard.mode !== "confirmable";
      const isHandover = detail.kind === "hub.handover";
      const isHandoverAccept = isHandover && detail.target_here === true;
      const isHandoverFirstConfirm = isHandover && detail.target_here === false;
      const isHandoverUnknown = isHandover && detail.target_here === null;
      const supportsPassphrase = page.capabilities.supportsPassphrase === true;

      if (!supportsPassphrase) {
        form.append(
          t(
            "p",
            "This UI process does not advertise passphrase presence in ui.info.presence, so signed confirm/reject is unavailable here.",
            { className: "hint" },
          ),
        );
        sheet.append(form);
        if (deps.isOverlaySurface) requestAnimationFrame(() => deps.renderOverlay(true));
        return;
      }

      /** @type {HTMLInputElement | null} */
      let sameUserCheck = null;

      if (isHandoverAccept && detail.may_confirm) {
        const addrHost = document.createElement("div");
        addrHost.id = "prop-hub-addr-host";
        renderHubAddressHost(addrHost, pState);
        form.append(addrHost);

        const suLabel = document.createElement("label");
        suLabel.className = "check-inline";
        sameUserCheck = document.createElement("input");
        sameUserCheck.type = "checkbox";
        sameUserCheck.id = "prop-same-user";
        suLabel.append(
          sameUserCheck,
          t(
            "span",
            "I acknowledge the same-user data directory boundary (§8.1): hub data lives in the current OS user's directory, and sessions running as that user can modify it directly. Check same_user to accept if host accounts are present on this machine.",
          ),
        );
        form.append(suLabel);
      }

      if (isHandoverUnknown && detail.may_confirm) {
        form.append(
          t(
            "p",
            "This UI process did not return target_here in proposal.show (requires #439/#441), so this page cannot tell admin confirmation from target-device acceptance. You can still reject/withdraw, or run batolin confirm / batolin hub accept in a terminal.",
            { className: "prop-err" },
          ),
        );
      }

      if (isConfirmGuardBlocked) {
        const guardNote = document.createElement("div");
        guardNote.className = "prop-owner-note is-theirs";
        guardNote.setAttribute("role", "status");
        guardNote.dataset["propConfirmGuard"] = confirmGuard.mode;
        guardNote.append(
          t(
            "p",
            confirmGuard.mode === "unknown_kind"
              ? UNKNOWN_PROPOSAL_UPGRADE_NOTE
              : confirmGuard.summary,
            { className: "prop-owner-note-main" },
          ),
          t(
            "p",
            detail.may_confirm
              ? "Nothing can be confirmed here. You can still reject it below, or leave it until it expires."
              : "This device cannot confirm this proposal right now. You can still withdraw it below, or leave it until it expires.",
            { className: "prop-owner-note-sub" },
          ),
        );
        form.append(guardNote);
      } else if (!detail.may_confirm) {
        form.append(
          t(
            "p",
            "This device cannot confirm this proposal right now (may_confirm: false). You can only reject or withdraw it.",
            { className: "hint" },
          ),
        );
      }

      const needsDeviceOwnerConfirm =
        !isConfirmGuardBlocked && isDeviceApproval && !isRejoin && detail.may_confirm;
      /** @type {"mine" | "theirs" | "no"} */
      let ownerChoice = "no";
      let rejectPassOpen = false;

      /** @type {HTMLDivElement | null} */
      let ownerNote = null;
      /** @type {{ value: "mine" | "theirs" | "no", input: HTMLInputElement, label: HTMLLabelElement }[]} */
      const ownerRadios = [];

      if (needsDeviceOwnerConfirm) {
        const gate = document.createElement("div");
        gate.id = "prop-owner-gate";
        gate.className = "prop-owner-gate";
        gate.setAttribute("role", "radiogroup");
        gate.setAttribute("aria-labelledby", "prop-owner-legend");
        const legend = t("p", "Does that computer show the same check code, and whose is it?", {
          className: "prop-owner-legend",
        });
        legend.id = "prop-owner-legend";
        gate.append(legend);
        const optsWrap = document.createElement("div");
        optsWrap.className = "prop-owner-opts";
        for (const opt of DEVICE_APPROVE_OWNER_OPTIONS) {
          const lbl = document.createElement("label");
          lbl.className = `prop-owner-opt${opt.value === ownerChoice ? " is-selected" : ""}`;
          const radio = document.createElement("input");
          radio.type = "radio";
          radio.name = "prop-owner-choice";
          radio.value = opt.value;
          radio.dataset["ownerChoice"] = opt.value;
          radio.checked = opt.value === ownerChoice;
          lbl.append(radio, t("span", opt.label));
          optsWrap.append(lbl);
          ownerRadios.push({ value: opt.value, input: radio, label: lbl });
        }
        ownerNote = document.createElement("div");
        ownerNote.id = "prop-owner-note";
        ownerNote.className = "prop-owner-note";
        ownerNote.setAttribute("role", "status");
        gate.append(optsWrap, ownerNote);
        form.append(gate);
      }

      const pass = document.createElement("input");
      pass.id = "prop-passphrase";
      pass.type = "password";
      pass.autocomplete = "off";
      pass.className = "prop-pass";
      pass.placeholder = "Enter local passphrase (used once, cleared immediately)";
      /** @type {HTMLDivElement | null} */
      let rejectPassHost = null;
      if (isConfirmGuardBlocked) {
        // Keep the sheet free of any passphrase field on open; reveal it only when rejecting (#1304).
        rejectPassHost = document.createElement("div");
        rejectPassHost.id = "prop-reject-pass-host";
        rejectPassHost.hidden = true;
        form.append(rejectPassHost);
      } else {
        form.append(pass);
      }

      const foot = document.createElement("div");
      foot.className = "prop-foot";
      const rejectBtn = document.createElement("button");
      rejectBtn.type = "button";
      rejectBtn.className = "btn-subtle danger sm";
      rejectBtn.textContent = detail.may_confirm ? "Reject proposal" : "Withdraw proposal";
      /** @type {HTMLButtonElement | null} */
      let confirmBtn = null;
      if (detail.may_confirm && !isHandoverUnknown && !isConfirmGuardBlocked) {
        confirmBtn = document.createElement("button");
        confirmBtn.type = "submit";
        confirmBtn.className = "btn-gold sm";
        confirmBtn.dataset["propConfirm"] = "1";
        confirmBtn.append(
          iconEl(document, "key", { size: 12 }),
          t(
            "span",
            isHandoverAccept
              ? "Confirm & accept hub (hub.accept)"
              : isHandoverFirstConfirm
                ? "Confirm handover (proposal.confirm)"
                : "Confirm & sign",
          ),
        );
      }

      const canApproveNow = () =>
        !isConfirmGuardBlocked && (!needsDeviceOwnerConfirm || ownerChoice === "mine");

      const syncOwnerGate = () => {
        if (!needsDeviceOwnerConfirm) return;
        const allowApprove = ownerChoice === "mine";
        for (const r of ownerRadios) {
          r.label.className = `prop-owner-opt${r.value === ownerChoice ? " is-selected" : ""}`;
        }
        if (ownerNote !== null) {
          ownerNote.replaceChildren();
          if (ownerChoice === "theirs") {
            ownerNote.hidden = false;
            ownerNote.className = "prop-owner-note is-theirs";
            ownerNote.append(
              t("p", DEVICE_APPROVE_SOMEBODY_ELSE_NOTE, { className: "prop-owner-note-main" }),
              t("p", "The request can be rejected below, or left until its time is over.", {
                className: "prop-owner-note-sub",
              }),
            );
          } else if (ownerChoice === "no") {
            ownerNote.hidden = false;
            ownerNote.className = "prop-owner-note is-no";
            ownerNote.append(
              t(
                "p",
                "Not approved. Only the first answer goes on to the passphrase and to approving. The request can be rejected below, or left until its time is over.",
                { className: "prop-owner-note-sub" },
              ),
            );
          } else {
            ownerNote.hidden = true;
            ownerNote.className = "prop-owner-note";
          }
        }
        const showPass = allowApprove || rejectPassOpen;
        pass.hidden = !showPass;
        pass.disabled = !showPass;
        if (!showPass) pass.value = "";
        pass.placeholder = allowApprove
          ? "Enter local passphrase (used once, cleared immediately)"
          : "Enter local passphrase to reject this request (not approved)";
        if (confirmBtn !== null) {
          confirmBtn.hidden = !allowApprove;
          confirmBtn.disabled = !allowApprove;
        }
        rejectBtn.textContent = allowApprove
          ? "Reject proposal"
          : rejectPassOpen
            ? "Confirm rejection"
            : "Reject request";
      };

      for (const r of ownerRadios) {
        r.input.addEventListener("change", () => {
          if (!r.input.checked) return;
          for (const other of ownerRadios) {
            if (other.input !== r.input) other.input.checked = false;
          }
          ownerChoice = r.value;
          rejectPassOpen = false;
          pass.value = "";
          errP.hidden = true;
          errP.textContent = "";
          syncOwnerGate();
        });
      }
      syncOwnerGate();

      /** @param {"confirm" | "reject"} action */
      const submitDecision = async (action) => {
        if (action === "confirm" && isConfirmGuardBlocked) {
          errP.textContent =
            confirmGuard.mode === "unknown_kind"
              ? UNKNOWN_PROPOSAL_UPGRADE_NOTE
              : confirmGuard.summary;
          errP.hidden = false;
          pass.value = "";
          return;
        }
        if (action === "confirm" && !canApproveNow()) {
          errP.textContent =
            ownerChoice === "theirs"
              ? DEVICE_APPROVE_SOMEBODY_ELSE_NOTE
              : "Choose the first answer to confirm that the check code matches and the computer is yours before approving.";
          errP.hidden = false;
          pass.value = "";
          return;
        }
        if (action === "confirm" && isHandoverUnknown) {
          errP.textContent =
            "Missing target_here; cannot choose proposal.confirm vs hub.accept (upgrade or use the CLI).";
          errP.hidden = false;
          pass.value = "";
          return;
        }
        const secret = pass.value;
        if (!secret) {
          errP.textContent = "Enter your local passphrase to prove presence.";
          errP.hidden = false;
          pass.focus();
          return;
        }
        if (confirmBtn !== null) confirmBtn.disabled = true;
        rejectBtn.disabled = true;
        errP.hidden = true;
        try {
          const listenSelect = /** @type {HTMLSelectElement | null} */ (
            document.getElementById("prop-hub-listen")
          );
          const usingHubAccept = action === "confirm" && isHandoverAccept;
          const r = usingHubAccept
            ? await submitHubAccept(deps.ask, {
                proposalId: detail.proposal_id,
                contentSha256: detail.content_sha256,
                ...(listenSelect?.value ? { listen: listenSelect.value } : {}),
                ...(sameUserCheck?.checked ? { sameUser: true } : {}),
                passphrase: secret,
              })
            : await submitProposalDecision(deps.ask, {
                proposalId: detail.proposal_id,
                contentSha256: detail.content_sha256,
                action,
                passphrase: secret,
              });
          if (!r.ok) {
            if (r.error.code === "content_changed") {
              await openProposalSheet(detail.proposal_id, {
                fromJoin: pState.fromJoin,
                joinRejoin: pState.joinRejoin,
                banner:
                  "Proposal content changed (content_changed). Nothing was signed; the latest version was reloaded for review.",
              });
              return;
            }
            const msg = r.error.message ? `: ${r.error.message}` : "";
            errP.textContent = `Action failed (${r.error.code}${msg})`;
            errP.hidden = false;
            return;
          }
          // Spec §5.11 / confirming.ts: only `confirmed` / `rejected` are complete.
          // `pending` reports `confirm_by`; `failed`, `not_pending`, and anything else fail.
          const rawRes =
            r.result !== null && typeof r.result === "object"
              ? /** @type {Record<string, unknown>} */ (r.result)
              : null;
          if (!usingHubAccept) {
            const st = typeof rawRes?.["state"] === "string" ? rawRes["state"] : "";
            if (st === "pending") {
              const cb =
                rawRes?.["confirm_by"] !== null && typeof rawRes?.["confirm_by"] === "object"
                  ? /** @type {Record<string, unknown>} */ (rawRes["confirm_by"])
                  : null;
              const who = [cb?.["account"], cb?.["device_name"]]
                .filter((x) => typeof x === "string" && x !== "")
                .map(quoted)
                .join(" / ");
              errP.textContent = `Proposal still pending next confirmer (confirm_by${who ? `: ${who}` : ""}).`;
              errP.hidden = false;
              await deps.refreshInbox();
              deps.draw();
              if (deps.isOverlaySurface) deps.renderOverlay(true);
              return;
            }
            if (st !== "confirmed" && st !== "rejected") {
              const reason =
                typeof rawRes?.["reason"] === "string" && rawRes["reason"] !== ""
                  ? `: ${rawRes["reason"]}`
                  : "";
              errP.textContent = `Action did not take effect (state: ${st || "unknown"}${reason}).`;
              errP.hidden = false;
              return;
            }
          } else if (typeof rawRes?.["state"] === "string" && rawRes["state"] !== "confirmed") {
            const reason =
              typeof rawRes?.["reason"] === "string" && rawRes["reason"] !== ""
                ? `: ${rawRes["reason"]}`
                : "";
            errP.textContent = `Hub accept did not take effect (state: ${rawRes["state"]}${reason}).`;
            errP.hidden = false;
            return;
          }
          deps.recordHistory({
            kind: "gov",
            line: detail.kind,
            seat: detail.proposal_id.slice(0, 8),
            summary:
              action === "confirm"
                ? usingHubAccept
                  ? "Confirmed and accepted hub"
                  : "Confirmed proposal"
                : "Rejected/withdrew proposal",
          });
          deps.showReceipt(
            action === "confirm"
              ? usingHubAccept
                ? "Confirmed and accepted hub"
                : "Proposal confirmed"
              : "Proposal rejected",
          );
          closeProposalSheet();
          await deps.refreshInbox();
          deps.draw();
          if (deps.isOverlaySurface) deps.renderOverlay(true);
        } finally {
          // 0034 guardrail: never retain passphrase anywhere in DOM or memory.
          pass.value = "";
          if (confirmBtn !== null) confirmBtn.disabled = !canApproveNow();
          rejectBtn.disabled = false;
        }
      };

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        if (isConfirmGuardBlocked) {
          if (rejectPassOpen) void submitDecision("reject");
          return;
        }
        if (needsDeviceOwnerConfirm && !canApproveNow()) {
          if (rejectPassOpen) void submitDecision("reject");
          return;
        }
        if (detail.may_confirm) void submitDecision("confirm");
      });
      rejectBtn.addEventListener("click", () => {
        if (isConfirmGuardBlocked && !rejectPassOpen) {
          rejectPassOpen = true;
          pass.value = "";
          pass.hidden = false;
          pass.disabled = false;
          pass.placeholder = detail.may_confirm
            ? "Enter local passphrase to reject this proposal (not confirmed)"
            : "Enter local passphrase to withdraw this proposal (not confirmed)";
          if (rejectPassHost !== null) {
            rejectPassHost.hidden = false;
            rejectPassHost.replaceChildren(pass);
          }
          rejectBtn.textContent = detail.may_confirm ? "Confirm rejection" : "Confirm withdrawal";
          errP.hidden = true;
          errP.textContent = "";
          pass.focus();
          return;
        }
        if (needsDeviceOwnerConfirm && !canApproveNow() && !rejectPassOpen) {
          rejectPassOpen = true;
          errP.hidden = true;
          errP.textContent = "";
          syncOwnerGate();
          pass.focus();
          return;
        }
        void submitDecision("reject");
      });
      foot.append(rejectBtn, ...(confirmBtn !== null ? [confirmBtn] : []));
      form.append(errP, foot);
      sheet.append(form);
      if (deps.isOverlaySurface) requestAnimationFrame(() => deps.renderOverlay(true));
      return;
    }

    if (j !== null) {
      const infoNote = document.createElement("div");
      infoNote.className = "prop-lan-note";
      const noteCopy = document.createElement("div");
      noteCopy.className = "prop-lan-note-copy";
      noteCopy.append(
        t("strong", "Sent to everyone on this LAN."),
        t(
          "span",
          " Only claim if you just started joining your own computer. If it belongs to a teammate, close this window — claiming locks it to your account, and rejecting cancels their request.",
        ),
      );
      infoNote.append(iconEl(document, "info", { size: 14 }), noteCopy);

      const kvBox = document.createElement("div");
      kvBox.className = "prop-summary";
      const kv = document.createElement("dl");
      kv.className = "prop-kv";
      kv.append(
        t("dt", "Device name"),
        t("dd", quoted(j.device_name), { className: "mono" }),
        t("dt", "LAN address"),
        t("dd", j.address || "LAN", { className: "mono" }),
        t("dt", "Request"),
        t("dd", j.rejoin ? "Rejoin existing device" : "New device"),
      );
      if (j.created) {
        const whenDd = t("dd", formatLocalWhen(j.created) || j.created);
        whenDd.title = visible(j.created);
        kv.append(t("dt", "Requested"), whenDd);
      }
      kvBox.append(kv);

      const errP = t("p", "", { className: "prop-err" });
      errP.hidden = true;

      const foot = document.createElement("div");
      foot.className = "prop-foot";
      const rejectBtn = document.createElement("button");
      rejectBtn.type = "button";
      rejectBtn.className = "btn-subtle danger sm";
      rejectBtn.title = "Cancels this request for everyone on the LAN";
      rejectBtn.textContent = "Reject join";

      const rightActs = document.createElement("div");
      rightActs.className = "prop-foot-right";
      const ignoreBtn = document.createElement("button");
      ignoreBtn.type = "button";
      ignoreBtn.className = "btn-subtle sm";
      ignoreBtn.textContent = "Not mine";
      ignoreBtn.addEventListener("click", closeProposalSheet);

      const claimBtn = document.createElement("button");
      claimBtn.type = "button";
      claimBtn.className = "btn-gold sm";
      claimBtn.dataset["joinClaim"] = "1";
      claimBtn.append(iconEl(document, "shield", { size: 12 }), t("span", "Claim as my device"));
      rightActs.append(ignoreBtn, claimBtn);

      rejectBtn.addEventListener("click", async () => {
        rejectBtn.disabled = true;
        claimBtn.disabled = true;
        errP.hidden = true;
        try {
          const r = await rejectPendingJoin(deps.ask, j.index);
          if (!r.ok) {
            errP.textContent = `Reject failed (${r.error.code}${r.error.message ? `: ${r.error.message}` : ""})`;
            errP.hidden = false;
            return;
          }
          deps.recordHistory({
            kind: "gov",
            line: "join",
            seat: `join #${j.index}`,
            summary: `Rejected join request #${j.index}`,
          });
          deps.showReceipt(`Rejected join request #${j.index}, device ${quoted(j.device_name)}`);
          closeProposalSheet();
          await deps.refreshInbox();
          deps.draw();
          if (deps.isOverlaySurface) deps.renderOverlay(true);
        } finally {
          rejectBtn.disabled = false;
          claimBtn.disabled = false;
        }
      });

      claimBtn.addEventListener("click", async () => {
        rejectBtn.disabled = true;
        claimBtn.disabled = true;
        errP.hidden = true;
        try {
          const res = await claimPendingJoin(deps.ask, j.index);
          if (!res.ok) {
            errP.textContent = `Claim failed (${res.error.code}${res.error.message ? `: ${res.error.message}` : ""})`;
            errP.hidden = false;
            return;
          }
          await deps.refreshInbox();
          await openProposalSheet(res.proposal_id, {
            fromJoin: true,
            joinRejoin: j.rejoin === true,
          });
          deps.draw();
        } finally {
          rejectBtn.disabled = false;
          claimBtn.disabled = false;
        }
      });

      foot.append(rejectBtn, rightActs);
      sheet.append(infoNote, kvBox, errP, foot);
      if (deps.isOverlaySurface) requestAnimationFrame(() => deps.renderOverlay(true));
    }
  }

  return {
    openProposalSheet,
    openJoinSheet,
    openDecisionSheet,
    closeProposalSheet,
    renderProposalSheet,
    syncOverlaySheetBodyClass,
  };
}
