// doctor's check of the declared seats whose host's accounts a person takes in (4.8 "账号要先接入",
// 4.13): a seat in one not taken in is not started, which a seat waiting for a message (run
// on_message) would not say before one comes. From config.json as it is now.

import { notTakenIn, sameTakenIn } from "../local/taken-in.ts";
import type { Config } from "../protocol/config.ts";
import { inARow, type Language } from "./words/catalogue.ts";
import { doctorWords } from "./words/doctor.ts";

export type AccountCheck = {
  level: "warning";
  code: "account_not_taken_in";
  host: string;
  line: string;
  seat: string;
  message: string;
};

export function accountChecks(
  language: Language,
  config: Config | null,
  env: Readonly<Record<string, string | undefined>>,
): AccountCheck[] {
  const say = doctorWords(language);
  return (config?.seats ?? []).flatMap((d) => {
    if (d.start === null) return [];
    // env_pass from this command's environment: the local process's own is not at hand.
    const passed = Object.fromEntries(d.start.env_pass.map((k) => [k, env[k]]));
    const its = { ...passed, ...d.start.env };
    const p = notTakenIn(config, d.kind, undefined, its);
    if (p === null) return [];
    const { variable } = p;
    const { line, name: seat, kind: host } = d;
    const account = p.wanted ?? say("default_account", { host, variable });
    const command = `batolin account add --host ${host}${p.wanted === null ? "" : ` ${p.wanted}`}`;
    const same = sameTakenIn(config, d.kind, undefined, its);
    const others =
      p.accounts.length === 0
        ? say("none_taken_in")
        : say("those_taken_in", { accounts: inARow(p.accounts, language) });
    return [
      {
        level: "warning" as const,
        code: "account_not_taken_in" as const,
        host: d.kind,
        line: d.line,
        seat: d.name,
        message:
          same === null
            ? say("not_taken_in", { seat, line, account, others, command, variable })
            : say("other_name", {
                ...{ seat, line, account },
                fix:
                  same === ""
                    ? say("variable_out", { variable, host })
                    : say("variable_set", { variable, account: same }),
              }),
      },
    ];
  });
}
