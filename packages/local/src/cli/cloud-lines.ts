// What `batolin line share` and `batolin device lines` share (4.13): the lines on the cloud this
// device takes part in, and a proposal submitted through cloud.propose, confirmed on the spot on
// a LAN hub when this account confirms it (4.13 "局域网上交了就当场确认"), and waited for.

import { type Client, RequestError } from "../client.ts";
import { type CommandContext, UsageError } from "./command.ts";
import { askInTerminal, confirmHere, inTerminal } from "./confirming.ts";
import {
  confirmWhere,
  LeftPending,
  type Submitted,
  showable,
  type WaitDeps,
  waitForProposal,
} from "./proposal-wait.ts";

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
): Promise<{ device: string; lines: string[] }> {
  const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
    cloud?: { device_id?: unknown; lines?: unknown } | null;
  };
  const device = status.cloud?.device_id;
  if (typeof device !== "string") {
    throw new RequestError({
      code: "bad_request",
      message: "this device has not joined a cloud or a LAN hub: batolin device join first",
    });
  }
  const lines = status.cloud?.lines;
  return {
    device,
    lines: Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string") : [],
  };
}

/** Waits until `seen` holds of this device's lines (local.status's cloud.lines); whether it did. */
export async function linesBecome(
  ctx: CommandContext,
  client: Client,
  seen: (lines: string[]) => boolean,
  deps: WaitDeps,
): Promise<boolean> {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let i = 0; i < SEEN_TRIES; i++) {
    if (seen((await cloudLines(ctx, client)).lines)) return true;
    await sleep(SEEN_EVERY_MS, ctx.signal);
  }
  return false;
}

/**
 * Waits until this device takes part in `line` (local.status's cloud.lines) and its rules are
 * pulled here (line.list's rules state no longer pending, 5.0): whether that came to pass.
 */
export async function pulledHere(
  ctx: CommandContext,
  client: Client,
  line: string,
  deps: WaitDeps,
): Promise<boolean> {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let i = 0; i < SEEN_TRIES; i++) {
    if ((await cloudLines(ctx, client)).lines.includes(line)) {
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
export function timeoutOf(values: Record<string, unknown>): number {
  const s = values["timeout"] === undefined ? 0 : Number(values["timeout"]);
  if (!Number.isSafeInteger(s) || s < 0) throw new UsageError("--timeout is whole seconds");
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
    /** What it does, after "To …, confirm at:" ("put team on the cloud"). */
    doing: string;
    /** For the wait's messages ("putting team on the cloud", "team stays this device's own"). */
    what: string;
    unchanged: string;
    values: Record<string, unknown>;
  },
  deps: WaitDeps,
): Promise<string> {
  const timeoutS = timeoutOf(o.values);
  const submitted = (await client.request(
    "cloud.propose",
    { kind: o.kind, params: o.params },
    { signal: ctx.signal },
  )) as Submitted;
  if (!showable(submitted)) {
    throw new RequestError({
      code: "internal",
      message: "the local process's answer to cloud.propose cannot be shown",
    });
  }
  ctx.emit({ state: "pending", ...submitted }, () =>
    [
      `To ${o.doing}, confirm at:`,
      `  ${confirmWhere(submitted)}`,
      "Waiting for the confirmation… (nothing changes until then)",
    ].join("\n"),
  );
  const file = o.values["passphrase-file"];
  // Left pending (by the person, or nothing to confirm it with here): not waited for (4.13).
  const done = await confirmHere(ctx, {
    command: o.command,
    submitted,
    kind: o.kind,
    passphraseFile: typeof file === "string" ? file : undefined,
    ask: deps.ask ?? (inTerminal(ctx) ? (q) => askInTerminal(ctx, q) : null),
  });
  if (done === "leave" || done === "left") throw new LeftPending(submitted);
  await waitForProposal(
    ctx,
    client,
    submitted.proposal_id,
    { what: o.what, unchanged: o.unchanged, ms: timeoutS * 1000 },
    deps,
  );
  return submitted.proposal_id;
}
