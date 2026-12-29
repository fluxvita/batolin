// What the administrator reads before they let somebody in who asked with an invitation (5.11
// "一段话加入", decision record 0063): from the proposal's content alone, as every page. Pure.

import { short } from "./names.ts";
import { namesOpened } from "./opened.ts";
import { visible } from "./picker.ts";
import { admitWords } from "./words/admit.ts";
import type { Language } from "./words/catalogue.ts";

interface Admits {
  name?: unknown;
  line?: unknown;
  device_name?: unknown;
  check_code?: unknown;
  open?: { match?: unknown; to?: unknown; wake?: unknown };
  asked?: { device_name?: unknown; by_session?: unknown };
  others?: unknown;
}

const text = (v: unknown) => visible(String(v));

/** What the page and the command say of it: whom, with which names. */
export function admitsWhom(content: Record<string, unknown>, language: Language) {
  const p = (content["params"] ?? {}) as Admits;
  return {
    name: text(p.name),
    desk: text(p.open?.to),
    seats: namesOpened(p.open?.match, language),
  };
}

/** The sentence with the code to compare: what the choice under it is about, said right there. */
export function admitCompare(content: Record<string, unknown>, language: Language): string {
  const { check_code } = (content["params"] ?? {}) as Admits;
  const { name } = admitsWhom(content, language);
  return admitWords(language)("compare", { name, code: text(check_code) });
}

/** The lines of the page, but its title and the comparison. */
export function admitPage(content: Record<string, unknown>, language: Language): string[] {
  const say = admitWords(language);
  const p = (content["params"] ?? {}) as Admits;
  const { name, desk, seats } = admitsWhom(content, language);
  const wakes = p.open?.wake === true;
  const others = (Array.isArray(p.others) ? p.others : []) as Record<string, unknown>[];
  return [
    say("account", { name, line: text(p.line), device: short(p.device_name, language) }),
    say(wakes ? "opens" : "opens_quiet", { desk, seats }),
    say(wakes ? "note" : "note_quiet", { seats }),
    say("not_theirs"),
    ...(p.asked?.by_session === true
      ? [say("by_session", { device: short(p.asked.device_name, language) })]
      : []),
    ...(others.length === 0
      ? []
      : [
          say("others", { n: others.length + 1, name }),
          ...others.map((o) =>
            say("other", {
              ...{ device: short(o["device_name"], language), address: text(o["address"]) },
              code: text(o["check_code"]),
            }),
          ),
        ]),
  ].map((l) => `  ${l}`);
}
