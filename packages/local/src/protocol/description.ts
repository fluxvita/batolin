// A seat's name and description (4.14 `title`, `about`, decision 0057): what they may be, judged
// alike where they are written, on the hub, and on the computers they are shown on.

export type DescribedBy = "person" | "session";

/** As the state object has it: null for what is not set. */
export interface Description {
  title: string | null;
  title_by: DescribedBy | null;
  about: string | null;
  about_by: DescribedBy | null;
}

export const NOT_DESCRIBED: Description = {
  title: null,
  title_by: null,
  about: null,
  about_by: null,
};

export const TITLE_MAX = { chars: 64, bytes: 256 };
export const ABOUT_MAX = { chars: 500, bytes: 2048 };

// Control and invisible characters, but for the joiners and the two selectors that emoji and
// Persian are written with (5.1).
const UNSEEN =
  /[[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]--[\u200C\u200D\uFE0E\uFE0F]]/v;

// What shows nothing when there is nothing else: those too, and the empty Braille pattern.
const BLANK = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

/** Why `v` cannot be a seat's (or a line's) `what`, or null when it can. */
export function describeProblem(what: "title" | "about", v: string): string | null {
  const max = what === "title" ? TITLE_MAX : ABOUT_MAX;
  if (BLANK.test(v)) return `${what} is empty: null takes it away`;
  if ([...v].length > max.chars || Buffer.byteLength(v) > max.bytes) {
    return `${what} is at most ${max.chars} characters and ${max.bytes} bytes`;
  }
  return UNSEEN.test(v)
    ? `${what} is one line, without control characters and characters that cannot be seen`
    : null;
}

/**
 * The name and description a report or an answer carries, each only when it is one (5.10): what is
 * not is as if it were not there, and the rest is taken all the same.
 */
export function describedIn(p: Readonly<Record<string, unknown>>): Partial<Description> {
  const out: Partial<Description> = {};
  for (const what of ["title", "about"] as const) {
    const v = p[what];
    if (typeof v !== "string" || describeProblem(what, v) !== null) continue;
    const by = p[`${what}_by`];
    out[what] = v;
    if (by === "person" || by === "session") out[`${what}_by`] = by;
  }
  return out;
}
