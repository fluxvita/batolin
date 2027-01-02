// `batolin setup passkey rm` (4.13 "装好以后的一页", decision record 0067): forgets the passkey that lets
// an account on the page after setup, so that another can be registered. The person's alone: a session
// that could do this would only have to register one of its own.

import { RequestError } from "../../client.ts";
import { yesNoIn } from "../asking.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { localTime } from "../person-time.ts";
import { isSession } from "../setup-run.ts";
import { setupPageWords } from "../words/setup-page.ts";

export const setupPasskeyRm: Command = {
  name: "setup passkey rm",
  summary: "forget the fingerprint registered on the page after setup",
  usage: "batolin setup passkey rm [--yes]",
  options: { yes: { type: "boolean" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("setup passkey rm takes no arguments");
    const client = await ctx.connect();
    if (await isSession(ctx, client)) {
      throw new RequestError({
        code: "not_allowed",
        message: "a session does not do this: run batolin setup passkey rm in your own terminal",
      });
    }
    const language = await ctx.language("stdout");
    const say = setupPageWords(language);
    const remove = async (check: boolean) =>
      (await client.request("setup.passkey.remove", { check }, { signal: ctx.signal })) as {
        made: number | null;
      };
    const { made } = await remove(true);
    const said = (text: string) => ctx.emit({ made }, () => text);
    if (made === null) {
      said(say("passkey_none"));
      return EXIT.ok;
    }
    const what =
      made === 0 ? say("passkey_unread") : say("passkey_made", { time: localTime(made * 1000) });
    if (values["yes"] !== true) {
      if ((ctx.stdin as { isTTY?: boolean }).isTTY !== true) {
        throw new UsageError("setup passkey rm needs --yes when not run in a terminal");
      }
      const before = [what, say("passkey_stays")];
      if (!(await yesNoIn(language)(ctx, say("passkey_question"), false, before))) {
        said(say("passkey_kept"));
        return EXIT.ok;
      }
    }
    await remove(false);
    said([say("passkey_gone"), say("passkey_stays"), say("passkey_system")].join("\n"));
    return EXIT.ok;
  },
};
