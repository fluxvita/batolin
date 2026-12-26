// What a person reads of an account removed from their LAN hub (5.11 "删除账号", decision 0053): before
// they confirm it, from the proposal's content alone, as every page (confirm-page.ts); and what was
// removed in fact, which may be more. Pure.

import { checkCode } from "../hub/device/register.ts";

interface Owned {
  line?: unknown;
  collaborators?: { user?: unknown; devices?: unknown }[];
}
/** How the page writes a line's name and a user. */
interface Say {
  line(v: unknown): string;
  user(v: unknown): string;
}

const list = <T>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);
const count = (n: number, what: string) => `${n === 0 ? "no" : n} ${what}${n === 1 ? "" : "s"}`;
/** `none`, never left out: a part that is not there could be one forgotten. */
const orNone = (lines: string[]) => (lines.length === 0 ? ["    none"] : lines);

/** Made here from the device's id: never one the hub gives beside it. */
function codeOf(device: unknown): string {
  try {
    return checkCode(String(device));
  } catch {
    return "?";
  }
}

export function userRemovePage(p: Record<string, unknown>, say: Say): string[] {
  const name = String(p["name"]);
  const who = say.user(`lan:${name}`);
  const seats = (o: Owned) => {
    const others = list<{ user?: unknown; devices?: unknown }>(o.collaborators);
    return others.length === 0
      ? "nobody else's"
      : `seats of ${others.map((c) => `${say.user(c.user)} (${count(Number(c.devices), "device")})`).join(", ")}`;
  };
  return [
    `  FOR GOOD: remove the account ${who} from this LAN hub. This cannot be undone, and ${who} is not asked`,
    `  the devices of ${who}, which can no longer connect:`,
    ...orNone(
      list<{ device?: unknown }>(p["devices"]).map((d) => `    check code ${codeOf(d.device)}`),
    ),
    "  what is on those devices already stays there, messages from others too: nothing here can take it back",
    `  THE LINES OF ${who} ARE REMOVED, with the seats other people have on them:`,
    ...orNone(list<Owned>(p["owns"]).map((o) => `    ${say.line(o.line)}: ${seats(o)}`)),
    `  ${who} leaves these lines of others, and the seats there go:`,
    ...orNone(
      list<{ line?: unknown; owner?: unknown }>(p["takes_part"]).map(
        (l) => `    ${say.line(l.line)} of ${say.user(l.owner)}`,
      ),
    ),
    p["name_kept"] === false
      ? `  the name ${say.line(name)} can be given to a new account, which gets nothing of this one`
      : `  the name ${say.line(name)} cannot be given to an account again: computers that are off may still take a new one for this one`,
    `  whatever ${who} adds before you confirm goes as well; if that takes more of what is other people's, nothing is done, and you are shown it first`,
  ];
}

/** What was removed, by the hub's answer, against `p`, what the page showed. */
export function removedText(
  p: Record<string, unknown>,
  removed: { devices: number; owned: string[]; left: string[] },
): string[] {
  const who = `lan:${String(p["name"])}`;
  const { devices, owned, left } = removed;
  const lines = (n: string[], what: (n: number) => string) => `${what(n.length)} (${n.join(", ")})`;
  const its =
    owned.length === 0
      ? "no lines of its own"
      : lines(owned, (n) => `${count(n, "line")} of its own`);
  const others =
    left.length === 0
      ? "on no line of others"
      : `its seats on ${lines(left, (n) => `${count(n, "line")} of others`)}`;
  const shown = list<Owned>(p["owns"]);
  const told = [
    ...(shown.some((o) => owned.includes(String(o.line)) && list(o.collaborators).length > 0)
      ? ["the people whose seats went"]
      : []),
    ...(left.length === 0
      ? []
      : [`the owner${left.length === 1 ? "" : "s"} of ${left.join(", ")}`]),
  ].join(", and ");
  const more = [
    ...(devices > list(p["devices"]).length
      ? [count(devices - list(p["devices"]).length, "device")]
      : []),
    ...owned
      .filter((l) => !shown.some((o) => o.line === l))
      .map((l) => `the line "${l}", with nobody else's seats on it`),
    ...left
      .filter((l) => !list<{ line?: unknown }>(p["takes_part"]).some((o) => o.line === l))
      .map((l) => `its part in the line "${l}"`),
  ];
  return [
    `removed the account ${who}: ${count(devices, "device")}, ${its}, and ${others}.${told === "" ? "" : ` ${told[0]?.toUpperCase()}${told.slice(1)}, are told`}`,
    ...(more.length === 0
      ? []
      : [`since the page was shown ${who} had added ${more.join(" and ")}: removed too`]),
  ];
}
