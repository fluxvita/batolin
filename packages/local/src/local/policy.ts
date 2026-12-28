// What the rules (4.15 lines/<line>/rules.json) and the local configuration (4.15
// config.json) say about names. Callers and registration (4.1, 4.2) ask through this
// interface; the rules and the local configuration implement it. Until then DEFAULT_POLICY
// applies: what 4.5 says holds when nothing is written.

/**
 * What the rules (4.15 lines/<line>/rules.json) and the local configuration (4.15 config.json)
 * say about names.
 */
export interface NamePolicy {
  /**
   * 4.1 / 4.15 `names`: may `name` be taken on `line` by temporary registration or by an adapter
   * claim? No `names` key → true; `[]` → false for everything; declared seats → always true
   * (exempt). Prefixes `{"prefix": …}` are matched here.
   */
  nameAllowed(line: string, name: string): boolean;
  /**
   * 4.15 config.json `seats[]` (line + name): is this a declared seat? Declared seats do not go
   * through registration (seat.register → not_allowed), and sessions cannot take them (4.2).
   */
  isDeclared(line: string, name: string): boolean;
  /**
   * 4.2 / 4.15 `manage[].seat`: does this name have admin rights? Sessions cannot take it, and
   * adapters do not claim it by naming convention. v1: always false (a file with `manage` is not
   * used at all).
   */
  hasAdmin(line: string, name: string): boolean;
  /**
   * 4.1 / 4.15 `sources`: is `name` a source of `line`? Decides whether source.register may hand
   * out a credential. No rules file → false (a source not written down can't publish anything).
   */
  sourceListed(line: string, name: string): boolean;
  /** Why no name at all is taken on `line` now (it is being removed, 4.13); null when any may. */
  closed?(line: string): string | null;
  /**
   * Whether `line` was removed from this device and is not there again (4.2 "删过的 line"): a
   * session's name or environment alone does not make it anew.
   */
  removed?(line: string): boolean;
}

/** What is said while `line` is being removed from this device (4.13 "清掉什么", step 1). */
export const removingRefusal = (line: string) =>
  `the line ${line} is being removed from this computer`;

/**
 * `policy` with the lines being removed closed: no name is taken on one, by registration or by an
 * adapter's claim, not a declared seat's either, and no source publishes there.
 */
export function closedWhileRemoving(
  policy: NamePolicy,
  isRemoving: (line: string) => boolean,
  removed: (line: string) => boolean,
): NamePolicy {
  return {
    nameAllowed: (line, name) => !isRemoving(line) && policy.nameAllowed(line, name),
    isDeclared: (line, name) => !isRemoving(line) && policy.isDeclared(line, name),
    hasAdmin: (line, name) => policy.hasAdmin(line, name),
    sourceListed: (line, name) => !isRemoving(line) && policy.sourceListed(line, name),
    removed,
    closed: (line) => (isRemoving(line) ? removingRefusal(line) : (policy.closed?.(line) ?? null)),
  };
}

/** No rules file and no local configuration (4.5's default when nothing is written). */
export const DEFAULT_POLICY: NamePolicy = {
  nameAllowed: () => true,
  isDeclared: () => false,
  hasAdmin: () => false,
  sourceListed: () => false,
};
