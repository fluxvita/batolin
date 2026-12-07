// `batolin device reset-key` (4.13, 5.10): replaces this device's key. A device that joined a
// cloud is revoked first: a `device.revoke` proposal submitted through the local process
// (cloud.propose), its confirmation address printed, and cloud.proposal polled until the person
// has decided; only once it is confirmed are cloud.json removed and the key replaced
// (cloud/reset-key.ts). Refused, expired, timed out or interrupted: nothing changes and the old
// key stays in use. A device that never joined, or that the cloud has revoked already, has its
// key replaced at once.
//
// `--force` replaces the key without the confirmation, and also when no proposal could be
// submitted; it warns loudly that whoever holds the old key can still connect as this device
// until the revocation is confirmed (8.2).

import { AbortedError, type Client, RequestError } from "../../client.ts";
import { type CloudFile, readCloudFile } from "../../cloud/cloud-file.ts";
import { abortableSleep } from "../../cloud/join.ts";
import { SUBMISSION_MAX_S } from "../../cloud/proofs.ts";
import { type CloudStatus, resetKey } from "../../cloud/reset-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";

/** How often cloud.proposal is asked while the person decides. */
const PROPOSAL_POLL_MS = 2_000;
/** The longest wait between two asks while the local process answers offline. */
const OFFLINE_BACKOFF_MAX_MS = 30_000;
/** Past the proposal's own expiry, how long an offline answer is still waited out. */
const EXPIRY_GRACE_MS = 60_000;

/** What the command uses that tests replace. */
export interface ResetKeyDeps {
  now?: () => number;
  pollMs?: number;
  /** Waits `ms`, or rejects with AbortedError when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The warning `--force` prints whenever the old device is left unrevoked (4.13, 8.2). */
const UNREVOKED =
  "batolin: WARNING: the old device is not revoked. Until its revocation is confirmed, whoever " +
  "has the old private key can still connect to the cloud as this device (8.2).";

export function deviceResetKeyCommand(deps: ResetKeyDeps = {}): Command {
  return {
    name: "device reset-key",
    summary: "replace this device's key, the old device revoked first (then join again)",
    usage: "batolin device reset-key [--force] [--timeout <seconds>]",
    options: {
      force: { type: "boolean" },
      timeout: { type: "string" },
    },
    async run(ctx, { values, positionals }) {
      if (positionals.length > 0) throw new UsageError("takes no arguments");
      const force = values["force"] === true;
      // 0, the default: until the proposal is decided (it expires by itself in 15 minutes).
      const timeoutS = values["timeout"] === undefined ? 0 : Number(values["timeout"]);
      if (!Number.isSafeInteger(timeoutS) || timeoutS < 0) {
        throw new UsageError("--timeout is whole seconds");
      }
      const home = prepareHome(resolveHome(ctx.env)).path;
      // The local process is asked only for a device that joined: one that never did needs no
      // revocation, and needs no local process.
      let client: Client | null = null;
      let unreachable: string | null = null;
      let cloud: CloudStatus | null = null;
      if (readCloudFile(home).kind === "present") {
        try {
          client = await ctx.connect();
          const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
            cloud?: CloudStatus;
          };
          cloud = status.cloud ?? null;
        } catch (err) {
          if (err instanceof AbortedError) throw err;
          unreachable = (err as Error).message;
        }
      }
      const reset = await resetKey({
        home,
        cloud,
        revoke: async (file) => {
          let submitted: { proposal_id: string; confirm_url: string };
          try {
            if (client === null) throw new Error(`the local process: ${unreachable}`);
            submitted = (await client.request(
              "cloud.propose",
              { kind: "device.revoke", params: { device: file.device_id } },
              { signal: ctx.signal },
            )) as typeof submitted;
          } catch (err) {
            if (err instanceof AbortedError) throw err;
            const why = (err as Error).message;
            // offline after the request went out: the proposal may be on the cloud already.
            const maybe = err instanceof RequestError && err.details["sent"] === true;
            const what = maybe
              ? `the revocation of ${file.device_id} may have been submitted already, but no ` +
                `answer came: ${why}`
              : `the revocation of ${file.device_id} could not be submitted: ${why}`;
            if (force) {
              ctx.stderr.write(`batolin: ${what}\n`);
              ctx.stderr.write(`${UNREVOKED}\n`);
              return "forced";
            }
            throw new RequestError({
              // Exit 1 whatever the reason (4.13): a timeout of the local process or the cloud
              // here is not the command's wait running out (exit 3).
              code: err instanceof RequestError && err.code !== "timeout" ? err.code : "offline",
              message: maybe
                ? `${what}. Nothing changed here: look on the cloud's pages, and once it is ` +
                  "confirmed run this again (--force replaces the key without waiting)"
                : `${what}. Nothing changed. If this device is revoked already, or cannot ` +
                  "reach the cloud, --force replaces the key without the revocation",
            });
          }
          if (!printable(submitted.confirm_url) || !printable(submitted.proposal_id)) {
            throw new RequestError({
              code: "internal",
              message: "the local process's answer to cloud.propose cannot be shown",
            });
          }
          ctx.emit({ state: "pending", ...submitted }, () =>
            [
              `To revoke this device (${file.device_id}) on ${file.origin}, confirm at:`,
              `  ${submitted.confirm_url}`,
              force
                ? "Not waiting for it (--force)."
                : "Waiting for the confirmation… (the old key stays in use until then)",
            ].join("\n"),
          );
          if (force) {
            ctx.stderr.write(`${UNREVOKED}\n`);
            return "forced";
          }
          await decided(ctx, client as Client, submitted.proposal_id, file, timeoutS * 1000, deps);
          return "confirmed";
        },
      });
      const join = reset.origin === null ? "<cloud address>" : reset.origin;
      ctx.emit({ state: "reset", device_id: reset.device_id }, () =>
        [
          `this device's key is replaced: ${reset.device_id}`,
          ...(reset.origin === null ? [] : [`it has left ${reset.origin}`]),
          `join again with: batolin device join ${join}`,
        ].join("\n"),
      );
      return EXIT.ok;
    },
  };
}

export const deviceResetKey: Command = deviceResetKeyCommand();

/**
 * Polls cloud.proposal until the proposal is decided. Returns when it is confirmed; throws
 * RequestError: its state (rejected, expired, failed, cancelled) with the reason, timeout, or
 * offline. cloud.proposal only reads, so offline is asked again, the wait doubling up to 30 s;
 * but not past the proposal's own expiry (15 minutes from its submission, and a minute's grace):
 * by then it can no longer be confirmed, and the outcome is all that is unknown.
 *
 * A confirmed revocation ends this device's connection (`revoked`, 5.10), after which
 * cloud.proposal can only answer offline: local.status saying this device is revoked is the
 * confirmation then.
 */
async function decided(
  ctx: CommandContext,
  client: Client,
  id: string,
  file: CloudFile,
  ms: number,
  deps: ResetKeyDeps,
): Promise<void> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? abortableSleep;
  const pollMs = deps.pollMs ?? PROPOSAL_POLL_MS;
  const deadline = ms === 0 ? Number.POSITIVE_INFINITY : now() + ms;
  const expired = now() + SUBMISSION_MAX_S * 1000 + EXPIRY_GRACE_MS;
  let wait = pollMs;
  for (;;) {
    let state = "pending";
    let reason: string | null = null;
    try {
      const r = (await client.request(
        "cloud.proposal",
        { proposal_id: id },
        { signal: ctx.signal },
      )) as { state: string; reason?: string };
      state = r.state;
      // Shown only as a code: the cloud's text is not printed as it is.
      reason = typeof r.reason === "string" && /^[a-z_]+$/.test(r.reason) ? r.reason : null;
      wait = pollMs;
    } catch (err) {
      if (!(err instanceof RequestError && err.code === "offline")) throw err;
      if (await revoked(ctx, client, file)) return;
      if (now() >= expired) {
        throw new RequestError({
          code: "offline",
          message:
            "the cloud cannot be reached and the revocation's proposal has expired; nothing " +
            "changed, the old key stays in use. If it was confirmed meanwhile, run this again " +
            "once connected: the device is then seen revoked",
        });
      }
      wait = Math.min(wait * 2, OFFLINE_BACKOFF_MAX_MS);
    }
    if (state === "confirmed") return;
    if (state !== "pending") {
      throw new RequestError({
        code: state,
        message:
          `the revocation is ${state}${reason === null ? "" : ` (${reason})`}; nothing changed, ` +
          "the old key stays in use",
        ...(reason === null ? {} : { reason }),
      });
    }
    if (now() >= deadline) {
      throw new RequestError({
        code: "timeout",
        message:
          "the revocation is not confirmed yet; nothing changed, the old key stays in use (the " +
          "proposal can still be confirmed; run this again afterwards)",
      });
    }
    // Not past --timeout: the last wait is cut to what is left of it.
    await sleep(Math.max(0, Math.min(wait, deadline - now())), ctx.signal);
  }
}

/** Whether local.status says this device (cloud.json's) is revoked. */
async function revoked(ctx: CommandContext, client: Client, file: CloudFile): Promise<boolean> {
  const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
    cloud?: CloudStatus;
  };
  const c = status.cloud;
  return (
    c !== undefined &&
    c.state === "revoked" &&
    c.origin === file.origin &&
    c.device_id === file.device_id
  );
}

/** Text that can go to a terminal as it is: no whitespace, no control characters. */
function printable(text: unknown): boolean {
  return typeof text === "string" && text !== "" && !/[\s\p{Cc}\p{Cf}]/u.test(text);
}
