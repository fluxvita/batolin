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
import { type Terminal, typeLine, visible } from "../picker.ts";

/** A user code's letters (5.10): consonants only. */
const LETTERS = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;

/** What tests replace: asking the person (in a terminal by default). */
export interface ApproveDeps {
  /** Asks `question`; yes or no. Rejects when interrupted (taken as no). */
  ask?: (ctx: CommandContext, question: string) => Promise<boolean>;
  /** Tests only: the passphrase, in place of asking it in the terminal. */
  passphrase?: () => Promise<string | null>;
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
      "batolin device approve <user code>\n" +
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
      if (positionals.length !== 1) {
        throw new UsageError("takes the user code the new device shows");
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
      const ask = deps.ask ?? (tty(ctx) ? askInTerminal : null);
      if (ask === null) {
        throw new UsageError(
          "not in a terminal: approving a device is comparing its check code, which a person does",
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
    },
  };
}

export const deviceApprove: Command = deviceApproveCommand();

/** --list: the joins waiting, never their user codes (5.11). */
async function listJoins(
  ctx: CommandContext,
  control: (op: string) => Promise<Record<string, unknown>>,
): Promise<number> {
  const listed = (await control("join.list")) as unknown as Record<string, unknown>[];
  // The fields 5.11 lists, nothing else the hub may have added.
  const rows = (Array.isArray(listed) ? listed : []).map((r) => ({
    index: r["index"],
    device_name: r["device_name"],
    address: r["address"],
    created: r["created"],
    rejoin: r["rejoin"] === true,
  }));
  ctx.emit(rows, () =>
    rows.length === 0
      ? "no join is waiting"
      : rows
          .map(
            (r) =>
              `${visible(String(r.index))}  "${visible(String(r.device_name))}"  from ${visible(String(r.address))}  since ${visible(String(r.created))}${r.rejoin ? "  (rejoining)" : ""}`,
          )
          .join("\n"),
  );
  return EXIT.ok;
}
