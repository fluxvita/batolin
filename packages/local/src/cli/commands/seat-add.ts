// `batolin seat add` (4.13 "声明一个席位", decision 0041): a declared seat written into config.json's
// `seats` from options, instead of by hand; checked as a hand-written one is, written the way
// account add writes config.json (the local process's seat.add: backed up, adopted at once).
//
// Defaults: run on_message; cwd this directory; start.argv by host (seat-defaults.ts); the
// prompt one naming the seat. dsh needs --provider and --model (asked in a terminal): batolin does
// not read dsh's configuration to guess (0038). Its profile not there: made once asked (or with
// --yes off a terminal), as start's step does; not made, the seat is declared all the same.
// Sessions may run it (4.13 "接入命令", with --yes), for a seat no stronger than themselves: the
// local process holds them to that (seat-session.ts); what is plainly theirs not to give is
// refused here too, before anything is asked or made.

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { RequestError } from "../../client.ts";
import { resolveHome } from "../../home.ts";
import {
  DEFAULT_DSH_PROFILE,
  defaultArgv,
  defaultPrompt,
  isProfileName,
} from "../../local/seat-defaults.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { isSession, refuseSessionDir, SetupRecorder } from "../setup-run.ts";
import { createDshProfile, findDsh, hasDshProfile } from "./dsh-account.ts";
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
        refuseSessionDir(
          resolve(values["account"] as string),
          "seat add",
          host === "dsh" ? "dsh" : "claude-code",
        );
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
    const account =
      values["account"] === undefined ? undefined : resolve(values["account"] as string);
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
    const mode = values["permission-mode"];
    const params = {
      line,
      name,
      host,
      cwd,
      run,
      prompt,
      argv,
      ...(account === undefined ? {} : { account }),
      ...(mode === undefined ? {} : { permission_mode: mode }),
      ...(host === "dsh" ? { options } : {}),
      ...(values["replace"] === true ? { replace: true } : {}),
    };

    // What changes, then asked once (off a terminal, --yes).
    const config = join(resolveHome(ctx.env), "config.json");
    ctx.stderr.write(
      `${config}: declare ${line}:${name} (${host}, ${run}), in ${cwd}, starting: ${argv.join(" ")}\n`,
    );
    // The account the seat runs in: the one named, else the default (4.11 "dsh").
    const dshHome = account ?? join(ctx.env["HOME"] || homedir(), ".dsh");
    const profileDir = join(dshHome, "profiles", profile);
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
    await recorder.before(makeProfile ? [config, profileDir] : [config]);
    // The profile first: a session's seat may only name one that is there (4.14).
    let problem: string | null = null;
    if (makeProfile) {
      const dsh = await findDsh(ctx, undefined, dshHome);
      problem =
        "problem" in dsh ? dsh.problem : await createDshProfile(ctx, dsh.exe, dshHome, profile);
      if (problem === null) recorder.changed(`dsh profile ${profile} made`);
      else {
        await recorder.failed([profileDir], problem);
        ctx.stderr.write(
          `batolin: dsh profile ${profile} was not made: ${problem}\nthe seat cannot start until it is: DSH_HOME=${dshHome} dsh --profile ${profile} --from-default-profile sdk < /dev/null\n`,
        );
      }
    }
    let r: { changed: boolean; backup: string | null };
    try {
      r = (await client.request("seat.add", params, { signal: ctx.signal })) as typeof r;
    } catch (e) {
      await recorder.failed([config], "config.json was not changed");
      // Not valid, or declared already: a usage error (4.13), nothing written.
      if (e instanceof RequestError && e.code === "bad_request") throw new UsageError(e.message);
      throw e;
    }
    ctx.emit(
      {
        seat: `${line}:${name}`,
        backup: r.backup,
        ...(makeProfile ? { profile_made: problem === null } : {}),
      },
      () =>
        `declared ${line}:${name}: ${WHEN[run as (typeof RUNS)[number]]}${r.backup === null ? "" : ` (config.json as it was: ${r.backup})`}`,
    );
    return problem === null ? EXIT.ok : EXIT.error;
  },
};
