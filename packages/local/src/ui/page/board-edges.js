// Pairwise board line model (#1149):
//   - At most ONE line between any two seats, however many messages went and whichever way.
//   - Separates what the rules allow from what has been written (or refused).
//   - Exposes each direction (`aToB`, `bToA`) independently on the pair so asymmetric directions
//     (one-way, one wakes while the other is passive, or one is refused) are visibly distinct on
//     the line and in its tooltip, and ready for two-way rule editing on the board (0.8.0).
//   - Keeps the board quiet at rest: one summary sentence for a person's own seats, showing at
//     rest only what is going on now, what is opened to another person, and what is refused; the
//     remaining allowed lines appear when a seat is chosen or hovered.

import { isSeat, isSeatOnThisComputer } from "./graph.js";
import { ours } from "./i18n.js";
import { evaluatePermissions, isOwnSeat, placeOf, resolveSeatUser } from "./threads.js";
import { t as say } from "./words-board.js";

/**
 * @typedef {"now" | "turn" | "passive" | "hold"} DeliverTier
 *
 * @typedef {{
 *   from: string,
 *   to: string,
 *   effect: "allow" | "deny" | "isolated" | "unknown",
 *   allowed: boolean,
 *   denied: boolean,
 *   maxDeliver: DeliverTier | null,
 *   wakes: boolean,
 *   canManage: boolean,
 *   ruleSource: string,
 *   hasExplicitCap: boolean,
 *   writtenCount: number,
 *   activeNow: boolean,
 *   live: boolean,
 *   highlighted: boolean,
 *   conditional: boolean,
 *   condId: string | null,
 *   waitCount: number,
 *   lastTs: number | null,
 *   quietMs: number | null,
 *   refusedCount: number,
 *   refusedReason: string | null,
 *   refused: boolean,
 * }} PairDirectionState
 *
 * @typedef {"both_wake" | "both_passive" | "asymmetric_wake" | "asymmetric_tier" | "one_way" | "one_way_refused" | "refused" | "disallowed_history" | "rules_unloaded"} PairSymmetry
 *
 * @typedef {{
 *   kind: "seat_pair",
 *   id: string,
 *   pairKey: string,
 *   seatA: string,
 *   seatB: string,
 *   pathFrom: string,
 *   pathTo: string,
 *   boundary: "same_device" | "cross_device" | "cross_user",
 *   ways: "both" | "a_to_b" | "b_to_a" | "none" | "unknown",
 *   alike: boolean,
 *   symmetry: PairSymmetry,
 *   atRest: boolean,
 *   restReasons: ("active" | "opened" | "refused")[],
 *   activeNow: boolean,
 *   openedCrossUser: boolean,
 *   isRefused: boolean,
 *   hasWritten: boolean,
 *   writtenTotal: number,
 *   live: boolean,
 *   highlighted: boolean,
 *   conditional: boolean,
 *   condId: string | null,
 *   waitCount: number,
 *   last: number | undefined,
 *   quietMs: number | null,
 *   directions: {
 *     aToB: PairDirectionState,
 *     bToA: PairDirectionState,
 *   },
 *   forward: PairDirectionState,
 *   reverse: PairDirectionState,
 *   tooltipHead: string,
 *   tooltipSub: string,
 * }} BoardPairEdge
 *
 * @typedef {{
 *   kind: "non_seat",
 *   id: string,
 *   pairKey: string,
 *   from: string,
 *   to: string,
 *   pathFrom: string,
 *   pathTo: string,
 *   boundary: "same_device" | "cross_device" | "cross_user",
 *   atRest: boolean,
 *   activeNow: boolean,
 *   live: boolean,
 *   highlighted: boolean,
 *   conditional: boolean,
 *   condId: string | null,
 *   waitCount: number,
 *   count: number,
 *   last: number | undefined,
 *   quietMs: number | null,
 *   tooltipHead: string,
 *   tooltipSub: string,
 * }} BoardNonSeatEdge
 */

/** Whether a delivery ceiling wakes an idle session (`now` or `turn`) rather than queueing passively. @param {string | null | undefined} mode */
export function wakesSession(mode) {
  return mode === "now" || mode === "turn";
}

/**
 * Formats one direction's rule permission in plain words without conflating it with message history.
 * @param {PairDirectionState} dir
 * @returns {string}
 */
export function describeDirectionPermission(dir) {
  if (dir.effect === "unknown") return say("edges.dirRulesNotLoaded");
  if (dir.allowed) {
    if (dir.maxDeliver === "now") return say("edges.dirAllowedNow");
    if (dir.maxDeliver === "turn") return say("edges.dirAllowedTurn");
    if (dir.maxDeliver === "passive") return say("edges.dirAllowedPassive");
    if (dir.maxDeliver === "hold") return say("edges.dirAllowedHold");
    return say("edges.dirAllowed");
  }
  if (dir.denied) return say("edges.dirRefusedByRule");
  if (dir.refusedCount > 0) return say("edges.dirNotAllowedRefused");
  return say("edges.dirNotAllowed");
}

/**
 * Formats what has actually been written (or refused) across a pair, strictly separate from rules.
 * @param {PairDirectionState} ab
 * @param {PairDirectionState} ba
 * @returns {string}
 */
export function describePairTraffic(ab, ba) {
  const totalWritten = ab.writtenCount + ba.writtenCount;
  const totalRefused = ab.refusedCount + ba.refusedCount;
  /** @type {string[]} */
  const parts = [];

  if (ab.activeNow || ba.activeNow) {
    if (totalWritten > 0) {
      const breakdown =
        ab.writtenCount > 0 && ba.writtenCount > 0
          ? say("edges.trafficBothActive", {
              count: totalWritten,
              from: ab.from,
              to: ab.to,
              ab: ab.writtenCount,
              ba: ba.writtenCount,
            })
          : ab.writtenCount > 0
            ? say("edges.trafficOneActive", { count: ab.writtenCount, from: ab.from, to: ab.to })
            : say("edges.trafficOneActive", { count: ba.writtenCount, from: ba.from, to: ba.to });
      parts.push(say("edges.goingOnNowBreakdown", { breakdown: ours(breakdown) }));
    } else {
      parts.push(say("edges.goingOnNow"));
    }
  } else if (totalWritten > 0) {
    const breakdown =
      ab.writtenCount > 0 && ba.writtenCount > 0
        ? say("edges.writtenBothQuiet", { count: totalWritten, from: ab.from, to: ab.to })
        : ab.writtenCount > 0
          ? say("edges.writtenOneQuiet", { count: ab.writtenCount, from: ab.from, to: ab.to })
          : say("edges.writtenOneQuiet", { count: ba.writtenCount, from: ba.from, to: ba.to });
    parts.push(say("edges.writtenBreakdown", { breakdown: ours(breakdown) }));
  } else {
    parts.push(say("edges.writtenNone"));
  }

  if (totalRefused > 0) {
    const who =
      ab.refusedCount > 0 && ba.refusedCount > 0
        ? `@${ab.from} ↔ @${ab.to}`
        : ab.refusedCount > 0
          ? `@${ab.from} → @${ab.to}`
          : `@${ba.from} → @${ba.to}`;
    parts.push(say("edges.refusedNotDelivered", { count: totalRefused, who }));
  }

  return parts.join(" · ");
}

/**
 * Checks whether a recipient seat has an explicit `caps` entry in `rules` that lowers delivery.
 * Used to distinguish genuine one-sided rule caps from default star-hub ceiling labels.
 * @param {Record<string, unknown> | null} rules
 * @param {string} seatName
 * @returns {boolean}
 */
function seatHasExplicitCaps(rules, seatName) {
  if (rules === null || typeof rules !== "object") return false;
  const seatsArr = Array.isArray(rules["seats"]) ? rules["seats"] : [];
  for (const r of seatsArr) {
    if (r === null || typeof r !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (r);
    const caps = rec["caps"];
    if (caps === null || caps === undefined || typeof caps !== "object" || Array.isArray(caps)) {
      continue;
    }
    if (Object.keys(caps).length > 0) {
      const match = rec["match"];
      if (
        Array.isArray(match) &&
        match.some((m) => {
          if (typeof m === "string") {
            return (
              m === "*" ||
              m === seatName ||
              (m.endsWith("*") && seatName.startsWith(m.slice(0, -1)))
            );
          }
          if (m !== null && typeof m === "object") {
            const p = /** @type {{ exact?: unknown, prefix?: unknown }} */ (m);
            if (typeof p.exact === "string") return p.exact === seatName;
            if (typeof p.prefix === "string") return seatName.startsWith(p.prefix);
          }
          return false;
        })
      ) {
        return true;
      }
    }
  }
  const grantsArr = Array.isArray(rules["grants"]) ? rules["grants"] : [];
  for (const g of grantsArr) {
    if (g === null || typeof g !== "object") continue;
    const caps = /** @type {Record<string, unknown>} */ (g)["caps"];
    if (
      caps !== null &&
      caps !== undefined &&
      typeof caps === "object" &&
      !Array.isArray(caps) &&
      Object.keys(caps).length > 0
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts `seat.<name>` recipient from a subject string.
 * @param {unknown} subj
 * @returns {string | null}
 */
function seatSubjectRecipient(subj) {
  if (typeof subj !== "string" || !subj.startsWith("seat.")) return null;
  const name = subj.slice(5);
  return name !== "" && !name.includes(".") ? name : null;
}

/**
 * Builds the merged single-line-per-pair model and at-rest summary sentence for the board.
 *
 * @param {{
 *   objects: Iterable<Record<string, unknown>>,
 *   rules: Record<string, unknown> | null,
 *   me: string,
 *   localDevice: string,
 *   line?: string | null,
 *   lineRole?: "owner" | "collaborator" | "unknown",
 *   flowEdges?: readonly import("./threads.js").CausalFlowEdge[],
 *   messages?: Iterable<Record<string, unknown>>,
 *   seenPairs?: ReadonlySet<string>,
 *   rejectedMessages?: Iterable<{
 *     type?: string,
 *     messageId: string,
 *     line?: string,
 *     seat: string | null,
 *     reason: string,
 *     from?: string | null,
 *   }>,
 * }} opts
 * @returns {{
 *   pairEdges: BoardPairEdge[],
 *   nonSeatFlows: BoardNonSeatEdge[],
 *   restSummary: string,
 *   stats: {
 *     ownSeatCount: number,
 *     totalSeatPairs: number,
 *     atRestCount: number,
 *     hiddenAtRestCount: number,
 *     restrictedOwnPairs: number,
 *   },
 * }}
 */
export function buildBoardPairEdges(opts) {
  const allObjs = [...opts.objects];
  const seats = allObjs
    .filter(isSeat)
    .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));
  const sources = allObjs.filter((o) => !isSeat(o));
  const statesMap = new Map(allObjs.map((o) => [String(o["seat"]), o]));
  const seatNames = seats.map((s) => String(s["seat"]));
  const seatSet = new Set(seatNames);
  const sourceSet = new Set(sources.map((s) => String(s["seat"])));
  const me = opts.me || "you";
  const localDevice = opts.localDevice || "";
  const ruleOpts = {
    localDevice,
    ...(opts.lineRole === "owner" || opts.lineRole === "collaborator"
      ? { role: opts.lineRole }
      : {}),
  };

  const rulesDoc =
    opts.rules !== null && opts.rules !== undefined && typeof opts.rules === "object"
      ? opts.rules
      : null;
  const rulesLoaded = rulesDoc !== null;
  const star = /** @type {{ hub?: unknown } | undefined} */ (rulesDoc?.["star"]);
  const hubName = typeof star?.hub === "string" && star.hub !== "" ? star.hub : null;

  /** @param {string} name */
  const userOf = (name) => resolveSeatUser(statesMap.get(name), me, localDevice);
  /** @param {string} name */
  const devOf = (name) => {
    const obj = statesMap.get(name);
    const d = obj?.["device_name"];
    if (typeof d === "string" && d !== "") return d;
    if (obj !== undefined && isSeatOnThisComputer(obj, localDevice)) return localDevice;
    return `remote:${userOf(name)}`;
  };

  // 1. Evaluate permissions for every seat once (only when rules are actually loaded;
  //    never guess default allow/deny when rules are null or failed to load)
  /** @type {Map<string, import("./threads.js").PermissionMatrix>} */
  const matrices = new Map();
  /** @type {Set<string>} */
  const cappedSeats = new Set();
  if (rulesDoc !== null) {
    for (const name of seatNames) {
      matrices.set(name, evaluatePermissions(rulesDoc, statesMap, me, name, ruleOpts));
      if (seatHasExplicitCaps(rulesDoc, name)) cappedSeats.add(name);
    }
  }

  // 2. Index historical written counts + runtime refusals by directed `from->to`
  /** @type {Map<string, number>} */
  const writtenByDir = new Map();
  /** @type {Map<string, Record<string, unknown>>} */
  const msgById = new Map();
  if (opts.messages !== undefined) {
    for (const raw of opts.messages) {
      if (raw === null || typeof raw !== "object") continue;
      const id = typeof raw["id"] === "string" ? raw["id"] : "";
      if (id !== "") msgById.set(id, raw);
      const stage = raw["stage"] ?? raw["delivery"];
      if (stage === "cancelled") continue;
      const to = seatSubjectRecipient(raw["subject"]);
      const from = placeOf(raw["from"]);
      if (from === null || to === null || from === to) continue;
      const k = `${from}->${to}`;
      writtenByDir.set(k, (writtenByDir.get(k) ?? 0) + 1);
    }
  }
  if (opts.seenPairs !== undefined) {
    for (const k of opts.seenPairs) {
      if (!writtenByDir.has(k)) writtenByDir.set(k, 1);
    }
  }

  /** @type {Map<string, { count: number, reason: string }>} */
  const refusedByDir = new Map();
  if (opts.rejectedMessages !== undefined) {
    const activeLine = opts.line ?? "";
    for (const rej of opts.rejectedMessages) {
      if (rej === null || typeof rej !== "object") continue;
      if (
        activeLine !== "" &&
        typeof rej.line === "string" &&
        rej.line !== "" &&
        rej.line !== activeLine
      ) {
        continue;
      }
      if (rej.type === "expired" && rej.reason.trim().toLowerCase() === "dropped") continue;
      const msg = msgById.get(rej.messageId);
      const from =
        (typeof rej.from === "string" && rej.from !== "" ? rej.from : null) ??
        (msg !== undefined ? placeOf(msg["from"]) : null);
      const to =
        (typeof rej.seat === "string" && rej.seat !== "" ? rej.seat : null) ??
        (msg !== undefined ? seatSubjectRecipient(msg["subject"]) : null);
      if (from === null || to === null || from === to) continue;
      if (!seatSet.has(from) || !seatSet.has(to)) continue;
      const k = `${from}->${to}`;
      const prev = refusedByDir.get(k);
      refusedByDir.set(k, {
        count: (prev?.count ?? 0) + 1,
        reason: prev?.reason ?? (rej.reason || "refused"),
      });
    }
  }

  // 3. Index active / fading flowEdges by `from->to`
  /** @type {Map<string, import("./threads.js").CausalFlowEdge>} */
  const flowByDir = new Map();
  for (const fe of opts.flowEdges ?? []) {
    flowByDir.set(`${fe.from}->${fe.to}`, fe);
    if ((writtenByDir.get(`${fe.from}->${fe.to}`) ?? 0) < fe.count) {
      writtenByDir.set(`${fe.from}->${fe.to}`, fe.count);
    }
  }

  // 4. Build one-sentence summary + unordered seat-to-seat pairs
  const ownSeatNames = seats
    .filter((s) => isOwnSeat(s, me, localDevice))
    .map((s) => String(s["seat"]));
  const ownSeatSet = new Set(ownSeatNames);
  const ownerBoundByHub = hubName !== null && ownSeatSet.has(hubName);

  let restrictedOwnPairs = 0;
  let atRestCount = 0;
  let hiddenAtRestCount = 0;
  /** @type {BoardPairEdge[]} */
  const pairEdges = [];

  for (let i = 0; i < seatNames.length; i++) {
    const a = /** @type {string} */ (seatNames[i]);
    for (let j = i + 1; j < seatNames.length; j++) {
      const b = /** @type {string} */ (seatNames[j]);
      /** @type {import("./threads.js").PermissionRelation | null} */
      let relAB = null;
      /** @type {import("./threads.js").PermissionRelation | null} */
      let relBA = null;
      if (rulesLoaded) {
        const mAB = matrices.get(a)?.outgoing.get(b);
        const mBA = matrices.get(b)?.outgoing.get(a);
        if (mAB === undefined || mBA === undefined) continue;
        relAB = mAB;
        relBA = mBA;
      }

      const flowAB = flowByDir.get(`${a}->${b}`);
      const flowBA = flowByDir.get(`${b}->${a}`);
      const refAB = refusedByDir.get(`${a}->${b}`);
      const refBA = refusedByDir.get(`${b}->${a}`);
      const writAB = writtenByDir.get(`${a}->${b}`) ?? 0;
      const writBA = writtenByDir.get(`${b}->${a}`) ?? 0;

      /**
       * @param {string} from
       * @param {string} to
       * @param {import("./threads.js").PermissionRelation | null} rel
       * @param {import("./threads.js").CausalFlowEdge | undefined} fl
       * @param {{ count: number, reason: string } | undefined} rf
       * @param {number} wc
       * @returns {PairDirectionState}
       */
      const mkDir = (from, to, rel, fl, rf, wc) => {
        const allowed = rel !== null && rel.effect === "allow";
        const denied = rel !== null && rel.effect === "deny";
        const refusedCount = rf?.count ?? 0;
        const activeNow = fl !== undefined && (fl.quietMs === null || fl.quietMs === undefined);
        return {
          from,
          to,
          effect: rel !== null ? rel.effect : "unknown",
          allowed,
          denied,
          maxDeliver: rel !== null ? rel.maxDeliver : null,
          wakes: allowed && wakesSession(rel?.maxDeliver),
          canManage: rel !== null ? rel.canManage : false,
          ruleSource: rel !== null ? rel.ruleSource : say("edges.dirRulesNotLoaded"),
          hasExplicitCap: rel !== null && cappedSeats.has(to),
          writtenCount: wc,
          activeNow,
          live: fl?.live === true,
          highlighted: fl?.highlighted === true,
          conditional: fl?.conditional === true,
          condId: fl?.condId ?? null,
          waitCount: fl?.waitCount ?? 0,
          lastTs: fl?.last ?? null,
          quietMs: fl === undefined ? null : (fl.quietMs ?? null),
          refusedCount,
          refusedReason: rf?.reason ?? (denied && rel !== null ? rel.ruleSource : null),
          refused: denied || refusedCount > 0,
        };
      };

      const aToB = mkDir(a, b, relAB, flowAB, refAB, writAB);
      const bToA = mkDir(b, a, relBA, flowBA, refBA, writBA);

      const bothOwn = ownSeatSet.has(a) && ownSeatSet.has(b);
      if (rulesLoaded && bothOwn) {
        if (ownerBoundByHub) {
          const touchesHub = a === hubName || b === hubName;
          if (touchesHub) {
            if (
              !aToB.allowed ||
              !bToA.allowed ||
              !aToB.wakes ||
              !bToA.wakes ||
              aToB.refused ||
              bToA.refused
            ) {
              restrictedOwnPairs++;
            }
          } else if (aToB.denied || bToA.denied || aToB.allowed || bToA.allowed) {
            restrictedOwnPairs++;
          }
        } else if (
          !aToB.allowed ||
          !bToA.allowed ||
          !aToB.wakes ||
          !bToA.wakes ||
          aToB.refused ||
          bToA.refused
        ) {
          restrictedOwnPairs++;
        }
      }

      const hasAnyRuleOrHistory =
        aToB.allowed ||
        bToA.allowed ||
        aToB.refused ||
        bToA.refused ||
        aToB.writtenCount > 0 ||
        bToA.writtenCount > 0 ||
        flowAB !== undefined ||
        flowBA !== undefined;
      if (!hasAnyRuleOrHistory) continue;

      /** @type {"both" | "a_to_b" | "b_to_a" | "none" | "unknown"} */
      const ways = !rulesLoaded
        ? "unknown"
        : aToB.allowed && bToA.allowed
          ? "both"
          : aToB.allowed
            ? "a_to_b"
            : bToA.allowed
              ? "b_to_a"
              : "none";

      const uA = userOf(a);
      const uB = userOf(b);
      /** @type {"same_device" | "cross_device" | "cross_user"} */
      const boundary =
        uA !== uB ? "cross_user" : devOf(a) !== devOf(b) ? "cross_device" : "same_device";

      // Default same-user star.hub labels hub->spoke "now" and spoke->hub "turn" (both wake, no caps):
      // treat as symmetric `both_wake` unless an explicit cap or cross-user open rule differs.
      const defaultStarWakePair =
        ways === "both" &&
        boundary !== "cross_user" &&
        aToB.wakes &&
        bToA.wakes &&
        !aToB.hasExplicitCap &&
        !bToA.hasExplicitCap;

      /** @type {PairSymmetry} */
      let symmetry;
      let alike = false;
      if (!rulesLoaded) {
        symmetry = "rules_unloaded";
        alike = !aToB.refused && !bToA.refused;
      } else if (ways === "both") {
        if (aToB.refused || bToA.refused) {
          symmetry = "asymmetric_tier";
          alike = false;
        } else if (aToB.wakes !== bToA.wakes) {
          symmetry = "asymmetric_wake";
          alike = false;
        } else if (!defaultStarWakePair && aToB.maxDeliver !== bToA.maxDeliver) {
          symmetry = "asymmetric_tier";
          alike = false;
        } else if (aToB.wakes && bToA.wakes) {
          symmetry = "both_wake";
          alike = true;
        } else {
          symmetry = "both_passive";
          alike = true;
        }
      } else if (ways === "a_to_b" || ways === "b_to_a") {
        symmetry = aToB.refused || bToA.refused ? "one_way_refused" : "one_way";
        alike = false;
      } else {
        symmetry = aToB.refused || bToA.refused ? "refused" : "disallowed_history";
        alike = aToB.effect === bToA.effect && aToB.refused === bToA.refused;
      }

      // Deterministic path orientation (`pathFrom -> pathTo`):
      // - One-way: points from sender to allowed recipient.
      // - Asymmetric wake / tier: points toward the end with the stronger / waking delivery.
      // - Refused (none allowed): if only one way was denied/refused, points along that refused attempt.
      // - Symmetric: hub first when touching hub (for clean fan curves), else canonical `a -> b`.
      let forwardIsAB = true;
      if (!rulesLoaded) {
        if (!aToB.refused && bToA.refused) forwardIsAB = false;
      } else if (ways === "b_to_a") {
        forwardIsAB = false;
      } else if (ways === "a_to_b") {
        forwardIsAB = true;
      } else if (symmetry === "asymmetric_wake") {
        forwardIsAB = aToB.wakes;
      } else if (symmetry === "asymmetric_tier") {
        const rank = { hold: 1, passive: 2, turn: 3, now: 4 };
        const rAB = aToB.maxDeliver ? rank[aToB.maxDeliver] : 0;
        const rBA = bToA.maxDeliver ? rank[bToA.maxDeliver] : 0;
        forwardIsAB = rAB >= rBA;
      } else if (ways === "none" && !aToB.refused && bToA.refused) {
        forwardIsAB = false;
      } else if (hubName !== null && b === hubName) {
        forwardIsAB = false;
      }

      const forward = forwardIsAB ? aToB : bToA;
      const reverse = forwardIsAB ? bToA : aToB;
      const pathFrom = forward.from;
      const pathTo = forward.to;

      const activeNow = aToB.activeNow || bToA.activeNow;
      const openedCrossUser = rulesLoaded && boundary === "cross_user" && ways !== "none";
      const isRefused = aToB.refused || bToA.refused;

      /** @type {("active" | "opened" | "refused")[]} */
      const restReasons = [];
      if (activeNow) restReasons.push("active");
      if (openedCrossUser) restReasons.push("opened");
      if (isRefused) restReasons.push("refused");
      const atRest = restReasons.length > 0;
      if (atRest) atRestCount++;
      else hiddenAtRestCount++;

      // Fading quiet state applies ONLY when the pair is not otherwise held on screen at rest
      // (by an open cross-user gate or refusal) and had traffic that aged past QUIET_PAIR_MS.
      const anyFlow = flowAB !== undefined || flowBA !== undefined;
      const pairLast =
        aToB.lastTs !== null && bToA.lastTs !== null
          ? Math.max(aToB.lastTs, bToA.lastTs)
          : (aToB.lastTs ?? bToA.lastTs ?? undefined);
      let quietMs = null;
      if (!atRest && anyFlow) {
        const qCandidates = [flowAB?.quietMs, flowBA?.quietMs].filter(
          (q) => typeof q === "number" && q >= 0,
        );
        if (qCandidates.length > 0) {
          quietMs = Math.min(.../** @type {number[]} */ (qCandidates));
        }
      }

      // Build clear two-part tooltip (1: rule permission by direction, 2: written/activity)
      let tooltipHead = "";
      let ruleLine = "";
      if (symmetry === "rules_unloaded") {
        tooltipHead = say("edges.tipHeadUnloaded", { a, b });
        ruleLine = say("edges.rulesNotLoaded");
      } else if (symmetry === "both_wake") {
        tooltipHead = say("edges.tipHeadBothWakes", { a, b });
        ruleLine = say("edges.ruleBothWakes");
      } else if (symmetry === "both_passive") {
        const tier = forward.maxDeliver ?? "passive";
        tooltipHead = say("edges.tipHeadBothPassive", { a, b, tier });
        ruleLine = say("edges.ruleBothPassive", { tier });
      } else if (symmetry === "asymmetric_wake" || symmetry === "asymmetric_tier") {
        tooltipHead = say("edges.tipHeadBothAsym", { from: forward.from, to: forward.to });
        ruleLine = `@${forward.from} → @${forward.to}: ${describeDirectionPermission(forward)} · @${reverse.from} → @${reverse.to}: ${describeDirectionPermission(reverse)}`;
      } else if (symmetry === "one_way") {
        tooltipHead = say("edges.tipHeadOneWay", { from: forward.from, to: forward.to });
        ruleLine = `@${forward.from} → @${forward.to}: ${describeDirectionPermission(forward)} · @${reverse.from} → @${reverse.to}: ${describeDirectionPermission(reverse)}`;
      } else if (symmetry === "one_way_refused") {
        tooltipHead = say("edges.tipHeadOneWayRefused", { from: forward.from, to: forward.to });
        ruleLine = `@${forward.from} → @${forward.to}: ${describeDirectionPermission(forward)} · @${reverse.from} → @${reverse.to}: ${describeDirectionPermission(reverse)}`;
      } else if (symmetry === "refused") {
        tooltipHead = say("edges.tipHeadRefused", { from: pathFrom, to: pathTo });
        ruleLine = `@${forward.from} → @${forward.to}: ${describeDirectionPermission(forward)} · @${reverse.from} → @${reverse.to}: ${describeDirectionPermission(reverse)}`;
      } else {
        tooltipHead = say("edges.tipHeadNotAllowed", { a, b });
        ruleLine = say("edges.ruleNotAllowed");
      }
      const trafficLine = describePairTraffic(aToB, bToA);
      const tooltipSub = `${ruleLine} — ${trafficLine}`;

      pairEdges.push({
        kind: "seat_pair",
        id: `pair:${a}|${b}`,
        pairKey: `${a}|${b}`,
        seatA: a,
        seatB: b,
        pathFrom,
        pathTo,
        boundary,
        ways,
        alike,
        symmetry,
        atRest,
        restReasons,
        activeNow,
        openedCrossUser,
        isRefused,
        hasWritten: writAB + writBA > 0,
        writtenTotal: writAB + writBA,
        live: aToB.live || bToA.live,
        highlighted: aToB.highlighted || bToA.highlighted,
        conditional: aToB.conditional || bToA.conditional,
        condId: forward.condId ?? reverse.condId,
        waitCount: aToB.waitCount + bToA.waitCount,
        last: pairLast,
        quietMs,
        directions: { aToB, bToA },
        forward,
        reverse,
        tooltipHead,
        tooltipSub,
      });
    }
  }

  // 5. Non-seat one-way lines (`__person__ -> seat` and `source -> seat`)
  /** @type {BoardNonSeatEdge[]} */
  const nonSeatFlows = [];
  /** @type {Set<string>} */
  const seenNonSeat = new Set();
  for (const fe of opts.flowEdges ?? []) {
    if (seatSet.has(fe.from) && seatSet.has(fe.to)) continue;
    const key = `${fe.from}->${fe.to}`;
    seenNonSeat.add(key);
    const activeNow = fe.quietMs === null || fe.quietMs === undefined;
    const isPerson = fe.from === "__person__";
    const fromVal = isPerson ? ours(say("edges.you")) : fe.from;
    nonSeatFlows.push({
      kind: "non_seat",
      id: fe.id,
      pairKey: `${fe.from}|${fe.to}`,
      from: fe.from,
      to: fe.to,
      pathFrom: fe.from,
      pathTo: fe.to,
      boundary: fe.boundary,
      atRest: activeNow,
      activeNow,
      live: fe.live,
      highlighted: fe.highlighted,
      conditional: fe.conditional,
      condId: fe.condId,
      waitCount: fe.waitCount,
      count: fe.count,
      last: fe.last,
      quietMs: fe.quietMs ?? null,
      tooltipHead: say("edges.nonSeatOneWayHead", { from: fromVal, to: fe.to }),
      tooltipSub: isPerson
        ? activeNow
          ? say("edges.opToOwnActive", { count: fe.count })
          : say("edges.opToOwnQuiet", { count: fe.count })
        : activeNow
          ? say("edges.sourceToSeatActive", { count: fe.count })
          : say("edges.sourceToSeatQuiet", { count: fe.count }),
    });
  }

  // Static `subscriptions` (`source -> seat`) with none in loaded messages: hidden at rest, shown when seat is hovered/chosen
  if (rulesDoc !== null && Array.isArray(rulesDoc["subscriptions"])) {
    for (const raw of rulesDoc["subscriptions"]) {
      const s = /** @type {{ seat?: unknown, subject?: unknown } | undefined} */ (raw);
      const toSeat = typeof s?.seat === "string" ? s.seat : "";
      const sub = typeof s?.subject === "string" ? s.subject : "";
      if (!seatSet.has(toSeat) || sub === "") continue;
      for (const src of sourceSet) {
        if (sub === `t.${src}` || sub.startsWith(`t.${src}.`) || sub === "t.>" || sub === src) {
          const key = `${src}->${toSeat}`;
          if (seenNonSeat.has(key)) continue;
          seenNonSeat.add(key);
          nonSeatFlows.push({
            kind: "non_seat",
            id: key,
            pairKey: `${src}|${toSeat}`,
            from: src,
            to: toSeat,
            pathFrom: src,
            pathTo: toSeat,
            boundary: "same_device",
            atRest: false,
            activeNow: false,
            live: false,
            highlighted: false,
            conditional: false,
            condId: null,
            waitCount: 0,
            count: 0,
            last: undefined,
            quietMs: null,
            tooltipHead: say("edges.sourceSubHead", { source: src, to: toSeat }),
            tooltipSub: say("edges.sourceSubSub", { subject: sub }),
          });
        }
      }
    }
  }

  // 6. Plain one-sentence summary for a person's own seats (or honest unloaded state when rules are null)
  let restSummary = "";
  if (!rulesLoaded) {
    if (seats.length >= 2) {
      restSummary = say("edges.restRulesNotLoaded");
    }
  } else if (ownSeatNames.length >= 2) {
    if (ownerBoundByHub && hubName !== null) {
      restSummary =
        restrictedOwnPairs > 0
          ? say("edges.restHubCustom", { hub: hubName, count: restrictedOwnPairs })
          : say("edges.restHubDefault", { hub: hubName });
    } else {
      restSummary =
        restrictedOwnPairs > 0
          ? say("edges.restMeshRestricted", { count: restrictedOwnPairs })
          : say("edges.restMeshAll");
    }
  }

  return {
    pairEdges,
    nonSeatFlows,
    restSummary,
    stats: {
      ownSeatCount: ownSeatNames.length,
      totalSeatPairs: pairEdges.length,
      atRestCount,
      hiddenAtRestCount,
      restrictedOwnPairs,
    },
  };
}
