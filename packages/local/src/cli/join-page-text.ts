// What a person is shown of an invitation (5.11 "一段话加入"), in order: on the page and in their
// terminal alike, so that neither says less than the other. The page puts these texts into elements
// and decides nothing.

import { isDeepStrictEqual } from "node:util";
import type { JoinAnswer, JoinFailure, JoinView } from "../local/join-asks.ts";
import { quoted } from "../names.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { type JoinPageWords, joinPageWords } from "./words/join-page.ts";

export interface JoinButton {
  /** What clicking it answers: to the invitation, or (`yes`) to what the owner changed. */
  answer?: JoinAnswer;
  yes?: boolean;
  label: string;
  /** It cannot be clicked until `sure` is ticked. */
  needsSure?: true;
}

export interface JoinPage {
  language: Language;
  title: string;
  /** Said before all else, to be seen first. */
  first: string[];
  /** Nothing to beware of: `first` does not look like a warning. */
  calm: boolean;
  sections: { heading: string; items: string[] }[];
  /** What is to be known of the session that asked. */
  session: string | null;
  /** The box to tick. */
  sure: string | null;
  /** The check code, to be read out. */
  code: string | null;
  after: string[];
  /** After those: a command to copy, and what the button for that is called. */
  command: { text: string; copy: string } | null;
  /** None of them is chosen beforehand, and none stands out. */
  buttons: JoinButton[];
  /** Whether it may still change by itself. */
  live: boolean;
  /** Sent back with an answer (JoinView). */
  shown: string;
}

const seatsOf = (seats: JoinView["seats"]) =>
  seats.map((s) => (typeof s === "string" ? s : `${s.prefix}*`));

/**
 * `failure`: why the answer just given could not be carried out. `terminal`: said there, where there
 * is no page to close.
 */
export function joinPageOf(
  view: JoinView,
  language: Language,
  { failure, terminal = false }: { failure?: JoinFailure | undefined; terminal?: boolean } = {},
): JoinPage {
  const say = joinPageWords(language);
  const { from, line, ask } = view;
  const page: JoinPage = {
    ...{ language, title: say("title", { from }), first: [], sections: [], session: null },
    ...{ sure: null, code: null, after: [], command: null, buttons: [], live: false },
    ...{ calm: false, shown: view.shown },
  };
  const not = { ...page, title: say("title_not", { from }) };
  if (view.declined) return { ...not, calm: true, first: [say("declined")] };
  if (ask === null) return offered(page, view, say, failure);
  switch (ask.state) {
    case "waiting":
      return {
        ...page,
        title: say("title_waiting", { from }),
        ...(ask.before === undefined
          ? {}
          : { first: [say("code_changed", { old: ask.before, from })] }),
        code: say("code", { code: ask.checkCode }),
        after: [
          say("read_code", { from }),
          ...(ask.away === true ? [say("away", { from })] : []),
          ...(ask.seat ? [] : [say("seat_later", { line, prefix: view.prefix })]),
          ...(terminal ? [] : [say("may_close", { from })]),
        ],
        command: terminal
          ? null
          : { text: `batolin device join --invite ${view.invite}`, copy: say("copy") },
        live: true,
      };
    case "differs": {
      const now = ask.now ?? null;
      const changes = now === null ? [] : changed(view, now, say, language);
      const no = { yes: false, label: say("answer_no") };
      // Nothing to agree to that could be shown: a way out, and none in.
      if (changes.length === 0) {
        return { ...not, first: [say("unclear", { from })], buttons: [no], live: true };
      }
      return {
        ...page,
        first: [
          say("differs", { from, changes: ours(changes.join(language === "zh" ? "；" : "; ")) }),
        ],
        buttons: [{ yes: true, label: say(ask.seat ? "answer_session" : "answer_only") }, no],
        live: true,
      };
    }
    case "admitted": {
      const { line, prefix } = ask.now ?? view;
      const later = ask.seat ? [] : [say("seat_later", { line, prefix })];
      return {
        ...{ ...page, title: say("title_in"), calm: true },
        ...{ first: [say("admitted")], after: later },
      };
    }
    case "refused": {
      const { reason } = ask;
      if (reason === undefined) return { ...not, first: [say("no_reason", { from })] };
      if (reason === "other_hub") return { ...not, first: [say("elsewhere")] };
      if (reason === "line_here") {
        return { ...not, first: [say("same_line", { line: ask.now?.line ?? line, from })] };
      }
      return { ...not, first: [say(reason, { from })] };
    }
    case "expired":
      return { ...not, first: [say("waited", { from })] };
    case "declined":
      return { ...not, calm: true, first: [say("declined")] };
  }
}

/** The invitation, before the person answered. */
function offered(
  page: JoinPage,
  view: JoinView,
  say: JoinPageWords,
  failure: JoinFailure | undefined,
): JoinPage {
  const { from, name, line, hindrance, session } = view;
  if (hindrance !== null) {
    const first = [stands(view, say)];
    // On that hub already: neither let in now, nor kept out.
    if (hindrance === "this_hub") return { ...page, calm: true, first };
    if (hindrance === "this_line") return { ...page, title: say("title_in"), calm: true, first };
    return { ...page, title: say("title_not", { from }), first };
  }
  // These two are ends: with this invitation it will not work any more.
  if (failure === "hub_changed" || failure === "invite_cancelled") {
    return { ...page, title: say("title_not", { from }), first: [say(failure, { from })] };
  }
  const seats = inARow(seatsOf(view.seats), page.language);
  const desk =
    session === null
      ? []
      : [
          say("session", {
            session: quoted(session.name ?? "?"),
            directory: quoted(session.directory ?? "?"),
          }),
        ];
  const { replaces } = view;
  return {
    ...page,
    first: [
      ...(failure === undefined ? [] : [say(failure, { from })]),
      ...(view.changed === true ? [say("session_changed")] : []),
      say("unchecked", { from }),
      ...(replaces === null ? [] : [say("replaces", { from: replaces.from, line: replaces.line })]),
    ],
    sections: [
      {
        heading: say("can_do", { from }),
        items: [say("sees"), say("writes"), say("trust", { line })],
      },
      {
        heading: say("how"),
        items: [
          say("name", { name }),
          say("line", { line }),
          ...desk,
          say("reach", { from, seats }),
        ],
      },
    ],
    session:
      session === null || session.asks === true
        ? null
        : say(session.asks === false ? "never_asks" : "may_not_ask"),
    sure: session?.asks === false ? say("i_know") : null,
    buttons: [
      ...(session === null
        ? []
        : [
            {
              answer: "session" as const,
              label: say("answer_session"),
              ...(session.asks === false ? { needsSure: true as const } : {}),
            },
          ]),
      { answer: "only", label: say("answer_only") },
      { answer: "no", label: say("answer_no") },
    ],
    live: false,
  };
}

function stands({ hindrance, from, line, prefix, joined }: JoinView, say: JoinPageWords): string {
  switch (hindrance) {
    case "same_line":
      return say("same_line", { line, from });
    case "other_hub":
      return say("other_hub", { address: joined ?? "?", from });
    case "this_hub":
      return say("this_hub", { from, line });
    case "this_line":
      return say("this_line", { line, prefix });
    default:
      return say("too_late", { from });
  }
}

type Now = NonNullable<NonNullable<JoinView["ask"]>["now"]>;

/**
 * What the owner changed, a sentence for each. Compared here, and not taken from `differs`: what is
 * not said would be agreed to unseen.
 */
function changed(view: JoinView, now: Now, say: JoinPageWords, language: Language): string[] {
  const { match, wake } = now.open;
  const seats = inARow(seatsOf(match), language);
  return [
    ...(now.name === view.name ? [] : [say("now_name", { name: now.name })]),
    ...(now.line === view.line ? [] : [say("now_line", { line: now.line })]),
    ...(now.prefix === view.prefix ? [] : [say("now_prefix", { prefix: now.prefix })]),
    ...(isDeepStrictEqual(match, view.seats) ? [] : [say("now_seats", { seats })]),
    ...(wake === view.wake ? [] : [say(wake ? "now_wake" : "now_no_wake")]),
    ...(now.devices === 1 ? [] : [say("now_devices", { name: now.name, from: view.from })]),
  ];
}
