// What `batolin confirm` shows of a proposal before the passphrase is asked (5.11 "人在场": as
// 5.10's confirmation page has it, from the proposal's content alone): its kind, who proposed it
// and when, and its key points. A device is shown by its name then and its check code, from
// devices_shown, a revoked one marked; a user by their name then, from users_shown, and their
// stable identifier. line.create lists what its rules give by name; line.rules lists the changes
// that may give more than before first. Text the initiator gave (device names, line names,
// rules) is data: shown with visible(), so it cannot move the cursor or pass for the command's
// own lines. Pure: lines of text, no terminal.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  boundDevice,
  INITIAL_LIMITS,
  isStableUser,
  validateRules,
} from "@fluxvita/batolin-protocol/rules.ts";
import { checkCode } from "../hub/device/register.ts";
import { type RulesChange, rulesChanges } from "../hub/proposals/rules-diff.ts";
import { isDefaultRules } from "../local/line-files.ts";
import { quoted } from "../names.ts";
import { admitPage, admitsWhom } from "./admit-page.ts";
import { invitePage, unknownDevices } from "./invite-page.ts";
import { nameLines, short as shortName } from "./names.ts";
import { offLinePage } from "./off-line-page.ts";
import { personTime } from "./person-time.ts";
import { visible } from "./picker.ts";
import { userRemovePage } from "./user-remove-page.ts";
import { admitWords } from "./words/admit.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { type PageWords, pageWords } from "./words/confirm-page.ts";

interface Shown {
  device: string;
  name: string;
  revoked: boolean;
}

/** A content's times are Unix seconds (5.10: `created`, `exp`). */
const time = personTime;
const text = (v: unknown) => visible(typeof v === "string" ? v : (JSON.stringify(v) ?? "?"));
/** What draws one page: its words, and somebody else's names as that language has them. */
export interface Draw {
  say: PageWords;
  short: (name: unknown) => string;
  /** A stable user identifier, which has no space in it (4.15); what is not one, as a name. */
  user: (v: unknown) => string;
  /** The name of a line or a seat, as it is when it is one (4.3); what is not, in quotes. */
  own: (v: unknown) => string;
  /**
   * The line a proposal is about, in quotes. One that is a line's name is whole, however long:
   * nothing in it can pass for ours, and two lines may differ in their last letters only.
   */
  line: (v: unknown) => string;
  /** A value as one line of JSON, controls made visible. */
  json: (v: unknown) => string;
  /** Names of fixed syntax, one after the other. */
  row: (names: readonly string[]) => string;
  language: Language;
}

/** What goes with an account, as the page to confirm has it, for a hub restored (hub-restore.ts). */
export const accountGoes = (params: object, language: Language): string[] =>
  userRemovePage({ ...params }, drawIn(language), false);

function drawIn(language: Language): Draw {
  const say = pageWords(language);
  const short = (name: unknown) => shortName(name, language);
  const json = (v: unknown) => (v === undefined ? say("not_written") : visible(JSON.stringify(v)));
  const named = (v: unknown) => short(typeof v === "string" ? v : json(v));
  return {
    say,
    short,
    user: (v) => (isStableUser(v) ? visible(v) : named(v)),
    own: (v) => (isName(v) ? v : named(v)),
    line: (v) => (isName(v) ? quoted(v) : short(v)),
    json,
    row: (names) => inARow(names, language),
    language,
  };
}

const shownDevices = (params: Record<string, unknown>): Shown[] =>
  Array.isArray(params["devices_shown"]) ? (params["devices_shown"] as Shown[]) : [];

/** A device as the content names it: its name then, its check code, revoked marked. */
function device({ say, short }: Draw, id: string, shown: readonly Shown[]): string {
  const d = shown.find((s) => s.device === id);
  const name = d === undefined ? say("not_shown") : short(d.name);
  let code = "?";
  try {
    code = checkCode(id);
  } catch {
    // Not a thumbprint: shown without one.
  }
  return say(d?.revoked === true ? "device_revoked" : "device", { name, code });
}

/** Users by their name then (users_shown) and stable identifier; null is the owner. */
function users(
  { say, short, user }: Draw,
  params: Record<string, unknown>,
): (u: string | null) => string {
  const known = new Map(
    (Array.isArray(params["users_shown"])
      ? (params["users_shown"] as { user: string; name: string | null }[])
      : []
    ).map((k) => [k.user, k.name]),
  );
  return (u) => {
    if (u === null) return say("the_owner");
    const name = known.get(u);
    return name == null ? user(u) : `${short(name)} ${user(u)}`;
  };
}

/**
 * The lines shown for `content` (a proposal object, 5.10), as the hub gave it, in `language`: given
 * by the command, never found out here, as what is not said in Chinese yet stays English throughout
 * (decision 0054). Which lines there are is the same in both.
 */
export function confirmPage(content: Record<string, unknown>, language: Language): string[] {
  const draw = drawIn(language);
  const { say, user, json } = draw;
  const kind = text(content["kind"]);
  const initiator = (content["initiator"] ?? {}) as Record<string, unknown>;
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  const when = { created: time(content["created"]), exp: time(content["exp"]) };
  // device.approve (5.11): its initiator is the device asking to join, its name its own say, no
  // device of the account yet: never shown as one the account proposed it from.
  const joins = content["kind"] === "device.approve";
  if (content["kind"] === "user.admit") {
    const { name } = admitsWhom(content, language);
    return [admitWords(language)("title", { name }), ...admitPage(content, language)];
  }
  const lines = [
    proposalWhat(content, language),
    ...(!joins
      ? [
          `  ${say("proposed", { user: user(initiator["user"]), ...when })}`,
          ...(initiator["device_name"] == null
            ? []
            : nameLines(say("from_device"), initiator["device_name"])),
        ]
      : params["rejoin"] === true
        ? [`  ${say("rejoins", { user: user(params["account"] ?? initiator["user"]), ...when })}`]
        : [`  ${say("joins", { user: user(initiator["user"]), ...when })}`]),
  ];
  const itsKey = `  ${say("key", { key: text(params["device"]) })}`;
  const keys = () => [
    itsKey,
    `  ${say("confirm_key", { key: text(params["confirm_key"]) })}`,
    `  ${say("check_code", { code: text(params["check_code"]) })}`,
  ];
  switch (content["kind"]) {
    case "device.approve":
      // A rejoin (5.11 "移交中枢"): the same device, nothing registered anew; whose it is said,
      // and said again when the one approving is another account (the administrator).
      if (params["rejoin"] === true) {
        const account = { user: user(params["account"]) };
        lines.push(
          `  ${say("rejoin_same", account)}`,
          ...nameLines(say("known_name"), params["device_name"]),
          ...(params["on_behalf"] !== true ? [] : [`  ${say("on_behalf", account)}`]),
          ...keys(),
        );
        break;
      }
      lines.push(
        `  ${say("approve")}`,
        ...nameLines(say("own_name"), params["device_name"]),
        ...keys(),
      );
      break;
    case "hub.handover":
      lines.push(
        `  ${say("handover", { user: user(params["user"]) })}`,
        ...nameLines(say("device_name"), params["device_name"]),
        itsKey,
        `  ${say("handover_then")}`,
        // The administrator's identity moves only when the target is another account's.
        ...(params["user"] === initiator["user"]
          ? []
          : [`  ${say("handover_admin", { user: user(params["user"]) })}`]),
        `  ${say("handover_until")}`,
      );
      break;
    case "hub.rekey":
      lines.push(`  ${say("rekey")}`, `  ${say("rekey_then")}`);
      break;
    case "device.rejoin":
      lines.push(
        `  ${say("mark_rejoin", { user: user(params["account"]) })}`,
        ...nameLines(say("device_name"), params["device_name"]),
        itsKey,
        `  ${say("mark_rejoin_then")}`,
      );
      break;
    case "invite.create":
      // Its own first is the first line of this page.
      lines.push(...invitePage(kind, content, draw).slice(1));
      break;
    case "invite.accept":
    case "invite.revoke":
    case "invite.open":
      lines.push(...invitePage(kind, content, draw));
      break;
    case "user.add": {
      const along = params["invite"] as Record<string, unknown> | undefined;
      if (along !== undefined) lines.push(`  ${say("both_account")}`);
      lines.push(
        `  ${say("add_user", { account: `lan:${text(params["name"])}` })}`,
        `  ${say("add_user_code")}`,
        `  ${say("add_user_first")}`,
        ...neverConnectedLines(params["never_connected"], say),
      );
      if (along !== undefined) {
        // None of theirs is there yet: those that never connected go before it is made.
        const bind = `lan:${String(params["name"])}`;
        const whole = { ...along, bind, has_device: false, devices: [] };
        lines.push("", `  ${say("both_invite")}`);
        lines.push(...invitePage("invite.create", { ...content, params: whole }, draw));
      }
      break;
    }
    case "user.reset": {
      const devices = Array.isArray(params["devices"]) ? params["devices"] : [];
      const account = `lan:${text(params["name"])}`;
      lines.push(
        `  ${say("reset", { account })}`,
        `  ${say("reset_ask")}`,
        `  ${say("reset_void")}`,
        `  ${say("reset_code")}`,
        ...devices.flatMap((d: { device?: unknown; device_name?: unknown }) => [
          ...nameLines(say("device_name"), d.device_name),
          `  ${say("its_check_code", { code: text(checkCode(String(d.device))) })}`,
        ]),
        `  ${say("reset_unknown", { name: text(params["name"]) })}`,
        `  ${say("reset_told")}`,
      );
      break;
    }
    case "user.remove":
      lines.push(...userRemovePage(params, draw));
      break;
    case "collaborator.remove":
      lines.push(...offLinePage(params, initiator["user"], draw));
      break;
    case "device.revoke":
      lines.push(
        `  ${say("revoke")}`,
        ...nameLines(say("device_name"), params["device_name"]),
        itsKey,
        `  ${say("revoke_then")}`,
        `  ${say("revoke_again")}`,
      );
      break;
    case "line.create":
      // The default ones in a line: whole, they push what matters off the screen. Told by comparing
      // them with this batolin's own, never by what the proposer says; signed whole all the same.
      if (isDefaultRules(String(params["rules"] ?? ""))) {
        lines.push(
          `  ${say("create_default", { line: draw.line(params["name"]) })}`,
          ...joiningLines(draw, params["joining"]),
        );
        break;
      }
      lines.push(
        `  ${say("create", { line: draw.line(params["name"]) })}`,
        ...givenByName(draw, String(params["rules"] ?? ""), String(params["name"] ?? ""), params),
        // The device that submitted it joins the line with it (5.10).
        ...joiningLines(draw, params["joining"]),
        `  ${say("its_rules")}`,
        ...block(params["rules"]),
      );
      break;
    case "line.rules":
      lines.push(...rulesLines(draw, params));
      break;
    case "device.lines":
      lines.push(...deviceLinesLines(draw, params));
      break;
    case "line.remove":
      lines.push(...lineRemoveLines(draw, params));
      break;
    default:
      for (const [k, v] of Object.entries(params)) lines.push(`  ${visible(k)}: ${json(v)}`);
  }
  // What a person has no use for, last: for `batolin confirm <id>`, and to ask about.
  lines.push(`  ${say("proposal", { id: text(content["proposal_id"]), kind })}`);
  return lines;
}

/**
 * What a proposal does, in one line: for a list of several, before the passphrase, and as a title.
 * Every name in it is another's say, and drawn as on the page.
 */
export function proposalWhat(content: Record<string, unknown>, language: Language): string {
  const { say, short, user, line } = drawIn(language);
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  const initiator = (content["initiator"] ?? {}) as Record<string, unknown>;
  const device = short(params["device_name"]);
  const account = `lan:${text(params["name"])}`;
  const on = line(params["line"]);
  switch (content["kind"]) {
    case "device.approve":
      return params["rejoin"] === true
        ? say("what_rejoin", { device, user: user(params["account"]) })
        : say("what_approve", { device });
    case "device.rejoin":
      return say("what_mark_rejoin", { device, user: user(params["account"]) });
    case "hub.handover":
      return say("what_handover", { device, user: user(params["user"]) });
    case "hub.rekey":
      return say("what_rekey");
    case "user.add": {
      const along = params["invite"] as Record<string, unknown> | undefined;
      return along === undefined
        ? say("what_add_user", { account })
        : say("what_add_user_invited", { account, line: line(along["line"]) });
    }
    case "user.reset":
      return say("what_reset", { account });
    case "user.remove":
      return say("what_remove_user", { account });
    case "invite.create":
      return say("what_invite", { user: user(params["bind"]), line: on });
    case "invite.open":
      return say("what_open", { user: user(params["user"]), line: on });
    case "user.admit":
      return say("what_admit", { name: text(params["name"]), line: on });
    case "invite.accept": {
      const inviter = params["inviter"] as { user?: unknown } | undefined;
      return say("what_accept", { user: user(inviter?.user), line: on });
    }
    case "invite.revoke":
      return say("what_uninvite", { user: user(params["user"]), line: on });
    case "collaborator.remove":
      // As its page (off-line-page.ts): asked for by the one who goes, it is leaving.
      return params["user"] === initiator["user"]
        ? say("what_leave", { line: on })
        : say("what_off_line", { user: user(params["user"]), line: on });
    case "device.revoke":
      return say("what_revoke", { device });
    case "line.create":
      return say("what_create", { line: line(params["name"]) });
    case "line.rules":
      return say("what_rules", { line: on });
    case "device.lines":
      return say("what_device_lines", { device });
    case "line.remove":
      return say("what_remove_line", { line: on });
    default:
      return say("what_unknown", { kind: text(content["kind"]) });
  }
}

/**
 * The kinds this version has words for (confirmSummary): what the others do it cannot say, so it
 * never signs for one.
 */
const KNOWN_KINDS: ReadonlySet<unknown> = new Set([
  ...["device.approve", "device.rejoin", "device.revoke", "device.lines"],
  ...["hub.handover", "hub.rekey", "user.add", "user.reset", "user.remove", "user.admit"],
  ...["invite.create", "invite.open", "invite.accept", "invite.revoke", "collaborator.remove"],
  ...["line.create", "line.rules", "line.remove"],
]);

/** Whether this version can say what `content` does. */
export const isKnownKind = (content: Record<string, unknown>): boolean =>
  KNOWN_KINDS.has(content["kind"]);

/** On which computer a proposal was asked for, and until when it can be confirmed. */
export function proposalFrom(content: Record<string, unknown>, language: Language): string {
  const { say, short } = drawIn(language);
  const until = { time: time(content["exp"]) };
  const from = (content["initiator"] as { device_name?: unknown } | undefined)?.device_name;
  // device.approve is asked for by the very computer it names.
  return from == null || content["kind"] === "device.approve"
    ? say("open_until", until)
    : say("asked_on", { device: short(from), ...until });
}

/**
 * One line said again right before the passphrase, so a long page cannot push it off the screen:
 * what the proposal does, and for line.rules how many changes may give more than before.
 */
export function confirmSummary(content: Record<string, unknown>, language: Language): string {
  const { say } = drawIn(language);
  const what = proposalWhat(content, language);
  if (content["kind"] !== "line.rules") return what;
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  try {
    const n = rulesChanges(String(params["previous"]), String(params["rules"])).raising.length;
    return n === 0 ? say("summary_widens_nothing", { what }) : say("summary_widens", { what, n });
  } catch {
    return say("summary_not_compared", { what });
  }
}

/**
 * device.lines (5.10, 0029): the device, the lines it takes part in from then on, and against the
 * lines it was made against what it joins and what it leaves (its names there unregistered).
 */
function deviceLinesLines({ say, own, row }: Draw, params: Record<string, unknown>): string[] {
  const names = (v: unknown) => (Array.isArray(v) ? v.map((l) => String(l)) : []);
  const now = names(params["lines"]);
  const shown = (ls: string[]) => ({
    lines: ls.length === 0 ? say("none") : row(ls.map(own)),
  });
  const out = [
    ...nameLines(say("device_name"), params["device_name"]),
    `  ${say("key", { key: text(params["device"]) })}`,
    `  ${say("takes_part", shown(now))}`,
  ];
  if (Array.isArray(params["base"])) {
    const base = names(params["base"]);
    const leaves = base.filter((l) => !now.includes(l));
    out.push(
      `  ${say("will_join", shown(now.filter((l) => !base.includes(l))))}`,
      `  ${say(leaves.length > 0 ? "will_leave_names" : "will_leave", shown(leaves))}`,
    );
  }
  return out;
}

/**
 * line.remove (5.10, 0047): that it cannot be undone, and whom it is taken from: the owner's own
 * devices, which clear theirs in 7 days, and the collaborators, who only leave.
 */
function lineRemoveLines(draw: Draw, params: Record<string, unknown>): string[] {
  const { say, short, user, own } = draw;
  const rows = (k: string) =>
    Array.isArray(params[k]) ? (params[k] as Record<string, unknown>[]) : [];
  const devices = rows("devices_shown");
  const collaborators = rows("collaborators_shown");
  // What is no number is shown as what it is, controls made visible.
  const count = (v: unknown) => (typeof v === "number" ? v : (text(v) as unknown as number));
  return [
    `  ${say("remove", { line: draw.line(params["line"]) })}`,
    ...(devices.length === 0
      ? [`  ${say("remove_no_device")}`]
      : [
          `  ${say("remove_devices")}`,
          ...devices.map(
            (d) => `    ${device(draw, String(d["device"]), [{ ...d, revoked: false } as Shown])}`,
          ),
        ]),
    ...(collaborators.length === 0
      ? []
      : [
          `  ${say("remove_collaborators")}`,
          ...collaborators.map((c) => {
            const who = `${c["name"] == null ? "" : `${short(c["name"])} `}${user(c["user"])}`;
            return `    ${say("collaborator", { who, n: count(c["devices"]), prefix: own(c["prefix"]) })}`;
          }),
        ]),
    ...releasedLines(draw, rows("names_released")),
    `  ${say("remove_name")}`,
  ];
}

/** The names a change lets go of, each with what it is. */
function releasedLines({ say, own }: Draw, released: readonly Record<string, unknown>[]): string[] {
  if (released.length === 0) return [];
  const one = (n: Record<string, unknown>) => {
    const name = own(n["name"]);
    if (n["kind"] === "seat") return say("released_seat", { name });
    if (n["kind"] === "source") return say("released_source", { name });
    return say("released_other", { name, kind: text(n["kind"]) });
  };
  return [`  ${say("released")}`, ...released.map((n) => `    ${one(n)}`)];
}

/** line.create's joining (5.10): the device that submitted it takes part in the line too. */
function joiningLines(draw: Draw, joining: unknown): string[] {
  if (joining === null || typeof joining !== "object") return [];
  const j = joining as { device?: unknown; name?: unknown };
  const shown = [{ device: String(j.device), name: String(j.name), revoked: false }];
  return [`  ${draw.say("create_joins", { device: device(draw, String(j.device), shown) })}`];
}

/** line.create (5.10): each source and the hub with the device bound, then every binding. */
function givenByName(
  draw: Draw,
  rulesText: string,
  line: string,
  params: Record<string, unknown>,
): string[] {
  const { say } = draw;
  const rules = validateRules(rulesText, line, `${line}.json`).rules;
  if (rules === null) return [`    ${say("rules_below")}`];
  const shown = shownDevices(params);
  const out: string[] = [];
  for (const [name, publish] of rules.sources) {
    const its = { name: text(name), where: draw.row(publish.map(text)) };
    const id = boundDevice(rules, name);
    out.push(
      id === null
        ? say("source_unbound", its)
        : say("source", { ...its, device: device(draw, id, shown) }),
    );
  }
  if (rules.star !== null) {
    const seat = text(rules.star.hub);
    const id = boundDevice(rules, rules.star.hub);
    out.push(
      id === null
        ? say("star_unbound", { seat })
        : say("star", { seat, device: device(draw, id, shown) }),
    );
  }
  for (const b of rules.devices) {
    const names = draw.row(
      b.match.map((e) =>
        "exact" in e ? text(e.exact) : say("names_starting", { prefix: text(e.prefix) }),
      ),
    );
    out.push(say("only", { device: device(draw, b.device, shown), names }));
  }
  return (out.length === 0 ? [say("nothing_by_name")] : out).map((l) => `    ${l}`);
}

/** What kind of change it is (rules-diff.ts), in words. */
function whatChanged({ say }: Draw, c: RulesChange): string {
  const limit = c.limit ?? "";
  switch (c.change) {
    case "key_changed":
      return say("key_changed", { key: visible(c.key) });
    case "limit_removed": {
      const initial = c.limit === undefined ? "?" : String(INITIAL_LIMITS[c.limit]);
      return say("limit_removed", { limit, initial });
    }
    case "limit_written":
    case "limit_raised":
    case "limit_lowered":
      return say(c.change, { limit });
    default:
      return say(c.change);
  }
}

/** A rules change as the page shows it, one line. */
function changeLine(draw: Draw, params: Record<string, unknown>): (c: RulesChange) => string {
  const shown = shownDevices(params);
  const who = users(draw, params);
  return (c) => {
    const its = {
      what: whatChanged(draw, c),
      before: draw.json(c.before),
      after: draw.json(c.after),
    };
    const about =
      c.users !== undefined
        ? c.users.map(who).join(" -> ")
        : c.device !== undefined
          ? device(draw, c.device, shown)
          : null;
    return `    ${about === null ? draw.say("change", its) : draw.say("change_about", { ...its, about })}`;
  };
}

/**
 * What a session may do with what it is sent (8.2), once for all the changes that newly let seats of
 * other people write to the owner's; nothing where none does. Between two collaborators, or from the
 * owner to one, is not the owner's risk to weigh.
 */
function openedNote(
  draw: Draw,
  params: Record<string, unknown>,
  changes: ReturnType<typeof rulesChanges>,
): string[] {
  const who = users(draw, params);
  const writers = changes.raising
    .filter((c) => c.change === "opening_added" && c.users?.[1] === null)
    .flatMap((c) => c.users?.[0] ?? []);
  if (writers.length === 0) return [];
  return [`  ${draw.say("open_note", { user: draw.row([...new Set(writers)].map(who)) })}`];
}

/**
 * What changes from the rules text `previous` to `next`, as the page's lines: those that may give
 * more than before (5.10), and the others, after what an opening among the first means. Both must be
 * valid rules (4.15).
 */
export function rulesChangeLines(
  previous: string,
  next: string,
  language: Language,
): { widens: string[]; lines: string[] } {
  const changes = rulesChanges(previous, next);
  const draw = drawIn(language);
  const show = changeLine(draw, {});
  const note = openedNote(draw, {}, changes);
  return { widens: changes.raising.map(show), lines: [...note, ...changes.other.map(show)] };
}

/**
 * The page's lines for the changes that may give more than before (line.rules' raising, 5.10),
 * as confirmPage shows them in the same language; none for another kind, or rules that cannot be
 * compared. batolin ui lists them first, apart (4.13 proposal.show's `widens`).
 */
export function wideningLines(content: Record<string, unknown>, language: Language): string[] {
  if (content["kind"] !== "line.rules") return [];
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  try {
    return rulesChanges(String(params["previous"]), String(params["rules"])).raising.map(
      changeLine(drawIn(language), params),
    );
  } catch {
    return [];
  }
}

function rulesLines(draw: Draw, params: Record<string, unknown>): string[] {
  const { say } = draw;
  // Whose rules: the first line of the page says it.
  const lines: string[] = [];
  let changes: ReturnType<typeof rulesChanges>;
  try {
    changes = rulesChanges(String(params["previous"]), String(params["rules"]));
  } catch {
    // Whether they open anything cannot be told: said all the same.
    const note = `  ${say("open_note", { user: ours(say("another_person")) })}`;
    return [...lines, `  ${say("not_compared")}`, note, ...fullTexts(draw, params)];
  }
  const show = changeLine(draw, params);
  lines.push(
    `  ${say(changes.raising.length === 0 ? "widens_nothing" : "widens")}`,
    ...changes.raising.map(show),
    ...openedNote(draw, params, changes),
  );
  if (changes.other.length > 0) {
    lines.push(`  ${say("other_changes")}`, ...changes.other.map(show));
  }
  lines.push(...unknownDevices(params["unknown_devices_shown"], draw));
  const given = params["names_released"];
  const released = Array.isArray(given) ? (given as Record<string, unknown>[]) : [];
  return [...lines, ...releasedLines(draw, released), ...fullTexts(draw, params)];
}

const block = (t: unknown) =>
  String(t ?? "")
    .split("\n")
    .map((l) => `    ${visible(l)}`);

function fullTexts({ say }: Draw, params: Record<string, unknown>): string[] {
  return [
    `  ${say("new_rules")}`,
    ...block(params["rules"]),
    `  ${say("rules_now")}`,
    ...block(params["previous"]),
  ];
}

/** user.add's devices that came in by an earlier code and never connected: their records go. */
function neverConnectedLines(devices: unknown, say: PageWords): string[] {
  if (!Array.isArray(devices)) return [];
  return devices.flatMap((d: { device?: unknown; device_name?: unknown }) => [
    `  ${say("never_connected")}`,
    ...nameLines(say("device_name"), d.device_name),
    `  ${say("its_check_code", { code: text(checkCode(String(d.device))) })}`,
  ]);
}
