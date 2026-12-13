// line.init and rules.show (4.14, 4.13, 4.15; decision record 0020).
//
// line.init writes a line's default rules file before any seat is on it, so a person can set the
// rules before opening sessions; the line exists from then on (its directory). rules.show gives
// the rules a line goes by now: every key with a value, the limits not written filled in with
// their initial values, and the defaults only leaving a key out can say listed with what they
// mean; for a broken file, the last valid version; for a line on the cloud, the control plane's.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  INITIAL_LIMITS,
  type LimitName,
  type Lists,
  type NameEntry,
  type Rules,
} from "@fluxvita/batolin-protocol/rules.ts";
import { upstreamIn } from "../cloud/deployment.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import { type DefaultRules, rulesFileOf } from "./line-files.ts";
import type { RulesView } from "./rules-store.ts";

/** One default rules.show reports: filled into `rules` (written), or only meant by absence. */
export interface Defaulted {
  path: string;
  written: boolean;
}

/** The keys whose default only leaving them out can say (4.15 "不写时"), in the file's order. */
const ABSENT_KEYS = ["names", "sources", "star", "seats", "subscriptions", "manage", "devices"];

/** A grant's keys whose default only leaving them out can say (4.15 `grants`), in order. */
const GRANT_KEYS = ["publish", "subscribe", "caps", "limits", "sources"];

const LIMIT_ORDER: readonly LimitName[] = [
  "seat_hour",
  "sender_seat_hour",
  "line_external_day",
  "line_day",
  "queue_messages",
  "queue_bytes",
];

const entry = (e: NameEntry): unknown => ("exact" in e ? e.exact : { prefix: e.prefix });

function lists(l: Lists): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  if (l.allow !== null) out["allow"] = [...l.allow];
  if (l.deny.length > 0) out["deny"] = [...l.deny];
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * The rules as a 4.15 document with only the keys that have a value, the line's limits filled in
 * with their initial values; and what was defaulted. A collaborator's view (6.2) lists as
 * defaulted only what is in it: the limits, and the keys its own grant does not write; what is
 * outside the view is not "不写时", and not listed.
 */
export function rulesDocument(rules: Rules): {
  rules: Record<string, unknown>;
  defaulted: Defaulted[];
} {
  const doc: Record<string, unknown> = { version: rules.version };
  const defaulted: Defaulted[] = [];
  if (rules.names !== null) doc["names"] = rules.names.map(entry);
  if (rules.sources.size > 0) {
    doc["sources"] = Object.fromEntries(
      [...rules.sources].map(([name, publish]) => [name, { publish: [...publish] }]),
    );
  }
  if (rules.star !== null) doc["star"] = { hub: rules.star.hub };
  if (rules.seats.length > 0) {
    doc["seats"] = rules.seats.map((s) => {
      const o: Record<string, unknown> = { match: s.match.map(entry) };
      const publish = lists(s.publish);
      if (publish !== null) o["publish"] = publish;
      const subscribe = lists(s.subscribe);
      if (subscribe !== null) o["subscribe"] = subscribe;
      if (s.caps.length > 0) {
        o["caps"] = Object.fromEntries(s.caps.map((c) => [c.pattern, c.mode]));
      }
      if (Object.keys(s.limits).length > 0) o["limits"] = { ...s.limits };
      return o;
    });
  }
  if (rules.subscriptions.length > 0) {
    doc["subscriptions"] = rules.subscriptions.map((s) => ({
      seat: s.seat,
      subject: s.subject,
      ...(s.fallback ? { fallback: true } : {}),
    }));
  }
  const limits: Record<string, number> = {};
  for (const k of LIMIT_ORDER) {
    const v = rules.limits[k];
    if (v === undefined) {
      limits[k] = INITIAL_LIMITS[k];
      defaulted.push({ path: `/limits/${k}`, written: true });
    } else {
      limits[k] = v;
    }
  }
  doc["limits"] = limits;
  if (rules.devices.length > 0) {
    doc["devices"] = rules.devices.map((d) => ({ device: d.device, match: d.match.map(entry) }));
  }
  if (rules.grants.length > 0) {
    doc["grants"] = rules.grants.map((g, i) => {
      const o: Record<string, unknown> = { user: g.user };
      const publish = lists(g.publish);
      if (publish !== null) o["publish"] = publish;
      const subscribe = lists(g.subscribe);
      if (subscribe !== null) o["subscribe"] = subscribe;
      if (g.caps.length > 0) o["caps"] = Object.fromEntries(g.caps.map((c) => [c.pattern, c.mode]));
      if (Object.keys(g.limits).length > 0) o["limits"] = { ...g.limits };
      if (g.sources.size > 0) {
        o["sources"] = Object.fromEntries(
          [...g.sources].map(([name, list]) => [name, { publish: [...list] }]),
        );
      }
      // In a view, the grant is this user's own: what it does not write is its default.
      if (rules.view === "collaborator") {
        for (const k of GRANT_KEYS) {
          if (!(k in o)) defaulted.push({ path: `/grants/${i}/${k}`, written: false });
        }
      }
      return o;
    });
  }
  if (rules.open.length > 0) {
    const side = (x: { user: string | null; match: NameEntry[] }) => ({
      ...(x.user === null ? {} : { user: x.user }),
      match: x.match.map(entry),
    });
    doc["open"] = rules.open.map((o) => ({
      from: side(o.from),
      to: side(o.to),
      deliver: o.deliver,
    }));
  }
  if (rules.view !== "collaborator") {
    for (const k of ABSENT_KEYS) {
      if (!(k in doc)) defaulted.push({ path: `/${k}`, written: false });
    }
  }
  return { rules: doc, defaulted };
}

export interface LineRequestsOptions {
  home: string;
  /** The rules of a line as the rules store gives them (RulesStore.view); null without them. */
  view: ((line: string) => RulesView) | null;
  /** Writes default rules files (DefaultRules); null without a store. */
  defaults: DefaultRules | null;
  /** Whether a line is taken part in on the cloud (the recorded joins). */
  isJoined: (line: string) => boolean;
  /** Whether a line exists here (4.15): declared or registered seats, sources, its directory. */
  lineExists: (line: string) => boolean;
}

export function lineRequestHandlers(o: LineRequestsOptions): [string, RequestHandler][] {
  return [
    [
      "line.init",
      ({ caller, request }: RequestContext) => {
        // start's step 3 (4.13 "接入命令"): sessions too; it writes the default only, never over.
        if (caller.kind !== "operator" && caller.kind !== "seat" && caller.kind !== "unclaimed") {
          throw new ProtocolError("not_allowed", "line.init is for seats, sessions and operators");
        }
        const line = request.frame["line"];
        if (!isName(line)) {
          throw new ProtocolError(
            "bad_request",
            "line must be a line name: [a-z0-9_-]+, at most 64 bytes",
          );
        }
        if (o.isJoined(line)) {
          throw new ProtocolError(
            "not_allowed",
            `line ${line} is on ${upstreamIn(o.home)}: its rules are the control plane's (batolin rules pull)`,
          );
        }
        if (o.defaults === null) throw new ProtocolError("internal", "no rules files here");
        const path = join(o.home, rulesFileOf(line));
        let ensured: ReturnType<DefaultRules["ensure"]>;
        try {
          ensured = o.defaults.ensure(line);
        } catch (err) {
          throw new ProtocolError(
            "internal",
            `cannot write ${rulesFileOf(line)}: ${(err as Error).message}`,
          );
        }
        if (ensured.created) return { path, created: true, reason: null };
        if (ensured.reason === "exists" || ensured.reason === "adopted_missing") {
          return { path, created: false, reason: ensured.reason };
        }
        // on_cloud or not_a_line were refused above; a join meanwhile lands here.
        throw new ProtocolError("not_allowed", `line ${line} is on ${upstreamIn(o.home)}`);
      },
    ],
    [
      "rules.show",
      ({ caller, request }: RequestContext) => {
        if (caller.kind !== "seat" && caller.kind !== "unclaimed" && caller.kind !== "operator") {
          throw new ProtocolError(
            "not_allowed",
            `a caller of kind ${caller.kind} cannot read rules`,
          );
        }
        const given = request.frame["line"];
        if (given !== undefined && !isName(given)) {
          throw new ProtocolError("bad_request", "line must be a line name");
        }
        const line = (given as string | undefined) ?? caller.line;
        // The same scope as hello's line: a seat only its own (4.14).
        if (caller.kind === "seat" && line !== caller.line) {
          throw new ProtocolError(
            "bad_request",
            `a seat may only look at its own line, ${caller.line}`,
          );
        }
        if (!o.isJoined(line) && !o.lineExists(line)) {
          throw new ProtocolError("unknown_name", `there is no line ${line}`);
        }
        if (o.view === null) throw new ProtocolError("internal", "no rules loaded");
        const v = o.view(line);
        if (v.rules === null || v.state === "invalid" || v.state === "pending") {
          return { line, source: "invalid", rules: null, defaulted: [] };
        }
        // file: an adopted rules file; default: a line here without one (4.14, 0021); view: a
        // collaborator's device's view of a line on the cloud (6.2).
        const source =
          v.state === "stale"
            ? "stale"
            : v.rules.view === "collaborator"
              ? "view"
              : o.isJoined(line)
                ? "cloud"
                : hasFile(o.home, line)
                  ? "file"
                  : "default";
        return { line, source, ...rulesDocument(v.rules) };
      },
    ],
  ];
}

/** Whether something is at the line's rules file path (a valid file, when the rules are ok). */
function hasFile(home: string, line: string): boolean {
  try {
    lstatSync(join(home, rulesFileOf(line)));
    return true;
  } catch {
    return false;
  }
}
