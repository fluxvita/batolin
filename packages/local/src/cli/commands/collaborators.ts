// The collaborators' commands (4.13; 6.1): `invite create`, `collaborator ls`, `collaborator rm`,
// `line leave`. Operators only, also told so before connecting (4.13 "命令行自己判断调用方"); not in
// batolin guide. A guardrail, as 4.2's: what stops these proposals is the person confirming on
// the cloud's page with a passkey (5.1) and the cloud's checks (5.10), the boundary.
//
// `invite create` and `collaborator rm` (and `line leave`, which is collaborator rm of oneself)
// submit a proposal through cloud.propose and wait for it as `rules push` does. The invitation's
// link is shown only on the page after confirming: the command line never gets it (5.10).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { isStableUser } from "@fluxvita/batolin-protocol/rules.ts";
import { type Client, RequestError } from "../../client.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { table } from "../../render.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { lanDevice } from "../confirming.ts";
import { viaHub } from "../hub-connection.ts";
import {
  confirmWhere,
  type Submitted,
  showable,
  type WaitDeps,
  waitForProposal,
} from "../proposal-wait.ts";
import { type Language, ours } from "../words/catalogue.ts";
import { confirmWords } from "../words/confirm.ts";
import { personWords } from "../words/person.ts";
import { operator } from "./account.ts";
import { inviteOnLan } from "./invites.ts";

/** An invitation's validity, in seconds (5.10 invite.create `expires_in`). */
const EXPIRES_MIN_S = 3600;
const EXPIRES_MAX_S = 30 * 24 * 3600;
/** The cloud's page's default, used when --expires is not given (4.13). */
const EXPIRES_DEFAULT_S = 7 * 24 * 3600;

/** --expires as seconds: a whole number and h or d (4.13); a usage error otherwise. */
export function expiresIn(text: string | undefined, language: Language): number {
  if (text === undefined) return EXPIRES_DEFAULT_S;
  const m = /^([1-9][0-9]{0,5})([hd])$/.exec(text);
  const s = m === null ? Number.NaN : Number(m[1]) * (m[2] === "h" ? 3600 : 24 * 3600);
  if (!(s >= EXPIRES_MIN_S && s <= EXPIRES_MAX_S)) {
    throw new UsageError(personWords(language)("expires_form"));
  }
  return s;
}

/** --timeout as ms (0: until it is decided). */
function timeoutMs(value: unknown, language: Language = "en"): number {
  const s = value === undefined ? 0 : Number(value);
  if (!Number.isSafeInteger(s) || s < 0) {
    throw new UsageError(personWords(language)("timeout_form"));
  }
  return s * 1000;
}

function lineArg(positionals: readonly string[], i: number, language: Language = "en"): string {
  const line = positionals[i];
  if (line === undefined || !isName(line)) {
    throw new UsageError(personWords(language)("a_line"));
  }
  return line;
}

/**
 * Submits a proposal of `kind` (cloud.propose), says where to confirm it, and waits for it
 * (4.13, as rules push); `--json` as device reset-key's: pending, then confirmed.
 */
async function proposeAndWait(
  ctx: CommandContext,
  client: Client,
  o: {
    kind: string;
    params: Record<string, unknown>;
    asked: string;
    what: string;
    unchanged: string;
    ms: number;
    done: string;
  },
  deps: WaitDeps,
  /** What is asked and refused, and the result: English until a command is said in Chinese whole. */
  language: Language = "en",
  out: Language = "en",
): Promise<number> {
  const result = personWords(out);
  const submitted = (await viaHub(
    ctx,
    client,
    "cloud.propose",
    {
      kind: o.kind,
      params: o.params,
    },
    language,
  )) as Submitted;
  if (!showable(submitted)) {
    throw new RequestError({
      code: "internal",
      message: confirmWords(language)("answer_not_shown"),
    });
  }
  ctx.emit({ state: "pending", ...submitted }, () =>
    [
      result("confirm_at", { asked: ours(o.asked) }),
      `  ${confirmWhere(submitted, out)}`,
      result("waiting"),
    ].join("\n"),
  );
  await waitForProposal(
    ctx,
    client,
    submitted.proposal_id,
    { language, what: o.what, unchanged: o.unchanged, ms: o.ms },
    deps,
  );
  ctx.emit({ state: "confirmed", proposal_id: submitted.proposal_id }, () => o.done);
  return EXIT.ok;
}

export function inviteCreateCommand(deps: WaitDeps = {}): Command {
  return {
    name: "invite create",
    summary: "invite another person to a line of yours",
    usage:
      "batolin invite create <line> --to <name> [--prefix <prefix>] [--expires <12h|7d>] [--open <seat or prefix*>]... [--wake] [--passphrase-file <file>]   (on a LAN hub)\n" +
      "       batolin invite create <line> --prefix <prefix> [--bind <user>] [--expires <12h|7d>] [--timeout <seconds>]   (on a public deployment, confirmed on its page)",
    options: {
      to: { type: "string" },
      "passphrase-file": { type: "string" },
      open: { type: "string", multiple: true },
      wake: { type: "boolean" },
      prefix: { type: "string" },
      bind: { type: "string" },
      expires: { type: "string" },
      timeout: { type: "string" },
    },
    chinese: true,
    async run(ctx, { values, positionals }) {
      const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
      const [say, result] = [personWords(language), personWords(out)];
      if (positionals.length !== 1) throw new UsageError(say("one_line"));
      const line = lineArg(positionals, 0, language);
      const { cloud } = theRegistration(prepareHome(resolveHome(ctx.env)).path);
      if (cloud.kind === "present" && cloud.file.mode === "lan") {
        const expires = expiresIn(values["expires"] as string | undefined, language);
        await lanDevice(ctx, "batolin invite create", language);
        return inviteOnLan(ctx, line, values, expires);
      }
      for (const name of ["to", "open", "wake", "passphrase-file"]) {
        if (values[name] === undefined) continue;
        throw new UsageError(
          name === "to" ? say("lan_only_to") : say("lan_only", { option: name }),
        );
      }
      const prefix = values["prefix"] as string | undefined;
      if (prefix === undefined || !isName(prefix)) {
        throw new UsageError(say("prefix_required"));
      }
      const bind = values["bind"] as string | undefined;
      if (bind !== undefined && !isStableUser(bind)) {
        throw new UsageError(say("bind_form"));
      }
      const expires = expiresIn(values["expires"] as string | undefined, language);
      const ms = timeoutMs(values["timeout"], language);
      const client = await operator(ctx, "invite create");
      return proposeAndWait(
        ctx,
        client,
        {
          kind: "invite.create",
          params: { line, prefix, bind: bind ?? null, expires_in: expires },
          // Only the identifier as given: the name is the confirmation page's (bind_shown).
          asked:
            bind === undefined
              ? result("cloud_asked", { line, prefix })
              : result("cloud_asked_bound", { line, prefix, user: bind }),
          what: say("the_invitation"),
          unchanged: say("cloud_unchanged"),
          ms,
          done: result("cloud_done"),
        },
        deps,
        language,
        out,
      );
    },
  };
}

export const inviteCreate: Command = inviteCreateCommand();

/** collaborator.list's answer (4.14). */
interface CollaboratorList {
  line: string;
  view: "owner" | "collaborator";
  owner: string | null;
  self: string | null;
  collaborators: { user: string; name: string; prefix: string }[];
  stale: boolean;
}

async function list(ctx: CommandContext, client: Client, line?: string): Promise<CollaboratorList> {
  return (await client.request("collaborator.list", line === undefined ? {} : { line }, {
    signal: ctx.signal,
  })) as CollaboratorList;
}

export const collaboratorLs: Command = {
  name: "collaborator ls",
  summary: "list a line's collaborators (all of them for its owner, yourself for a collaborator)",
  usage: "batolin collaborator ls [<line>]",
  async run(ctx, { positionals }) {
    if (positionals.length > 1) throw new UsageError("takes at most one line");
    const line = positionals.length === 1 ? lineArg(positionals, 0) : undefined;
    const client = await operator(ctx, "collaborator ls");
    const r = await list(ctx, client, line);
    if (r.stale && !ctx.json) {
      ctx.stderr.write(
        "batolin: warning: the cloud cannot be reached: the list may be out of date\n",
      );
    }
    ctx.emit(r, () =>
      r.collaborators.length === 0
        ? `${r.line} has no collaborators`
        : table(
            ["NAME", "USER", "PREFIX"],
            r.collaborators.map((c) => [c.name, c.user, c.prefix]),
          ),
    );
    return EXIT.ok;
  },
};

export function collaboratorRmCommand(deps: WaitDeps = {}): Command {
  return {
    name: "collaborator rm",
    summary: "remove a collaborator from a line on the cloud (confirmed on the cloud's page)",
    usage: "batolin collaborator rm <line> <user> [--timeout <seconds>]",
    options: { timeout: { type: "string" } },
    async run(ctx, { values, positionals }) {
      if (positionals.length !== 2) throw new UsageError("takes a line and a user");
      const line = lineArg(positionals, 0);
      const user = positionals[1] as string;
      if (!isStableUser(user)) {
        throw new UsageError("the user is a stable user identifier, <provider id>:<account>");
      }
      const ms = timeoutMs(values["timeout"]);
      const client = await operator(ctx, "collaborator rm");
      return proposeAndWait(
        ctx,
        client,
        removal(line, user, ms, `${user} is removed from ${line}`),
        deps,
      );
    },
  };
}

export const collaboratorRm: Command = collaboratorRmCommand();

export function lineLeaveCommand(deps: WaitDeps = {}): Command {
  return {
    name: "line leave",
    summary: "leave a line on the cloud you are a collaborator on (confirmed on the cloud's page)",
    usage: "batolin line leave <line> [--timeout <seconds>]",
    options: { timeout: { type: "string" } },
    async run(ctx, { values, positionals }) {
      if (positionals.length !== 1) throw new UsageError("takes one line");
      const line = lineArg(positionals, 0);
      const ms = timeoutMs(values["timeout"]);
      const client = await operator(ctx, "line leave");
      const r = await list(ctx, client, line);
      // Judged on the cache: not when it may be out of date (the proposal needs the cloud too).
      if (r.stale) {
        throw new RequestError({
          code: "offline",
          message: "the cloud cannot be reached: connect first, then leave",
        });
      }
      if (r.view === "owner") {
        throw new RequestError({
          code: "bad_request",
          message: `you own ${line}: its owner cannot leave it`,
        });
      }
      if (r.self === null) {
        throw new RequestError({
          code: "offline",
          message: "this device's user is not known yet: connect to the cloud first",
        });
      }
      // This device's user comes with hello, the line's list with its pull: until the pull, the
      // list may be another user's view (a collaborator's lists only itself, 5.10).
      if (!r.collaborators.some((c) => c.user === r.self)) {
        throw new RequestError({
          code: "offline",
          message: `the list of ${line} is not updated yet for this device's user: try again shortly`,
        });
      }
      // Once it is done, this device is out of the line; proposal.get still answers (5.10).
      return proposeAndWait(ctx, client, removal(line, r.self, ms, `you have left ${line}`), deps);
    },
  };
}

export const lineLeave: Command = lineLeaveCommand();

/** What collaborator rm and line leave submit (5.10 collaborator.remove: {line, user}). */
function removal(line: string, user: string, ms: number, done: string) {
  return {
    kind: "collaborator.remove",
    params: { line, user },
    asked: `To remove ${user} from ${line}`,
    what: "the removal",
    unchanged: `${user} stays a collaborator`,
    ms,
    done,
  };
}
