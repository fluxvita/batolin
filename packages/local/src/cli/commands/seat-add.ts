// `batolin seat add` (4.13 "声明一个席位", decision 0041): a declared seat written into config.json's
// `seats` from options, instead of by hand; checked as a hand-written one is, written the way
// account add writes config.json (the local process's seat.add: backed up, adopted at once).
//
// Defaults: run on_message; cwd this directory; start.argv by host (seat-defaults.ts); the
// prompt one naming the seat. dsh needs --provider and --model (asked in a terminal): batolin does
// not read dsh's configuration to guess (0038). Its profile not there: made once asked (or with
// --yes off a terminal), as start's step does; not made, the seat is declared all the same.
// Sessions may run it (4.13 "接入命令", with --yes), for a seat no stronger than themselves: held to
// that by the one check (seat-session.ts) here and in the local process. Then the local process
// checks the seat as it would write it (seat.add's `check`), so that one refused leaves nothing.

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { optionProblem, sandboxOption } from "../../adapters/codex/sandbox.ts";
import { RequestError } from "../../client.ts";
import { readOwnFile } from "../../files.ts";
import { resolveHome } from "../../home.ts";
import { modeOf, readOnlyModes } from "../../local/config-guard.ts";
import {
  DEFAULT_DSH_PROFILE,
  defaultArgv,
  defaultPrompt,
  isProfileName,
} from "../../local/seat-defaults.ts";
import {
  asTakenIn,
  builtinSeatFacts,
  ownTakenIn,
  type SeatHostFacts,
  sessionSeatProblem,
} from "../../local/seat-session.ts";
import { validateConfig } from "../../protocol/config.ts";
import { allSeen, seen } from "../../seen.ts";
import { quoteWord } from "../../ui/shell.ts";
import { readLine, yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { accountChecks } from "../doctor-accounts.ts";
import { seatKey, untrustedSeats } from "../doctor-trust.ts";
import { sayProgramMissing } from "../program-missing.ts";
import { sandboxWhy } from "../reply-blocked.ts";
import { isSession, SetupRecorder } from "../setup-run.ts";
import { codexRepoChecks, codexSandboxChecks } from "./doctor.ts";
import { createDshProfile, findDsh, hasDshProfile } from "./dsh-account.ts";
import { interactive } from "./hub.ts";
import { seatTarget } from "./seat-register.ts";

const RUNS = ["on_message", "always", "manual"] as const;

/** When the seat starts, said once it is declared. */
const WHEN: Record<(typeof RUNS)[number], string> = {
  on_message: "it starts when a message arrives for it",
  always: "it starts now, and is started again whenever it ends",
  manual: "it starts when you run batolin seat start",
};

/** The hosts' own account directories, below the home directory. */
const OWN_DIR: Readonly<Record<string, string>> = {
  "claude-code": ".claude",
  dsh: ".dsh",
  codex: ".codex",
};

/** `path`'s real path; as it is when it is not there. */
function realOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * What doctor would say of the seat just declared, which is declared all the same: its account not
 * taken in (4.8 "账号要先接入"), its directory not trusted yet (4.13 "还没被信任的目录").
 */
function saidOf(ctx: CommandContext, line: string, name: string): string[] {
  try {
    const home = resolveHome(ctx.env);
    const text = readOwnFile(join(home, "config.json"));
    const config = text === null ? null : (validateConfig(text).config ?? null);
    const its = accountChecks("en", config, ctx.env)
      .filter((c) => c.line === line && c.seat === name)
      .map((c) => c.message);
    const u = untrustedSeats("en", config, ctx.env).get(seatKey(line, name));
    return u === undefined ? its : [...its, `it cannot start yet: ${u.why}; ${u.fix}`];
  } catch {
    // Not readable: doctor says why.
    return [];
  }
}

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
    if (session && !yes) throw new UsageError("seat add needs --yes when a session runs it");
    const argv = given.length > 0 ? given : defaultArgv(host, profile, session);
    if (argv === null) {
      throw new UsageError(`${host} has no default command: give it after --`);
    }
    // One that would never start is not written.
    const option = host === "codex" ? sandboxOption(argv.slice(1)) : null;
    if (option !== null) throw new UsageError(optionProblem(option));
    if (host === "opencode" && argv.length > 1)
      throw new UsageError(
        "an opencode seat's command is opencode alone: what it is run with is batolin's",
      );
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
    } else if (values["provider"] !== undefined) {
      throw new UsageError("--provider is for --host dsh");
    } else if (values["model"] !== undefined) {
      if (host !== "codex" && host !== "opencode")
        throw new UsageError("--model is for --host dsh, codex and opencode");
      // The host's own default without one (4.13).
      options["model"] = values["model"] as string;
    }

    const status = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      current_line?: string | null;
      adapters?: ({ host: string } & SeatHostFacts)[];
      configured_accounts?:
        | { host: string; config_dir: string | null; env?: Record<string, string> }[]
        | null;
      wildcard_seats?: { line: string; prefix: string }[];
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
      ...(Object.keys(options).length > 0 ? { options } : {}),
      ...(values["replace"] === true ? { replace: true } : {}),
    };

    // The account the seat runs in: the one named, else the default (4.11 "dsh").
    const dshHome = account ?? join(ctx.env["HOME"] || homedir(), ".dsh");
    // local.status does not say default_account: a host of batolin's own keeps its own.
    const online = status.adapters?.find((a) => a.host === host);
    const facts =
      online === undefined ? builtinSeatFacts(host) : { ...builtinSeatFacts(host), ...online };
    const accounts = status.configured_accounts ?? [];
    // The host's own directory, which none named means, whatever adapters.<host>.env says.
    const ownDir = OWN_DIR[host];
    const own = ownDir === undefined ? null : realOr(join(ctx.env["HOME"] || homedir(), ownDir));
    // Everything that may refuse it, before anything is asked, recorded or made. Held here to a
    // session's limits too: the local process may not see that this is a session's command.
    if (session) {
      const why = sessionSeatProblem(params, {
        facts,
        accounts,
        defaultDir: own,
        wildcards: status.wildcard_seats ?? [],
      });
      if (why !== null) {
        throw new RequestError({
          code: "not_allowed",
          message: `${why}: run batolin seat add in your own terminal`,
        });
      }
    }
    // The local process writes the account as the one taken in that it is (seat.add): shown.
    const variable = facts?.account_env[0];
    let accountAs: string | null = null;
    if (account === undefined) {
      if (own !== null) {
        const out =
          host === "claude-code" && facts !== undefined && !ownTakenIn(host, facts, accounts, own);
        accountAs = out
          ? `its account: ${own} (the host's own), which is not taken in here: the seat uses it and its quota all the same. To use another: --account <config directory>`
          : `its account: ${own} (the host's own; --account names another)`;
      }
    } else if (variable !== undefined) {
      const { written } = asTakenIn(host, account, variable, accounts, own);
      if (written === null) {
        accountAs = `its account: ${own} (the host's own, which is what none written means)`;
      } else if (written !== account) {
        accountAs = `its account ${account}, taken in already, is written as: ${written}`;
      }
    }
    const request = async (more: { check?: true } = {}) => {
      try {
        return (await client.request(
          "seat.add",
          { ...params, ...more },
          { signal: ctx.signal },
        )) as { changed: boolean; backup: string | null };
      } catch (e) {
        // Not valid, or declared already: a usage error (4.13), nothing written.
        if (e instanceof RequestError && e.code === "bad_request") throw new UsageError(e.message);
        throw e;
      }
    };
    await request({ check: true });

    // What changes, then asked once (off a terminal, --yes).
    const config = join(resolveHome(ctx.env), "config.json");
    // Each a line of its own, whatever a directory given is named.
    const say = (text: string) => ctx.stderr.write(`${seen(text)}\n`);
    say(
      `${config}: declare ${line}:${name} (${host}, ${run}), in ${cwd}, starting: ${argv.join(" ")}`,
    );
    const profileDir = join(dshHome, "profiles", profile);
    const makeProfile = host === "dsh" && argv[0] === "dsh" && !hasDshProfile(dshHome, profile);
    if (accountAs !== null) {
      say(accountAs);
    }
    // Where a person can still choose (4.13): one process per batch, so a command's session is
    // not told for certain.
    const runsIn = modeOf(host, (mode as string | undefined) ?? null);
    if (
      (host === "dsh" || host === "codex" || host === "opencode") &&
      readOnlyModes(host, false, undefined).includes(String(runsIn))
    ) {
      ctx.stderr.write(
        `read-only: for as long as this seat has an instance, an idle one too, no ${host} session, your own included, can change batolin's configuration; you can in a terminal of your own\n`,
      );
    }
    if (makeProfile) {
      say(
        `and make dsh profile ${profile} in ${dshHome} (dsh --profile ${profile} --from-default-profile sdk)`,
      );
    }
    if (host === "opencode") {
      ctx.stderr.write(
        runsIn === "full"
          ? "it runs commands, changes files and uses the network, all without asking, as you\n"
          : `it ${runsIn === "edit" ? "changes files in its directory without asking, and " : ""}reads any file you can read, and can send what it reads to the seats on this line; these are rules, not isolation, as OpenCode says of its own permissions\n`,
      );
    }
    if (host === "codex" && mode !== "danger-full-access") {
      ctx.stderr.write(
        "its sandbox is what is declared here, not what your own Codex settings say: no network, and neither your rules files nor its repository's .codex are read, what they forbid included\n",
      );
    }
    if (host === "codex" && mode !== "danger-full-access") {
      ctx.stderr.write(
        process.platform === "darwin"
          ? "in its sandbox it reaches batolin and nothing else on the network: it can send what it can read, your files included, to the seats on this line, and ask seats without a sandbox to do things. Not while other people take part in the line; start.options.batolin_socket in config.json (allow, deny) says otherwise\n"
          : `it will receive messages and cannot answer them: ${sandboxWhy("platform", "en")} (--permission-mode danger-full-access has none)\n`,
      );
    }
    if (!yes) {
      if (!interactive(ctx))
        throw new UsageError("seat add needs --yes when not run in a terminal");
      if (!(await yesNo(ctx, "Write it?", true))) {
        ctx.stderr.write("batolin: nothing written\n");
        return EXIT.ok;
      }
    }
    const recorder = new SetupRecorder(ctx, client, session, "seat add");
    await recorder.before(makeProfile ? [config, profileDir] : [config]);
    // The profile first: a session's seat may only name one that is there (4.14).
    let problem: string | null = null;
    if (makeProfile) {
      const dsh = await findDsh(ctx, undefined);
      problem =
        "problem" in dsh ? dsh.problem : await createDshProfile(ctx, dsh.exe, dshHome, profile);
      if (problem === null) recorder.changed(`dsh profile ${profile} made`);
      else {
        await recorder.failed([profileDir], problem);
        say(`batolin: dsh profile ${profile} was not made: ${problem}`);
        say(
          allSeen(dshHome)
            ? `the seat cannot start until it is: DSH_HOME=${quoteWord(dshHome)} dsh --profile ${profile} --from-default-profile sdk < /dev/null`
            : `the seat cannot start until it is, in ${dshHome}, whose name has characters that are not seen (shown as ?)`,
        );
      }
    }
    let r: { changed: boolean; backup: string | null };
    try {
      r = await request();
    } catch (e) {
      await recorder.failed([config], "config.json was not changed");
      throw e;
    }
    if (host === "codex") {
      const start = {
        argv,
        cwd,
        permission_mode: (mode as string | undefined) ?? null,
        env: account === undefined ? {} : { CODEX_HOME: account },
      };
      const seat = { line, name, kind: host, start };
      for (const { message } of [
        ...codexRepoChecks("en", { seats: [seat], wildcards: [] }),
        ...codexSandboxChecks("en", [seat]).filter((c) => c.level === "warning"),
      ]) {
        ctx.stderr.write(`batolin: ${seen(message)}\n`);
      }
    }
    for (const text of saidOf(ctx, line, name)) say(`batolin: ${text}`);
    await sayProgramMissing(ctx, client, host, true);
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
