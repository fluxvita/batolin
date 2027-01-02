// The invitations of joining with one text that end as the hub takes another certificate (5.11
// "一段话加入", decision record 0063): they have the one there was. Nobody who holds one can be told,
// so the administrator is: before they are asked, and once it is done.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RequestError } from "../client.ts";
import type { AdmissionListed } from "../protocol/admission.ts";
import { BUSY_TIMEOUT_MS } from "../sqlite.ts";
import { visible } from "./picker.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import { endingWords } from "./words/invitations-end.ts";

export type Ending = Pick<AdmissionListed, "name" | "line">;

/** None for a computer of one's own (0069): nobody else holds one. */
const each = (v: unknown): Ending[] =>
  (Array.isArray(v) ? (v as Partial<AdmissionListed>[]) : []).flatMap(({ kind, name, line }) =>
    kind === undefined && typeof name === "string" && typeof line === "string"
      ? [{ name, line }]
      : [],
  );

/**
 * Those of the hub `control` asks: none of one of an earlier batolin, which has no such thing; null
 * when it does not say.
 */
export async function endingOn(
  control: (op: string) => Promise<unknown>,
): Promise<Ending[] | null> {
  try {
    return each(await control("admission.list"));
  } catch (err) {
    return err instanceof RequestError && err.code === "unknown_op" ? [] : null;
  }
}

/**
 * Those of the hub that is stopped in `dir`, good at `now`: none of an earlier batolin's; null
 * where they cannot be read.
 */
export function endingIn(dir: string, now: number): Ending[] | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(join(dir, "control.db"), { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    const has = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'lan_admissions'").get();
    if (has === undefined) return [];
    return each(
      db
        .prepare(
          // ':own': OWN (hub/lan/admissions.ts).
          `SELECT name, line FROM lan_admissions
           WHERE name != ':own' AND ended IS NULL AND expires > ? ORDER BY created`,
        )
        .all(now),
    );
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** What is said of them; nothing when there is none. Null: which they were is not known. */
export function endingSaid(ending: readonly Ending[] | null, language: Language): string[] {
  const say = endingWords(language);
  if (ending === null) return [say("unknown")];
  if (ending.length === 0) return [];
  const names = inARow(
    ending.map((e) => say("one", { name: visible(e.name), line: visible(e.line) })),
    language,
  );
  return [say("ending", { names: ours(names) })];
}
