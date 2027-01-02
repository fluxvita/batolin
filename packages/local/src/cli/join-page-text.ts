// What a person is shown of an invitation (5.11 "一段话加入"), in order: on the page and in their
// terminal alike, so that neither says less than the other. The page puts these texts into elements
// and decides nothing.

import { isDeepStrictEqual } from "node:util";
import type { JoinAnswer, JoinFailure, JoinView } from "../local/join-asks.ts";
import { quoted } from "../names.ts";
import { personTime } from "./person-time.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { type JoinPageWords, joinPageWords } from "./words/join-page.ts";
import { sharedWords } from "./words/shared.ts";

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
  /** How far it is, from the click to being in; empty where it has ended otherwise. */
  steps: { label: string; at: "done" | "now" | "next" }[];
  /** Said before all else, to be seen first. */
  first: string[];
  /** Nothing to beware of: `first` does not look like a warning. */
  calm: boolean;
  /** In, and there is something they still have to do: not to be taken for done. */
  oneMore: boolean;
  sections: { heading: string; items: string[] }[];
  /** What is to be known of the session that asked. */
  session: string | null;
  /** The box to tick. */
  sure: string | null;
  /** The check code, to be read out. */
  code: string | null;
  after: string[];
  /** Not needed to go on, and shown when it is asked for. */
  aside: { heading: string; text: string } | null;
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
  {
    failure,
    terminal = false,
    now: at = Date.now(),
  }: { failure?: JoinFailure | undefined; terminal?: boolean; now?: number } = {},
): JoinPage {
  const say = joinPageWords(language);
  const { from, line, ask } = view;
  const page: JoinPage = {
    ...{ language, title: say("title", { from }), first: [], sections: [], session: null },
    ...{ sure: null, code: null, after: [], aside: null, buttons: [], live: false },
    ...{ calm: false, oneMore: false, steps: steps(0, 0, view, say), shown: view.shown },
  };
  const not = { ...page, steps: [], title: say("title_not", { from }) };
  if (view.declined) return { ...not, calm: true, first: [say("declined")] };
  if (ask === null) return offered(page, view, say, failure, terminal);
  switch (ask.state) {
    case "waiting":
      return {
        ...page,
        title: say("title_waiting", { from }),
        // Read out and waited for at the same time: when it was read out, nobody here knows.
        steps: steps(1, 2, view, say),
        ...(ask.before === undefined
          ? {}
          : { first: [say("code_changed", { old: ask.before, from })] }),
        code: say("code", { code: ask.checkCode }),
        after: [
          say("read_code", { from }),
          ...(terminal ? [] : [say("by_itself")]),
          say("waiting", {
            from,
            n: Math.max(0, Math.floor((at - ask.asked) / 60_000)),
            time: personTime(ask.until / 1000),
          }),
          ...(ask.away === true
            ? [say(ask.otherHub === true ? "another_there" : "away", { from })]
            : []),
          ...(ask.seat ? [] : [say("seat_later", { line, prefix: view.prefix })]),
        ],
        aside:
          terminal || view.session === null
            ? null
            : { heading: say("if_closed"), text: say("closed") },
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
        steps: steps(2, 2, view, say),
        first: [
          ...changedNotice(view, say),
          say("differs", { from, changes: ours(changes.join(language === "zh" ? "；" : "; ")) }),
        ],
        buttons: [{ yes: true, label: say(ask.seat ? "answer_session" : "answer_only") }, no],
        live: true,
      };
    }
    case "admitted": {
      const { line, prefix } = ask.now ?? view;
      const { desk } = ask;
      const next = !ask.seat
        ? [say("seat_later", { line, prefix })]
        : desk?.how === "skips"
          ? [say("skips_now", { line, prefix })]
          : [
              ...(desk?.how === "seated"
                ? [
                    sharedWords(language)("seated", {
                      ...{ session: quoted(desk.session ?? "?"), line, seat: desk.seat },
                    }),
                  ]
                : []),
              // While it is given its seat: not yet that they need do nothing.
              ...(view.carries
                ? [say("carries")]
                : [
                    desk !== undefined
                      ? say("tell_it")
                      : say(ask.away ? "away" : "being_told", { from }),
                  ]),
            ];
      const oneMore = ask.seat && !view.carries && desk !== undefined;
      return {
        ...{ ...page, title: say(oneMore ? "title_one_more" : "title_in") },
        ...{ steps: steps(4, 4, view, say), calm: !oneMore, oneMore, first: next, live: ask.seat },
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

/** The steps, those from `from` to `to` under way. */
function steps(from: number, to: number, view: JoinView, say: JoinPageWords): JoinPage["steps"] {
  const labels = [
    ...[say("step_join"), say("step_read"), say("step_let_in", { from: view.from })],
    say("step_in"),
  ];
  return labels.map((label, i) => ({
    ...{ label, at: i < from ? "done" : i <= to ? "now" : "next" },
  }));
}

/** The invitation, before the person answered. */
function offered(
  page: JoinPage,
  view: JoinView,
  say: JoinPageWords,
  failure: JoinFailure | undefined,
  terminal: boolean,
): JoinPage {
  const { from, name, line, hindrance, session } = view;
  if (hindrance !== null) {
    page.steps = [];
    const first = [stands(view, say)];
    if (hindrance === "this_hub") {
      return { ...page, title: say("title_there", { from }), calm: true, first };
    }
    if (hindrance === "this_line") return { ...page, title: say("title_in"), calm: true, first };
    return { ...page, title: say("title_not", { from }), first };
  }
  // These two are ends: with this invitation it will not work any more.
  if (failure === "hub_changed" || failure === "invite_cancelled") {
    return {
      ...{ ...page, steps: [], title: say("title_not", { from }) },
      first: [say(failure, { from })],
    };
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
      ...(failure === undefined
        ? []
        : [say(failure === "kept_off" ? "no_hub" : failure, { from })]),
      ...(failure === "kept_off"
        ? [say("kept_off", { after: ours(say(terminal ? "kept_off_here" : "kept_off_page")) })]
        : []),
      // Too long for the page.
      ...(failure === "kept_off" && terminal ? [say("kept_off_unlisted")] : []),
      ...changedNotice(view, say),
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

function changedNotice(view: JoinView, say: JoinPageWords): string[] {
  if (view.changed !== true) return [];
  const key =
    view.change === "mode"
      ? "mode_changed"
      : view.change === "other"
        ? "view_changed"
        : "session_changed";
  return [say(key)];
}

function stands({ hindrance, from, line, prefix, joined }: JoinView, say: JoinPageWords): string {
  switch (hindrance) {
    case "same_line":
      return say("same_line", { line, from });
    case "other_hub":
      return say("other_hub", { address: joined ?? "?", from });
    case "this_hub":
      return say("this_hub", { from, line });
    case "not_known":
      return say("not_known", { from });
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
