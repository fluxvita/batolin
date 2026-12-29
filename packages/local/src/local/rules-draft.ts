// rules.pull and rules.push (4.14, 4.13; 5.10 line.rules): on a line on the cloud the rules file
// is only a draft (5.0). rules.pull writes the cloud's current rules into it and records their
// rules version as the draft's base; rules.push submits the draft's text as a `line.rules`
// proposal with that base, signed with the device key on this process's control channel (as
// cloud.propose, which refuses line.rules: rules change only through here, the draft checked).
// Operators only.
//
// The checks before submitting are a guardrail: a program with the device key can submit a
// proposal without them, and the cloud checks everything again (4.14).

import { closeSync, constants, fstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { ConnectionLost } from "../cloud/connection.ts";
import { upstreamIn } from "../cloud/deployment.ts";
import { PullRefused } from "../cloud/sync.ts";
import { checkOwnDir, readOwnFile, replaceOwnFile } from "../files.ts";
import { canonicalize } from "../hub/proposals/jcs.ts";
import { RULES_TEXT_MAX_BYTES, RulesTooLarge, readRulesFile } from "../rules-text.ts";
import {
  joined,
  joinedIn,
  linked,
  operatorOnly,
  type ProposalChannel,
  submitProposal,
} from "./cloud-proposals.ts";
import type { RequestContext, RequestHandler } from "./connections.ts";
import { LINES_DIR, rulesFileOf } from "./line-files.ts";
import type { CachedLine } from "./store/cloud-lines.ts";

/** The longest rules text submitted (4.14, 5.10: 256 KiB, initial value). */

export interface RulesDraftOptions {
  /** The checked data directory (cloud.json, the device key, lines/). */
  home: string;
  /**
   * The hub `line` is on: its control channel, and where the files of the registration there are,
   * whose key signs what is submitted. Null when this local process has no cloud link.
   */
  hub: ((line: string) => { channel: ProposalChannel; dir: string }) | null;
  /** The cache of the cloud's lines (CloudLines). */
  lines: {
    isJoined(line: string): boolean;
    get(line: string): CachedLine | null;
    setDraft(line: string, part: { base?: string; pushed?: string | null }): boolean;
  };
  /** Pulls a line (CloudSync.pull); null without a cloud link. */
  pull: ((line: string) => Promise<void>) | null;
  now?: () => number;
}

/** Why a collaborator's device may not pull or push a line's rules (4.14 rules.pull, push). */
function collaboratorOnly(line: string): string {
  return `you are a collaborator on ${line}: only its owner changes its rules (what you get is a view)`;
}

/** The line named in a request: one taken part in on the cloud, or not_found. */
function lineOf(ctx: RequestContext, o: RulesDraftOptions): string {
  const line = ctx.request.frame["line"];
  if (!isName(line)) throw new ProtocolError("bad_request", "line must be a line name");
  if (line === "default" || !o.lines.isJoined(line)) {
    throw new ProtocolError(
      "not_found",
      `this device does not take part in line ${line} on ${upstreamIn(o.home)}`,
    );
  }
  return line;
}

/**
 * The draft's text, opened as 4.2 says; bad_request when it is missing or over the most a rules
 * text may be (told by its size before it is read).
 */
function readDraft(path: string, where: string): string {
  let text: string | null;
  try {
    text = readRulesFile(path);
  } catch (err) {
    if (err instanceof RulesTooLarge) {
      throw new ProtocolError(
        "bad_request",
        `${where} is over ${RULES_TEXT_MAX_BYTES} bytes, the most a rules text may be`,
      );
    }
    throw err;
  }
  if (text === null) throw new ProtocolError("bad_request", `there is no ${where}`);
  return text;
}

/** The line's directory `lines/<line>/`, made if missing (the data directory itself is checked). */
function rulesDir(home: string, line: string): string {
  for (const dir of [join(home, LINES_DIR), join(home, LINES_DIR, line)]) {
    if (!checkOwnDir(dir)) mkdirSync(dir, { mode: 0o700 });
  }
  return join(home, LINES_DIR, line);
}

export function rulesDraftHandlers(o: RulesDraftOptions): [string, RequestHandler][] {
  const now = o.now ?? Date.now;
  return [
    [
      "rules.pull",
      async (ctx: RequestContext) => {
        operatorOnly(ctx.caller, "rules.pull");
        joined(o.home);
        const line = lineOf(ctx, o);
        if (o.pull === null) {
          throw new ProtocolError(
            "not_found",
            "this local process has no connection to a cloud or a LAN hub",
          );
        }
        try {
          await o.pull(line);
        } catch (err) {
          if (err instanceof ConnectionLost) {
            throw new ProtocolError("offline", `this needs ${upstreamIn(o.home)}: ${err.message}`);
          }
          if (err instanceof PullRefused) {
            throw new ProtocolError("internal", `pulling ${line}: ${err.message}`, {
              cloud_code: err.code,
            });
          }
          throw err;
        }
        const cached = o.lines.get(line);
        if (cached === null) {
          throw new ProtocolError("not_found", `this device no longer takes part in line ${line}`);
        }
        // A collaborator's is only a view: not rules to change (4.14, 6.2). Nothing written.
        if (cached.view === "collaborator") {
          throw new ProtocolError("not_allowed", collaboratorOnly(line));
        }
        if (cached.rulesText === null || cached.rulesVersion === null) {
          throw new ProtocolError(
            "internal",
            `${upstreamIn(o.home)} gave no rules or rules_version for ${line}`,
          );
        }
        const text = `${JSON.stringify(JSON.parse(cached.rulesText), null, 2)}\n`;
        const dir = rulesDir(o.home, line);
        const name = "rules.json";
        // The draft there is kept, one generation (a .bak there before is replaced).
        const before = readOwnFile(join(dir, name));
        let backup: string | null = null;
        if (before !== null && before !== text) {
          replaceOwnFile(dir, `${name}.bak`, before);
          backup = join(dir, `${name}.bak`);
        }
        replaceOwnFile(dir, name, text);
        // A new draft from the cloud's rules: what was submitted before is not what it is based
        // on, and its landing later must not move this draft's base (it would then pass over
        // that change unseen).
        o.lines.setDraft(line, { base: cached.rulesVersion, pushed: null });
        return { rules_version: cached.rulesVersion, backup };
      },
    ],
    [
      "rules.push",
      async (ctx: RequestContext) => {
        operatorOnly(ctx.caller, "rules.push");
        joined(o.home);
        const line = lineOf(ctx, o);
        if (o.lines.get(line)?.view === "collaborator") {
          throw new ProtocolError("not_allowed", collaboratorOnly(line));
        }
        const base = o.lines.get(line)?.draftBase ?? null;
        if (base === null) {
          throw new ProtocolError(
            "bad_request",
            `the draft of ${line} has no base rules version: run batolin rules pull ${line} first`,
          );
        }
        const where = rulesFileOf(line);
        const text = readDraft(join(o.home, where), where);
        // 4.15 on the file alone: cross-file conflicts are this device's own business.
        const checked = validateRules(text, line, where);
        const problems = checked.problems.filter((p) => p.severity === "error");
        if (checked.rules === null || problems.length > 0) {
          throw new ProtocolError("bad_request", `${where} has errors: see batolin rules check`, {
            problems: checked.problems,
          });
        }
        let submitted: { proposal_id: string; confirm_url: string | null };
        const hub = o.hub?.(line) ?? null;
        const { file, key } = joinedIn(hub?.dir ?? o.home);
        try {
          submitted = await submitProposal(
            linked(hub?.channel ?? null),
            file,
            key,
            "line.rules",
            { line, base, rules: text },
            now(),
          );
        } catch (err) {
          // The cloud's not_joined: not_found, as when this device finds it does not take part
          // (4.14 rules.push), passed on as it is or, from a hub of an earlier version, in
          // cloud_code.
          if (
            err instanceof ProtocolError &&
            (err.code === "not_joined" ||
              (err.code === "internal" && err.extra["cloud_code"] === "not_joined"))
          ) {
            throw new ProtocolError("not_found", `this device does not take part in line ${line}`);
          }
          throw err;
        }
        // Once a pull brings these rules (confirmed), the base moves on with them. Rules with no
        // JCS form (a lone surrogate in a string) are not recorded: the base then stays, and a
        // later change is pulled first.
        let pushed: string | null = null;
        try {
          pushed = canonicalize(JSON.parse(text));
        } catch {
          pushed = null;
        }
        o.lines.setDraft(line, { pushed });
        return submitted;
      },
    ],
  ];
}
