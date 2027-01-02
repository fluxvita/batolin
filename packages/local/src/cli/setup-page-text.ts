// What a person is shown of what is left to them after setup (4.13 "装好以后的一页"), in order: on the
// page and in their terminal alike, so that neither says less than the other. The page puts these
// texts into elements and decides nothing.

import type { SetupView } from "../local/setup-asks.ts";
import { quoted } from "../names.ts";
import { visible } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { setupPageWords } from "./words/setup-page.ts";

export interface SetupPage {
  language: Language;
  title: string;
  /** What came of the last answer, or that something changed: stays until they answer. */
  note: string | null;
  first: string[];
  /** What is to be decided: a box to tick, and what follows from it. */
  item: { label: string; items: string[] } | null;
  after: string[];
  /** None stands out, and none has the focus. */
  buttons: { answer: boolean; label: string }[];
  /** Sent back with an answer (SetupView). */
  shown: string;
}

export const SEAT_ADD = "btl seat add helper --host claude-code";

/** `terminal`: said there, where there is no box to tick. */
export function setupPageOf(view: SetupView, language: Language, terminal = false): SetupPage {
  const say = setupPageWords(language);
  const page = { language, note: null, item: null, after: [], buttons: [], shown: view.shown };
  const name = visible(view.name);
  const line = visible(view.line);
  switch (view.state) {
    case "added":
      return { ...page, title: say("title_added"), first: [say("added", { name })] };
    case "declined": {
      const first = [say("declined", { command: SEAT_ADD })];
      return { ...page, title: say("title_declined"), first };
    }
    case "expired":
      return { ...page, title: say("title_expired"), first: [say("expired")] };
  }
  return {
    ...page,
    title: say("title"),
    note: view.failed === true ? say("failed") : view.changed === true ? say("changed") : null,
    first: [
      say("who", {
        session: quoted(view.session.name ?? "?"),
        directory: quoted(view.session.directory ?? "?"),
      }),
    ],
    item: {
      label: say("helper", { name }),
      items: [
        say("what"),
        say("where", {
          ...{ directory: quoted(view.cwd), line },
          account: view.account === null ? "~/.claude" : quoted(view.account),
        }),
        say("unasked", { line }),
        ...(view.others === false
          ? []
          : [say(view.others === null ? "others_unknown" : "others", { line })]),
        ...(view.trusted === null ? [say("trust")] : []),
        say("undo", { seat: `${line}:${name}` }),
      ],
    },
    after: [say(terminal ? "then_n" : "then_no")],
    buttons: [
      { answer: true, label: say("answer_yes") },
      { answer: false, label: say("answer_no") },
    ],
  };
}
