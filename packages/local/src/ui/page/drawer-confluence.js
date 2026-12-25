// Drawer-embedded read-only cross-seat Line Confluence view & two-plane spatial zoom:
//   - Renders flush 1px hairline scope tabs (`Line stream | @seat…`) inside `#seat-drawer`.
//   - Merges line messages (`messages` / `threads`) and own-seat `0036` transcript turns into a
//     read-only chronological stream (`ORDER BY tsMs ASC`), stripping `tool_call` / `tool_result`
//     step noise, excluding `$sys.*` routine system notices and §6.2 foreign-user transcripts,
//     and folding relay/handover protocol headers into compact 1-line dividers.
//   - Anchors the right-edge dotted jump rail strictly to real human turns (`>= 2`).
//   - Supports trackpad pinch/spread (`wheel` with `ctrlKey`) spatial zoom between Single-Seat
//     Focus and Line Confluence planes without leaving WAAPI `fill: "forwards"` blank states.
// Pure DOM nodes only; 100% CSP safe.

import {
  formatTranscriptTime,
  groupTranscriptTurns,
  hostCapabilities,
  isArchivedSeat,
  isSeat,
  normalizeTranscript,
  seatQuestion,
  seatTitle,
  stateClass,
} from "./graph.js";
import { hostIconName, iconEl } from "./icons.js";
import { prefersReducedMotion } from "./motion.js";
import { renderPlainText, textElement, visible } from "./text.js";

/**
 * @typedef {{
 *   hubSeat: string | null,
 *   candidateSeats: string[],
 *   activeSeats: string[],
 * }} LineConfluenceScope
 */

/**
 * @typedef {{
 *   id: string,
 *   eventKind: "inbound" | "outbound" | "protocol",
 *   ts: string,
 *   tsMs: number,
 *   seat: string,
 *   seatLabel: string,
 *   seatHost: string,
 *   fromKind?: "person" | "seat",
 *   fromSeat?: string | null,
 *   fromLabel?: string,
 *   body: string,
 *   protocolSummary?: string,
 *   isBlockedQuestion?: boolean,
 * }} ConfluenceEvent
 */

/**
 * @typedef {{
 *   el: HTMLElement,
 *   time: string,
 *   preview: string,
 * }} ConfluenceJumpAnchor
 */

/** @type {WeakMap<HTMLElement, () => void>} */
const railCleanupByScroll = new WeakMap();

/**
 * Extracts the star hub seat name from `rules.show`'s rules object if present.
 * @param {Record<string, unknown> | null | undefined} rules
 * @returns {string | null}
 */
export function extractStarHubSeat(rules) {
  if (rules === null || rules === undefined || typeof rules !== "object") return null;
  const star = /** @type {{ hub?: unknown } | undefined} */ (rules["star"]);
  const hub = typeof star?.hub === "string" ? star.hub.trim() : "";
  return hub !== "" ? hub : null;
}

/**
 * Resolves active seats participating in the read-only Line Confluence stream.
 * @param {{
 *   focalSeat: string | null,
 *   hubSeat: string | null,
 *   objects: ReadonlyMap<string, Record<string, unknown>>,
 *   excludedSeats?: ReadonlySet<string>,
 * }} opts
 * @returns {LineConfluenceScope}
 */
export function resolveLineConfluenceScope(opts) {
  const { focalSeat, hubSeat, objects, excludedSeats } = opts;
  /** @type {string[]} */
  const candidateSeats = [];
  const seen = new Set();

  /** @param {string | null} name */
  const pushIfSeat = (name) => {
    if (!name || seen.has(name)) return;
    const obj = objects.get(name);
    if (obj === undefined || !isSeat(obj) || isArchivedSeat(obj)) return;
    seen.add(name);
    candidateSeats.push(name);
  };

  pushIfSeat(hubSeat);
  const rest = [...objects.entries()]
    .filter(([, obj]) => isSeat(obj) && !isArchivedSeat(obj))
    .map(([key, obj]) =>
      typeof obj["seat"] === "string" && obj["seat"] !== "" ? obj["seat"] : key,
    )
    .sort((a, b) => a.localeCompare(b));
  for (const sn of rest) pushIfSeat(sn);
  if (focalSeat !== null) pushIfSeat(focalSeat);

  const filtered = candidateSeats.filter((sn) => !excludedSeats?.has(sn));
  return {
    hubSeat: hubSeat !== null && seen.has(hubSeat) ? hubSeat : null,
    candidateSeats,
    activeSeats: filtered.length > 0 ? filtered : candidateSeats,
  };
}

const PROTOCOL_HEADER_PATTERNS = [
  /\bHandover\s+Prep\b/i,
  /\bContext\s+Handover\b/i,
  /\bContext\s+Relay\b/i,
  /^\[(?:Handover|Context\s+Relay|Relay\s+Sync|CC\s*->\s*@[^\]]+)\]/i,
  /^\[Background\s+(?:Task|Schedule)[^\]]*\]/i,
];

/**
 * Collapses machine-generated handover / relay / CC markers into a compact 1-line summary.
 * @param {string} rawText
 * @param {string} actorLabel
 * @returns {{ summary: string, rawText: string } | null}
 */
export function classifyProtocolRelayPacket(rawText, actorLabel) {
  const trimmed = (rawText || "").trim();
  if (trimmed === "") return null;
  const head = trimmed.slice(0, 260);
  if (!PROTOCOL_HEADER_PATTERNS.some((re) => re.test(head))) return null;

  const who = visible(actorLabel || "system");
  const ccMatch = /^\[CC\s*->\s*@([^\]]+)\]/i.exec(trimmed);
  if (ccMatch !== null) {
    return {
      summary: `↻ CC synced to @${visible(ccMatch[1] ?? "hub")}`,
      rawText: trimmed,
    };
  }
  if (/^\[Background\s+(?:Task|Schedule)/i.test(trimmed)) {
    return {
      summary: `↻ ${who} background task control`,
      rawText: trimmed,
    };
  }
  const pctMatch = /(\d{2,3})\s*%/.exec(head);
  const pct = pctMatch !== null ? ` (${pctMatch[1]}%)` : "";
  return {
    summary: `↻ ${who} context handover${pct}`,
    rawText: trimmed,
  };
}

/** @param {string} text */
function normDedupPrefix(text) {
  return text
    .replace(/^>\s*\[[^\]]+\][^\n]*\n*/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48)
    .toLowerCase();
}

/** @param {unknown} raw @param {number} maxLen */
function clipLine(raw, maxLen) {
  const flat = visible(
    String(raw ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Builds the deterministic read-only cross-seat confluence timeline (`ORDER BY tsMs ASC`).
 * @param {{
 *   activeSeats: readonly string[],
 *   hubSeat: string | null,
 *   objects: ReadonlyMap<string, Record<string, unknown>>,
 *   messages?: ReadonlyMap<string, Record<string, unknown>> | Iterable<Record<string, unknown>> | null,
 *   transcriptsBySeat?: ReadonlyMap<string, readonly import("./graph.js").TranscriptItem[]> | null,
 *   me?: string,
 * }} opts
 * @returns {ConfluenceEvent[]}
 */
export function buildLineConfluenceEvents(opts) {
  const { activeSeats, hubSeat, objects, messages, transcriptsBySeat, me = "" } = opts;
  const activeSet = new Set(activeSeats);
  /** @param {string} sn */
  const labelFor = (sn) => {
    const o = objects.get(sn);
    const title = seatTitle(o, sn);
    return title ? `${title} (@${sn})` : `@${sn}`;
  };
  /** @param {string} sn */
  const hostFor = (sn) => hostCapabilities(objects.get(sn)).host;

  /** @type {ConfluenceEvent[]} */
  const events = [];
  /** @type {{ seat: string, norm: string, tsMs: number }[]} */
  const seenInbounds = [];
  /** @type {{ seat: string, norm: string, tsMs: number }[]} */
  const seenOutbounds = [];

  const isDuplicate = (
    /** @type {{ seat: string, norm: string, tsMs: number }[]} */ pool,
    /** @type {string} */ seat,
    /** @type {string} */ text,
    /** @type {number} */ tsMs,
  ) => {
    const norm = normDedupPrefix(text);
    if (norm === "") return true;
    return pool.some(
      (p) =>
        p.seat === seat &&
        (p.norm === norm || p.norm.startsWith(norm) || norm.startsWith(p.norm)) &&
        (p.tsMs === 0 || tsMs === 0 || Math.abs(p.tsMs - tsMs) <= 95_000),
    );
  };

  // 1. Line bus messages (excluding routine `$sys.*` notices)
  const rawMsgs =
    messages instanceof Map
      ? [...messages.values()]
      : messages !== null && messages !== undefined
        ? [...messages]
        : [];
  rawMsgs.sort((a, b) => String(a["ts"] ?? "").localeCompare(String(b["ts"] ?? "")));

  let fallbackClock = 1_000_000;
  for (const m of rawMsgs) {
    const subj = typeof m["subject"] === "string" ? m["subject"] : "";
    if (subj.startsWith("$sys.")) continue;
    const body = typeof m["body"] === "string" ? m["body"].trim() : "";
    if (body === "") continue;
    const id = typeof m["id"] === "string" && m["id"] !== "" ? m["id"] : `m-${fallbackClock}`;
    const ts = typeof m["ts"] === "string" ? m["ts"] : "";
    const parsedMs = Date.parse(ts);
    const tsMs = Number.isFinite(parsedMs) ? parsedMs : fallbackClock++;
    const fromObj = /** @type {{ kind?: unknown, name?: unknown } | undefined} */ (m["from"]);
    const fromKind = fromObj?.kind === "person" ? "person" : "seat";
    const fromName = typeof fromObj?.name === "string" ? fromObj.name : "";
    const msgKind = typeof m["kind"] === "string" ? m["kind"] : "";

    if (subj.startsWith("seat.") && msgKind !== "done" && msgKind !== "answer") {
      const targetSeat = subj.slice("seat.".length);
      if (
        activeSet.has(targetSeat) &&
        !(fromKind === "seat" && targetSeat === hubSeat && fromName !== "" && fromName !== hubSeat)
      ) {
        if (!isDuplicate(seenInbounds, targetSeat, body, tsMs)) {
          seenInbounds.push({ seat: targetSeat, norm: normDedupPrefix(body), tsMs });
          const proto = classifyProtocolRelayPacket(
            body,
            fromKind === "person" ? "You" : fromName ? `@${fromName}` : `@${targetSeat}`,
          );
          if (proto !== null) {
            events.push({
              id: `msg-in-proto-${id}`,
              eventKind: "protocol",
              ts,
              tsMs,
              seat: targetSeat,
              seatLabel: labelFor(targetSeat),
              seatHost: hostFor(targetSeat),
              body: proto.rawText,
              protocolSummary: proto.summary,
            });
          } else {
            events.push({
              id: `msg-in-${id}`,
              eventKind: "inbound",
              ts,
              tsMs,
              seat: targetSeat,
              seatLabel: labelFor(targetSeat),
              seatHost: hostFor(targetSeat),
              fromKind,
              fromSeat: fromKind === "seat" && fromName !== "" ? fromName : null,
              fromLabel: fromKind === "person" ? "You" : fromName !== "" ? `@${fromName}` : "Seat",
              body,
            });
          }
        }
        continue;
      }
    }

    if (
      fromKind === "seat" &&
      fromName !== "" &&
      activeSet.has(fromName) &&
      (subj.startsWith("person.") ||
        msgKind === "done" ||
        msgKind === "answer" ||
        msgKind === "question" ||
        (hubSeat !== null && subj === `seat.${hubSeat}`))
    ) {
      if (isDuplicate(seenOutbounds, fromName, body, tsMs)) continue;
      seenOutbounds.push({ seat: fromName, norm: normDedupPrefix(body), tsMs });
      const proto = classifyProtocolRelayPacket(body, `@${fromName}`);
      if (proto !== null) {
        events.push({
          id: `msg-out-proto-${id}`,
          eventKind: "protocol",
          ts,
          tsMs,
          seat: fromName,
          seatLabel: labelFor(fromName),
          seatHost: hostFor(fromName),
          body: proto.rawText,
          protocolSummary: proto.summary,
        });
      } else {
        events.push({
          id: `msg-out-${id}`,
          eventKind: "outbound",
          ts,
          tsMs,
          seat: fromName,
          seatLabel: labelFor(fromName),
          seatHost: hostFor(fromName),
          body,
          isBlockedQuestion: msgKind === "question",
        });
      }
    }
  }

  // 2. Own-seat 0036 transcript turns (prompts + final replies only; §6.2 excludes foreign users)
  for (const sn of activeSeats) {
    const seatObj = objects.get(sn);
    if (seatObj === undefined) continue;
    const owner = typeof seatObj["user"] === "string" ? seatObj["user"] : "";
    if (owner !== "" && me !== "" && owner !== me) continue;
    const liveEntries = transcriptsBySeat?.get(sn);
    const sig = /** @type {Record<string, unknown> | undefined} */ (seatObj["signals"]);
    const rawEntries =
      liveEntries !== undefined && liveEntries.length > 0
        ? [...liveEntries]
        : normalizeTranscript(sig?.["transcript"]);
    const isWorking = stateClass(seatObj["state"]) === "working";
    const turns = groupTranscriptTurns(rawEntries, { isWorking });

    for (let ti = 0; ti < turns.length; ti += 1) {
      const turn = turns[ti];
      if (turn === undefined) continue;
      if (turn.prompt !== null && turn.prompt.text.trim() !== "") {
        const pText = turn.prompt.text.trim();
        const pMs = Date.parse(turn.prompt.at);
        const tsMs = Number.isFinite(pMs) ? pMs : fallbackClock++;
        if (!isDuplicate(seenInbounds, sn, pText, tsMs)) {
          seenInbounds.push({ seat: sn, norm: normDedupPrefix(pText), tsMs });
          const proto = classifyProtocolRelayPacket(pText, `@${sn}`);
          if (proto !== null) {
            events.push({
              id: `tx-in-proto-${sn}-${ti}`,
              eventKind: "protocol",
              ts: turn.prompt.at,
              tsMs,
              seat: sn,
              seatLabel: labelFor(sn),
              seatHost: hostFor(sn),
              body: proto.rawText,
              protocolSummary: proto.summary,
            });
          } else {
            const isBusPrompt = turn.prompt.kind === "batolin";
            events.push({
              id: `tx-in-${sn}-${ti}`,
              eventKind: "inbound",
              ts: turn.prompt.at,
              tsMs,
              seat: sn,
              seatLabel: labelFor(sn),
              seatHost: hostFor(sn),
              fromKind: isBusPrompt ? "seat" : "person",
              fromSeat: null,
              fromLabel: isBusPrompt ? "Message via batolin" : "You",
              body: pText,
            });
          }
        }
      }

      if (turn.finalReply !== null && turn.finalReply.text.trim() !== "") {
        const rText = turn.finalReply.text.trim();
        const rMs = Date.parse(turn.finalReply.at || turn.prompt?.at || "");
        const tsMs = Number.isFinite(rMs) ? rMs : fallbackClock++;
        if (!isDuplicate(seenOutbounds, sn, rText, tsMs)) {
          seenOutbounds.push({ seat: sn, norm: normDedupPrefix(rText), tsMs });
          const proto = classifyProtocolRelayPacket(rText, `@${sn}`);
          if (proto !== null) {
            events.push({
              id: `tx-out-proto-${sn}-${ti}`,
              eventKind: "protocol",
              ts: turn.finalReply.at,
              tsMs,
              seat: sn,
              seatLabel: labelFor(sn),
              seatHost: hostFor(sn),
              body: proto.rawText,
              protocolSummary: proto.summary,
            });
          } else {
            events.push({
              id: `tx-out-${sn}-${ti}`,
              eventKind: "outbound",
              ts: turn.finalReply.at,
              tsMs,
              seat: sn,
              seatLabel: labelFor(sn),
              seatHost: hostFor(sn),
              body: rText,
              isBlockedQuestion:
                ti === turns.length - 1 && stateClass(seatObj["state"]) === "blocked",
            });
          }
        }
      }
    }

    // Fallback: surface active waiting question if seat has no transcript turns loaded yet
    const sq = seatQuestion(seatObj);
    const qText = (sq?.detail || sq?.text || "").trim();
    if (qText !== "" && !isDuplicate(seenOutbounds, sn, qText, 0)) {
      seenOutbounds.push({ seat: sn, norm: normDedupPrefix(qText), tsMs: 0 });
      events.push({
        id: `question-${sn}`,
        eventKind: "outbound",
        ts: "",
        tsMs: fallbackClock++,
        seat: sn,
        seatLabel: labelFor(sn),
        seatHost: hostFor(sn),
        body: qText,
        isBlockedQuestion: true,
      });
    }
  }

  events.sort((a, b) => a.tsMs - b.tsMs || a.id.localeCompare(b.id));
  return events;
}

/**
 * Renders the flush 1px hairline scope tabs (`Line stream | @seat…`) and optional seat filter popover.
 * @param {Document} doc
 * @param {HTMLElement} barEl
 * @param {HTMLElement | null} filterPopEl
 * @param {{
 *   scope: LineConfluenceScope,
 *   objects: ReadonlyMap<string, Record<string, unknown>>,
 *   currentSeat: string | null,
 *   isConfluence: boolean,
 *   excludedSeats: ReadonlySet<string>,
 *   filterOpen: boolean,
 *   onSelectConfluence: () => void,
 *   onSelectSingleSeat: (seat: string) => void,
 *   onToggleFilterOpen: () => void,
 *   onToggleSeatIncluded: (seat: string) => void,
 * }} opts
 */
export function renderDrawerScopeBar(doc, barEl, filterPopEl, opts) {
  const {
    scope,
    objects,
    currentSeat,
    isConfluence,
    excludedSeats,
    filterOpen,
    onSelectConfluence,
    onSelectSingleSeat,
    onToggleFilterOpen,
    onToggleSeatIncluded,
  } = opts;

  if (scope.candidateSeats.length <= 1) {
    barEl.hidden = true;
    barEl.replaceChildren();
    if (filterPopEl !== null) {
      filterPopEl.hidden = true;
      filterPopEl.replaceChildren();
    }
    return;
  }

  barEl.hidden = false;
  barEl.replaceChildren();

  const confBtn = doc.createElement("button");
  confBtn.type = "button";
  confBtn.id = "drawer-scope-confluence-btn";
  confBtn.className = `dsb-conf-pill${isConfluence ? " is-on" : ""}`;
  confBtn.setAttribute("aria-pressed", String(isConfluence));
  confBtn.title = isConfluence
    ? "Line stream active (spread trackpad or click a seat to focus)"
    : "Zoom out to read-only cross-seat line stream (pinch trackpad or ⌘-)";
  confBtn.append(
    textElement(doc, "span", "❖", { className: "dsb-glyph" }),
    textElement(doc, "span", "Line stream", { className: "dsb-conf-lbl" }),
    textElement(doc, "span", String(scope.activeSeats.length), { className: "dsb-cnt mono" }),
  );
  confBtn.addEventListener("click", () => onSelectConfluence());

  const sep = doc.createElement("span");
  sep.className = "dsb-sep";
  sep.setAttribute("aria-hidden", "true");

  const seatsRail = doc.createElement("div");
  seatsRail.className = "dsb-seats";

  for (const sn of scope.candidateSeats) {
    if (!scope.activeSeats.includes(sn) && sn !== currentSeat) continue;
    const obj = objects.get(sn);
    const st = stateClass(obj?.["state"]);
    const isHub = sn === scope.hubSeat;
    const title = seatTitle(obj, sn);
    const isSelected = !isConfluence && currentSeat === sn;
    const showActivePip = st === "working" || st === "blocked" || st === "failed";

    const seatBtn = doc.createElement("button");
    seatBtn.type = "button";
    seatBtn.className = `dsb-seat-pill${isSelected ? " is-on" : ""}${isHub ? " is-hub" : ""}`;
    seatBtn.setAttribute("data-scope-seat", sn);
    seatBtn.setAttribute("aria-pressed", String(isSelected));
    seatBtn.title = title ? `${title} (@${sn}) · Focus seat` : `@${sn} · Focus seat`;
    if (showActivePip) {
      const pip = doc.createElement("i");
      pip.className = `dsb-dot st-${st}`;
      seatBtn.append(pip);
    }
    seatBtn.append(textElement(doc, "span", `@${sn}`, { className: "dsb-seat-lbl mono" }));
    seatBtn.addEventListener("click", () => onSelectSingleSeat(sn));
    seatsRail.append(seatBtn);
  }

  barEl.append(confBtn, sep, seatsRail);

  if (scope.candidateSeats.length > 2) {
    const excludedCount = scope.candidateSeats.filter((s) => excludedSeats.has(s)).length;
    const filterBtn = doc.createElement("button");
    filterBtn.type = "button";
    filterBtn.id = "drawer-scope-filter-btn";
    filterBtn.className = `dsb-filter-btn${excludedCount > 0 ? " is-filtered" : ""}`;
    filterBtn.setAttribute("aria-expanded", String(filterOpen));
    filterBtn.title = "Filter seats in line stream";
    filterBtn.append(
      iconEl(doc, "filter", { size: 11 }),
      textElement(
        doc,
        "span",
        excludedCount > 0 ? `${scope.activeSeats.length}/${scope.candidateSeats.length}` : "Filter",
      ),
    );
    filterBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      onToggleFilterOpen();
    });
    barEl.append(filterBtn);
  }

  if (filterPopEl !== null) {
    if (!filterOpen || scope.candidateSeats.length <= 2) {
      filterPopEl.hidden = true;
      filterPopEl.replaceChildren();
    } else {
      filterPopEl.hidden = false;
      const rows = scope.candidateSeats.map((sn) => {
        const included = !excludedSeats.has(sn);
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = `dsb-filter-opt${included ? " is-on" : ""}`;
        btn.setAttribute("data-filter-seat", sn);
        btn.setAttribute("aria-pressed", String(included));
        btn.append(
          iconEl(doc, included ? "check" : "plus", { size: 10 }),
          textElement(doc, "span", `@${sn}`, { className: "mono" }),
        );
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          onToggleSeatIncluded(sn);
        });
        return btn;
      });
      filterPopEl.replaceChildren(...rows);
    }
  }
}

/**
 * Syncs the right-edge dotted jump rail anchored strictly to human (`You`) turns (`>= 2`).
 * @param {Document} doc
 * @param {HTMLElement} scrollEl
 * @param {HTMLElement | null} railEl
 * @param {readonly ConfluenceJumpAnchor[]} anchors
 */
export function syncConfluenceJumpRail(doc, scrollEl, railEl, anchors) {
  const prevCleanup = railCleanupByScroll.get(scrollEl);
  if (prevCleanup !== undefined) {
    prevCleanup();
    railCleanupByScroll.delete(scrollEl);
  }
  if (railEl === null) return;
  if (anchors.length < 2) {
    railEl.hidden = true;
    railEl.replaceChildren();
    return;
  }

  railEl.hidden = false;
  railEl.replaceChildren();

  const axis = doc.createElement("span");
  axis.className = "tx-rail-axis";
  axis.setAttribute("aria-hidden", "true");
  railEl.append(axis);

  /** @type {HTMLButtonElement[]} */
  const dotBtns = [];
  anchors.forEach((anc, idx) => {
    const snip = clipLine(anc.preview, 36) || `Message ${idx + 1}`;
    const tipLabel = anc.time ? `${anc.time} · ${snip}` : snip;
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "tx-rail-dot";
    btn.setAttribute("data-rail-idx", String(idx));
    btn.setAttribute("aria-label", `Jump to message ${idx + 1}: ${tipLabel}`);
    const pip = doc.createElement("i");
    pip.className = "tx-rail-pip";
    btn.append(pip, textElement(doc, "span", tipLabel, { className: "tx-rail-tip" }));
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (typeof scrollEl.scrollTo === "function") {
        scrollEl.scrollTo({ top: Math.max(0, anc.el.offsetTop - 10), behavior: "smooth" });
      } else {
        scrollEl.scrollTop = Math.max(0, anc.el.offsetTop - 10);
      }
    });
    railEl.append(btn);
    dotBtns.push(btn);
  });

  const layoutDots = () => {
    const sh = Math.max(1, scrollEl.scrollHeight || 1);
    const ch = Math.max(1, scrollEl.clientHeight || 1);
    const st = scrollEl.scrollTop || 0;
    const railH = Math.max(48, railEl.clientHeight || ch - 16);
    const padY = 6;
    const usableH = Math.max(20, railH - padY * 2);
    const minGap = anchors.length > 1 ? Math.min(12, usableH / anchors.length) : 12;

    const ys = anchors.map((anc, idx) => {
      if (sh <= ch + 4 && anchors.length > 1) {
        return padY + (idx / (anchors.length - 1)) * usableH;
      }
      const ratio = Math.max(0, Math.min(1, (anc.el.offsetTop || 0) / Math.max(1, sh - 24)));
      return padY + ratio * usableH;
    });
    for (let i = 1; i < ys.length; i += 1) {
      const prev = ys[i - 1] ?? 0;
      const cur = ys[i] ?? 0;
      if (cur < prev + minGap) ys[i] = prev + minGap;
    }
    const maxBottom = padY + usableH;
    if ((ys[ys.length - 1] ?? 0) > maxBottom) {
      ys[ys.length - 1] = maxBottom;
      for (let i = ys.length - 2; i >= 0; i -= 1) {
        const next = ys[i + 1] ?? maxBottom;
        const cur = ys[i] ?? 0;
        if (cur > next - minGap) ys[i] = Math.max(padY, next - minGap);
      }
    }

    const focusY = st + ch * 0.28;
    let activeIdx = 0;
    for (let i = 0; i < anchors.length; i += 1) {
      const anc = anchors[i];
      if (anc !== undefined && (anc.el.offsetTop || 0) <= focusY + 24) activeIdx = i;
    }
    if (sh > ch + 4 && st >= sh - ch - 12) activeIdx = anchors.length - 1;

    for (let i = 0; i < dotBtns.length; i += 1) {
      const btn = dotBtns[i];
      if (btn === undefined) continue;
      btn.style.top = `${(ys[i] ?? padY).toFixed(1)}px`;
      btn.classList.toggle("is-active", i === activeIdx);
    }
  };

  let rafId = 0;
  const onScroll = () => {
    if (rafId !== 0) return;
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        layoutDots();
      });
    } else {
      layoutDots();
    }
  };
  scrollEl.addEventListener("scroll", onScroll, { passive: true });
  railCleanupByScroll.set(scrollEl, () => {
    if (typeof scrollEl.removeEventListener === "function") {
      scrollEl.removeEventListener("scroll", onScroll);
    }
    if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
  });
  layoutDots();
}

/**
 * Renders the read-only cross-seat Line Confluence stream in flat drafting-line rows.
 * @param {Document} doc
 * @param {HTMLElement} paneEl
 * @param {HTMLElement | null} railEl
 * @param {{
 *   line: string,
 *   events: readonly ConfluenceEvent[],
 *   expandedKeys: Set<string>,
 *   focalSeat: string | null,
 *   forceScrollBottom?: boolean,
 *   onDiveSeat: (seat: string) => void,
 * }} opts
 */
export function renderLineConfluenceStream(doc, paneEl, railEl, opts) {
  const { line, events, expandedKeys, focalSeat, forceScrollBottom = false, onDiveSeat } = opts;
  const prevScrollTop = paneEl.scrollTop || 0;
  const wasNearBottom =
    !paneEl.scrollHeight || paneEl.scrollHeight - prevScrollTop - (paneEl.clientHeight || 0) < 72;

  paneEl.replaceChildren();

  if (events.length === 0) {
    syncConfluenceJumpRail(doc, paneEl, railEl, []);
    const empty = doc.createElement("div");
    empty.className = "conf-empty";
    empty.append(
      textElement(doc, "p", "No cross-seat turns recorded on this line yet.", {
        className: "conf-empty-title",
      }),
      textElement(
        doc,
        "p",
        "Messages and own-seat conversation turns appear here in chronological order.",
        { className: "conf-empty-sub" },
      ),
    );
    paneEl.append(empty);
    return;
  }

  const stream = doc.createElement("div");
  stream.className = "conf-stream";
  /** @type {ConfluenceJumpAnchor[]} */
  const humanAnchors = [];

  for (const ev of events) {
    if (ev.eventKind === "protocol") {
      const protoKey = `proto:${line}:${ev.id}`;
      const isOpen = expandedKeys.has(protoKey);
      const row = doc.createElement("div");
      row.className = `conf-proto-row${isOpen ? " is-open" : ""}`;
      row.setAttribute("data-conf-seat", ev.seat);

      const lineWrap = doc.createElement("div");
      lineWrap.className = "conf-proto-line";
      const toggleBtn = doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "conf-proto-btn";
      toggleBtn.setAttribute("aria-expanded", String(isOpen));
      const actSpan = textElement(doc, "span", isOpen ? " · Hide ▾" : " · Show raw ▸", {
        className: "conf-proto-act",
      });
      toggleBtn.append(textElement(doc, "span", ev.protocolSummary ?? "↻ Protocol relay"), actSpan);
      lineWrap.append(toggleBtn);

      const rawPre = textElement(doc, "pre", ev.body, {
        className: "conf-proto-raw mono",
        multiline: true,
      });
      rawPre.hidden = !isOpen;
      toggleBtn.addEventListener("click", () => {
        const next = !expandedKeys.has(protoKey);
        if (next) expandedKeys.add(protoKey);
        else expandedKeys.delete(protoKey);
        rawPre.hidden = !next;
        row.classList.toggle("is-open", next);
        toggleBtn.setAttribute("aria-expanded", String(next));
        actSpan.textContent = next ? " · Hide ▾" : " · Show raw ▸";
      });
      row.append(lineWrap, rawPre);
      stream.append(row);
      continue;
    }

    const isHumanTurn = ev.eventKind === "inbound" && ev.fromKind === "person";
    const isAsk = ev.isBlockedQuestion === true;
    const isFocal = focalSeat !== null && ev.seat === focalSeat;
    const row = doc.createElement("article");
    row.className = `conf-row${isHumanTurn ? " is-human" : ""}${isAsk ? " is-ask" : ""}${
      isFocal ? " is-focal" : ""
    }`;
    row.setAttribute("data-conf-seat", ev.seat);

    const head = doc.createElement("div");
    head.className = "conf-head";
    const headLeft = doc.createElement("div");
    headLeft.className = "conf-head-left";

    const seatBtn = doc.createElement("button");
    seatBtn.type = "button";
    seatBtn.className = "conf-seat-jump";
    seatBtn.title = `Focus @${ev.seat}`;
    seatBtn.append(
      iconEl(doc, hostIconName(ev.seatHost), { size: 12 }),
      textElement(doc, "span", `@${ev.seat}`, { className: "mono" }),
    );
    seatBtn.addEventListener("click", () => onDiveSeat(ev.seat));

    if (ev.eventKind === "inbound") {
      headLeft.append(
        textElement(doc, "span", ev.fromLabel ?? "You", {
          className: `conf-role${isHumanTurn ? " is-user" : ""}`,
        }),
        textElement(doc, "span", "→", { className: "conf-arrow" }),
        seatBtn,
      );
    } else {
      headLeft.append(seatBtn);
      if (isAsk) {
        headLeft.append(textElement(doc, "span", "Needs you", { className: "conf-ask-badge" }));
      }
    }

    const headRight = doc.createElement("div");
    headRight.className = "conf-head-right";
    const timeTxt = ev.ts !== "" ? formatTranscriptTime(ev.ts) : "";
    if (timeTxt !== "") {
      headRight.append(textElement(doc, "span", timeTxt, { className: "conf-time mono" }));
    }
    head.append(headLeft, headRight);

    const bodyWrap = renderPlainText(doc, ev.body, {
      className: "conf-body",
      collapsible: true,
      collapseChars: 720,
      collapseLines: 14,
    });

    row.append(head, bodyWrap);
    stream.append(row);

    if (isHumanTurn) {
      humanAnchors.push({
        el: row,
        time: timeTxt,
        preview: ev.body,
      });
    }
  }

  paneEl.append(stream);
  syncConfluenceJumpRail(doc, paneEl, railEl, humanAnchors);

  if (forceScrollBottom || wasNearBottom) {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        paneEl.scrollTop = paneEl.scrollHeight || 0;
      });
    } else {
      paneEl.scrollTop = paneEl.scrollHeight || 0;
    }
  } else if (prevScrollTop > 0) {
    paneEl.scrollTop = prevScrollTop;
  }
}

/**
 * Cancels any active WAAPI animations and clears inline transform/opacity styles so rapid plane
 * toggles never leave a pane invisible or stuck mid-scale.
 * @param {HTMLElement | null} node
 */
export function clearPlaneAnimations(node) {
  if (node === null) return;
  if (typeof node.getAnimations === "function") {
    for (const anim of node.getAnimations()) anim.cancel();
  }
  node.classList.remove("is-zoom-ghost");
  node.style.opacity = "";
  node.style.transform = "";
  node.style.transformOrigin = "";
}

/**
 * Runs a two-plane spatial zoom transition between `#drawer-single-plane` and `#drawer-confluence-wrap`
 * without `fill: "forwards"` so finished/interrupted animations never mask content.
 *
 * @param {{
 *   drawerEl: HTMLElement | null,
 *   stageEl: HTMLElement | null,
 *   singlePlaneEl: HTMLElement | null,
 *   confWrapEl: HTMLElement | null,
 *   toConfluence: boolean,
 *   animate?: boolean,
 *   originPoint?: { x: number, y: number } | null,
 * }} opts
 * @returns {() => void}
 */
export function transitionDrawerPlane(opts) {
  const {
    drawerEl,
    stageEl,
    singlePlaneEl,
    confWrapEl,
    toConfluence,
    animate = false,
    originPoint = null,
  } = opts;

  clearPlaneAnimations(singlePlaneEl);
  clearPlaneAnimations(confWrapEl);

  if (singlePlaneEl === null || confWrapEl === null) return () => {};

  const canAnimate =
    animate &&
    !prefersReducedMotion() &&
    stageEl !== null &&
    typeof singlePlaneEl.animate === "function" &&
    typeof confWrapEl.animate === "function";

  if (!canAnimate) {
    singlePlaneEl.hidden = toConfluence;
    confWrapEl.hidden = !toConfluence;
    return () => {};
  }

  let originCss = "50% 42%";
  if (originPoint !== null && stageEl !== null) {
    const r = stageEl.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      const ox = Math.max(8, Math.min(92, ((originPoint.x - r.left) / r.width) * 100));
      const oy = Math.max(8, Math.min(92, ((originPoint.y - r.top) / r.height) * 100));
      originCss = `${ox.toFixed(1)}% ${oy.toFixed(1)}%`;
    }
  }

  const incoming = toConfluence ? confWrapEl : singlePlaneEl;
  const outgoing = toConfluence ? singlePlaneEl : confWrapEl;

  incoming.hidden = false;
  outgoing.hidden = false;
  outgoing.classList.add("is-zoom-ghost");
  incoming.style.transformOrigin = originCss;
  outgoing.style.transformOrigin = originCss;

  const inAnim = incoming.animate(
    toConfluence
      ? [
          { opacity: 0.45, transform: "scale(1.12)" },
          { opacity: 1, transform: "scale(1)" },
        ]
      : [
          { opacity: 0.45, transform: "scale(0.86)" },
          { opacity: 1, transform: "scale(1)" },
        ],
    { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
  const outAnim = outgoing.animate(
    toConfluence
      ? [
          { opacity: 1, transform: "scale(1)" },
          { opacity: 0, transform: "scale(0.8)" },
        ]
      : [
          { opacity: 1, transform: "scale(1)" },
          { opacity: 0, transform: "scale(1.2)" },
        ],
    { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
  if (drawerEl !== null && typeof drawerEl.animate === "function") {
    drawerEl.animate([{ scale: toConfluence ? "1.012" : "0.988" }, { scale: "1" }], {
      duration: 260,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
  }

  let settled = false;
  let fallbackTimer = 0;
  const finish = () => {
    if (settled) return;
    settled = true;
    if (fallbackTimer !== 0) clearTimeout(fallbackTimer);
    clearPlaneAnimations(incoming);
    clearPlaneAnimations(outgoing);
    outgoing.hidden = true;
  };
  inAnim.onfinish = finish;
  outAnim.onfinish = () => {
    if (!settled) outgoing.hidden = true;
  };
  fallbackTimer = setTimeout(finish, 330);
  return finish;
}

/**
 * Binds discrete two-stop trackpad pinch/spread (`wheel` with `ctrlKey`) on `#seat-drawer`
 * to zoom smoothly between Single-Seat Focus and Line Confluence planes.
 *
 * @param {HTMLElement} drawerEl
 * @param {{
 *   isOpen: () => boolean,
 *   isConfluence: () => boolean,
 *   onZoomOut: (pt: { x: number, y: number }) => void,
 *   onZoomIn: (opts: { seat: string | null, pt: { x: number, y: number } }) => void,
 * }} handlers
 */
export function bindDrawerPinchZoom(drawerEl, handlers) {
  let accDelta = 0;
  let resetTimer = 0;
  let cooldownUntil = 0;

  drawerEl.addEventListener(
    "wheel",
    (ev) => {
      const we = /** @type {WheelEvent} */ (ev);
      if (!we.ctrlKey && !we.metaKey) return;
      if (!handlers.isOpen()) return;
      we.preventDefault();
      const now = Date.now();
      if (now < cooldownUntil) return;

      accDelta += we.deltaY;
      if (resetTimer !== 0) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        accDelta = 0;
        resetTimer = 0;
      }, 180);

      const pt = { x: we.clientX ?? 0, y: we.clientY ?? 0 };
      if (accDelta >= 26 && !handlers.isConfluence()) {
        accDelta = 0;
        cooldownUntil = now + 380;
        handlers.onZoomOut(pt);
      } else if (accDelta <= -26 && handlers.isConfluence()) {
        accDelta = 0;
        cooldownUntil = now + 380;
        const target = we.target instanceof Element ? we.target : null;
        const rowSeat = target?.closest("[data-conf-seat]")?.getAttribute("data-conf-seat") ?? null;
        handlers.onZoomIn({ seat: rowSeat, pt });
      }
    },
    { passive: false },
  );
}
