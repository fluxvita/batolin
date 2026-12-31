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
import type { CloudFile } from "../../cloud/cloud-file.ts";
import { lookForIt, upstreamForEnv } from "../../cloud/deployment.ts";
import { ownHub } from "../../cloud/own-hub.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { type CloudStatus, resetKey } from "../../cloud/reset-key.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askInTerminal, confirmHere, inTerminal } from "../confirming.ts";
import {
  confirmWhere,
  LeftPending,
  type Submitted,
  showable,
  type WaitDeps,
  waitForProposal,
} from "../proposal-wait.ts";

/** What the command uses that tests replace. */
export type ResetKeyDeps = WaitDeps;

/** The warning `--force` prints whenever the old device is left unrevoked (4.13, 8.2). */
const unrevokedWarning = (upstream: string) =>
  "batolin: WARNING: the old device is not revoked. Until its revocation is confirmed, whoever " +
  `has the old private key can still connect to ${upstream} as this device.`;

export function deviceResetKeyCommand(deps: ResetKeyDeps = {}): Command {
  return {
    name: "device reset-key",
    summary: "replace this device's key, the old device revoked first (then join again)",
    usage: "batolin device reset-key [--force] [--timeout <seconds>] [--passphrase-file <path>]",
    options: {
      force: { type: "boolean" },
      "passphrase-file": { type: "string" },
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
      if (theRegistration(home).cloud.kind === "present") {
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
      const before = theRegistration(home).cloud;
      const own = before.kind === "present" && ownHub(home, before.file) !== null;
      const reset = await resetKey({
        home,
        cloud,
        revoke: async (file) => {
          // Its hub has no such device (#1197): nothing to revoke, and nobody connects as it.
          if (
            force &&
            cloud?.not_known === true &&
            cloud.origin === file.origin &&
            cloud.device_id === file.device_id
          ) {
            ctx.stderr.write(
              `batolin: the hub at ${file.origin} does not know this computer: there is nothing to revoke there\n`,
            );
            return "forced";
          }
          let submitted: Submitted;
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
              ctx.stderr.write(`${unrevokedWarning(upstreamForEnv(ctx.env))}\n`);
              return "forced";
            }
            throw new RequestError({
              // Exit 1 whatever the reason (4.13): a timeout of the local process or the cloud
              // here is not the command's wait running out (exit 3).
              code: err instanceof RequestError && err.code !== "timeout" ? err.code : "offline",
              message: maybe
                ? `${what}. Nothing changed here: ${lookForIt(upstreamForEnv(ctx.env))}, and once ` +
                  "it is confirmed run this again (--force replaces the key without waiting)"
                : `${what}. Nothing changed. If this device is revoked already, or cannot ` +
                  `reach ${upstreamForEnv(ctx.env)}, --force replaces the key without the revocation`,
            });
          }
          if (!showable(submitted)) {
            throw new RequestError({
              code: "internal",
              message: "the local process's answer to cloud.propose cannot be shown",
            });
          }
          ctx.emit({ state: "pending", ...submitted }, () =>
            [
              `To revoke this device (${file.device_id}) on ${file.origin}, confirm at:`,
              `  ${confirmWhere(submitted, "en")}`,
              force
                ? "Not waiting for it (--force)."
                : "Waiting for the confirmation… (the old key stays in use until then)",
            ].join("\n"),
          );
          if (force) {
            ctx.stderr.write(`${unrevokedWarning(upstreamForEnv(ctx.env))}\n`);
            return "forced";
          }
          // On a LAN hub, confirmed right here when this account confirms it (4.13); left
          // pending (by the person, or nothing to confirm it with here): not waited for.
          const done = await confirmHere(ctx, {
            language: "en",
            command: "batolin device reset-key",
            submitted,
            kind: "device.revoke",
            passphraseFile:
              typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined,
            ask: deps.ask ?? (inTerminal(ctx) ? (q) => askInTerminal(ctx, q, "en") : null),
          });
          if (done === "leave" || done === "left") {
            throw new LeftPending(
              submitted,
              "the old key stays in use: once it is confirmed, run this again",
            );
          }
          // A confirmed revocation ends this device's connection (`revoked`, 5.10), after which
          // cloud.proposal can only answer offline: local.status saying this device is revoked
          // is the confirmation then.
          await waitForProposal(
            ctx,
            client as Client,
            submitted.proposal_id,
            {
              language: "en",
              what: "the revocation",
              unchanged: "the old key stays in use",
              ms: timeoutS * 1000,
              confirmedWhenOffline: () => revoked(ctx, client as Client, file),
              timeoutMessage:
                "the revocation is not confirmed yet; nothing changed, the old key stays in use " +
                "(the proposal can still be confirmed; run this again afterwards)",
              expiredMessage:
                `${upstreamForEnv(ctx.env)} cannot be reached, and the time to confirm the revocation is over; nothing ` +
                "changed on this computer, the old key stays in use. If it was confirmed elsewhere in time, run this " +
                "again once connected: the device is then seen revoked",
              offlineTimeoutMessage:
                `${upstreamForEnv(ctx.env)} cannot be reached, so it is not known whether the revocation was ` +
                "confirmed; nothing changed on this computer, the old key stays in use. Run this " +
                "again once connected",
            },
            deps,
          );
          return "confirmed";
        },
      });
      // A LAN hub's device joins again with --lan, at the hub's address (5.11).
      const join = own
        ? // Its own hub was what it left: that one is not what it joins next.
          "--lan <the other hub's address>"
        : reset.mode === "lan"
          ? `--lan ${reset.origin === null ? "<hub address>" : new URL(reset.origin).host}`
          : reset.origin === null
            ? "<cloud address>"
            : reset.origin;
      ctx.emit(
        {
          state: "reset",
          device_id: reset.device_id,
          confirm_key_retired: reset.confirm_key_retired,
        },
        () =>
          [
            `this device's key is replaced: ${reset.device_id}`,
            ...(reset.origin === null ? [] : [`it has left ${reset.origin}`]),
            ...(reset.confirm_key_retired === null
              ? []
              : [
                  `its confirm key went with the old device (kept as ${reset.confirm_key_retired}); joining makes a new one under a new passphrase`,
                ]),
            `join again with: batolin device join ${join}`,
          ].join("\n"),
      );
      return EXIT.ok;
    },
  };
}

export const deviceResetKey: Command = deviceResetKeyCommand();

/** Whether local.status says this device (cloud.json's) is revoked. */
export async function revoked(
  ctx: CommandContext,
  client: Client,
  file: CloudFile,
): Promise<boolean> {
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
