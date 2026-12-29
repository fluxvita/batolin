// What a person is shown of an invitation (5.11 "一段话加入"), in order: on the page and in their
// terminal alike, so that neither says less than the other. The page puts these texts into elements
// and decides nothing.

import type { JoinAnswer, JoinFailure, JoinView } from "../local/join-asks.ts";
import { quoted } from "../names.ts";
import { deskOf } from "../protocol/admission.ts";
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
  sections: { heading: string; items: string[] }[];
  /** What is to be known of the session that asked. */
  session: string | null;
  /** The box to tick. */
  sure: string | null;
  /** The check code, to be read out. */
  code: string | null;
  after: string[];
  /** None of them is chosen beforehand, and none stands out. */
  buttons: JoinButton[];
  /** Whether it may still change by itself. */
  live: boolean;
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
    ...{ sure: null, code: null, after: [], buttons: [], live: false },
  };
  if (view.declined) return { ...page, first: [say("declined")] };
  if (ask === null) return offered(page, view, say, failure);
  switch (ask.state) {
    case "waiting":
      return {
        ...page,
        ...(ask.before === undefined
          ? {}
          : { first: [say("code_changed", { old: ask.before, from })] }),
        code: say("code", { code: ask.checkCode }),
        after: [
          say("read_code", { from }),
          ...(ask.away === true ? [say("away", { from })] : []),
          ...(terminal ? [] : [say("may_close", { from })]),
          ...(ask.seat ? [] : [say("seat_later", { line, prefix: view.prefix })]),
        ],
        live: true,
      };
    case "differs": {
      const now = ask.now ?? null;
      const changes = now === null ? [] : changed(view, ask.differs ?? [], now, say, language);
      return {
        ...page,
        first: [
          say("differs", { from, changes: ours(changes.join(language === "zh" ? "；" : "; ")) }),
        ],
        buttons: [
          { yes: true, label: say(ask.seat ? "answer_session" : "answer_only") },
          { yes: false, label: say("answer_no") },
        ],
        live: true,
      };
    }
    case "admitted": {
      const { line, prefix } = ask.now ?? view;
      const later = ask.seat ? [] : [say("seat_later", { line, prefix })];
      return { ...page, first: [say("admitted")], after: later };
    }
    case "refused": {
      const { reason } = ask;
      if (reason === undefined) return { ...page, first: [say("no_reason", { from })] };
      if (reason === "other_hub") return { ...page, first: [say("elsewhere")] };
      return { ...page, first: [say(reason, { from })] };
    }
    case "expired":
      return { ...page, first: [say("waited", { from })] };
    case "declined":
      return { ...page, first: [say("declined")] };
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
  if (hindrance !== null) return { ...page, first: [stands(view, say)] };
  // These two are ends: with this invitation it will not work any more.
  if (failure === "hub_changed" || failure === "invite_cancelled") {
    return { ...page, first: [say(failure, { from })] };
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

/** What the owner changed, as it is now: in the sentences it was agreed to in. */
function changed(
  view: JoinView,
  differs: readonly string[],
  now: Now,
  say: JoinPageWords,
  language: Language,
): string[] {
  const out: string[] = [];
  if (differs.includes("name")) out.push(say("name", { name: now.name }));
  if (differs.includes("line")) out.push(say("line", { line: now.line }));
  if (differs.includes("prefix")) out.push(deskOf(now.prefix));
  if (differs.includes("open")) {
    out.push(say("reach", { from: view.from, seats: inARow(seatsOf(now.open.match), language) }));
  }
  return out;
}
