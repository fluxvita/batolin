// What `batolin guide` shows a person in their terminal (4.13 "guide 按宿主给"; decisions 0054, 0056):
// one page of what they do most, or how to use one host. A session reads guide.ts's text instead.

import { GUIDE_PARTS } from "./guide-parts.ts";
import type { Language } from "./language.ts";
import { guideWords } from "./words/guide.ts";

/** The page for a person: of `host`, or the one of what they do most. */
export function guidePage(language: Language, host: string | null): string {
  const say = guideWords(language);
  const person = host === null ? undefined : GUIDE_PARTS[host]?.person;
  const first = say("for_session", { more: person === undefined ? "" : ` --host ${host}` });
  const page = person === undefined ? say("page") : language === "zh" ? person.zh[1] : person.en;
  return `${first}\n\n${page}\n`;
}
