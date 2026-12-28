// Which step is left once a person takes part in another's line (#1114, words/next-step.ts): who of
// a line's collaborators has no seat there yet, and what whoever accepted is to do.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { isStableUser } from "@fluxvita/batolin-protocol/rules.ts";
import { type Client, RequestError } from "../client.ts";
import { waitingOpenings } from "./opened.ts";
import { visible } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { nextWords } from "./words/next-step.ts";

type Asked = Pick<Client, "request">;
/** One that may still fail to connect. */
type Asking = Asked | Promise<Asked>;
interface Collaborator {
  user: string;
  prefix: string;
}

const seatNames = (objects: unknown): string[] =>
  (Array.isArray(objects) ? (objects as { seat?: unknown }[]) : [])
    // A source has its name there too, and no `instance`; a seat has the key, null or not (4.14).
    .filter((o) => typeof o.seat === "string" && "instance" in o)
    .map((o) => o.seat as string);

/**
 * The collaborators of one's own line that have no seat among `objects`. None where that is not
 * known: to a session, on a line of this computer's alone, of an owner who is somebody else, or
 * while the hub is not reached.
 */
export async function withoutSeat(
  client: Asked,
  line: string | undefined,
  objects: unknown,
  signal: AbortSignal,
): Promise<(Collaborator & { line: string })[]> {
  let r: { line: string; view?: unknown; stale?: unknown; collaborators?: Collaborator[] };
  try {
    r = (await client.request("collaborator.list", line === undefined ? {} : { line }, {
      signal,
    })) as typeof r;
  } catch (err) {
    if (err instanceof RequestError) return [];
    throw err;
  }
  if (r.view !== "owner" || r.stale === true) return [];
  const names = seatNames(objects);
  // From the hub: a person is told to say the prefix to an agent, so it is a name or not shown.
  return (r.collaborators ?? [])
    .filter((c) => isStableUser(c.user) && isName(c.prefix))
    .filter((c) => !names.some((n) => n.startsWith(c.prefix)))
    .map((c) => ({ line: r.line, user: c.user, prefix: c.prefix }));
}

/** status's lines of them; not of one whose computer is still to be checked: that is said already. */
export async function noSeatLines(
  client: Asked,
  line: string | undefined,
  objects: unknown,
  local: { openings?: unknown },
  signal: AbortSignal,
  language: Language,
): Promise<string[]> {
  const waits = waitingOpenings(local).filter((o) => o.role !== "invited");
  return (await withoutSeat(client, line, objects, signal))
    .filter((c) => !waits.some((o) => o.line === c.line && o.user === c.user))
    .map((c) =>
      nextWords(language)("no_seat_yet", { user: visible(c.user), prefix: visible(c.prefix) }),
    );
}

/**
 * status's line of a line asked about by name that has nothing on it here, while the hub is reached
 * and this computer does not take part in it: whoever was invited looks there first.
 */
export function notOnLine(
  line: string | undefined,
  objects: readonly unknown[],
  cloud: { state?: unknown; lines?: unknown } | undefined,
  language: Language,
): string[] {
  if (line === undefined || line === "default" || objects.length > 0) return [];
  if (cloud?.state !== "connected" || !Array.isArray(cloud.lines)) return [];
  return cloud.lines.includes(line)
    ? []
    : [nextWords(language)("not_on_line", { line: visible(line) })];
}

/**
 * What `invite open` adds when `user` has no seat on the line to use what was opened. Nothing when
 * that cannot be asked, whatever the reason: it is opened, and an error now would hide that.
 */
export async function noSeatThere(
  client: Asking,
  line: string,
  user: string,
  signal: AbortSignal,
  language: Language,
): Promise<string[]> {
  try {
    const on = await client;
    const objects = await on.request("status.get", {}, { signal });
    return (await withoutSeat(on, line, objects, signal))
      .filter((c) => c.user === user)
      .map((c) => nextWords(language)("no_seat_there", { line, prefix: visible(c.prefix) }));
  } catch {
    return [];
  }
}

/**
 * Whether this computer has other hosts taken in and not Claude Code. False when it cannot be
 * asked, whatever the reason: it is asked once something is done, which is to be said all the same.
 */
export async function noClaudeCode(client: Asking, signal: AbortSignal): Promise<boolean> {
  try {
    const { adapters } = (await (await client).request("local.status", {}, { signal })) as {
      adapters?: { host?: unknown }[];
    };
    const hosts = (adapters ?? []).map((a) => a.host);
    return hosts.length > 0 && !hosts.includes("claude-code");
  } catch {
    return false;
  }
}
