// What `batolin line share` and `batolin device lines` share (4.13): the lines on the cloud this
// device takes part in, and a proposal submitted through cloud.propose, confirmed on the spot on
// a LAN hub when this account confirms it (4.13 "局域网上交了就当场确认"), and waited for.

import { type Client, RequestError } from "../client.ts";
import { type CommandContext, UsageError } from "./command.ts";
import { askInTerminal, confirmHere, inTerminal, tellPending } from "./confirming.ts";
import { viaHub } from "./hub-connection.ts";
import {
  confirmWhere,
  LeftPending,
  type Submitted,
  showable,
  type WaitDeps,
  waitForProposal,
} from "./proposal-wait.ts";
import { note } from "./window-lines.ts";
import type { Language } from "./words/catalogue.ts";
import { confirmWords } from "./words/confirm.ts";
import { linesWords } from "./words/lines.ts";

/** How long a change to this device's lines is waited for after the confirmation. */
const SEEN_TRIES = 80;
const SEEN_EVERY_MS = 250;

/**
 * The lines on the cloud this device takes part in (local.status's cloud.lines, 4.14), and this
 * device's id; refuses a device not joined to a cloud (5.10): bad_request.
 */
export async function cloudLines(
  ctx: CommandContext,
  client: Client,
  language: Language,
): Promise<{ device: string; lines: string[] }> {
  const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
    cloud?: { device_id?: unknown; lines?: unknown } | null;
  };
  const device = status.cloud?.device_id;
  if (typeof device !== "string") {
    throw new RequestError({
      code: "bad_request",
      message: linesWords(language)("not_joined"),
    });
  }
  const lines = status.cloud?.lines;
  return {
    device,
    lines: Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string") : [],
  };
}

/**
 * Waits until this device takes part in `line` (local.status's cloud.lines) and its rules are
 * pulled here (line.list's rules state no longer pending, 5.0): whether that came to pass.
 */
export async function pulledHere(
  ctx: CommandContext,
  client: Client,
  line: string,
  language: Language,
  deps: WaitDeps,
): Promise<boolean> {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let i = 0; i < SEEN_TRIES; i++) {
    if ((await cloudLines(ctx, client, language)).lines.includes(line)) {
      const listed = (await client.request("line.list", {}, { signal: ctx.signal })) as {
        line?: unknown;
        rules?: { state?: unknown };
      }[];
      const entry = Array.isArray(listed) ? listed.find((l) => l?.line === line) : undefined;
      if (entry !== undefined && entry.rules?.state !== "pending") return true;
    }
    await sleep(SEEN_EVERY_MS, ctx.signal);
  }
  return false;
}

/** --timeout's seconds (0, the default: until it is decided). */
export function timeoutOf(values: Record<string, unknown>, language: Language): number {
  const s = values["timeout"] === undefined ? 0 : Number(values["timeout"]);
  if (!Number.isSafeInteger(s) || s < 0) throw new UsageError(linesWords(language)("timeout_form"));
  return s;
}

/**
 * Submits `kind` with `params` through cloud.propose, says how it is confirmed, confirms it here
 * when this account does on a LAN hub (4.13), and waits until it is confirmed (throws otherwise,
 * as rules push). Its id.
 */
export async function proposeAndWait(
  ctx: CommandContext,
  client: Client,
  o: {
    command: string;
    kind: string;
    params: Record<string, unknown>;
    /** line.create: when the name and description shown were last changed (0058). */
    described?: string;
    /** line.create: the person was asked, and it may be carried out with no confirm key (0064). */
    withoutKey?: boolean;
    /** Said before the page to be confirmed, where it is to be all the same. */
    needsKey?: string;
    /** What is said where the hub did not carry it out. */
    notDone?: (reason: string | null) => string;
    /** The line over where to confirm it, whole. */
    toConfirm: string;
    /** The command's: English until it is said in Chinese whole (decision 0054). */
    language: Language;
    /** For the wait's messages ("putting team on the cloud", "team stays this device's own"). */
    what: string;
    unchanged: string;
    values: Record<string, unknown>;
  },
  deps: WaitDeps,
): Promise<string> {
  const say = confirmWords(o.language);
  const timeoutS = timeoutOf(o.values, o.language);
  const submitted = (await viaHub(
    ctx,
    client,
    "cloud.propose",
    {
      kind: o.kind,
      params: o.params,
      ...(o.described === undefined ? {} : { described: o.described }),
      ...(o.withoutKey === true ? { without_key: true } : {}),
    },
    o.language,
  )) as Submitted;
  if (!showable(submitted)) {
    throw new RequestError({
      code: "internal",
      message: say("answer_not_shown"),
    });
  }
  if (submitted.state === "confirmed") return submitted.proposal_id;
  if (submitted.state === "failed") {
    const reason = submitted.reason ?? null;
    throw new RequestError({
      code: "failed",
      message: o.notDone?.(reason) ?? o.unchanged,
      ...(reason === null ? {} : { reason }),
    });
  }
  if (o.withoutKey === true && o.needsKey !== undefined) await note(ctx, o.needsKey);
  await confirmed(ctx, submitted, o, deps);
  await waitForProposal(
    ctx,
    client,
    submitted.proposal_id,
    { language: o.language, what: o.what, unchanged: o.unchanged, ms: timeoutS * 1000 },
    deps,
  );
  return submitted.proposal_id;
}

/** Says how the proposal is confirmed, and confirms it here on a LAN hub; throws LeftPending. */
async function confirmed(
  ctx: CommandContext,
  submitted: Submitted,
  o: {
    command: string;
    kind: string;
    toConfirm: string;
    language: Language;
    values: Record<string, unknown>;
  },
  deps: WaitDeps,
): Promise<void> {
  const say = confirmWords(o.language);
  const file = o.values["passphrase-file"];
  const passphraseFile = typeof file === "string" ? file : undefined;
  const ask =
    deps.ask ?? (inTerminal(ctx) ? (q: string) => askInTerminal(ctx, q, o.language) : null);
  tellPending(ctx, submitted, { ask, passphraseFile }, () =>
    [o.toConfirm, `  ${confirmWhere(submitted, o.language)}`, say("wait_confirmation")].join("\n"),
  );
  // Left pending (by the person, or nothing to confirm it with here): not waited for (4.13).
  const done = await confirmHere(ctx, {
    language: o.language,
    command: o.command,
    submitted,
    kind: o.kind,
    passphraseFile,
    ask,
  });
  if (done === "leave" || done === "left") throw new LeftPending(submitted);
}
