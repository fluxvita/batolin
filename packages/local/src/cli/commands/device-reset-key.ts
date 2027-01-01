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
import { upstreamForEnv } from "../../cloud/deployment.ts";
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
  shownUpstream,
  type WaitDeps,
  waitForProposal,
} from "../proposal-wait.ts";
import { ours } from "../words/catalogue.ts";
import { resetKeyWords } from "../words/reset-key.ts";

/** What the command uses that tests replace. */
export type ResetKeyDeps = WaitDeps;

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
    chinese: true,
    async run(ctx, { values, positionals }) {
      const language = await ctx.language("stderr");
      const say = resetKeyWords(language);
      const stdout = await ctx.language("stdout");
      const out = resetKeyWords(stdout);
      if (positionals.length > 0) throw new UsageError(say("no_arguments"));
      const upstream = upstreamForEnv(ctx.env);
      const at = ours(shownUpstream(upstream, language));
      // The warning `--force` prints whenever the old key is left unrevoked (4.13, 8.2).
      const warn = () => ctx.stderr.write(`${say("unrevoked", { at })}\n`);
      const force = values["force"] === true;
      // 0, the default: until the proposal is decided (it expires by itself in 15 minutes).
      const timeoutS = values["timeout"] === undefined ? 0 : Number(values["timeout"]);
      if (!Number.isSafeInteger(timeoutS) || timeoutS < 0) {
        throw new UsageError(say("timeout_form"));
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
            ctx.stderr.write(`${say("not_known")}\n`);
            return "forced";
          }
          let submitted: Submitted;
          try {
            if (client === null) throw new Error(say("no_local", { why: String(unreachable) }));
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
            const id = file.device_id;
            const what = say(maybe ? "maybe_submitted" : "not_submitted", { id, why });
            if (force) {
              ctx.stderr.write(`batolin: ${what}\n`);
              warn();
              return "forced";
            }
            const look = upstream === "the hub" ? "look_hub" : "look_cloud";
            throw new RequestError({
              // Exit 1 whatever the reason (4.13): a timeout of the local process or the cloud
              // here is not the command's wait running out (exit 3).
              code: err instanceof RequestError && err.code !== "timeout" ? err.code : "offline",
              message: maybe
                ? say(look, { what: ours(what) })
                : say("not_submitted_then", { what: ours(what), at }),
            });
          }
          if (!showable(submitted)) {
            throw new RequestError({
              code: "internal",
              message: say("not_shown"),
            });
          }
          ctx.emit({ state: "pending", ...submitted }, () =>
            [
              out(force ? "confirm_at_forced" : "confirm_at", {
                ...{ origin: file.origin, id: file.device_id },
              }),
              `  ${confirmWhere(submitted, stdout)}`,
              out(force ? "not_waiting" : "waiting"),
            ].join("\n"),
          );
          if (force) {
            warn();
            return "forced";
          }
          // On a LAN hub, confirmed right here when this account confirms it (4.13); left
          // pending (by the person, or nothing to confirm it with here): not waited for.
          const done = await confirmHere(ctx, {
            language,
            command: "batolin device reset-key",
            submitted,
            kind: "device.revoke",
            passphraseFile:
              typeof values["passphrase-file"] === "string" ? values["passphrase-file"] : undefined,
            ask: deps.ask ?? (inTerminal(ctx) ? (q) => askInTerminal(ctx, q, language) : null),
          });
          if (done === "leave" || done === "left") {
            throw new LeftPending(submitted, say("stays_then"));
          }
          // A confirmed revocation ends this device's connection (`revoked`, 5.10), after which
          // cloud.proposal can only answer offline: local.status saying this device is revoked
          // is the confirmation then.
          await waitForProposal(
            ctx,
            client as Client,
            submitted.proposal_id,
            {
              ...{ language, what: say("revocation"), unchanged: say("stays") },
              ms: timeoutS * 1000,
              confirmedWhenOffline: () => revoked(ctx, client as Client, file),
              timeoutMessage: say("not_yet"),
              expiredMessage: say("too_late", { at }),
              offlineTimeoutMessage: say("unknown", { at }),
            },
            deps,
          );
          return "confirmed";
        },
      });
      // A LAN hub's device joins again with --lan, at the hub's address (5.11).
      const join = own
        ? // Its own hub was what it left: that one is not what it joins next.
          out("other_address")
        : reset.mode === "lan"
          ? reset.origin === null
            ? out("hub_address")
            : `--lan ${new URL(reset.origin).host}`
          : reset.origin === null
            ? out("cloud_address")
            : reset.origin;
      ctx.emit(
        {
          state: "reset",
          device_id: reset.device_id,
          confirm_key_retired: reset.confirm_key_retired,
        },
        () =>
          [
            out("replaced", { id: reset.device_id }),
            ...(reset.origin === null ? [] : [out("left", { origin: reset.origin })]),
            ...(reset.confirm_key_retired === null
              ? []
              : [out("retired", { path: reset.confirm_key_retired })]),
            out("join", { where: join }),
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
