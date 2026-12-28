// `batolin confirm [<proposal_id>] [--reject] [--passphrase-file <path>]` (4.13, 5.11 "人在场"):
// confirms (or rejects) a proposal on a LAN hub with this device's confirm key. The proposal is
// fetched and shown, its content's SHA-256 computed here (JCS) from what is shown, the passphrase
// asked, the key unlocked, and the hub's challenge signed; the local process forwards the
// operations (cloud.control) and never sees the passphrase or the key. Without a proposal id, in a
// terminal: the only one this device's account may confirm now, or which of several, each by what
// it does. Operators only.
//
// A challenge is bound to the local process's connection to the hub: one that changed between
// the challenge and the answer is refused (bad_request), and a new challenge is asked once.

import { RequestError } from "../../client.ts";
import { confirmByOf } from "../../cloud/confirm-by.ts";
import type { ConfirmKind } from "../../confirm-key.ts";
import { pickOne } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage, proposalFrom, proposalWhat } from "../confirm-page.ts";
import {
  type Control,
  decide,
  lanDevice,
  pendingContent,
  refuseHandoverHere,
  whoConfirms,
} from "../confirming.ts";
import type { Choice } from "../look.ts";
import { localTime, personTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { CONFIRM_HANG, emitsBroken, note } from "../window-lines.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { confirmWords, whyFailed } from "../words/confirm.ts";
import { approveHere } from "./device-approve.ts";
import { pairCodeText, resetCodeText } from "./hub-user.ts";

/** A proposal id as the hub makes them. */
const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;

interface Listed {
  proposal_id: string;
  kind: string;
  /** Whether this account may confirm it now (else it may only reject it). */
  may_confirm?: boolean;
  created: unknown;
  expires_at: unknown;
}

const tty = (ctx: CommandContext) =>
  (ctx.stdin as { isTTY?: boolean }).isTTY === true &&
  (ctx.stdout as { isTTY?: boolean }).isTTY === true;

export const confirm: Command = {
  name: "confirm",
  summary: "confirm or reject a proposal with this device's confirm key (LAN hub)",
  usage: "batolin confirm [--reject] [--passphrase-file <path>] [--] [<proposal_id>]",
  options: {
    reject: { type: "boolean" },
    "passphrase-file": { type: "string" },
  },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const emit = await emitsBroken(ctx);
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const [say, result] = [confirmWords(language), confirmWords(out)];
    if (positionals.length > 1) throw new UsageError(say("one_id"));
    const given = positionals[0];
    if (given !== undefined && !PROPOSAL_ID.test(given)) {
      throw new UsageError(say("bad_id"));
    }
    const kind: ConfirmKind = values["reject"] === true ? "reject" : "confirm";
    const d = await lanDevice(ctx, "batolin confirm", language);
    const id = given ?? (await choose(ctx, d.control, kind, language, result));
    if (id === null) return EXIT.ok;
    const content = await pendingContent(d.control, id, kind, language);
    if (kind === "confirm") refuseHandoverHere(content, d.deviceId, "batolin hub accept", language);
    // The check code is compared first, and whose the device is asked, as device approve does.
    if (kind === "confirm" && content["kind"] === "device.approve") return approveHere(ctx, d, id);
    // Shown before the passphrase: what is typed for is what is on the screen.
    await note(ctx, confirmPage(content, language).join("\n"), CONFIRM_HANG);
    const decided = await decide(ctx, d, {
      id,
      content,
      kind,
      language,
      passphraseFile:
        typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined,
      orNotNow: values["passphrase-file"] === undefined,
    });
    if (decided === null) {
      const until = { time: personTime(content["exp"]) };
      await note(ctx, say(kind === "reject" ? "not_dropped" : "not_confirmed", until));
      return EXIT.ok;
    }
    const state = String(decided["state"]);
    const reason = decided["reason"];
    if (state === "pending" && kind === "confirm" && content["kind"] === "hub.handover") {
      // Another confirmation to come: only a hub.handover has one (its target's, 5.11
      // confirm_by); pending after any other kind is an error, as before.
      await note(
        ctx,
        whoConfirms(confirmByOf(decided["confirm_by"]), "batolin hub accept", language),
      );
      emit({ proposal_id: id, state }, () => result("confirmed_here", { id }));
      return EXIT.ok;
    }
    // Given in this answer alone (5.11): what is not shown now is gone.
    const code = decided["pair_code"];
    if (state === "confirmed" && typeof code === "string") {
      const name = String((content["params"] as { name?: unknown } | undefined)?.name);
      const pair_code = visible(code);
      emit({ proposal_id: id, state, pair_code }, () =>
        pairCodeText(visible(name), pair_code, null, out),
      );
      return EXIT.ok;
    }
    const reset = decided["reset_code"];
    if (state === "confirmed" && typeof reset === "string") {
      const name = String((content["params"] as { name?: unknown } | undefined)?.name);
      const reset_code = visible(reset);
      emit({ proposal_id: id, state, reset_code }, () =>
        resetCodeText(visible(name), reset_code, out),
      );
      return EXIT.ok;
    }
    emit({ proposal_id: id, state, ...(reason === undefined ? {} : { reason }) }, () => {
      if (state === "failed") return result("failed", { id, reason: ours(whyFailed(reason, out)) });
      if (state === "confirmed" || state === "rejected") return result(state, { id });
      return result("other_state", { id, state: visible(state) });
    });
    return state === "confirmed" || state === "rejected" ? EXIT.ok : EXIT.error;
  },
};

/** The proposal to decide: chosen from proposal.list in a terminal; null when given up. */
async function choose(
  ctx: CommandContext,
  control: Control,
  kind: ConfirmKind,
  language: Language,
  result: ReturnType<typeof confirmWords>,
): Promise<string | null> {
  const say = confirmWords(language);
  const all = (await control("proposal.list")) as unknown as Listed[];
  // Confirming: only those the hub says this account may confirm now (a staged hand-over its
  // administrator may only withdraw is left out); rejecting: all of them.
  const listed = !Array.isArray(all)
    ? []
    : kind === "confirm"
      ? all.filter((p) => p.may_confirm !== false)
      : all;
  if (listed.length === 0) {
    (await emitsBroken(ctx))({ proposals: [] }, () => result(`none_${kind}`));
    return null;
  }
  const line = (p: Listed) =>
    say("listed", {
      id: visible(String(p.proposal_id)),
      kind: visible(String(p.kind)),
      time: localTime(p.expires_at),
    });
  if (!tty(ctx)) {
    throw new UsageError(say("not_terminal", { list: listed.map(line).join("\n") }));
  }
  let id = listed[0]?.proposal_id;
  if (listed.length > 1) {
    const choices = await Promise.all(
      listed.map((p, i) => described(control, p, kind, language, i < SHOWN_MAX)),
    );
    const picked = await pickOne(
      ctx,
      {
        title: say(`which_${kind}`, { n: listed.length }),
        before: [say("a_proposal")],
      },
      choices,
      language,
    );
    if (picked === null) return null;
    id = listed[picked]?.proposal_id;
  }
  if (typeof id !== "string" || !PROPOSAL_ID.test(id)) {
    throw new RequestError({
      code: "internal",
      message: say("bad_listed"),
    });
  }
  return id;
}

/** How many of the proposals listed are asked for by content, and how long each is waited for. */
const SHOWN_MAX = 20;
const SHOWN_WAIT_MS = 3_000;

/**
 * A listed proposal as a choice: what it does, and where it was asked for. One whose content is not
 * to be had now (past SHOWN_MAX, decided meanwhile, the hub slow) by its kind and time: chosen, its
 * content is asked for again.
 */
async function described(
  control: Control,
  p: Listed,
  kind: ConfirmKind,
  language: Language,
  ask: boolean,
): Promise<Choice> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const content = !ask
      ? null
      : await Promise.race([
          pendingContent(control, String(p.proposal_id), kind, language),
          new Promise<null>((done) => {
            timer = setTimeout(() => done(null), SHOWN_WAIT_MS);
          }),
        ]);
    if (content !== null) {
      return { label: proposalWhat(content, language), below: proposalFrom(content, language) };
    }
  } catch {
    // Said when it is chosen.
  } finally {
    clearTimeout(timer);
  }
  const until = proposalFrom({ exp: Number(p.expires_at) / 1000 }, language);
  return { label: visible(String(p.kind)), below: until };
}
