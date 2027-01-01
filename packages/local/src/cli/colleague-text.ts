// The text for a colleague's agent (words/colleague.ts), given with their pairing code by
// `batolin hub user add <name> --line <line>` (4.13): everything but the code, which goes to the
// person by itself.

import { VERSION } from "../version.ts";
import type { Language } from "./words/catalogue.ts";
import { colleagueWords } from "./words/colleague.ts";
import { confirmWords } from "./words/confirm.ts";

/** Where the hub is, for another computer; `host` null: it listens nowhere another one reaches. */
export interface HubAt {
  host: string | null;
  port: number;
  /** As `device join --lan` takes it: the port left out when it is a hub's own. */
  address: string | null;
}

/** The prefix of an account's seats on a line, when none is given. */
export const prefixOf = (name: string): string => `${name.replaceAll(".", "-")}-`;

export interface Colleague {
  name: string;
  line: string;
  prefix: string;
  at: HubAt;
  /** What was chosen to be opened to them; null: nothing. */
  open: { match: readonly (string | { prefix: string })[] } | null;
}

/** For the agent of `c`: a paragraph a line, nothing broken or set in, to be copied whole. */
export function colleagueText(c: Colleague, language: Language): string {
  const say = colleagueWords(language);
  const { name, line, prefix } = c;
  const unknown = confirmWords(language)("code_address");
  const address = c.at.address ?? unknown;
  // Only a seat by its name can be waited for, and written to.
  const seat = c.open?.match.find((m) => typeof m === "string");
  return [
    say("intro", { line, name, address }),
    "",
    say("keep"),
    "",
    say("step_check", {
      host: c.at.host ?? unknown,
      port: String(c.at.port),
      line,
      version: VERSION,
    }),
    say("step_install", { version: VERSION }),
    say("step_start", { line }),
    say("step_join"),
    `   batolin device join --lan ${address} --pair -`,
    `   ${say("step_join_says")}`,
    say("step_wait", { line }),
    say("step_seat", { line, prefix }),
    seat === undefined ? say("step_peer_later") : say("step_peer", { line, seat, name }),
    "",
    say("afterwards"),
  ].join("\n");
}

/** What the administrator reads: the code, shown this once, and the text, well apart. */
export function withCode(
  c: Colleague,
  code: string,
  text: string,
  until: string,
  language: Language,
): string {
  const say = colleagueWords(language);
  const { name, line, prefix } = c;
  // As it was given: another prefix than the text has would not go with the seat in it.
  const more = prefix === prefixOf(name) ? "" : ` --prefix ${prefix}`;
  const command = `batolin hub user add ${name} --line ${line}${more}`;
  return [
    say("code_1", { name, account: `lan:${name}` }),
    "",
    `  ${code}`,
    "",
    "",
    ...(c.at.address === null
      ? [say("address_first", { unknown: confirmWords(language)("code_address") }), ""]
      : []),
    say("text_2", { name }),
    "",
    text,
    "",
    "",
    say(c.open === null ? "then_none" : "then_open", { name, line }),
    say("lost", { command, time: until }),
  ].join("\n");
}
