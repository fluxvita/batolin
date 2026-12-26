// What `batolin confirm` shows of a proposal before the passphrase is asked (5.11 "人在场": as
// 5.10's confirmation page has it, from the proposal's content alone): its kind, who proposed it
// and when, and its key points. A device is shown by its name then and its check code, from
// devices_shown, a revoked one marked; a user by their name then, from users_shown, and their
// stable identifier. line.create lists what its rules give by name; line.rules lists the changes
// that may give more than before first. Text the initiator gave (device names, line names,
// rules) is data: shown with visible(), so it cannot move the cursor or pass for the command's
// own lines. Pure: lines of text, no terminal.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { boundDevice, isStableUser, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { checkCode } from "../hub/device/register.ts";
import { type RulesChange, rulesChanges } from "../hub/proposals/rules-diff.ts";
import { isDefaultRules } from "../local/line-files.ts";
import { quoted } from "../names.ts";
import { invitePage, unknownDevices } from "./invite-page.ts";
import { nameLines, short } from "./names.ts";
import { personTime } from "./person-time.ts";
import { visible } from "./picker.ts";
import { userRemovePage } from "./user-remove-page.ts";

interface Shown {
  device: string;
  name: string;
  revoked: boolean;
}

/** A content's times are Unix seconds (5.10: `created`, `exp`). */
const time = personTime;
const text = (v: unknown) => visible(typeof v === "string" ? v : (JSON.stringify(v) ?? "?"));
/** A stable user identifier, which has no space in it (4.15); what is not one, as a name. */
const user = (v: unknown) =>
  isStableUser(v) ? visible(v) : short(typeof v === "string" ? v : json(v));
/** The name of a line or a seat, as it is when it is one (4.3); what is not, in quotes. */
const own = (v: unknown) => (isName(v) ? v : short(typeof v === "string" ? v : json(v)));
/**
 * The line a proposal is about, in quotes. One that is a line's name is whole, however long: nothing
 * in it can pass for ours, and two lines may differ in their last letters only.
 */
const lineName = (v: unknown) => (isName(v) ? quoted(v) : short(v));
/** A value as one line of JSON, controls made visible. */
const json = (v: unknown) => (v === undefined ? "(not written)" : visible(JSON.stringify(v)));

const shownDevices = (params: Record<string, unknown>): Shown[] =>
  Array.isArray(params["devices_shown"]) ? (params["devices_shown"] as Shown[]) : [];

/** A device as the content names it: its name then, its check code, revoked marked. */
function device(id: string, shown: readonly Shown[]): string {
  const d = shown.find((s) => s.device === id);
  const name = d === undefined ? "(not shown)" : short(d.name);
  let code = "?";
  try {
    code = checkCode(id);
  } catch {
    // Not a thumbprint: shown without one.
  }
  return `${name} (check code ${code})${d?.revoked === true ? " (REVOKED)" : ""}`;
}

/** Users by their name then (users_shown) and stable identifier; null is the owner. */
function users(params: Record<string, unknown>): (u: string | null) => string {
  const known = new Map(
    (Array.isArray(params["users_shown"])
      ? (params["users_shown"] as { user: string; name: string | null }[])
      : []
    ).map((k) => [k.user, k.name]),
  );
  return (u) => {
    if (u === null) return "the owner";
    const name = known.get(u);
    return name == null ? user(u) : `${short(name)} ${user(u)}`;
  };
}

/** The lines shown for `content` (a proposal object, 5.10), as the hub gave it. */
export function confirmPage(content: Record<string, unknown>): string[] {
  const kind = text(content["kind"]);
  const initiator = (content["initiator"] ?? {}) as Record<string, unknown>;
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  const when = `asked for at ${time(content["created"])}, open until ${time(content["exp"])}`;
  // device.approve (5.11): its initiator is the device asking to join, its name its own say, no
  // device of the account yet: never shown as one the account proposed it from.
  const joins = content["kind"] === "device.approve";
  const lines = [
    `Proposal ${text(content["proposal_id"])}: ${kind}`,
    ...(!joins
      ? [
          `  proposed by ${user(initiator["user"])}, ${when}`,
          ...(initiator["device_name"] == null
            ? []
            : nameLines("on the device named", initiator["device_name"])),
        ]
      : params["rejoin"] === true
        ? [
            `  a device asks to join ${user(params["account"] ?? initiator["user"])} again; compare the check code (${when})`,
          ]
        : [
            `  a new device asks to join ${user(initiator["user"])}; compare the check code (${when})`,
          ]),
  ];
  switch (content["kind"]) {
    case "device.approve":
      // A rejoin (5.11 "移交中枢"): the same device, nothing registered anew; whose it is said,
      // and said again when the one approving is another account (the administrator).
      if (params["rejoin"] === true) {
        lines.push(
          `  a device of ${user(params["account"])} joins again: the same device, its name, lines and confirm key kept`,
          ...nameLines("the name it goes by", params["device_name"]),
          ...(params["on_behalf"] !== true
            ? []
            : [`  you approve it ON BEHALF OF ${user(params["account"])}, whose device it is`]),
          `  its key: ${text(params["device"])}`,
          `  its confirm key: ${text(params["confirm_key"])}`,
          `  check code: ${text(params["check_code"])} (refuse if the device is not at hand)`,
        );
        break;
      }
      lines.push(
        "  approve it into your account",
        ...nameLines("the name it gives itself", params["device_name"]),
        `  its key: ${text(params["device"])}`,
        `  its confirm key: ${text(params["confirm_key"])}`,
        `  check code: ${text(params["check_code"])} (refuse if the device is not at hand)`,
      );
      break;
    case "hub.handover":
      lines.push(
        `  hand this LAN hub over to a device of ${user(params["user"])}`,
        ...nameLines("device name", params["device_name"]),
        `  its key: ${text(params["device"])}`,
        `  once it is confirmed on that device (batolin hub accept), this hub freezes, hands its state over and stops serving`,
        // The administrator's identity moves only when the target is another account's.
        ...(params["user"] === initiator["user"]
          ? []
          : [`  the administrator's identity goes to ${user(params["user"])}`]),
        "  until then it can be withdrawn (batolin confirm --reject)",
      );
      break;
    case "device.rejoin":
      lines.push(
        `  mark a device of ${user(params["account"])} to join again, for 24 hours`,
        ...nameLines("device name", params["device_name"]),
        `  its key: ${text(params["device"])}`,
        "  it then joins with its own keys and a check code someone of that account (or the administrator) compares",
      );
      break;
    case "invite.create":
    case "invite.accept":
    case "invite.revoke":
    case "invite.open": {
      // A prefix is a name's beginning: in quotes, and whole when it is one.
      const say = { line: lineName, user, prefix: lineName };
      lines.push(...invitePage(kind, content, say));
      break;
    }
    case "user.add": {
      const along = params["invite"] as Record<string, unknown> | undefined;
      if (along !== undefined) lines.push("  FIRST, the account:");
      lines.push(
        `  add the account lan:${text(params["name"])} to this LAN hub, with a pairing code for its first device`,
        "  the code is shown here once: hand it to the person yourself, by a way you trust",
        "  whoever uses it first within 24 hours is that account; a code given for it before is void",
        ...neverConnectedLines(params["never_connected"]),
      );
      if (along !== undefined) {
        // None of theirs is there yet: those that never connected go before it is made.
        const bind = `lan:${String(params["name"])}`;
        const whole = { ...along, bind, has_device: false, devices: [] };
        const say = { line: lineName, user, prefix: lineName };
        lines.push("", "  AND, at the same time, the invitation:");
        lines.push(...invitePage("invite.create", { ...content, params: whole }, say));
      }
      break;
    }
    case "user.reset": {
      const devices = Array.isArray(params["devices"]) ? params["devices"] : [];
      lines.push(
        `  reset the confirm keys of lan:${text(params["name"])}: whoever uses the code can confirm everything in lan:${text(params["name"])}'s name`,
        "  for a person who forgot the passphrase on every computer of theirs, and asked you: ask them yourself first",
        "  their confirm keys are void at once; their computers send and receive as before, and confirm nothing until the code is used",
        "  the code is shown here once, works once, for an hour, on any of these computers of theirs:",
        ...devices.flatMap((d: { device?: unknown; device_name?: unknown }) => [
          ...nameLines("device name", d.device_name),
          `  its check code: ${text(checkCode(String(d.device)))}`,
        ]),
        "  one of these they do not know: do not confirm; have them revoke it, or ask who has it",
        "  their computers are told at once that you did this, and on which device",
      );
      break;
    }
    case "user.remove":
      lines.push(...userRemovePage(params, { line: lineName, user }));
      break;
    case "device.revoke":
      lines.push(
        "  revoke a device, for good:",
        ...nameLines("device name", params["device_name"]),
        `  its key: ${text(params["device"])}`,
        "  its names on every line released, what the relay holds for it dropped, its token and its confirm key void",
        "  to be used again, it joins anew",
      );
      break;
    case "line.create":
      // The default ones in a line: whole, they push what matters off the screen. Told by comparing
      // them with this batolin's own, never by what the proposer says; signed whole all the same.
      if (isDefaultRules(String(params["rules"] ?? ""))) {
        lines.push(
          `  create line ${lineName(params["name"])} with the default rules (this batolin's): any device may register any seat name, seats may write to each other, no source publishes`,
          ...joiningLines(params["joining"]),
        );
        break;
      }
      lines.push(
        `  create line ${lineName(params["name"])}; what its rules give by name:`,
        ...givenByName(String(params["rules"] ?? ""), String(params["name"] ?? ""), params),
        // The device that submitted it joins the line with it (5.10).
        ...joiningLines(params["joining"]),
        "  its rules:",
        ...block(params["rules"]),
      );
      break;
    case "line.rules":
      lines.push(...rulesLines(params));
      break;
    case "device.lines":
      lines.push(...deviceLinesLines(params));
      break;
    case "line.remove":
      lines.push(...lineRemoveLines(params));
      break;
    default:
      for (const [k, v] of Object.entries(params)) lines.push(`  ${visible(k)}: ${json(v)}`);
  }
  return lines;
}

/**
 * One line said again right before the passphrase, so a long page cannot push it off the screen:
 * the proposal, its kind, and for line.rules how many changes may give more than before.
 */
export function confirmSummary(content: Record<string, unknown>): string {
  const head = `proposal ${text(content["proposal_id"])}, ${text(content["kind"])}`;
  if (content["kind"] === "line.remove") {
    const line = ((content["params"] ?? {}) as Record<string, unknown>)["line"];
    return `${head}: line ${lineName(line)} goes, for good`;
  }
  if (content["kind"] === "user.remove") {
    const name = ((content["params"] ?? {}) as Record<string, unknown>)["name"];
    return `${head}: the account lan:${text(name)} goes, for good`;
  }
  if (content["kind"] !== "line.rules") return head;
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  try {
    const n = rulesChanges(String(params["previous"]), String(params["rules"])).raising.length;
    return n === 0
      ? `${head}: nothing that may give more than before`
      : `${head}: ${n} change${n === 1 ? "" : "s"} that MAY GIVE MORE THAN BEFORE`;
  } catch {
    return `${head}: the rules cannot be compared`;
  }
}

/**
 * device.lines (5.10, 0029): the device, the lines it takes part in from then on, and against the
 * lines it was made against what it joins and what it leaves (its names there unregistered).
 */
function deviceLinesLines(params: Record<string, unknown>): string[] {
  const names = (v: unknown) => (Array.isArray(v) ? v.map((l) => String(l)) : []);
  const now = names(params["lines"]);
  const shown = (ls: string[]) => (ls.length === 0 ? "(none)" : ls.map(own).join(", "));
  const out = [
    ...nameLines("device name", params["device_name"]),
    `  its key: ${text(params["device"])}`,
    `  it takes part in exactly: ${shown(now)}`,
  ];
  if (Array.isArray(params["base"])) {
    const base = names(params["base"]);
    const leaves = base.filter((l) => !now.includes(l));
    out.push(`  will join: ${shown(now.filter((l) => !base.includes(l)))}`);
    out.push(
      `  will leave: ${shown(leaves)}${leaves.length > 0 ? " (its names on each are unregistered)" : ""}`,
    );
  }
  return out;
}

/**
 * line.remove (5.10, 0047): that it cannot be undone, and whom it is taken from: the owner's own
 * devices, which clear theirs in 7 days, and the collaborators, who only leave.
 */
function lineRemoveLines(params: Record<string, unknown>): string[] {
  const rows = (k: string) =>
    Array.isArray(params[k]) ? (params[k] as Record<string, unknown>[]) : [];
  const devices = rows("devices_shown");
  const collaborators = rows("collaborators_shown");
  const released = rows("names_released");
  return [
    `  REMOVE line ${lineName(params["line"])}, for good: its rules, its names and what waits on the hub; this cannot be undone`,
    ...(devices.length === 0
      ? ["  no device of yours takes part in it"]
      : [
          "  your devices on it, each clearing its own seats and queues 7 days after it hears of this (at once where you ran the command):",
          ...devices.map(
            (d) => `    ${device(String(d["device"]), [{ ...d, revoked: false } as Shown])}`,
          ),
        ]),
    ...(collaborators.length === 0
      ? []
      : [
          "  collaborators, who only leave it (nothing is cleared on their devices):",
          ...collaborators.map(
            (c) =>
              `    ${c["name"] == null ? "" : `${short(c["name"])} `}${user(c["user"])}: ${text(c["devices"])} ${c["devices"] === 1 ? "device" : "devices"}, names starting ${own(c["prefix"])}`,
          ),
        ]),
    ...(released.length === 0
      ? []
      : [
          "  names released:",
          ...released.map((n) => `    ${own(n["name"])} (${text(n["kind"])})`),
        ]),
    "  the line's name can be used again",
  ];
}

/** line.create's joining (5.10): the device that submitted it takes part in the line too. */
function joiningLines(joining: unknown): string[] {
  if (joining === null || typeof joining !== "object") return [];
  const j = joining as { device?: unknown; name?: unknown };
  const shown = [{ device: String(j.device), name: String(j.name), revoked: false }];
  return [`  and the device ${device(String(j.device), shown)}, which submitted it, joins it`];
}

/** line.create (5.10): each source and the hub with the device bound, then every binding. */
function givenByName(rulesText: string, line: string, params: Record<string, unknown>): string[] {
  const rules = validateRules(rulesText, line, `${line}.json`).rules;
  if (rules === null) return ["    (the rules below)"];
  const shown = shownDevices(params);
  const to = (name: string) => {
    const id = boundDevice(rules, name);
    return id === null ? "bound to no device" : `bound to ${device(id, shown)}`;
  };
  const out: string[] = [];
  for (const [name, publish] of rules.sources) {
    const where = publish.map(text).join(", ");
    out.push(
      `    the source ${text(name)} publishes to ${where}; ${
        boundDevice(rules, name) === null
          ? "bound to no device: only an inbound channel can use it"
          : to(name)
      }`,
    );
  }
  if (rules.star !== null) out.push(`    the hub ${text(rules.star.hub)}; ${to(rules.star.hub)}`);
  for (const b of rules.devices) {
    const names = b.match
      .map((e) => ("exact" in e ? text(e.exact) : `names starting ${text(e.prefix)}`))
      .join(", ");
    out.push(`    only ${device(b.device, shown)} can register ${names}`);
  }
  return out.length === 0 ? ["    nothing: every name has the default rights"] : out;
}

/** A rules change as the page shows it, one line. */
function changeLine(params: Record<string, unknown>): (c: RulesChange) => string {
  const shown = shownDevices(params);
  const who = users(params);
  return (c) => {
    let about = "";
    if (c.device !== undefined) about = `: ${device(c.device, shown)}`;
    if (c.users !== undefined) about = `: ${c.users.map(who).join(" -> ")}`;
    return `    ${visible(c.what)}${about}: ${json(c.before)} -> ${json(c.after)}`;
  };
}

/**
 * What changes from the rules text `previous` to `next`, as the page's lines: those that may give
 * more than before (5.10), and the others. Both must be valid rules (4.15).
 */
export function rulesChangeLines(
  previous: string,
  next: string,
): { widens: string[]; lines: string[] } {
  const changes = rulesChanges(previous, next);
  const show = changeLine({});
  return { widens: changes.raising.map(show), lines: changes.other.map(show) };
}

/**
 * The page's lines for the changes that may give more than before (line.rules' raising, 5.10),
 * as confirmPage shows them; none for another kind, or rules that cannot be compared. batolin ui
 * lists them first, apart (4.13 proposal.show's `widens`).
 */
export function wideningLines(content: Record<string, unknown>): string[] {
  if (content["kind"] !== "line.rules") return [];
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  try {
    return rulesChanges(String(params["previous"]), String(params["rules"])).raising.map(
      changeLine(params),
    );
  } catch {
    return [];
  }
}

function rulesLines(params: Record<string, unknown>): string[] {
  const lines = [`  change the rules of line ${lineName(params["line"])}`];
  let changes: ReturnType<typeof rulesChanges>;
  try {
    changes = rulesChanges(String(params["previous"]), String(params["rules"]));
  } catch {
    return [...lines, "  (the rules cannot be compared: see the full texts)", ...fullTexts(params)];
  }
  const show = changeLine(params);
  lines.push(
    changes.raising.length === 0
      ? "  nothing that may give more than before"
      : "  MAY GIVE MORE THAN BEFORE:",
    ...changes.raising.map(show),
  );
  if (changes.other.length > 0) lines.push("  other changes:", ...changes.other.map(show));
  lines.push(...unknownDevices(params["unknown_devices_shown"], user));
  const released = (params["names_released"] ?? []) as Record<string, unknown>[];
  if (released.length > 0) {
    lines.push(
      "  names released:",
      ...released.map((n) => `    ${own(n["name"])} (${text(n["kind"])})`),
    );
  }
  return [...lines, ...fullTexts(params)];
}

const block = (t: unknown) =>
  String(t ?? "")
    .split("\n")
    .map((l) => `    ${visible(l)}`);

function fullTexts(params: Record<string, unknown>): string[] {
  return ["  new rules:", ...block(params["rules"]), "  rules now:", ...block(params["previous"])];
}

/** user.add's devices that came in by an earlier code and never connected: their records go. */
function neverConnectedLines(devices: unknown): string[] {
  if (!Array.isArray(devices)) return [];
  return devices.flatMap((d: { device?: unknown; device_name?: unknown }) => [
    "  a device came in by a code given before and never connected: it is let go, and may come in with the new one",
    ...nameLines("device name", d.device_name),
    `  its check code: ${text(checkCode(String(d.device)))}`,
  ]);
}
