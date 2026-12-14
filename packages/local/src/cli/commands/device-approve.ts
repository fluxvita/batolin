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
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import { decide, lanDevice, pendingContent } from "../confirming.ts";
import { chooseOne, type Terminal, typeLine, visible } from "../picker.ts";

/** A user code's letters (5.10): consonants only. */
const LETTERS = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;

/** What tests replace: asking the person (in a terminal by default). */
export interface ApproveDeps {
  /** Asks `question`; yes or no. Rejects when interrupted (taken as no). */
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

/** Asks in the terminal: yes only for y or yes (any case); anything else, or giving up, is no. */
export async function askInTerminal(ctx: CommandContext, question: string): Promise<boolean> {
  const term: Terminal = {
    input: ctx.stdin as Terminal["input"],
    output: ctx.stdout,
    signal: ctx.signal,
  };
  const answer = await typeLine(term, `${question} [y/N] `);
  return typeof answer === "string" && /^y(es)?$/i.test(answer);
}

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
    async run(ctx, { values, positionals }) {
      const list = values["list"] === true;
      const reject = values["reject"];
      if (list || reject !== undefined) {
        if (positionals.length > 0 || (list && reject !== undefined)) {
          throw new UsageError("--list and --reject <index> take nothing else");
        }
        const d = await lanDevice(ctx, "batolin device approve", false);
        if (list) return listJoins(ctx, d.control);
        const index = Number(reject);
        if (!Number.isSafeInteger(index) || index < 1 || String(index) !== reject) {
          throw new UsageError("--reject takes an index from batolin device approve --list");
        }
        await d.control("join.reject", { index });
        ctx.emit({ index, state: "cleared" }, () => `the join ${index} is cleared`);
        return EXIT.ok;
      }
      if (positionals.length > 1) {
        throw new UsageError("takes the user code the new device shows, or nothing");
      }
      const ask = deps.ask ?? (tty(ctx) ? askInTerminal : null);
      if (ask === null) {
        throw new UsageError(
          "not in a terminal: approving a device is comparing its check code, which a person does",
        );
      }
      // Without a user code (5.11): the join waiting, or one the person chooses, by its index.
      // What ties the approval to the device at hand is the check code compared next.
      if (positionals.length === 0) {
        const d = await lanDevice(ctx, "batolin device approve");
        const index = await pickJoin(ctx, d.control, deps);
        if (index === null) {
          ctx.stderr.write("batolin: none chosen: nothing claimed\n");
          return EXIT.ok;
        }
        let id: string;
        try {
          id = String((await d.control("join.claim", { index }))["proposal_id"]);
        } catch (e) {
          if (e instanceof RequestError && e.code === "not_found") {
            throw new RequestError({
              code: "not_found",
              message:
                "that join is no longer waiting (claimed, cleared or expired meanwhile): run this again",
            });
          }
          throw e;
        }
        return decideApproval(ctx, d, id, ask, deps);
      }
      const code = userCodeOf(positionals[0] as string);
      if (code === null && looksLikeCheckCode(positionals[0] as string)) {
        throw new UsageError(
          "that is the check code, which is for comparing: type the user code the new device " +
            "shows (XXXX-XXXX, 8 letters); this command then shows the check code to compare",
        );
      }
      if (code === null) {
        throw new UsageError(
          "a user code is 8 letters (BCDFGHJKLMNPQRSTVWXZ), as the new device shows it: XXXX-XXXX",
        );
      }
      const d = await lanDevice(ctx, "batolin device approve");
      let id: string;
      try {
        id = String((await d.control("join.claim", { user_code: code }))["proposal_id"]);
      } catch (e) {
        if (e instanceof RequestError && e.code === "not_found") {
          throw new RequestError({
            code: "not_found",
            message:
              "no join is waiting with this user code. Wrong codes are counted: five lock this device for a quarter of an hour, so copy it from the new device rather than try again",
          });
        }
        throw e;
      }
      return decideApproval(ctx, d, id, ask, deps);
    },
  };
}

/**
 * The approval `id` claimed: its page shown, the person asked whether the device is at hand and
 * shows the check code, then confirmed (yes) or rejected (no) with the confirm key.
 */
async function decideApproval(
  ctx: CommandContext,
  d: Awaited<ReturnType<typeof lanDevice>>,
  id: string,
  ask: (ctx: CommandContext, question: string) => Promise<boolean>,
  deps: ApproveDeps,
): Promise<number> {
  // What is shown and asked about is the proposal's content: what is signed.
  const content = await pendingContent(d.control, id, "approve", "device.approve");
  ctx.stderr.write(`${confirmPage(content).join("\n")}\n`);
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  let yes = false;
  try {
    yes = await ask(
      ctx,
      `Is "${visible(String(params["device_name"]))}" at hand, and does it show the check code ${visible(String(params["check_code"]))}?`,
    );
  } catch {
    // Interrupted while asked: not approved.
    yes = false;
  }
  // No: rejected with the confirm key, not left pending.
  const decided = await decide(ctx, d, {
    id,
    content,
    kind: yes ? "confirm" : "reject",
    // In the terminal only (4.13, 4.15: device approve is a person's at the terminal).
    passphraseFile: undefined,
    ...(deps.passphrase === undefined ? {} : { passphrase: deps.passphrase }),
  });
  if (decided === null) {
    ctx.stderr.write("batolin: nothing sent; the approval stays pending until it expires\n");
    return EXIT.ok;
  }
  const state = String(decided["state"]);
  const reason = decided["reason"];
  ctx.emit({ proposal_id: id, state, ...(reason === undefined ? {} : { reason }) }, () =>
    state === "confirmed"
      ? `approved: "${visible(String(params["device_name"]))}" joins your account`
      : state === "rejected"
        ? "refused: the device was not approved; it can join again"
        : `proposal ${id}: ${visible(state)}${reason === undefined ? "" : ` (${visible(String(reason))})`}`,
  );
  return state === "confirmed" || state === "rejected" ? EXIT.ok : EXIT.error;
}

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
  return (Array.isArray(listed) ? listed : []).map((r) => ({
    index: r["index"] as number,
    device_name: String(r["device_name"]),
    address: String(r["address"]),
    created: String(r["created"]),
    rejoin: r["rejoin"] === true,
  }));
}

/** A join on a line: its index, name, address, since when, as --list shows it. */
const joinLine = (r: Join) =>
  `${visible(String(r.index))}  "${visible(r.device_name)}"  from ${visible(r.address)}  since ${visible(r.created)}${r.rejoin ? "  (rejoining)" : ""}`;

/**
 * The join to claim without a user code (5.11): the one waiting, or one the person chooses;
 * none waiting is not_found (exit 1). Null: none chosen.
 */
async function pickJoin(
  ctx: CommandContext,
  control: (op: string) => Promise<Record<string, unknown>>,
  deps: ApproveDeps,
): Promise<number | null> {
  const joins = await joinsWaiting(control);
  if (joins.length === 0) {
    throw new RequestError({
      code: "not_found",
      message:
        "no join is waiting for approval: run batolin device join --lan <hub address> on the new device first",
    });
  }
  const pick = (j: Join | undefined): number => {
    if (j === undefined || !Number.isSafeInteger(j.index)) {
      throw new RequestError({
        code: "internal",
        message: "the hub listed a join that is not one",
      });
    }
    return j.index;
  };
  if (joins.length === 1) return pick(joins[0]);
  const choose =
    deps.choose ??
    (async (c: CommandContext, title: string, options: readonly string[]) => {
      const term: Terminal = {
        input: c.stdin as Terminal["input"],
        output: c.stdout,
        signal: c.signal,
      };
      const picked = await chooseOne(term, title, options);
      return typeof picked === "number" ? picked : null;
    });
  const picked = await choose(
    ctx,
    "Join to approve (its check code is compared next):",
    joins.map(joinLine),
  );
  return picked === null ? null : pick(joins[picked]);
}

export const deviceApprove: Command = deviceApproveCommand();

/** --list: the joins waiting, never their user codes (5.11). */
async function listJoins(
  ctx: CommandContext,
  control: (op: string) => Promise<Record<string, unknown>>,
): Promise<number> {
  // The fields 5.11 lists, nothing else the hub may have added.
  const rows = await joinsWaiting(control);
  ctx.emit(rows, () => (rows.length === 0 ? "no join is waiting" : rows.map(joinLine).join("\n")));
  return EXIT.ok;
}
