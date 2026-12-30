// The cloud's notices on the command line (4.14 `cloud_notices`, 5.10): what happened to the
// person's account, shown prominently on standard error the next time the command line runs as
// an operator. A guardrail: a session on this device can suppress it. Said as the deployment is:
// a LAN hub has no pages, passkeys or device code flow.

import type { Writable } from "node:stream";
import { type Client, RequestError } from "../client.ts";
import type { Upstream } from "../cloud/deployment.ts";
import { UNSEEN } from "../cloud/join.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { readConfirmKey } from "../confirm-key.ts";
import { thumbprint } from "../hub/jws.ts";
import { inCurly } from "../names.ts";
import { hubFollowedText } from "./doctor-lan.ts";
import type { Language } from "./language.ts";
import { acceptedWaits, namesOpened, openingOver } from "./opened.ts";
import { localTime } from "./person-time.ts";
import { inARow, ours } from "./words/catalogue.ts";
import { noticeWords } from "./words/notices.ts";
import { openedWords } from "./words/opened.ts";
import { sharedWords } from "./words/shared.ts";

type Said = Record<
  "device" | "by" | "line" | "typed" | "reason" | "account" | "code" | "at" | "since",
  string
> & {
  lan: boolean;
  /** The notice as it came. */
  notice: Record<string, unknown>;
};

/** What each notice says; null for one this command does not know. */
function saysOf(
  action: string,
  n: Said,
  say: ReturnType<typeof noticeWords>,
  language: Language,
): string | null {
  const { device, by, line, lan } = n;
  // As it is typed.
  const name = n.account.replace(/^lan:/, "");
  switch (action) {
    case "passkey.added":
      return say("passkey_added");
    case "passkey.removed":
      return say("passkey_removed");
    case "passkey.reset":
      return say("passkey_reset");
    case "passkey.counter_regressed":
      return say("passkey_counter");
    case "device.added": {
      // On a LAN hub: approved on a device of the account (device approve).
      const how =
        n.notice["restored"] === true
          ? say("how_restored")
          : n.reason === "device_code"
            ? say(lan ? "how_checked" : "how_code")
            : n.reason === "join_key" && !lan
              ? say("how_key")
              : n.reason === "pair_code" && lan
                ? say("how_paired")
                : "";
      return say("device_added", { device, how: ours(how) });
    }
    // The administrator's, of the codes they gave (0053).
    case "pair_code.used":
      return say("pair_used", { account: n.account, device, code: n.code, name });
    case "reset_code.used":
      return say("reset_used", { account: n.account, device, code: n.code });
    case "reset_code.spoilt":
      return say("reset_spoilt", { account: n.account, device, code: n.code, name });
    case "confirm_key.first":
      return say(n.notice["admin"] === true ? "first_key" : "first_key_owner", {
        ...{ name, device, code: n.code },
      });
    case "confirm_key.added":
      return say("key_added", { device, by: ours(by) });
    case "confirm_key.revoked":
      return say("key_revoked", { device, by: ours(by) });
    case "user.reset":
      return by === ""
        ? say("user_reset", { by: ours(say("on_hub")) })
        : say("user_reset_by", { by: ours(by) });
    case "line.removed":
      if (n.account !== "") return say("line_with_owner", { line, account: n.account });
      return device === "" ? say("line_by_owner", { line }) : say("line_removed", { line, device });
    case "hub.superseded":
      return say("hub_superseded", { code: n.reason, origin: n.at, time: n.since });
    case "seat_stopped_asking": {
      const { seat, users } = n.notice;
      const names = (Array.isArray(users) ? users : []).map((u) => plain(u?.name));
      return say("stopped_asking", {
        ...{ seat: plain(seat), line: n.typed, user: inARow(names, language) },
      });
    }
    case "collaborator.left":
      return say("left_yours", { account: n.account, line });
    case "collaborator.removed":
      return say("taken_off", { account: n.account, line });
    case "user.removed": {
      const { lines } = n.notice;
      if (!Array.isArray(lines)) return say("user_removed", { account: n.account, by: ours(by) });
      // To an owner of lines it took part in.
      const names = inARow(lines.map(plain), language);
      return say("user_left", { account: n.account, lines: names });
    }
    default:
      return inviteSaid(action, n, say, language);
  }
}

/** Of invitations (5.11 "邀请"): the other person's account, and the line, as it is typed. */
function inviteSaid(
  action: string,
  n: Said,
  say: ReturnType<typeof noticeWords>,
  language: Language,
): string | null {
  const { account, typed: line, notice } = n;
  switch (action) {
    case "invite.waiting":
      return say("invite_waiting", { account, line });
    case "admission.asked":
      return say("asks_to_join", { name: account.replace(/^lan:/, ""), line });
    case "admission.crowded":
      return say("too_many_ask", { name: account.replace(/^lan:/, "") });
    case "invite.opened":
      return say("invite_opened", { account, line });
    case "invite.accepted":
      if (notice["opens"] === "waiting") {
        const devices = Array.isArray(notice["devices"]) ? notice["devices"] : [];
        const until = notice["until"] as number | undefined;
        const now = notice["opening"];
        if (now === "opened" || now === "lapsed" || now === "gone") {
          return openingOver(now, { line, user: account, devices }, language);
        }
        const waits = acceptedWaits(line, account, devices, until, language);
        // Not known, or not said by an earlier batolin: it may be done, on another computer (#1120).
        return now === "waiting" ? waits : `${openedWords(language)("if_not_done")}${waits}`;
      }
      if (notice["opens"] === "now") {
        const names = namesOpened(notice["match"], language);
        return say("invite_accepted_open", { account, line, names });
      }
      return say("invite_accepted", { account, line });
    case "invite.declined":
      return say("invite_declined", { account, line });
    case "invite.expired":
      return say("invite_expired", { account, line, name: account.replace(/^lan:/, "") });
    default:
      return null;
  }
}
/** Something done on another person's account, or by them, not on this person's own. */
const ofAnother = (n: Record<string, unknown>) =>
  ofOthers(n) ||
  /^(?:pair_code\.used|confirm_key\.first|reset_code\.(?:used|spoilt))$/.test(plain(n["action"])) ||
  (n["action"] === "line.removed" && plain(n["account"]) !== "");
/** Of others, and nothing done to the person's own account. */
const ofOthers = (n: Record<string, unknown>) =>
  (n["action"] === "user.removed" && Array.isArray(n["lines"])) ||
  /^(?:admission\.(?:asked|crowded)|invite\.(?:waiting|opened|accepted|declined|expired)|collaborator\.(?:left|removed))$/.test(
    plain(n["action"]),
  );

/** Text without characters that are not seen as they are (as device names): nothing a
 * terminal would act on, nothing hidden. */
function plain(value: unknown): string {
  return typeof value === "string" ? value.replace(new RegExp(`[${UNSEEN}]`, "gu"), "?") : "";
}

/** A notice's time (Unix seconds), or ? when it is not one a Date can show. */
const when = (at: unknown): string => localTime(typeof at === "number" ? at * 1000 : null);

/**
 * `notices` without a device approved on this one, and without the confirm key this device has just
 * registered itself (5.11): warning a
 * person of what they did here a moment ago would only alarm them. All three must hold: it is
 * this device's, its first, and the very key in this data directory; anything else is told. A
 * guardrail: a program of the same user could put another confirm-key.json there. `deviceId`,
 * the local process's word on which device this is, is asked only when there is such a notice.
 */
export async function worthTelling(
  notices: readonly Record<string, unknown>[],
  home: string,
  deviceId: () => Promise<string | null>,
): Promise<readonly Record<string, unknown>[]> {
  return withoutOwnKey(
    // A device approved right here, and its confirm key (5.11), by the local process's own record.
    notices.filter((n) => n["approved_here"] !== true),
    home,
    deviceId,
  );
}

async function withoutOwnKey(
  notices: readonly Record<string, unknown>[],
  home: string,
  deviceId: () => Promise<string | null>,
): Promise<readonly Record<string, unknown>[]> {
  const first = (n: Record<string, unknown>) =>
    n["action"] === "confirm_key.added" && n["first"] === true;
  if (!notices.some(first)) return notices;
  let device: string | null = null;
  let key: string | null = null;
  try {
    device = await deviceId();
    const file = readConfirmKey(theRegistration(home).dir);
    if (file !== null) key = thumbprint(file.public_jwk);
  } catch {
    // Not there, or not to be read: every notice told.
  }
  if (device === null || key === null) return notices;
  return notices.filter((n) => !(first(n) && n["device_id"] === device && n["key"] === key));
}

/** Of the person's own account or devices: what is said of one put away on the page (4.13). */
export const ofOwnAccount = (n: Record<string, unknown>): boolean =>
  /^(?:passkey\..+|device\.added|confirm_key\..+|user\.reset|hub\.(?:superseded|followed))$/.test(
    plain(n["action"]),
  );

/** What to do about one of those that was not the person's own doing. */
export const notYou = (upstream: Upstream, language: Language): string =>
  noticeWords(language)(upstream === "the hub" ? "not_you_hub" : "not_you_cloud");

/** One notice as a sentence, without when it was: the same for the command line and the page. */
export function noticeText(
  n: Record<string, unknown>,
  upstream: Upstream,
  language: Language,
): string {
  const action = plain(n["action"]);
  // This device's own word (0052), not the hub's.
  if (action === "hub.followed") {
    return hubFollowedText(
      {
        ...{ from: plain(n["from"]), to: plain(n["address"]) },
        ...{ certificate: plain(n["reason"]), until: plain(n["back_until"]) },
      },
      language,
    );
  }
  if (action === "join_seated") {
    return sharedWords(language)(n["woken"] === false ? "seated_not_woken" : "seated", {
      ...{ session: inCurly(plain(n["session"]) || "?"), line: plain(n["line"]) },
      seat: plain(n["seat"]),
    });
  }
  if (action === "join_not_seated") {
    const say = sharedWords(language);
    const its = { line: plain(n["line"]), session: inCurly(plain(n["session"]) || "?") };
    return n["why"] === "never"
      ? say("not_seated_never", { ...its, seat: plain(n["seat"]) })
      : say("not_seated", its);
  }
  const say = noticeWords(language);
  const named = (v: unknown) => (typeof v === "string" && v !== "" ? inCurly(plain(v)) : "");
  // The device it was confirmed on (a LAN hub's notices' by), when there was one.
  const on = named(n["reason"]);
  const what = saysOf(
    action,
    {
      device: named(n["device"]),
      by:
        n["restored"] === true
          ? say("how_restored")
          : n["how"] === "reset_code"
            ? say("how_reset")
            : on === ""
              ? ""
              : say(action === "user.reset" ? "by_their_device" : "by_device", { device: on }),
      line: inCurly(plain(n["line"])),
      typed: plain(n["line"]),
      reason: plain(n["reason"]),
      account: plain(n["account"]),
      code: plain(n["check_code"]),
      lan: upstream === "the hub",
      ...{ at: plain(n["address"]), since: when(n["since"]) },
      notice: n,
    },
    say,
    language,
  );
  return what ?? say("unknown", { action });
}

/** The notices as the lines written to standard error. */
export function noticesText(
  notices: readonly Record<string, unknown>[],
  upstream: Upstream = "the cloud",
  language: Language = "en",
): string {
  const line = (n: Record<string, unknown>) =>
    `batolin: !! ${when(n["at"])}: ${noticeText(n, upstream, language)}\n`;
  // This computer's own word, not the hub's.
  const ours = (n: Record<string, unknown>) =>
    /^(?:hub\.followed|seat_stopped_asking|join_(?:not_)?seated)$/.test(plain(n["action"]));
  const own = notices.filter(ours).map(line).join("");
  const theirs = notices.filter((n) => !ours(n));
  if (theirs.length === 0) return own;
  const say = noticeWords(language);
  const lines = theirs.map(line).join("");
  // Another person's: what to do is said with it, and revoking there is not one's own.
  if (theirs.every(ofAnother)) return `${own}batolin: !! ${say("from_hub_plain")}\n${lines}`;
  const from = say(upstream === "the hub" ? "from_hub" : "from_cloud");
  return `${own}batolin: !! ${from}\n${lines}batolin: !! ${notYou(upstream, language)}\n`;
}

export interface PutAway {
  time: string;
  text: string;
  advice?: string;
}

/** For how long doctor says of a notice that it was put away on the page (4.13, initial value). */
const PUT_AWAY_SHOWN_S = 7 * 24 * 3600;

/**
 * The notices of the person's own account put away on the page of late, for doctor (4.13), newest
 * first: `time` and `text`, and with the last that does not say it itself, what to do if it was not
 * them (`advice`). A session that can work the browser can put one away: it is seen here.
 * None from a local process that does not know them, or for a session.
 */
export async function putAwayOfLate(
  client: Pick<Client, "request">,
  signal: AbortSignal,
  upstream: Upstream,
  language: Language,
  now = Date.now() / 1000,
): Promise<PutAway[]> {
  const out: PutAway[] = [];
  let last: PutAway | null = null;
  let before: string | null = null;
  do {
    let page: Record<string, unknown>;
    try {
      page = (await client.request(
        "notice.list",
        { said: true, limit: 200, ...(before === null ? {} : { before }) },
        { signal },
      )) as Record<string, unknown>;
    } catch (err) {
      const none = ["unknown_op", "not_allowed"];
      if (err instanceof RequestError && none.includes(err.code)) break;
      throw err;
    }
    for (const n of page["notices"] as Record<string, unknown>[]) {
      const at = n["put_away_at"];
      if (typeof at !== "number" || now - at > PUT_AWAY_SHOWN_S || !ofOwnAccount(n)) continue;
      const one: PutAway = { time: when(at), text: noticeText(n, upstream, language) };
      out.push(one);
      // Those of another hub say what to do about it.
      if (!plain(n["action"]).startsWith("hub.")) last = one;
    }
    before = page["next"] as string | null;
  } while (before !== null);
  if (last !== null) last.advice = notYou(upstream, language);
  return out;
}

/**
 * This device's id where it is registered, from the local process; null when it is not, or on a
 * reserved connection: that takes one local.status, the command's own (4.14).
 */
export async function thisDevice(
  client: Pick<Client, "reserved" | "request">,
  signal: AbortSignal,
): Promise<string | null> {
  if (client.reserved) return null;
  const s = (await client.request("local.status", {}, { signal })) as {
    cloud?: { device_id?: string | null };
  };
  return s.cloud?.device_id ?? null;
}

/**
 * What a connection says to a person at a terminal when the local process is long in starting
 * (4.14): once. Nothing elsewhere: a session pays for each line, a program reads none.
 */
export function slowStart(
  stderr: Writable,
  json: boolean,
  /** Says it on the line of the wait (waiting.ts); false where none is drawn. */
  onLine: (text: string) => boolean = () => false,
  /** Found out only once there is something to say. */
  language: () => Promise<Language> = async () => "en",
): { onSlowStart?: (ms: number) => void } {
  if (json || (stderr as { isTTY?: boolean }).isTTY !== true) return {};
  return {
    onSlowStart: (ms) => {
      const n = Math.ceil(ms / 1000);
      const tell = (l: Language) => {
        const say = noticeWords(l);
        if (!onLine(say("starting", { n }))) stderr.write(`${say("starting_waits", { n })}\n`);
      };
      void language().then(tell, () => tell("en"));
    },
  };
}
