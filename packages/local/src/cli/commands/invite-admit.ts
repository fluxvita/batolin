// `batolin invite admit [<name>]` (4.13, 5.11 "一段话加入", decision record 0063): the administrator
// lets in who asked with an invitation. The join is claimed, its page shown, and the check code on
// the other person's page compared: they read it out, never the administrator. Three answers: it is
// them; it is not, or nobody asked yet, which does nothing and leaves them waiting (Enter alone,
// and whatever is no answer, is this one); or change whom they can write to, claimed anew with it.
// In a terminal and by operators only.

import { RequestError } from "../../client.ts";
import { LAN_NAME } from "../../hub/lan/account-name.ts";
import { deskOf } from "../../protocol/admission.ts";
import { admitCompare, admitsWhom } from "../admit-page.ts";
import { drawn, pickOne } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { confirmPage } from "../confirm-page.ts";
import { decide, inTerminal, type LanDevice, lanDevice, pendingContent } from "../confirming.ts";
import { short } from "../names.ts";
import { visible } from "../picker.ts";
import { CONFIRM_HANG, note } from "../window-lines.ts";
import { admitWords } from "../words/admit.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { whyFailed } from "../words/confirm.ts";
import { askedToOpen } from "./invites.ts";

/** A join of join.list that came with an invitation. */
interface Asking {
  index: number;
  device_name: string;
  address: string;
  check_code: string;
  admission: { name: string; line: string };
}

/** What the administrator chose otherwise than the invitation has it. */
interface Given {
  name?: string;
  open?: object;
}

export async function askingToJoin(control: LanDevice["control"]): Promise<Asking[]> {
  const listed = (await control("join.list")) as unknown;
  return (Array.isArray(listed) ? (listed as Asking[]) : []).filter(
    (j) => typeof j.admission === "object" && j.admission !== null && Number.isInteger(j.index),
  );
}

export const inviteAdmit: Command = {
  name: "invite admit",
  summary: "let in who asked to join with an invitation (LAN hub)",
  usage: "batolin invite admit [<name>] [--as <new name>]",
  options: { as: { type: "string" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    const language = await ctx.language("stderr");
    const say = admitWords(language);
    if (positionals.length > 1) throw new UsageError(say("one_name"));
    const name = positionals[0];
    // Another account name, the one they were invited by being taken since: their names on the line
    // begin as the invitation says all the same.
    const as = values["as"];
    if (as !== undefined && (typeof as !== "string" || !LAN_NAME.test(as))) {
      throw new UsageError(say("bad_as"));
    }
    const given: Given = as === undefined ? {} : { name: as };
    const d = await lanDevice(ctx, "batolin invite admit", language);
    if (!inTerminal(ctx)) throw new UsageError(say("not_terminal"));
    const all = await askingToJoin(d.control);
    const asking = name === undefined ? all : all.filter((j) => j.admission.name === name);
    if (asking.length === 0) {
      const message = name === undefined ? say("none") : say("none_named", { name: visible(name) });
      throw new RequestError({ code: "not_found", message });
    }
    let at: number | null = 0;
    if (asking.length > 1) {
      const labels = asking.map((j) => ({
        label: say("waiting", {
          ...{ name: visible(j.admission.name), line: visible(j.admission.line) },
          ...{ device: short(j.device_name, language), address: visible(j.address) },
          code: visible(j.check_code),
        }),
      }));
      at = await pickOne(ctx, { title: say("which") }, labels, language);
    }
    const chosen = at === null ? undefined : asking[at];
    if (chosen === undefined) return EXIT.ok;
    return admitHere(ctx, d, await claim(d, chosen.index, given, language));
  },
};

async function claim(
  d: LanDevice,
  index: number,
  given: Given,
  language: Language,
): Promise<string> {
  try {
    return String((await d.control("join.claim", { index, ...given }))["proposal_id"]);
  } catch (e) {
    if (!(e instanceof RequestError) || e.code !== "not_found") throw e;
    throw new RequestError({ code: "not_found", message: admitWords(language)("gone") });
  }
}

/**
 * Proposal `first` (user.admit) decided by a person who compared the check code, however it was
 * come to: `batolin invite admit`, or `batolin confirm`.
 */
export async function admitHere(ctx: CommandContext, d: LanDevice, first: string): Promise<number> {
  const language = await ctx.language("stderr");
  const say = admitWords(language);
  if (!inTerminal(ctx)) throw new UsageError(say("not_terminal"));
  const out = await ctx.language("stdout");
  let id = first;
  for (;;) {
    const content = await pendingContent(d.control, id, "confirm", language, "user.admit");
    await note(ctx, confirmPage(content, language).join("\n"), CONFIRM_HANG);
    const whom = admitsWhom(content, language);
    const choices = (["same", "not_same", "change"] as const).map((w) => ({ label: say(w) }));
    const at = await drawn(ctx, { title: admitCompare(content, language) }, choices, {
      ...{ cursor: 1, otherwise: 1, language },
    }).catch(() => null);
    if (at === 2) {
      const { join, line, prefix } = content["params"] as {
        join: number;
        line: string;
        prefix: string;
      };
      const client = await ctx.connect({ line });
      const chosen = await askedToOpen(ctx, client, line, whom.name, prefix, language);
      // Nothing chosen: as it was, looked at again.
      if (chosen !== null) {
        // With the name on this page: claimed without it, it would be the invitation's again.
        const given = { name: whom.name, open: { ...chosen, to: deskOf(prefix) } };
        id = await claim(d, join, given, language);
      }
      continue;
    }
    const decided =
      at !== 0
        ? null
        : await decide(ctx, d, {
            ...{ id, content, kind: "confirm", language, orNotNow: true },
            // In the terminal only: a person compared the code there.
            passphraseFile: undefined,
          });
    if (decided === null) {
      await note(ctx, say("left", { name: whom.name }));
      return EXIT.ok;
    }
    const state = String(decided["state"]);
    const reason = decided["reason"];
    const result = admitWords(out);
    ctx.emit({ proposal_id: id, state, ...(reason === undefined ? {} : { reason }) }, () =>
      state === "confirmed"
        ? result("done", { ...admitsWhom(content, out) })
        : result("failed", { name: whom.name, reason: ours(whyFailed(reason ?? state, out)) }),
    );
    return state === "confirmed" ? EXIT.ok : EXIT.error;
  }
}
