// What a person is shown of what is left to them after setup (4.13 "装好以后的一页"), in order: on the
// page and in their terminal alike, so that neither says less than the other. The page puts these
// texts into elements and decides nothing.

import type { ItemState, SetupItem, SetupView } from "../local/setup-asks.ts";
import { quoted } from "../names.ts";
import { allSeen } from "../seen.ts";
import { quoteWord } from "../ui/shell.ts";
import { localTime } from "./person-time.ts";
import { visible } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { type SetupPageWords, setupPageWords } from "./words/setup-page.ts";

export interface SetupPage {
  language: Language;
  title: string;
  /** What came of the last answer, or that something changed: stays until they answer. */
  note: string | null;
  first: string[];
  /** What is to be decided: a box to tick, and what follows from it. */
  items: { item: SetupItem; label: string; ticked: boolean; items: string[] }[];
  after: string[];
  /** None stands out, and none has the focus. */
  buttons: { answer: boolean; label: string }[];
  /** What to say where the browser cannot ask for a touch, or it was not given (alone, or with both ticked). */
  touch: { none: string; failed: string; both: string } | null;
  /** Sent back with an answer (SetupView). */
  shown: string;
}

export const SEAT_ADD = "btl seat add helper --host claude-code";

/** `account allow-batolin` for that account; its directory left to fill in where it is not what it looks like. */
export function allowCommand(account: string | null, undo = false): string {
  const dir = account === null ? "" : allSeen(account) ? ` ${quoteWord(account)}` : " <directory>";
  return `batolin account allow-batolin${dir}${undo ? " --undo" : ""}`;
}

/** What came of each that was asked. */
function results(view: SetupView, say: SetupPageWords): string[] {
  const name = visible(view.name);
  const helper: Partial<Record<ItemState, string>> = {
    done: say("added", { name }),
    declined: say("declined", { command: SEAT_ADD }),
    failed: say("helper_failed"),
  };
  const allow: Partial<Record<ItemState, string>> = {
    done: say("allow_done", { command: allowCommand(view.account, true) }),
    declined: say("allow_declined"),
    failed: say("allow_failed", { command: allowCommand(view.account) }),
  };
  return [helper[view.helper], allow[view.allow]].filter((t) => t !== undefined);
}

/** `terminal`: said there, where there is no box to tick, and the helper alone is asked about. */
export function setupPageOf(view: SetupView, language: Language, terminal = false): SetupPage {
  const say = setupPageWords(language);
  const rest = { items: [], after: [], buttons: [], touch: null, shown: view.shown };
  const page = { language, note: null, ...rest };
  const command = allowCommand(view.account);
  if (view.state === "expired") {
    return { ...page, title: say("title_expired"), first: [say("expired")] };
  }
  if (view.state === "answered") {
    const only = view.allow === "there" || view.allow === "asked";
    const title = !only
      ? say("title_answered")
      : say(view.helper === "done" ? "title_added" : "title_declined");
    return { ...page, title, first: results(view, say) };
  }
  const line = visible(view.line);
  const name = visible(view.name);
  const account = view.account === null ? "~/.claude" : quoted(view.account);
  const items: SetupPage["items"] = [];
  const after: string[] = [];
  if (view.helper === "asked") {
    items.push({
      ...{ item: "helper", label: say("helper", { name }), ticked: true },
      items: [
        say("what"),
        say("where", { directory: quoted(view.cwd), line, account }),
        say("unasked", { line }),
        ...(view.others === false
          ? []
          : [say(view.others === null ? "others_unknown" : "others", { line })]),
        ...(view.trusted === null ? [say("trust")] : []),
        say("undo", { seat: `${line}:${name}` }),
      ],
    });
  }
  const asksAllow = view.allow === "asked" && !terminal;
  if (asksAllow && view.passkey === "unreadable") after.push(say("allow_unreadable", { command }));
  else if (asksAllow) {
    items.push({
      ...{ item: "allow", label: say("allow", { account }), ticked: false },
      items: [
        ...[say("allow_every"), say("allow_can"), say("allow_only")],
        say("allow_undo", { command: allowCommand(view.account, true) }),
        say("allow_touch"),
      ],
    });
  }
  // Nothing to tick is nothing to answer.
  const none = items.length === 0;
  if (!none) after.push(say(terminal ? "then_n" : "then_no"));
  if (terminal && view.allow === "asked") after.push(say("allow_there", { command }));
  const registered = typeof view.passkey === "number" ? view.passkey : null;
  const failed =
    registered === null ? "" : ` ${say("other_passkey", { time: localTime(registered * 1000) })}`;
  return {
    ...page,
    title: say("title", { n: Math.max(1, items.length) }),
    note:
      view.failed === "touch"
        ? say(view.helper === "asked" ? "failed_touch_both" : "failed_touch") + failed
        : view.failed !== undefined
          ? (view.registered === true ? say("registered_now") : "") + say(`failed_${view.failed}`)
          : view.changed === true
            ? say("changed")
            : null,
    first: [
      say("who", {
        session: quoted(view.session.name ?? "?"),
        directory: quoted(view.session.directory ?? "?"),
      }),
    ],
    items,
    after,
    buttons: none
      ? []
      : [
          { answer: true, label: say("answer_yes") },
          { answer: false, label: say("answer_no") },
        ],
    touch: !asksAllow
      ? null
      : {
          none: say("no_passkey", { command }),
          failed: say("failed_touch") + failed,
          both: say("failed_touch_both") + failed,
        },
  };
}
