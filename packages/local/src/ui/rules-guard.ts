// batolin ui's look at a rules text not saved yet (4.13 "页面的接口", decision record 0034):
// rules.check with {line, text, base_hash} says what it would widen, against the version the page
// read, by the confirm page's own comparison (5.10, rules-diff.ts); and rules.write from the page
// is let through only when what it widens at once was shown: it carries the widens_sha256 a
// rules.check gave for the very same base, text and lines (else widens_unseen, nothing written).
// A draft (a line on the cloud) takes no effect here: its confirm page shows the same.
//
// A guardrail against a page that forgets to ask, not a boundary: an editor does not pass here.

import { createHash } from "node:crypto";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  EMPTY_DIRECTORY,
  type Problem,
  RULES_TEXT_MAX_BYTES,
  type SeatDirectory,
  validateRules,
} from "@fluxvita/batolin-protocol/rules.ts";
import { rulesChangeLines } from "../cli/confirm-page.ts";
import type { Language } from "../cli/language.ts";
import { rulesWords } from "../cli/words/rules.ts";
import { RequestError } from "../client.ts";
import { canonicalize } from "../hub/proposals/jcs.ts";

/** What rules.check answers for a text (4.13); the last four null when it is not ok. */
export interface RulesJudged {
  ok: boolean;
  problems: Problem[];
  widens: string[] | null;
  lines: string[] | null;
  takes_effect: boolean | null;
  widens_sha256: string | null;
}

export interface RulesGuardOptions {
  /** A request to the local process, as the page's operator. */
  ask: (op: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Whether config.json declares the seat (a source may not take its name, 4.15). */
  isDeclared: (line: string, name: string) => boolean;
  /** Language for widening diff lines (locked for the UI process so widens_sha256 stays stable). */
  language?: Language;
}

/** The rules nobody wrote (4.15 "不写时"): every key left out. */
const DEFAULTS = JSON.stringify({ version: 1 });

const bad = (message: string) => new RequestError({ code: "bad_request", message });

export class RulesGuard {
  private readonly o: RulesGuardOptions;
  private readonly language: Language;

  constructor(o: RulesGuardOptions) {
    this.o = o;
    this.language = o.language ?? "en";
  }

  /** Whether rules.check's params ask about a text: all three of them, or none (4.13). */
  static asks(params: Record<string, unknown>): boolean {
    const given = ["line", "text", "base_hash"].filter((k) => params[k] !== undefined);
    if (given.length !== 0 && given.length !== 3) {
      throw bad("rules.check takes line, text and base_hash together, or none of them");
    }
    return given.length === 3;
  }

  async check(params: Record<string, unknown>): Promise<RulesJudged> {
    const { line, text, base_hash: base } = params;
    if (!isName(line)) throw bad("line must be a line name");
    if (typeof text !== "string" || Buffer.byteLength(text) > RULES_TEXT_MAX_BYTES) {
      throw bad(`text must be a string of at most ${RULES_TEXT_MAX_BYTES} bytes`);
    }
    if (base !== null && (typeof base !== "string" || !/^[0-9a-f]{64}$/.test(base))) {
      throw bad("base_hash must be the hash rules.read gave, or null when there is no file");
    }
    const listed = (await this.o.ask("line.list", {})) as { line: string; joined?: boolean }[];
    const here = listed.find((l) => l.line === line);
    const joined = here?.joined === true;
    const problems = this.problems(line, text, joined);
    const none = { widens: null, lines: null, takes_effect: null, widens_sha256: null };
    if (problems.some((p) => p.severity === "error")) return { ok: false, problems, ...none };
    const previous = await this.previous(line, base, here !== undefined, joined);
    const { widens, lines } =
      previous === null
        ? { widens: [rulesWords(this.language)("nothing_in_effect")], lines: [] }
        : rulesChangeLines(previous, text, this.language);
    return {
      ok: true,
      problems,
      widens,
      lines,
      takes_effect: !joined,
      widens_sha256: widens.length === 0 ? null : widensHash(line, base, text, widens),
    };
  }

  /** rules.write from the page: judged again here, then the local process's own. */
  async write(params: Record<string, unknown>): Promise<unknown> {
    const { widens_sha256: seen, ...rest } = params;
    const judged = await this.check(rest);
    if (!judged.ok) {
      throw new RequestError({
        code: "bad_request",
        message: "the rules are not valid: nothing written (rules.check says what is wrong)",
      });
    }
    if (judged.takes_effect && judged.widens_sha256 !== null && judged.widens_sha256 !== seen) {
      throw new RequestError({
        code: "widens_unseen",
        message: "these rules may give more than before, at once: show what, then save again",
        widens: judged.widens,
        widens_sha256: judged.widens_sha256,
      });
    }
    return this.o.ask("rules.write", rest);
  }

  /**
   * The rules text to compare with: the file as the page read it (file_changed when it is no
   * longer that), when it is the one in effect, or a draft (what is saved then). Else the rules
   * in effect (rules.show: the defaults, or the last good version, which stays in effect when its
   * file is broken or gone); null when none are.
   */
  private async previous(
    line: string,
    base: string | null,
    exists: boolean,
    joined: boolean,
  ): Promise<string | null> {
    if (!exists) {
      // Not made yet: the defaults, as line.init would write them.
      if (base !== null) throw changed(line);
      return DEFAULTS;
    }
    const file = (await this.o.ask("rules.read", { line })) as {
      text: string | null;
      hash: string | null;
      state: string;
    };
    if (file.hash !== base) throw changed(line);
    const valid = file.text !== null && file.state === "valid";
    if (valid && joined) return file.text;
    const shown = (await this.o.ask("rules.show", { line })) as Shown;
    if (valid && shown.source === "file") return file.text;
    return shown.rules === null ? null : JSON.stringify(asWritten(shown));
  }

  /** `text`'s problems as `line`'s rules file (4.15), as the local process would find them. */
  private problems(line: string, text: string, joined: boolean): Problem[] {
    const file = `lines/${line}/rules.json`;
    const directory: SeatDirectory = { ...EMPTY_DIRECTORY, isDeclared: this.o.isDeclared };
    return validateRules(text, line, file, directory, { localOnly: !joined }).problems;
  }
}

/** rules.show's result, what is looked at here (4.14). */
interface Shown {
  source: string;
  rules: Record<string, unknown> | null;
  defaulted: { path: string; written: boolean }[];
}

/**
 * The rules without the initial limits rules.show writes in (`defaulted`, written): left out
 * they mean the same, and a text that leaves them out too would seem to remove each.
 */
function asWritten({ rules, defaulted }: Shown): Record<string, unknown> {
  const limits = { ...((rules?.["limits"] ?? {}) as Record<string, unknown>) };
  for (const d of defaulted) {
    const m = /^\/limits\/([a-z_]+)$/.exec(d.path);
    if (d.written && m !== null) delete limits[m[1] as string];
  }
  return { ...rules, limits };
}

const changed = (line: string) =>
  new RequestError({
    code: "file_changed",
    message: `the rules file of ${line} changed since it was read: read it again`,
  });

/** What the person saw, bound to what it was about (4.13 `widens_sha256`). */
export function widensHash(
  line: string,
  base: string | null,
  text: string,
  widens: string[],
): string {
  const text_sha256 = createHash("sha256").update(text).digest("hex");
  return createHash("sha256")
    .update(canonicalize({ line, base_hash: base, text_sha256, widens }))
    .digest("base64url");
}
