// Which of a hub's lines this computer has its person's word for (5.0). The hub's list decides
// alone only of a name that is not here: one that is, a line of this computer's own, is taken part
// in as its person asked for it on this computer, or as it was before the registration was made
// anew (a hub joined again, restored or handed over).
//
// Kept in local_settings, by what a hub is known by (cloud-link.ts linkOf): no table of its own, so
// that a release made from an earlier one adds no migration that the next has at another place.
// Written in the caller's transaction where there is one: this begins none.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";

interface Asked {
  link: string;
  line: string;
  /** The proposal it was asked with; null: submitted, and its answer not had. */
  proposal: string | null;
  /** When (Unix ms). */
  at: number;
  /** Confirmed, and not on the hub's list then: the list that has it may come yet. */
  confirmed?: true;
}

interface Kept {
  asked: Asked[];
  /** Taken part in at each as the registration there was made anew, until its next hello. */
  before: { link: string; lines: string[] }[];
  /** On a hub's list and not taken part in, said once. */
  refused: { link: string; line: string }[];
  /** Taken part in by the hub's word alone, and its person not told yet. */
  given: { link: string; line: string }[];
  /** Whose lists were had since this computer is registered there: what each began with is no news. */
  known: string[];
}

const KEY = "lines_asked";
/** One whose proposal is not known is let go after this: no proposal is open so long. */
const UNKNOWN_KEPT_MS = 24 * 3_600_000;

export class AskedLines {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /** Whether `line`, here already, is taken part in as the hub `link` lists it. */
  agreed(link: string, line: string): boolean {
    const k = this.read();
    return (
      k.asked.some((a) => a.link === link && a.line === line) ||
      k.before.some((b) => b.link === link && b.lines.includes(line))
    );
  }

  /** Its person asks for `lines` there, on this computer: before the proposal is submitted. */
  ask(link: string, lines: readonly string[]): void {
    this.change((k) => {
      const at = this.now();
      const others = k.asked.filter((a) => a.link !== link || !lines.includes(a.line));
      k.asked = [...others, ...lines.map((line) => ({ link, line, proposal: null, at }))];
    });
  }

  /** The proposal they were asked with is `proposal`. */
  asked(link: string, lines: readonly string[], proposal: string): void {
    this.change((k) => {
      for (const a of k.asked)
        if (a.link === link && a.proposal === null && lines.includes(a.line)) a.proposal = proposal;
    });
  }

  /** Not submitted after all. */
  unask(link: string, lines: readonly string[]): void {
    this.change((k) => {
      k.asked = k.asked.filter(
        (a) => a.link !== link || a.proposal !== null || !lines.includes(a.line),
      );
    });
  }

  /** `proposal` was confirmed: its lines are on the hub's next list, or asked for no more. */
  confirmed(proposal: string): void {
    this.change((k) => {
      for (const a of k.asked) if (a.proposal === proposal) a.confirmed = true;
    });
  }

  /** `proposal` came to something else than confirmed. */
  ended(proposal: string): void {
    this.change((k) => {
      k.asked = k.asked.filter((a) => a.proposal !== proposal);
    });
  }

  /** The proposals of `link` whose lines are not taken part in yet. */
  open(link: string): string[] {
    const its = this.read().asked.filter((a) => a.link === link);
    return [...new Set(its.flatMap((a) => (a.proposal === null ? [] : [a.proposal])))];
  }

  /**
   * What the list of `link` had that is here and not agreed to, as of now: those of before that
   * are no longer so are forgotten. Returns the ones new to it.
   */
  refuse(link: string, lines: readonly string[]): string[] {
    const had = this.refused(link);
    const added = lines.filter((l) => !had.includes(l));
    if (added.length > 0 || had.length !== lines.length) {
      this.change((k) => {
        const others = k.refused.filter((r) => r.link !== link);
        k.refused = [...others, ...lines.map((line) => ({ link, line }))];
      });
    }
    return added;
  }

  refused(link: string): string[] {
    return this.read()
      .refused.filter((r) => r.link === link)
      .map((r) => r.line);
  }

  /** `lines`, none of them here, are taken part in as `link` lists them, not asked for here. */
  given(link: string, lines: readonly string[]): void {
    this.change((k) => {
      if (!k.known.includes(link)) return;
      k.given.push(...lines.map((line) => ({ link, line })));
    });
  }

  /** Those its person was not told of. */
  notTold(link: string): string[] {
    return this.read()
      .given.filter((g) => g.link === link)
      .map((g) => g.line);
  }

  /** Its person was told of them. */
  told(link: string, lines: readonly string[]): void {
    this.change((k) => {
      k.given = k.given.filter((g) => g.link !== link || !lines.includes(g.line));
    });
  }

  /**
   * Lines taken part in now, or no longer, one by one: what was agreed to of them has been, or is
   * void: no longer taken part in, it is a line of this computer's own from then on.
   */
  settled(link: string | null, lines: readonly string[]): void {
    if (link === null || lines.length === 0) return;
    this.change((k) => {
      k.asked = k.asked.filter((a) => a.link !== link || !lines.includes(a.line));
      for (const b of k.before) {
        if (b.link === link) b.lines = b.lines.filter((l) => !lines.includes(l));
      }
    });
  }

  /**
   * This computer is registered at `link` from now on, where it took part in `lines` until then:
   * they are taken again. Another hub's (`was`) before that: nothing is, there or back at the first.
   * What there is of other registrations stays.
   */
  registered(link: string, was: string | null, lines: readonly string[]): void {
    this.change((k) => {
      const had = k.before.find((b) => b.link === link)?.lines ?? [];
      const its = was === link ? [...new Set([...had, ...lines])].sort() : had;
      k.before = k.before.filter((b) => b.link !== link && b.link !== was);
      if (its.length > 0) k.before.push({ link, lines: its });
      k.known = k.known.filter((l) => l !== link && l !== was);
    });
  }

  /** Its person keeps `line`, which was to be cleared here (line.keep): this computer's own. */
  kept(line: string): void {
    this.change((k) => {
      for (const b of k.before) b.lines = b.lines.filter((l) => l !== line);
    });
  }

  /** Its person left the hub `link`: the lines are this computer's own from now on. */
  left(link: string): void {
    this.change((k) => {
      const others = <T extends { link: string }>(all: T[]) => all.filter((x) => x.link !== link);
      k.before = others(k.before);
      k.known = k.known.filter((l) => l !== link);
      k.asked = others(k.asked);
      k.refused = others(k.refused);
      k.given = others(k.given);
    });
  }

  /** A hello of `link` was taken in: what it did not list of those before is void too. */
  greeted(link: string): void {
    this.change((k) => {
      k.before = k.before.filter((b) => b.link !== link);
      if (!k.known.includes(link)) k.known.push(link);
      const old = this.now() - UNKNOWN_KEPT_MS;
      k.asked = k.asked.filter(
        (a) => a.link !== link || (a.proposal === null ? a.at > old : a.confirmed !== true),
      );
    });
  }

  private read(): Kept {
    const r = this.db.prepare("SELECT value FROM local_settings WHERE key = ?").get(KEY) as
      | { value: string }
      | undefined;
    const v = r === undefined ? null : parseJson(r.value);
    if (v === null || !v.ok) return { asked: [], before: [], refused: [], given: [], known: [] };
    const kept = v.value as unknown as Kept;
    // One of each at most, or null, as batolin 0.5.1 to 0.6 wrote them.
    const each = <T>(x: T[] | T | null): T[] => (x === null ? [] : Array.isArray(x) ? x : [x]);
    return { ...kept, before: each(kept.before), known: each(kept.known) };
  }

  /** Written only when it changed: this is asked at every connection. */
  private change(fn: (k: Kept) => void): void {
    const k = this.read();
    const was = JSON.stringify(k);
    fn(k);
    const is = JSON.stringify(k);
    if (is === was) return;
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(KEY, is);
  }
}
