// What a person is told of the copy kept before an upgrade (4.13, decision 0066): that it is there,
// after the upgrade (batolin start, doctor); and that it goes too, before a line or an account is
// removed. The hub of the network says whether it has one: it may be on another computer.

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  AFTER_UPGRADE,
  aboutCopies,
  keptUntil,
  missingRoom,
  recordCopy,
} from "../before-upgrade.ts";
import { type Client, RequestError } from "../client.ts";
import { hubDir } from "../hub/lan/control.ts";
import { BEFORE_THIS, restores, typed } from "../hub/lan/go-back.ts";
import { handingOver } from "../hub/lan/handed-over.ts";
import type { CommandContext } from "./command.ts";
import { localTime } from "./person-time.ts";
import { visible } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { goingBackWords } from "./words/going-back.ts";

/**
 * That the hub here is kept as it was, until when and how to go back; null: no copy is there, it is
 * of a version that cannot restore it, or the hub is handed over, or being so (#1226).
 */
export function copyKept(home: string, language: Language): string | null {
  const about = aboutCopies(home).hub;
  if (about === undefined || !restores(about.from) || handed(home)) return null;
  return goingBackWords(language)("kept", {
    ...{ date: localTime(keptUntil(about.at)), from: visible(about.from ?? BEFORE_THIS) },
  });
}

function handed(home: string): boolean {
  try {
    return handingOver(hubDir(home)) !== null;
  } catch {
    // Not to be read: go-back says so itself.
    return false;
  }
}

/** The same, once: null when its person was told. */
export function copyKeptOnce(home: string, language: Language): string | null {
  const about = aboutCopies(home).hub;
  if (about === undefined || about.told === true) return null;
  const said = copyKept(home, language);
  if (said !== null) recordCopy(home, "hub", { ...about, told: true });
  return said;
}

/**
 * Once, where the hub put aside by a going back may be all there is of it (go-back.ts): where it is,
 * and whether to go on with it. Null: nothing of the kind, or there is a hub here.
 */
export function asideLeftOnce(home: string, language: Language): string | null {
  const about = aboutCopies(home, AFTER_UPGRADE).hub;
  const path = join(home, AFTER_UPGRADE, "hub");
  if (about?.left === undefined || about.told === true) return null;
  if (!existsSync(path) || existsSync(join(hubDir(home), "hub.json"))) return null;
  recordCopy(home, "hub", { ...about, told: true }, AFTER_UPGRADE);
  const say = goingBackWords(language);
  const given = { from: visible(about.to || BEFORE_THIS), dir: visible(typed(path)) };
  if (about.left === "unfinished") return say("unfinished", given);
  const where = say("left_aside", given);
  return about.left === "elsewhere" ? where : `${where}${say("left_go_on", { dir: given.dir })}`;
}

/** That the hub did not start, for no copy could be made of it: `why`, what it wrote (copyFailed). */
export function noCopyMade(why: string, language: Language): string {
  const say = goingBackWords(language);
  const missing = missingRoom(why);
  return missing === null
    ? say("copy_failed", { why: visible(why) })
    : say("no_room", { size: String(Math.ceil(missing / 1e6)) });
}

/**
 * That the copy goes with what is about to be removed; null when the hub has none, or does not say:
 * an earlier one keeps none, and to anybody but its administrator it is nothing of theirs.
 */
export async function copyGoesToo(
  ctx: CommandContext,
  client: Client,
  language: Language,
): Promise<string | null> {
  let r: { copy?: { from?: unknown } | null };
  try {
    r = (await client.request(
      "cloud.control",
      { operation: "hub.kept", params: {} },
      { signal: ctx.signal },
    )) as typeof r;
  } catch (err) {
    if (err instanceof RequestError) return null;
    throw err;
  }
  if (r.copy == null) return null;
  const from = typeof r.copy.from === "string" ? r.copy.from : BEFORE_THIS;
  return restores(from) ? goingBackWords(language)("goes_too", { from: visible(from) }) : null;
}
