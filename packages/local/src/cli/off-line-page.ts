// What a person reads before another is taken off their line, or before they leave another's (5.10
// `collaborator.remove`): from the proposal's content alone, as every page (confirm-page.ts). Pure.

import type { Draw } from "./confirm-page.ts";

export function offLinePage(
  p: Record<string, unknown>,
  by: unknown,
  { say, user, own, line, row }: Pick<Draw, "say" | "user" | "own" | "line" | "row">,
): string[] {
  const released = (Array.isArray(p["names_released"]) ? p["names_released"] : []) as {
    name?: unknown;
    kind?: unknown;
  }[];
  // Of a kind not known here: named with the seats, never left out.
  const sources = released.filter((n) => n.kind === "source").map((n) => own(n.name));
  const seats = released.filter((n) => n.kind !== "source").map((n) => own(n.name));
  const its = line(p["line"]);
  // A hub that says whose line it is tells the other side of it; one of 0.4.1 does neither.
  const owner = typeof p["owner"] === "string" && p["owner"] !== "" ? user(p["owner"]) : null;
  if (by !== p["user"]) {
    const who = user(p["user"]);
    return [
      say(owner === null ? "off_line_untold" : "off_line", { user: who, line: its }),
      seats.length === 0 ? say("off_no_seats") : say("off_seats", { names: row(seats) }),
      ...(sources.length === 0 ? [] : [say("off_sources", { names: row(sources) })]),
      say("off_rules"),
      say("off_messages"),
      say("off_stays"),
      say("off_back"),
    ].map((l) => `  ${l}`);
  }
  return [
    owner === null
      ? say("leave_line_only", { line: its })
      : say("leave_line", { user: owner, line: its }),
    ...(seats.length === 0 ? [] : [say("leave_seats", { names: row(seats) })]),
    ...(sources.length === 0 ? [] : [say("leave_sources", { names: row(sources) })]),
    ...(released.length === 0 ? [] : [say("leave_stays", { line: its })]),
    say("leave_messages"),
    owner === null ? say("leave_back") : say("leave_told", { user: owner }),
  ].map((l) => `  ${l}`);
}
