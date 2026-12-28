// line.init, rules.show, rules.read and rules.write (4.14, 4.13, 4.15; decision record 0020).
//
// line.init writes a line's default rules file before any seat is on it, so a person can set the
// rules before opening sessions; the line exists from then on (its directory). rules.show gives
// the rules a line goes by now: every key with a value, the limits not written filled in with
// their initial values, and the defaults only leaving a key out can say listed with what they
// mean; for a broken file, the last valid version; for a line on the cloud, the control plane's.
// rules.read and rules.write are the rules file itself, for an editor (batolin ui, 4.13): read
// with its hash; written only when valid and still the file that was read (base_hash), to a
// temporary file then renamed, and adopted at once. On a line on the cloud that file is a draft.

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  INITIAL_LIMITS,
  type LimitName,
  type Lists,
  mayPublishByRules,
  type NameEntry,
  type Parties,
  PERSON_VERSION,
  type Problem,
  type Rules,
} from "@fluxvita/batolin-protocol/rules.ts";
import { upstreamIn } from "../cloud/deployment.ts";
import { checkOwnDir, replaceOwnFile, UnsafeFileError } from "../files.ts";
import { RULES_TEXT_MAX_BYTES, RulesTooLarge, readRulesFile } from "../rules-text.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import { type DefaultRules, LINES_DIR, rulesFileOf } from "./line-files.ts";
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
  "person_seat_hour",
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
  const people = rules.version >= PERSON_VERSION;
  for (const k of LIMIT_ORDER) {
    // Below version 4 it cannot be written (0042): only leaving it out says its default.
    if (k === "person_seat_hour" && !people) continue;
    const v = rules.limits[k];
    if (v === undefined) {
      limits[k] = INITIAL_LIMITS[k];
      defaulted.push({ path: `/limits/${k}`, written: true });
    } else {
      limits[k] = v;
    }
  }
  doc["limits"] = limits;
  if (!people) defaulted.push({ path: "/limits/person_seat_hour", written: false });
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

/** The person's seats whose rules do not let them answer the person (4.13, 0042). */
function cannotAnswer(
  rules: Rules,
  person: { subject: string; seats: string[]; parties: Parties },
): string[] {
  return person.seats.filter(
    (name) => !mayPublishByRules(rules, { kind: "seat", name }, person.subject, person.parties).ok,
  );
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
  /**
   * Who a person is on a line (0042) and which seats are theirs to write to, as this device knows:
   * null while it has not been told whose it is.
   */
  person?: (line: string) => { subject: string; seats: string[]; parties: Parties } | null;
  /** How a text would be judged as a line's rules file now (RulesStore.judgeText). */
  judge?: (line: string, text: string) => Problem[];
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** The rules file's text, opened as the owner's (4.2): bad_request when it cannot be. */
function readRules(path: string): string | null {
  try {
    return readRulesFile(path);
  } catch (err) {
    if (err instanceof RulesTooLarge) {
      throw new ProtocolError(
        "bad_request",
        `${path} is over ${RULES_TEXT_MAX_BYTES} bytes: edit it outside batolin`,
      );
    }
    if (err instanceof UnsafeFileError) throw new ProtocolError("bad_request", err.message);
    throw err;
  }
}

/** lines/ and lines/<line>/, made if missing, checked as the owner's (4.2). */
function rulesDir(home: string, line: string): string {
  for (const dir of [join(home, LINES_DIR), join(home, LINES_DIR, line)]) {
    let ok: boolean;
    try {
      ok = checkOwnDir(dir);
    } catch (err) {
      throw new ProtocolError("bad_request", (err as Error).message);
    }
    if (!ok) mkdirSync(dir, { mode: 0o700 });
  }
  return join(home, LINES_DIR, line);
}

export function lineRequestHandlers(o: LineRequestsOptions): [string, RequestHandler][] {
  const operatorLine = ({ caller, request }: RequestContext, op: string): string => {
    if (caller.kind !== "operator")
      throw new ProtocolError("not_allowed", `${op} is for operators`);
    const line = request.frame["line"];
    if (!isName(line)) {
      throw new ProtocolError(
        "bad_request",
        "line must be a line name: [a-z0-9_-]+, at most 64 bytes",
      );
    }
    return line;
  };
  const judge = (line: string, text: string): Problem[] => {
    if (o.judge === undefined) throw new ProtocolError("internal", "no rules loaded");
    return o.judge(line, text);
  };
  return [
    [
      "rules.read",
      (ctx: RequestContext) => {
        const line = operatorLine(ctx, "rules.read");
        if (!o.isJoined(line) && !o.lineExists(line)) {
          throw new ProtocolError("unknown_name", `there is no line ${line}`);
        }
        const path = join(o.home, rulesFileOf(line));
        const text = readRules(path);
        if (text === null) return { path, text: null, hash: null, state: "absent" };
        const valid = !judge(line, text).some((p) => p.severity === "error");
        return { path, text, hash: sha256(text), state: valid ? "valid" : "invalid" };
      },
    ],
    [
      "rules.write",
      (ctx: RequestContext) => {
        const line = operatorLine(ctx, "rules.write");
        const { text, base_hash: base } = ctx.request.frame;
        if (typeof text !== "string" || Buffer.byteLength(text) > RULES_TEXT_MAX_BYTES) {
          throw new ProtocolError(
            "bad_request",
            `text must be a string of at most ${RULES_TEXT_MAX_BYTES} bytes`,
          );
        }
        if (base !== null && (typeof base !== "string" || !/^[0-9a-f]{64}$/.test(base))) {
          throw new ProtocolError(
            "bad_request",
            "base_hash must be the file's SHA-256 (64 hex digits), or null when there is none",
          );
        }
        // Checked first: nothing is written for rules that would not be taken (4.15).
        const problems = judge(line, text);
        const errors = problems.filter((p) => p.severity === "error");
        if (errors.length > 0) {
          throw new ProtocolError("bad_request", `the rules of line ${line} are not valid`, {
            problems,
          });
        }
        // A line not here yet: made as line init makes it (its directory), from no file only.
        if (!o.isJoined(line) && !o.lineExists(line) && base !== null) {
          throw new ProtocolError("unknown_name", `there is no line ${line}`);
        }
        const dir = rulesDir(o.home, line);
        const path = join(dir, "rules.json");
        const now = readRules(path);
        // Best effort: between this look and the rename below, an editor may still write.
        if ((now === null ? null : sha256(now)) !== base) {
          throw new ProtocolError(
            "file_changed",
            `${path} changed since it was read: read it again, then change it`,
          );
        }
        try {
          replaceOwnFile(dir, "rules.json", text);
        } catch (err) {
          if (err instanceof UnsafeFileError) throw new ProtocolError("bad_request", err.message);
          throw err;
        }
        // Adopted at once (4.15 "改了立即生效"): the next look at the rules reads the new file.
        o.view?.(line);
        return { hash: sha256(text), problems };
      },
    ],
    [
      "line.init",
      ({ caller, request }: RequestContext) => {
        // As the command (4.13): a session does not have a file written outside its sandbox. A line
        // gets the same file by itself once a seat first comes to it.
        if (caller.kind !== "operator") {
          throw new ProtocolError("not_allowed", "line.init is for operators");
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
        const person = caller.kind === "operator" ? (o.person?.(line) ?? null) : null;
        return {
          line,
          source,
          ...rulesDocument(v.rules),
          ...(person === null ? {} : { cannot_answer: cannotAnswer(v.rules, person) }),
        };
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
