// Permission lens inspector and dry-run policy probe (#perm-inspector).

import { prefersReducedMotion, te } from "./canvas-shared.js";
import { iconEl } from "./icons.js";
import { quoted, textElement, visible } from "./text.js";
import { dryRunDispatch, evaluatePermissions } from "./threads.js";

const SAFE_CLI_WORD_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SAFE_USER_TOKEN_RE = /^[a-z0-9][a-z0-9:_-]{0,95}$/;

/**
 * @typedef {{
 *   user: string,
 *   name: string,
 *   prefix: string,
 * }} CollaboratorEntry
 *
 * @typedef {{
 *   line: string,
 *   view: "owner" | "collaborator",
 *   owner: string | null,
 *   self: string | null,
 *   collaborators: CollaboratorEntry[],
 *   stale: boolean,
 * }} CollaboratorLineInfo
 *
 * @typedef {{
 *   line: string,
 *   inviter: string,
 *   prefix: string,
 *   expires: number,
 * }} WaitingInviteEntry
 *
 * @typedef {{
 *   line: string,
 *   user: string,
 *   role: "owner" | "invited",
 *   until: number,
 *   devices: { device_name: string, check_code: string }[],
 * }} WaitingOpeningEntry
 */

/**
 * Returns `value` only when it is a strict single CLI identifier (`[a-z0-9_-]{1,64}`),
 * otherwise `null` so untrusted strings are never interpolated into terminal commands.
 * @param {unknown} value
 * @returns {string | null}
 */
export function safeCliWord(value) {
  return typeof value === "string" && SAFE_CLI_WORD_RE.test(value) ? value : null;
}

/**
 * Normalizes a `collaborator.list` RPC response (§4.14, §6.1, §6.2, #705).
 * Enforces §6.2 privacy on the client as well: when `view === "collaborator"`, keeps at most
 * the viewer's own entry (`user === self`) and never retains or hints at other collaborators.
 * Returns `null` when unsupported or malformed.
 * @param {unknown} raw
 * @returns {CollaboratorLineInfo | null}
 */
export function parseCollaboratorList(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  const line = typeof r["line"] === "string" ? r["line"].trim() : "";
  if (line === "") return null;
  if (r["view"] !== "owner" && r["view"] !== "collaborator") return null;
  const view = r["view"];
  const owner =
    typeof r["owner"] === "string" && r["owner"].trim() !== "" ? r["owner"].trim() : null;
  const self = typeof r["self"] === "string" && r["self"].trim() !== "" ? r["self"].trim() : null;
  const rawList = Array.isArray(r["collaborators"]) ? r["collaborators"] : [];
  /** @type {CollaboratorEntry[]} */
  const collaborators = [];
  for (const item of rawList) {
    if (item === null || typeof item !== "object") continue;
    const c = /** @type {Record<string, unknown>} */ (item);
    const user = typeof c["user"] === "string" ? c["user"].trim() : "";
    if (user === "") continue;
    if (view === "collaborator" && (self === null || user !== self)) continue;
    const name = typeof c["name"] === "string" ? c["name"].trim() : "";
    const prefix = typeof c["prefix"] === "string" ? c["prefix"].trim() : "";
    collaborators.push({ user, name, prefix });
  }
  return {
    line,
    view,
    owner,
    self,
    collaborators,
    stale: r["stale"] === true,
  };
}

/**
 * Normalizes `local.status.invites` (§4.14 `WaitingInvite[]`).
 * @param {unknown} rawLocal
 * @returns {WaitingInviteEntry[]}
 */
export function parseWaitingInvites(rawLocal) {
  if (rawLocal === null || rawLocal === undefined || typeof rawLocal !== "object") return [];
  const list = /** @type {Record<string, unknown>} */ (rawLocal)["invites"];
  if (!Array.isArray(list)) return [];
  /** @type {WaitingInviteEntry[]} */
  const out = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const i = /** @type {Record<string, unknown>} */ (item);
    const line = typeof i["line"] === "string" ? i["line"].trim() : "";
    const inviter = typeof i["inviter"] === "string" ? i["inviter"].trim() : "";
    const prefix = typeof i["prefix"] === "string" ? i["prefix"].trim() : "";
    const expires =
      typeof i["expires"] === "number" && Number.isFinite(i["expires"]) ? i["expires"] : 0;
    if (line === "" || inviter === "") continue;
    out.push({ line, inviter, prefix, expires });
  }
  return out;
}

/**
 * Normalizes `local.status.openings` (§4.14 / §5.11 `WaitingOpening[]`).
 * @param {unknown} rawLocal
 * @returns {WaitingOpeningEntry[]}
 */
export function parseWaitingOpenings(rawLocal) {
  if (rawLocal === null || rawLocal === undefined || typeof rawLocal !== "object") return [];
  const list = /** @type {Record<string, unknown>} */ (rawLocal)["openings"];
  if (!Array.isArray(list)) return [];
  /** @type {WaitingOpeningEntry[]} */
  const out = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const o = /** @type {Record<string, unknown>} */ (item);
    const line = typeof o["line"] === "string" ? o["line"].trim() : "";
    const user = typeof o["user"] === "string" ? o["user"].trim() : "";
    const role = o["role"] === "owner" ? "owner" : o["role"] === "invited" ? "invited" : null;
    const until = typeof o["until"] === "number" && Number.isFinite(o["until"]) ? o["until"] : 0;
    if (line === "" || user === "" || role === null) continue;
    /** @type {{ device_name: string, check_code: string }[]} */
    const devices = [];
    if (role === "owner" && Array.isArray(o["devices"])) {
      for (const d of o["devices"]) {
        if (d === null || typeof d !== "object") continue;
        const rec = /** @type {Record<string, unknown>} */ (d);
        const dn = typeof rec["device_name"] === "string" ? rec["device_name"] : "";
        const cc = typeof rec["check_code"] === "string" ? rec["check_code"].trim() : "";
        if (dn !== "" || cc !== "") devices.push({ device_name: dn, check_code: cc });
      }
    }
    out.push({ line, user, role, until, devices });
  }
  return out;
}

/**
 * Formats a Unix-ms timestamp in compact local time (`YYYY-MM-DD HH:MM`), or `""` when invalid.
 * @param {number} ms
 * @returns {string}
 */
function formatUnixMsLocal(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Renders the read-only People, Waiting Computers, Invitations & Openings panel in Ops (`#people-body`, #705).
 * Untrusted names of people, computers, and lines are always placed in standalone `<dd>` cells beside
 * fixed `<dt>` labels — never interpolated inside prose sentences.
 *
 * @param {{
 *   doc: Document,
 *   hostEl: HTMLElement | null,
 *   line: string | null,
 *   me: string,
 *   localDevice: string | null,
 *   objects: Map<string, Record<string, unknown>>,
 *   collaborators: CollaboratorLineInfo | null,
 *   joins: import("./threads.js").DecisionJoin[],
 *   invites: WaitingInviteEntry[],
 *   openings: WaitingOpeningEntry[],
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   onOpenJoin?: (j: import("./threads.js").DecisionJoin) => void,
 * }} opts
 */
export function renderPeopleOpsPanel(opts) {
  const { doc, hostEl } = opts;
  if (hostEl === null) return;

  /** @type {Map<string, number>} */
  const seatCountsByUser = new Map();
  let ownSeatCount = 0;
  for (const o of opts.objects.values()) {
    if (!("instance" in o)) continue;
    const u = typeof o["user"] === "string" && o["user"].trim() !== "" ? o["user"].trim() : null;
    if (u !== null) {
      seatCountsByUser.set(u, (seatCountsByUser.get(u) ?? 0) + 1);
      if (u === opts.me) ownSeatCount += 1;
    }
  }

  const sig = JSON.stringify({
    line: opts.line,
    me: opts.me,
    collab: opts.collaborators,
    counts: [...seatCountsByUser.entries()].sort(),
    joins: opts.joins,
    invites: opts.invites,
    openings: opts.openings,
  });
  if (hostEl.getAttribute("data-sig") === sig) return;
  hostEl.setAttribute("data-sig", sig);

  /** @param {string} tag @param {unknown} text @param {string} [cls] */
  const el = (tag, text, cls) => textElement(doc, tag, text, cls ? { className: cls } : undefined);

  /**
   * Appends one fixed-label `<dt>` / `<dd>` pair to `dl`.
   * @param {HTMLElement} dl
   * @param {string} label
   * @param {string} value
   * @param {{ mono?: boolean }} [o]
   */
  const addRow = (dl, label, value, o) => {
    dl.append(el("dt", label), el("dd", value, o?.mono ? "mono" : undefined));
  };

  /**
   * Appends a terminal command row (`<dt>` + `<dd><code>cmd</code> <button>Copy</button></dd>`).
   * @param {HTMLElement} dl
   * @param {string} label
   * @param {string} command
   */
  const addCmdRow = (dl, label, command) => {
    const dd = doc.createElement("dd");
    dd.className = "people-cmd-dd";
    const code = el("code", command, "people-cmd-code");
    const copyBtn = /** @type {HTMLButtonElement} */ (el("button", "Copy", "btn-subtle sm"));
    copyBtn.type = "button";
    copyBtn.title = `Copy: ${command}`;
    copyBtn.addEventListener("click", () => opts.copyText(command, copyBtn));
    dd.append(code, copyBtn);
    dl.append(el("dt", label), dd);
  };

  /** @type {HTMLElement[]} */
  const sections = [];
  const safeLine = safeCliWord(opts.line);

  // 1. Who takes part on this line (`collaborator.list`)
  const lineSec = doc.createElement("div");
  lineSec.className = "people-sec";
  lineSec.dataset["peopleSection"] = "on-line";
  lineSec.append(el("h4", "Who takes part on this line", "people-sec-head"));
  if (opts.line !== null && opts.line !== "") {
    const lineMetaDl = doc.createElement("dl");
    lineMetaDl.className = "people-kv is-compact";
    addRow(lineMetaDl, "Line", opts.line, { mono: true });
    lineSec.append(lineMetaDl);
  }

  const info = opts.collaborators;
  if (info === null) {
    lineSec.append(
      el(
        "p",
        "Local line or collaborator list not available from this process.",
        "hint people-empty",
      ),
    );
    const guideDl = doc.createElement("dl");
    guideDl.className = "people-kv is-compact";
    addCmdRow(guideDl, "Invite on a LAN hub", "batolin invite new");
    lineSec.append(guideDl);
  } else {
    if (info.stale) {
      lineSec.append(
        el(
          "p",
          "The hub cannot be reached right now: this list may be out of date.",
          "people-stale-note",
        ),
      );
    }

    if (info.view === "collaborator") {
      // Spec §6.2: Collaborator sees ONLY the line owner and their own entry — never other collaborators.
      if (info.owner !== null) {
        const ownerCard = doc.createElement("div");
        ownerCard.className = "people-card";
        ownerCard.dataset["peopleRole"] = "owner";
        const dl = doc.createElement("dl");
        dl.className = "people-kv";
        addRow(dl, "Role", "Line owner");
        addRow(dl, "Account", info.owner, { mono: true });
        addRow(dl, "Computers", "their computers are not shown to you");
        const ownerSeats = seatCountsByUser.get(info.owner) ?? 0;
        addRow(
          dl,
          "Visible seats",
          ownerSeats > 0
            ? `${ownerSeats} ${ownerSeats === 1 ? "seat" : "seats"} opened to you`
            : "no seats opened to you now",
        );
        ownerCard.append(dl);
        lineSec.append(ownerCard);
      }

      const selfEntry = info.collaborators[0] ?? null;
      const selfUser = selfEntry?.user ?? info.self ?? opts.me;
      const selfCard = doc.createElement("div");
      selfCard.className = "people-card";
      selfCard.dataset["peopleRole"] = "self";
      const selfDl = doc.createElement("dl");
      selfDl.className = "people-kv";
      addRow(selfDl, "Role", "You (takes part on this line)");
      if (selfEntry !== null && selfEntry.name !== "" && selfEntry.name !== selfUser) {
        addRow(selfDl, "Name", selfEntry.name);
      }
      if (selfUser !== "") addRow(selfDl, "Account", selfUser, { mono: true });
      if (selfEntry !== null && selfEntry.prefix !== "") {
        addRow(selfDl, "Seat prefix", `${selfEntry.prefix}*`, { mono: true });
      }
      const myCount = seatCountsByUser.get(selfUser) ?? ownSeatCount;
      addRow(
        selfDl,
        "Status",
        myCount > 0
          ? `${myCount} of your ${myCount === 1 ? "seat" : "seats"} on this line`
          : "takes part, with no seat yet: a session of yours is still to join",
      );
      if (safeLine !== null) {
        addCmdRow(selfDl, "Leave line", `batolin line leave ${safeLine}`);
      }
      selfCard.append(selfDl);
      lineSec.append(selfCard);
    } else {
      // Owner view: list every collaborator taking part, including those with 0 seats yet.
      if (info.collaborators.length === 0) {
        lineSec.append(
          el("p", "No collaborators take part on this line yet.", "hint people-empty"),
        );
      } else {
        for (const c of info.collaborators) {
          const card = doc.createElement("div");
          card.className = "people-card";
          card.dataset["peopleCollaborator"] = c.user;
          const dl = doc.createElement("dl");
          dl.className = "people-kv";
          addRow(dl, "Name", c.name !== "" ? c.name : c.user);
          addRow(dl, "Account", c.user, { mono: true });
          if (c.prefix !== "") {
            addRow(dl, "Seat prefix", `${c.prefix}*`, { mono: true });
          }
          addRow(dl, "Computers", "their computers are not shown to you");
          const count = seatCountsByUser.get(c.user) ?? 0;
          addRow(
            dl,
            "Status",
            count > 0
              ? `takes part (${count} ${count === 1 ? "seat" : "seats"} on board)`
              : "takes part, with no seat yet: a session of theirs is still to join",
          );
          const safeUser =
            typeof c.user === "string" && SAFE_USER_TOKEN_RE.test(c.user) ? c.user : null;
          if (safeLine !== null && safeUser !== null) {
            addCmdRow(dl, "Take off line", `batolin collaborator rm ${safeLine} ${safeUser}`);
          }
          card.append(dl);
          lineSec.append(card);
        }
      }

      const cmdDl = doc.createElement("dl");
      cmdDl.className = "people-kv is-compact people-cmd-guide";
      addCmdRow(cmdDl, "New invitation", "batolin invite new");
      if (safeLine !== null) {
        addCmdRow(cmdDl, "Invite existing user", `batolin invite create ${safeLine} --to <name>`);
      }
      addCmdRow(cmdDl, "Remove hub account", "batolin hub user remove <name>");
      lineSec.append(cmdDl);
    }
  }
  sections.push(lineSec);

  // 2. Computers waiting to be checked (distinct from people who already take part)
  if (opts.joins.length > 0) {
    const joinSec = doc.createElement("div");
    joinSec.className = "people-sec";
    joinSec.dataset["peopleSection"] = "waiting-computers";
    joinSec.append(
      el("h4", "Computers waiting to be checked (do not take part yet)", "people-sec-head"),
    );
    for (const j of opts.joins) {
      const card = doc.createElement("div");
      card.className = "people-card is-waiting";
      card.dataset["peopleWaitingJoin"] = String(j.index);
      const dl = doc.createElement("dl");
      dl.className = "people-kv";
      const adm = j.admission ?? null;
      addRow(
        dl,
        "State",
        adm !== null
          ? adm.kind === "own"
            ? "Own computer waiting to be checked in terminal (not on the line yet)"
            : "Invited computer waiting to be checked in terminal (does not take part yet)"
          : j.rejoin
            ? "Computer asking to rejoin (waiting to be claimed)"
            : "Computer on LAN waiting to be claimed",
      );
      addRow(dl, "Computer name", quoted(j.device_name), { mono: true });
      if (adm !== null && adm.name !== "") {
        addRow(dl, "Invited name", adm.name, { mono: true });
      }
      if (adm !== null && adm.line !== "") {
        addRow(dl, "Line", adm.line, { mono: true });
      }
      if (j.address !== "") {
        addRow(dl, "Address", j.address, { mono: true });
      }
      if (adm !== null) {
        const safeAdmName = adm.kind === "own" ? null : safeCliWord(adm.name);
        addCmdRow(
          dl,
          "Admit in terminal",
          safeAdmName !== null ? `batolin invite admit ${safeAdmName}` : "batolin invite admit",
        );
      } else if (opts.onOpenJoin !== undefined) {
        const dd = doc.createElement("dd");
        const btn = /** @type {HTMLButtonElement} */ (
          el("button", "Inspect in inbox", "btn-subtle sm")
        );
        btn.type = "button";
        btn.addEventListener("click", () => opts.onOpenJoin?.(j));
        dd.append(btn);
        dl.append(el("dt", "Action"), dd);
      }
      card.append(dl);
      joinSec.append(card);
    }
    sections.push(joinSec);
  }

  // 3. Invitations waiting for you (`local.status.invites`, read-only + CLI commands)
  if (opts.invites.length > 0) {
    const invSec = doc.createElement("div");
    invSec.className = "people-sec";
    invSec.dataset["peopleSection"] = "invites";
    invSec.append(el("h4", "Invitations for you", "people-sec-head"));
    for (const inv of opts.invites) {
      const card = doc.createElement("div");
      card.className = "people-card is-invite";
      card.dataset["peopleInviteLine"] = inv.line;
      const dl = doc.createElement("dl");
      dl.className = "people-kv";
      addRow(dl, "Line", inv.line, { mono: true });
      addRow(dl, "Invited by", inv.inviter, { mono: true });
      if (inv.prefix !== "") addRow(dl, "Seat prefix", `${inv.prefix}*`, { mono: true });
      const untilStr = formatUnixMsLocal(inv.expires);
      if (untilStr !== "") addRow(dl, "Open until", untilStr);
      const safeInvLine = safeCliWord(inv.line);
      if (safeInvLine !== null) {
        addCmdRow(dl, "Accept in terminal", `batolin invite accept ${safeInvLine}`);
        addCmdRow(dl, "Decline in terminal", `batolin invite decline ${safeInvLine}`);
      } else {
        addCmdRow(dl, "List in terminal", "batolin invite ls");
      }
      card.append(dl);
      invSec.append(card);
    }
    sections.push(invSec);
  }

  // 4. Seats waiting to open (`local.status.openings`, read-only + check code + CLI commands)
  if (opts.openings.length > 0) {
    const openSec = doc.createElement("div");
    openSec.className = "people-sec";
    openSec.dataset["peopleSection"] = "openings";
    openSec.append(el("h4", "Seats waiting to open", "people-sec-head"));
    for (const op of opts.openings) {
      const card = doc.createElement("div");
      card.className = "people-card is-opening";
      card.dataset["peopleOpeningLine"] = op.line;
      const dl = doc.createElement("dl");
      dl.className = "people-kv";
      addRow(dl, "Line", op.line, { mono: true });
      addRow(dl, op.role === "owner" ? "Collaborator" : "Line owner", op.user, { mono: true });
      addRow(
        dl,
        "State",
        op.role === "owner"
          ? "Ask them in person or by phone whether the check code matches before opening; no message passes until then."
          : "Waiting for the line owner to confirm which computer is yours; seats cannot write to each other yet.",
      );
      if (op.role === "owner") {
        for (const d of op.devices) {
          if (d.device_name !== "") {
            addRow(dl, "Computer name", quoted(d.device_name), { mono: true });
          }
          if (d.check_code !== "") {
            addRow(dl, "Check code", d.check_code, { mono: true });
          }
        }
      }
      const untilStr = formatUnixMsLocal(op.until);
      if (untilStr !== "") addRow(dl, "Open until", untilStr);
      if (op.role === "owner") {
        const safeOpLine = safeCliWord(op.line);
        const stripped = op.user.replace(/^lan:/, "");
        const safeTo = safeCliWord(stripped);
        if (safeOpLine !== null) {
          addCmdRow(
            dl,
            "Open in terminal",
            `batolin invite open ${safeOpLine} --to ${safeTo ?? "<name>"}`,
          );
        }
      }
      card.append(dl);
      openSec.append(card);
    }
    sections.push(openSec);
  }

  hostEl.replaceChildren(...sections);
}

/**
 * Floating Permission Governance & Live Dry-Run Policy Inspector (`#perm-inspector`),
 * visible when Canvas Lens === `"perm"`.
 *
 * @param {{
 *   doc: Document,
 *   el: HTMLElement,
 *   visible: boolean,
 *   rules: Record<string, unknown> | null,
 *   objects: Map<string, Record<string, unknown>>,
 *   me: string,
 *   localDevice?: string | null,
 *   lineRole?: "owner" | "collaborator" | "unknown",
 *   actor: string,
 *   dryTarget: string,
 *   dryTier: "passive" | "turn" | "now",
 *   onChangeTarget: (seat: string) => void,
 *   onChangeTier: (tier: "passive" | "turn" | "now") => void,
 *   onExitPermLens: () => void,
 * }} ctx
 * @returns {{ target: string, verdict: "allow" | "warn" | "deny" | null }}
 */
export function renderPermissionInspector(ctx) {
  const { doc, el } = ctx;
  if (!ctx.visible) {
    if (!el.hidden) {
      el.classList.remove("is-open");
      const prevTimer = Number(el.dataset["hideTimer"] ?? "0");
      if (prevTimer !== 0) clearTimeout(prevTimer);
      el.dataset["hideTimer"] = String(
        setTimeout(
          () => {
            if (!el.classList.contains("is-open")) {
              el.hidden = true;
              el.replaceChildren();
            }
          },
          prefersReducedMotion() ? 0 : 190,
        ),
      );
    }
    return { target: "", verdict: null };
  }
  const prevTimer = Number(el.dataset["hideTimer"] ?? "0");
  if (prevTimer !== 0) {
    clearTimeout(prevTimer);
    delete el.dataset["hideTimer"];
  }
  const wasHidden = el.hidden;
  el.hidden = false;
  if (wasHidden) {
    el.classList.remove("is-open");
    void el.offsetWidth;
    requestAnimationFrame(() => el.classList.add("is-open"));
  } else {
    el.classList.add("is-open");
  }
  const ruleOpts = {
    localDevice: ctx.localDevice ?? null,
    ...(ctx.lineRole === "owner" || ctx.lineRole === "collaborator" ? { role: ctx.lineRole } : {}),
  };
  const mat = evaluatePermissions(ctx.rules, ctx.objects, ctx.me, ctx.actor, ruleOpts);
  const allSeats = [...ctx.objects.values()]
    .filter((o) => "instance" in o)
    .map((o) => String(o["seat"]))
    .filter((s) => s !== ctx.actor)
    .sort((a, b) => a.localeCompare(b));
  const target = allSeats.includes(ctx.dryTarget) ? ctx.dryTarget : (allSeats[0] ?? "");

  const head = doc.createElement("div");
  head.className = "pi-head";
  const actorEl = doc.createElement("span");
  actorEl.className = "pi-actor";
  actorEl.append(
    iconEl(doc, "shield", { size: 14 }),
    te(doc, "span", mat.isPerson ? `you (${ctx.me})` : `@${ctx.actor}`),
  );
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn-subtle sm";
  closeBtn.textContent = "Exit lens";
  closeBtn.addEventListener("click", ctx.onExitPermLens);
  head.append(actorEl, closeBtn);

  const stats = doc.createElement("div");
  stats.className = "pi-stats";
  stats.append(
    te(doc, "span", `Allow ${mat.allowCount}`, { className: "pi-pill is-allow" }),
    ...(mat.manageCount > 0
      ? [te(doc, "span", `Manage ${mat.manageCount}`, { className: "pi-pill is-manage" })]
      : []),
    ...(mat.denyCount > 0
      ? [te(doc, "span", `Deny ${mat.denyCount}`, { className: "pi-pill is-deny" })]
      : []),
    ...(mat.isolatedCount > 0
      ? [te(doc, "span", `Isolated ${mat.isolatedCount}`, { className: "pi-pill is-iso" })]
      : []),
  );

  const dry = doc.createElement("div");
  dry.className = "pi-dry";
  dry.append(te(doc, "span", "Dry-run rule probe", { className: "pi-sub" }));

  const row = doc.createElement("div");
  row.className = "pi-dry-row";
  const sel = doc.createElement("select");
  sel.className = "pi-dry-sel";
  sel.id = "pi-target-sel";
  sel.setAttribute("aria-label", "Probe target seat");
  for (const s of allSeats) {
    const opt = doc.createElement("option");
    opt.value = s;
    opt.textContent = visible(`→ @${s}`);
    sel.append(opt);
  }
  sel.value = target;
  sel.addEventListener("change", () => ctx.onChangeTarget(sel.value));

  const tiers = doc.createElement("div");
  tiers.className = "pi-tier-group";
  for (const tier of /** @type {const} */ (["passive", "turn", "now"])) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = `pi-tier-btn${ctx.dryTier === tier ? " is-on" : ""}`;
    b.dataset["dryTier"] = tier;
    b.textContent = tier;
    b.addEventListener("click", () => ctx.onChangeTier(tier));
    tiers.append(b);
  }
  row.append(sel, tiers);
  dry.append(row);

  /** @type {"allow" | "warn" | "deny" | null} */
  let dryVerdict = null;
  if (target !== "") {
    const v = dryRunDispatch(
      ctx.rules,
      ctx.objects,
      ctx.me,
      ctx.actor,
      target,
      ctx.dryTier,
      ruleOpts,
    );
    dryVerdict = v.verdict;
    const box = doc.createElement("div");
    box.className = `pi-verdict is-${v.verdict}`;
    box.id = "pi-verdict";
    box.append(te(doc, "b", v.headline), te(doc, "span", v.detail));
    dry.append(box);
  }

  el.replaceChildren(head, stats, dry);
  return { target, verdict: dryVerdict };
}

/**
 * Renders the live interactive MiniMap radar in `#canvas-minimap`.
 * @param {Document} doc
 * @param {HTMLElement} minimapEl
 * @param {import("./graph.js").TerritoryLayout} lay
 * @param {HTMLElement} viewportEl
 * @param {{ tx: number, ty: number, scale: number }} cam
 * @param {(svgX: number, svgY: number, svgW: number, svgH: number) => void} onPanToSvg
 */
