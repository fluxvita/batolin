// What an adapter notes of its host at work (4.14 `host_note`), in words for a person.

import { seen } from "../seen.ts";
import type { Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

export interface HostNoteView {
  note: string;
  batches: number;
}

/** From how many batches in a row that could change no files doctor says so (4.13). */
export const READ_ONLY_BATCHES = 3;

/** In a seat's note (batolin status); a code this command does not know is shown as it is. */
export function hostNote({ note }: HostNoteView, language: Language): string {
  const say = sharedWords(language);
  if (note === "retrying" || note === "read_only_for_now") return say(`host_${note}`);
  return say("host_unknown", { note: seen(note) });
}

/** For doctor: `where`, a seat that is to change files, has not for so many batches. */
export const readOnlyFinding = (where: string, noted: HostNoteView, language: Language): string =>
  sharedWords(language)("host_read_only_long", {
    where,
    batches: String(noted.batches),
    why: hostNote(noted, language),
  });
