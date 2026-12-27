// What a person reads of an account removed from their LAN hub (5.11 "删除账号", decision 0053): before
// they confirm it, from the proposal's content alone, as every page (confirm-page.ts); and what was
// removed in fact, which may be more. Pure.

import { checkCode } from "../hub/device/register.ts";
import type { Draw } from "./confirm-page.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { personWords } from "./words/person.ts";

interface Owned {
  line?: unknown;
  collaborators?: { user?: unknown; devices?: unknown }[];
}
const list = <T>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);
/** Made here from the device's id: never one the hub gives beside it. */
function codeOf(device: unknown): string {
  try {
    return checkCode(String(device));
  } catch {
    return "?";
  }
}

export function userRemovePage(
  p: Record<string, unknown>,
  { say, user, line, row }: Pick<Draw, "say" | "user" | "line" | "row">,
  /** The hub runs, and they may add to it until this is confirmed; not in one being restored. */
  goesOn = true,
): string[] {
  const name = String(p["name"]);
  const who = user(`lan:${name}`);
  // `none`, never left out: a part that is not there could be one forgotten.
  const orNone = (lines: string[]) =>
    (lines.length === 0 ? [say("none")] : lines).map((l) => `    ${l}`);
  const theirs = (c: { user?: unknown; devices?: unknown }) => {
    const n = Number(c.devices);
    return n === 0
      ? say("user_no_devices", { user: user(c.user) })
      : say("user_devices", { user: user(c.user), n });
  };
  const seats = (o: Owned) => {
    const others = list<{ user?: unknown; devices?: unknown }>(o.collaborators);
    return others.length === 0
      ? say("line_nobody_else", { line: line(o.line) })
      : say("line_seats_of", { line: line(o.line), users: row(others.map(theirs)) });
  };
  const devices = list<{ device?: unknown }>(p["devices"]);
  const left = list<{ line?: unknown; owner?: unknown }>(p["takes_part"]);
  return [
    `  ${say("account_goes", { user: who })}`,
    `  ${say("account_devices", { user: who })}`,
    ...orNone(devices.map((d) => say("account_device", { code: codeOf(d.device) }))),
    `  ${say("account_stays")}`,
    `  ${say("account_lines", { user: who })}`,
    ...orNone(list<Owned>(p["owns"]).map(seats)),
    `  ${say("account_leaves", { user: who })}`,
    ...orNone(left.map((l) => say("account_left", { line: line(l.line), user: user(l.owner) }))),
    `  ${say(p["name_kept"] === false ? "account_name_free" : "account_name_kept", { name: line(name) })}`,
    ...(goesOn ? [`  ${say("account_more", { user: who })}`] : []),
  ];
}

/** What was removed, by the hub's answer, against `p`, what the page showed. */
export function removedText(
  p: Record<string, unknown>,
  removed: { devices: number; owned: string[]; left: string[] },
  language: Language,
): string[] {
  const say = personWords(language);
  const account = `lan:${String(p["name"])}`;
  const { devices, owned, left } = removed;
  const names = (of: string[]) => ({ n: of.length, lines: inARow(of, language) });
  const count = (n: number) => (n === 0 ? say("no_devices") : say("devices", { n }));
  const its = owned.length === 0 ? say("no_own_lines") : say("own_lines", names(owned));
  const others = left.length === 0 ? say("no_others_lines") : say("others_lines", names(left));
  const shown = list<Owned>(p["owns"]);
  const people = shown.some(
    (o) => owned.includes(String(o.line)) && list(o.collaborators).length > 0,
  );
  const told =
    left.length === 0
      ? people
        ? say("told_people")
        : null
      : say(people ? "told_both" : "told_owners", names(left));
  const more = [
    ...(devices > list(p["devices"]).length ? [count(devices - list(p["devices"]).length)] : []),
    ...owned
      .filter((l) => !shown.some((o) => o.line === l))
      .map((line) => say("its_line", { line })),
    ...left
      .filter((l) => !list<{ line?: unknown }>(p["takes_part"]).some((o) => o.line === l))
      .map((line) => say("its_part", { line })),
  ];
  const what = { devices: ours(count(devices)), its: ours(its), others: ours(others) };
  const all = say("removed", { account, ...what });
  return [
    told === null ? all : language === "zh" ? `${all}${told}` : `${all} ${told}`,
    ...(more.length === 0
      ? []
      : [
          say("added_since", {
            account,
            more: ours(more.reduce((one, two) => say("and", { one: ours(one), two: ours(two) }))),
          }),
        ]),
  ];
}
