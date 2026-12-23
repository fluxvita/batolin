// `batolin seat add` (4.13 "声明一个席位", decision 0041): a declared seat written into config.json's
// `seats` from options, instead of by hand; checked as a hand-written one is, written the way
// account add writes config.json (the local process's seat.add: backed up, adopted at once).
//
// Defaults: run on_message; cwd this directory; start.argv by host (seat-defaults.ts); the
// prompt one naming the seat. dsh needs --provider and --model (asked in a terminal): batolin does
// not read dsh's configuration to guess (0038). Its profile not there: made once asked (or with
// --yes off a terminal), as start's step does; not made, the seat is declared all the same.
// Sessions may run it (4.13 "接入命令", with --yes); a permission mode that skips the asking, or a
// command after `--`, the local process refuses them.

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { RequestError } from "../../client.ts";
import { resolveHome } from "../../home.ts";
import { BUILTIN_ACCOUNT_ENV } from "../../local/accounts.ts";
import {
  DEFAULT_DSH_PROFILE,
  defaultArgv,
  defaultPrompt,
  isProfileName,
} from "../../local/seat-defaults.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { isSession, refuseSessionDir, SetupRecorder } from "../setup-run.ts";
import { createDshProfile, hasDshProfile } from "./dsh-account.ts";
import { confirm } from "./hook-setup.ts";
import { interactive, readLine } from "./hub.ts";
import { seatTarget } from "./seat-register.ts";

const RUNS = ["on_message", "always", "manual"] as const;

/** When the seat starts, said once it is declared. */
const WHEN: Record<(typeof RUNS)[number], string> = {
  on_message: "it starts when a message arrives for it",
  always: "it starts now, and is started again whenever it ends",
  manual: "it starts when you run batolin seat start",
};

export const seatAdd: Command = {
  name: "seat add",
  summary: "declare a seat in config.json: the host, directory and command it starts with",
  usage:
    "batolin seat add [<line>:]<name> --host <host> [--cwd <directory>] [--run on_message|always|manual] [--prompt <text>|-] [--account <directory>] [--permission-mode <mode>] [--provider <name> --model <name>] [--profile <name>] [--replace] [--yes] [-- <argv>…]",
  options: {
    host: { type: "string" },
    cwd: { type: "string" },
    run: { type: "string" },
    prompt: { type: "string" },
    account: { type: "string" },
    "permission-mode": { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    profile: { type: "string" },
    replace: { type: "boolean" },
    yes: { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    const [target, ...given] = positionals;
    if (target === undefined) throw new UsageError("takes the seat's name, [<line>:]<name>");
    const { line: named, name } = seatTarget(target);
    const host = values["host"];
    if (typeof host !== "string" || host === "")
      throw new UsageError("--host names the seat's host");
    const run = (values["run"] ?? "on_message") as string;
    if (!(RUNS as readonly string[]).includes(run)) {
      throw new UsageError(`--run is one of ${RUNS.join(", ")}`);
    }
    const profile = (values["profile"] as string | undefined) ?? DEFAULT_DSH_PROFILE;
    if (values["profile"] !== undefined && host !== "dsh") {
      throw new UsageError("--profile is for --host dsh");
    }
    if (!isProfileName(profile)) throw new UsageError(`--profile ${profile}: not a profile name`);
    // Who runs it, first: a session's seat has a session's defaults and limits (seat-session.ts).
    const client = await ctx.connect();
    const session = await isSession(ctx, client);
    const yes = values["yes"] === true;
    if (session) {
      if (!yes) throw new UsageError("seat add needs --yes when a session runs it");
      const refused =
        given.length > 0
          ? "a command of its own (after --)"
          : run === "always"
            ? "--run always"
            : values["replace"] === true
              ? "--replace"
              : null;
      if (refused !== null) {
        throw new RequestError({
          code: "not_allowed",
          message: `a session may not declare a seat with ${refused}: run batolin seat add in your own terminal`,
        });
      }
      if (values["account"] !== undefined) {
        refuseSessionDir(resolve(values["account"] as string), "seat add");
      }
    }
    const argv = given.length > 0 ? given : defaultArgv(host, profile, session);
    if (argv === null) {
      throw new UsageError(`${host} has no default command: give it after --`);
    }
    const cwd = resolve((values["cwd"] as string | undefined) ?? process.cwd());
    const prompt =
      values["prompt"] === "-"
        ? (await ctx.readStdin()).trimEnd()
        : ((values["prompt"] as string | undefined) ?? defaultPrompt(name));
    // --account: the host's account variable in start.env (4.15).
    const env: Record<string, string> = {};
    if (values["account"] !== undefined) {
      const variable = BUILTIN_ACCOUNT_ENV[host]?.[0];
      if (variable === undefined) {
        throw new UsageError(
          `${host} has one login, or none batolin knows: --account is not for it`,
        );
      }
      env[variable] = resolve(values["account"] as string);
    }
    // dsh: its provider and model, written by the person (0038), asked for in a terminal.
    const options: Record<string, string> = {};
    if (host === "dsh") {
      for (const k of ["provider", "model"] as const) {
        let v = values[k] as string | undefined;
        if (v === undefined && interactive(ctx)) {
          v = (await readLine(ctx, `The dsh ${k} this seat uses (dsh's own name for it): `)) ?? "";
        }
        if (v === undefined || v === "") {
          throw new UsageError(
            `a dsh seat needs --${k}: batolin does not read dsh's settings to guess`,
          );
        }
        options[k] = v;
      }
    } else if (values["provider"] !== undefined || values["model"] !== undefined) {
      throw new UsageError("--provider and --model are for --host dsh");
    }

    const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      current_line?: string | null;
    };
    const line = named ?? status.current_line ?? "default";
    const start: Record<string, unknown> = {
      argv,
      cwd,
      prompt,
      ...(values["permission-mode"] === undefined
        ? {}
        : { permission_mode: values["permission-mode"] }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
      ...(Object.keys(options).length === 0 ? {} : { options }),
    };
    const seat = { line, name, kind: host, run, start };

    // What changes, then asked once (off a terminal, --yes).
    const config = join(resolveHome(ctx.env), "config.json");
    ctx.stderr.write(
      `${config}: declare ${line}:${name} (${host}, ${run}), in ${cwd}, starting: ${argv.join(" ")}\n`,
    );
    const dshHome =
      env["DSH_HOME"] ?? ctx.env["DSH_HOME"] ?? join(ctx.env["HOME"] || homedir(), ".dsh");
    const makeProfile = host === "dsh" && argv[0] === "dsh" && !hasDshProfile(dshHome, profile);
    if (makeProfile) {
      ctx.stderr.write(
        `and make dsh profile ${profile} in ${dshHome} (dsh --profile ${profile} --from-default-profile sdk)\n`,
      );
    }
    if (!yes) {
      if (!interactive(ctx))
        throw new UsageError("seat add needs --yes when not run in a terminal");
      if (!(await confirm(ctx, "Write it?"))) {
        ctx.stderr.write("batolin: nothing written\n");
        return EXIT.ok;
      }
    }
    const recorder = new SetupRecorder(ctx, client, session, "seat add");
    await recorder.before([config]);
    let r: { changed: boolean; backup: string | null; replaced: boolean };
    try {
      r = (await client.request(
        "seat.add",
        { seat, ...(values["replace"] === true ? { replace: true } : {}) },
        { signal: ctx.signal },
      )) as typeof r;
    } catch (e) {
      await recorder.failed([config], "config.json was not changed");
      throw e;
    }
    let profileProblem: string | null = null;
    if (makeProfile) profileProblem = await createDshProfile(ctx, "dsh", dshHome, profile);
    ctx.emit(
      {
        seat: `${line}:${name}`,
        replaced: r.replaced,
        backup: r.backup,
        ...(makeProfile ? { profile_made: profileProblem === null } : {}),
      },
      () =>
        [
          `${r.replaced ? "declared again" : "declared"} ${line}:${name}: ${WHEN[run as (typeof RUNS)[number]]}${r.backup === null ? "" : ` (config.json as it was: ${r.backup})`}`,
          ...(profileProblem === null
            ? []
            : [
                `dsh profile ${profile} was not made: ${profileProblem}; the seat will not start until it is (dsh --profile ${profile} --from-default-profile sdk, with DSH_HOME=${dshHome})`,
              ]),
        ].join("\n"),
    );
    return profileProblem === null ? EXIT.ok : EXIT.error;
  },
};
