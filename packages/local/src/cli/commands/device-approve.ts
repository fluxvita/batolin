// `batolin device approve <user code>`, `--list`, `--reject <index>` (4.13, 5.11 "设备加入"): a
// member approving a new device of their own on a LAN hub, on a device of theirs that joined it.
// The user code (copied from the new device) is claimed (join.claim), which makes a device.approve
// proposal for this device's account; what is shown and asked about is that proposal's content,
// the one signed: the device's name, its key and the check code, to compare with what the new
// device shows. The person says whether the device is at hand and shows that code: yes, the
// proposal is confirmed with the confirm key; no, it is rejected with it, not left pending. Either
// way through cloud.control (confirming.ts). --list shows the joins waiting (never their user
// codes), --reject clears one. Operators only.
//
// Wrong user codes are counted on the hub (5 lock this device for 15 minutes): the code is
// checked here against 5.10's form first, so a typo of the form is not one of them.

import { RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { drawn, pickOne, yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import { decide, lanDevice, pendingContent } from "../confirming.ts";
import { localTime, personTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { CONFIRM_HANG, note } from "../window-lines.ts";
import type { Language } from "../words/catalogue.ts";
import { approveWords } from "../words/device-approve.ts";
import { menuWords } from "../words/menu.ts";

/** A user code's letters (5.10): consonants only. */
const LETTERS = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;

/** What a person says of a new device: theirs and the check code the same; another's; neither. */
export type Whose = "mine" | "theirs" | "no";

/** What tests replace: asking the person (in a terminal by default). */
export interface ApproveDeps {
  /** Asks whose a new device is. Rejects when interrupted (taken as "no"). */
  whose?: (ctx: CommandContext, question: string) => Promise<Whose>;
  /** Asks of a device that joins again; yes or no. Rejects when interrupted (taken as no). */
  ask?: (ctx: CommandContext, question: string) => Promise<boolean>;
  /** Tests only: the passphrase, in place of asking it in the terminal. */
  passphrase?: () => Promise<string | null>;
  /**
   * Chooses one of the joins listed (their lines), or none (null); the terminal's picker by
   * default.
   */
  choose?: (
    ctx: CommandContext,
    title: string,
    options: readonly string[],
  ) => Promise<number | null>;
}

const tty = (ctx: CommandContext) =>
  (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
  (ctx.stdout as { isTTY?: boolean }).isTTY === true;

/** A user code as typed (any case, with or without the hyphen) in its shown form, or null. */
export function userCodeOf(typed: string): string | null {
  // The raw text first: ASCII letters only, one hyphen in the middle at most. Upper-casing first
  // would turn other letters into these (ß into SS) and take other spaces for none.
  const raw = typed.trim();
  if (!/^[A-Za-z]{4}-?[A-Za-z]{4}$/.test(raw)) return null;
  const letters = raw.toUpperCase().replace("-", "");
  return LETTERS.test(letters) ? `${letters.slice(0, 4)}-${letters.slice(4)}` : null;
}

/**
 * Whether `typed` has the check code's form (10 characters of Crockford's base32, a hyphen in
 * the middle at most, any case): what the new device shows to compare, typed here instead.
 */
export function looksLikeCheckCode(typed: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{5}-?[0-9A-HJKMNP-TV-Z]{5}$/i.test(typed.trim());
}

export function deviceApproveCommand(deps: ApproveDeps = {}): Command {
  return {
    name: "device approve",
    summary: "approve a new device of yours on a LAN hub, or list or clear the joins waiting",
    usage:
      "batolin device approve [<user code>]   (without one: the join waiting, or one chosen)\n" +
      "       batolin device approve --list\n" +
      "       batolin device approve --reject <index>",
    options: {
      list: { type: "boolean" },
      reject: { type: "string" },
    },
    chinese: true,
    async run(ctx, { values, positionals }) {
      // What is asked and refused goes to the terminal by standard error, the result by the other.
      const language = await ctx.language("stderr");
      const say = approveWords(language);
      const result = approveWords(await ctx.language("stdout"));
      const list = values["list"] === true;
      const reject = values["reject"];
      if (list || reject !== undefined) {
        if (positionals.length > 0 || (list && reject !== undefined)) {
          throw new UsageError(say("list_alone"));
        }
        const d = await lanDevice(ctx, "batolin device approve", language, false);
        if (list) return listJoins(ctx, d.control, result);
        const index = Number(reject);
        if (!Number.isSafeInteger(index) || index < 1 || String(index) !== reject) {
          throw new UsageError(say("reject_index"));
        }
        await d.control("join.reject", { index });
        ctx.emit({ index, state: "cleared" }, () => result("cleared", { index: String(index) }));
        return EXIT.ok;
      }
      if (positionals.length > 1) {
        throw new UsageError(say("one_code"));
      }
      const ask = deps.ask ?? (tty(ctx) ? yesNoIn(language) : null);
      if (ask === null) {
        throw new UsageError(say("not_terminal"));
      }
      // Without a user code (5.11): the join waiting, or one the person chooses, by its index.
      // What ties the approval to the device at hand is the check code compared next.
      if (positionals.length === 0) {
        const d = await lanDevice(ctx, "batolin device approve", language);
        const index = await pickJoin(ctx, d.control, deps, language);
        if (index === null) {
          await note(ctx, `batolin: ${say("none_chosen")}`);
          return EXIT.ok;
        }
        let id: string;
        try {
          id = String((await d.control("join.claim", { index }))["proposal_id"]);
        } catch (e) {
          if (e instanceof RequestError && e.code === "not_found") {
            throw new RequestError({
              code: "not_found",
              message: say("not_waiting"),
            });
          }
          throw e;
        }
        return decideApproval(ctx, d, id, ask, deps, language, result);
      }
      const code = userCodeOf(positionals[0] as string);
      if (code === null && looksLikeCheckCode(positionals[0] as string)) {
        throw new UsageError(say("is_check_code"));
      }
      if (code === null) {
        throw new UsageError(say("bad_code"));
      }
      const d = await lanDevice(ctx, "batolin device approve", language);
      let id: string;
      try {
        id = String((await d.control("join.claim", { user_code: code }))["proposal_id"]);
      } catch (e) {
        if (e instanceof RequestError && e.code === "not_found") {
          throw new RequestError({
            code: "not_found",
            message: say("no_such_code"),
          });
        }
        throw e;
      }
      return decideApproval(ctx, d, id, ask, deps, language, result);
    },
  };
}

/**
 * `batolin confirm` of a device.approve: as this command decides it. However it is come to, no
 * device is approved without a person comparing the check code.
 */
export async function approveHere(
  ctx: CommandContext,
  d: Awaited<ReturnType<typeof lanDevice>>,
  id: string,
): Promise<number> {
  const language = await ctx.language("stderr");
  if (!tty(ctx)) throw new UsageError(approveWords(language)("not_terminal"));
  const result = approveWords(await ctx.language("stdout"));
  return decideApproval(ctx, d, id, yesNoIn(language), {}, language, result);
}

/**
 * The approval `id` claimed: its page shown, the check code compared by the person, then confirmed
 * or rejected with the confirm key. A new device becomes one of theirs, with all they may do: they
 * are asked whose it is, and nothing but "mine" approves it. One that joins again stays whose it
 * is: at hand and the code the same, or not.
 */
async function decideApproval(
  ctx: CommandContext,
  d: Awaited<ReturnType<typeof lanDevice>>,
  id: string,
  ask: (ctx: CommandContext, question: string) => Promise<boolean>,
  deps: ApproveDeps,
  language: Language,
  result: ReturnType<typeof approveWords>,
): Promise<number> {
  const say = approveWords(language);
  // What is shown and asked about is the proposal's content: what is signed.
  const content = await pendingContent(d.control, id, "approve", language, "device.approve");
  await note(ctx, confirmPage(content, language).join("\n"), CONFIRM_HANG);
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  const code = visible(String(params["check_code"]));
  let whose: Whose = "no";
  try {
    if (params["rejoin"] === true) {
      await note(ctx, `\n${menuWords(language)("check_code")}`);
      whose = (await ask(ctx, say("at_hand", { code }))) ? "mine" : "no";
    } else {
      await note(ctx, `\n${say("compare")}`);
      whose = await (deps.whose ?? whoseIn(language))(ctx, say("whose", { code }));
    }
  } catch {
    // Interrupted while asked: not approved.
  }
  const yes = whose === "mine";
  // No: rejected with the confirm key, not left pending.
  const decided = await decide(ctx, d, {
    id,
    content,
    kind: yes ? "confirm" : "reject",
    language,
    // In the terminal only (4.13, 4.15: device approve is a person's at the terminal).
    passphraseFile: undefined,
    // Enter alone: neither.
    orNotNow: true,
    ...(deps.passphrase === undefined ? {} : { passphrase: deps.passphrase }),
  });
  if (decided === null) {
    // No passphrase is needed for a no: left alone, it ends by itself.
    const until = { time: personTime(content["exp"]) };
    if (whose === "theirs") await note(ctx, `${say("not_theirs")}\n${say("left_theirs", until)}`);
    else await note(ctx, say("left", until));
    return EXIT.ok;
  }
  const state = String(decided["state"]);
  const reason = decided["reason"];
  ctx.emit({ proposal_id: id, state, ...(reason === undefined ? {} : { reason }) }, () => {
    if (state === "confirmed") return result("approved", { name: quoted(params["device_name"]) });
    if (state === "rejected") return result(whose === "theirs" ? "not_theirs" : "refused");
    return reason === undefined
      ? result("other", { id, state: visible(state) })
      : result("other_why", { id, state: visible(state), reason: visible(String(reason)) });
  });
  return state === "confirmed" || state === "rejected" ? EXIT.ok : EXIT.error;
}

/** Whose a new device is, asked in the terminal: Enter alone, and the input's end, are "no". */
const whoseIn =
  (language: Language) =>
  async (ctx: CommandContext, question: string): Promise<Whose> => {
    const say = approveWords(language);
    const answers: readonly Whose[] = ["mine", "theirs", "no"];
    const choices = answers.map((word) => ({ label: say(`whose_${word}`), word }));
    const at = await drawn(ctx, { title: question }, choices, {
      ...{ cursor: 2, otherwise: 2, language },
    });
    // Without raw mode no passphrase can be typed either: nothing is approved there.
    return typeof at === "number" ? (answers[at] ?? "no") : "no";
  };

/** A join listed by join.list, as this command reads it (5.11). */
interface Join {
  index: number;
  device_name: string;
  address: string;
  created: string;
  rejoin: boolean;
}

/** join.list's joins, the fields 5.11 lists only. */
async function joinsWaiting(
  control: (op: string) => Promise<Record<string, unknown>>,
): Promise<Join[]> {
  const listed = (await control("join.list")) as unknown as Record<string, unknown>[];
  // One with an invitation is somebody else's, let in another way (batolin invite admit).
  const own = (Array.isArray(listed) ? listed : []).filter((r) => r["admission"] === undefined);
  return own.map((r) => ({
    index: r["index"] as number,
    device_name: String(r["device_name"]),
    address: String(r["address"]),
    created: String(r["created"]),
    rejoin: r["rejoin"] === true,
  }));
}

/** A join on a line: its index, name, address, since when, as --list shows it. */
const joinLine = (say: ReturnType<typeof approveWords>, r: Join) =>
  say(r.rejoin ? "waiting_rejoin" : "waiting", {
    index: visible(String(r.index)),
    name: quoted(r.device_name),
    address: visible(r.address),
    time: localTime(r.created),
  });

/**
 * The join to claim without a user code (5.11): the one waiting, or one the person chooses;
 * none waiting is not_found (exit 1). Null: none chosen.
 */
async function pickJoin(
  ctx: CommandContext,
  control: (op: string) => Promise<Record<string, unknown>>,
  deps: ApproveDeps,
  language: Language,
): Promise<number | null> {
  const say = approveWords(language);
  const joins = await joinsWaiting(control);
  if (joins.length === 0) {
    throw new RequestError({
      code: "not_found",
      message: say("none_first"),
    });
  }
  const pick = (j: Join | undefined): number => {
    if (j === undefined || !Number.isSafeInteger(j.index)) {
      throw new RequestError({
        code: "internal",
        message: say("bad_join"),
      });
    }
    return j.index;
  };
  if (joins.length === 1) return pick(joins[0]);
  const choose =
    deps.choose ??
    ((c: CommandContext, title: string, options: readonly string[]) =>
      pickOne(
        c,
        { title, before: [say("compared_next")] },
        options.map((label) => ({ label })),
        language,
      ));
  const picked = await choose(
    ctx,
    say("which"),
    joins.map((j) => joinLine(say, j)),
  );
  return picked === null ? null : pick(joins[picked]);
}

export const deviceApprove: Command = deviceApproveCommand();

/** --list: the joins waiting, never their user codes (5.11). */
async function listJoins(
  ctx: CommandContext,
  control: (op: string) => Promise<Record<string, unknown>>,
  result: ReturnType<typeof approveWords>,
): Promise<number> {
  // The fields 5.11 lists, nothing else the hub may have added.
  const rows = await joinsWaiting(control);
  ctx.emit(rows, () =>
    rows.length === 0 ? result("none") : rows.map((r) => joinLine(result, r)).join("\n"),
  );
  return EXIT.ok;
}
