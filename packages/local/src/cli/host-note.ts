// What an adapter notes of its host at work (4.14 `host_note`), in words for a person.

import { seen } from "../seen.ts";

export interface HostNoteView {
  note: string;
  batches: number;
}

/** From how many batches in a row that could change no files doctor says so (4.13). */
export const READ_ONLY_BATCHES = 3;

const NOTES: Readonly<Record<string, string>> = {
  retrying: "the model's service does not answer; it tries again by itself",
  read_only_for_now:
    "runs read-only for now: its directory is too large to be checked in time. If it stays so, give it a smaller one (start.cwd)",
};

/** In a seat's note (batolin status); a code this command does not know is shown as it is. */
export const hostNote = ({ note }: HostNoteView): string =>
  Object.hasOwn(NOTES, note) ? (NOTES[note] as string) : `its host: ${seen(note)}`;
