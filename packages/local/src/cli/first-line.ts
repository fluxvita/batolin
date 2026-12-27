// A message in one line, as a person tells one from another: its first line, cut short.

import { visible } from "./picker.ts";

const TEXT_MAX = 60;

export function firstLine(body: string | undefined): string {
  const text = visible((body ?? "").trim().split("\n", 1)[0] ?? "");
  const cut = [...text];
  return `"${cut.length > TEXT_MAX ? `${cut.slice(0, TEXT_MAX - 1).join("")}…` : text}"`;
}
