// doctor's check of the declared seats whose host's accounts a person takes in (4.8 "账号要先接入",
// 4.13): a seat in one not taken in is not started, which a seat waiting for a message (run
// on_message) would not say before one comes. From config.json as it is now.

import { notTakenIn, sameTakenIn } from "../local/taken-in.ts";
import type { Config } from "../protocol/config.ts";

export type AccountCheck = {
  level: "warning";
  code: "account_not_taken_in";
  host: string;
  line: string;
  seat: string;
  message: string;
};

export function accountChecks(
  config: Config | null,
  env: Readonly<Record<string, string | undefined>>,
): AccountCheck[] {
  return (config?.seats ?? []).flatMap((d) => {
    if (d.start === null) return [];
    // env_pass from this command's environment: the local process's own is not at hand.
    const passed = Object.fromEntries(d.start.env_pass.map((k) => [k, env[k]]));
    const its = { ...passed, ...d.start.env };
    const p = notTakenIn(config, d.kind, undefined, its);
    if (p === null) return [];
    const where =
      p.wanted === null
        ? `${d.kind}'s default account (no ${p.variable} in its start.env)`
        : p.wanted;
    const add = `batolin account add --host ${d.kind}${p.wanted === null ? "" : ` ${p.wanted}`}`;
    const same = sameTakenIn(config, d.kind, undefined, its);
    const others = p.accounts.length === 0 ? "none is" : `those that are: ${p.accounts.join(", ")}`;
    return [
      {
        level: "warning" as const,
        code: "account_not_taken_in" as const,
        host: d.kind,
        line: d.line,
        seat: d.name,
        message:
          same === null
            ? `seat ${d.name} on line ${d.line} runs in ${where}, which is not taken in, so it is not started (${others}): run ${add}, or name an account that is taken in with ${p.variable} in the seat's start.env in config.json`
            : `seat ${d.name} on line ${d.line} runs in ${where}, which is taken in under another name, so it is not started: ${
                same === ""
                  ? `take ${p.variable} out of the seat's start.env and env_pass in config.json (it is ${d.kind}'s default account)`
                  : `set ${p.variable} to ${same} in the seat's start.env in config.json`
              }`,
      },
    ];
  });
}
