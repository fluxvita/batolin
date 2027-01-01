// `batolin device passphrase [--passphrase-file <path>] [--new-passphrase-file <path>]` (4.13,
// 5.11 "人在场"): changes the passphrase of this device's confirm key, on this device only (the
// hub neither knows nor needs to). The old one unlocks the key, the new one seals it again; the
// key, and so what the hub has registered, stays the same. Operators only, told from this
// command's environment and process tree: for that it needs no local process, and never asks one.
//
// On a computer that was let in with an invitation and has no confirm key yet (5.11 "第一把确认密钥"),
// it makes the first one and has the hub register it (confirm_key.first). The hub takes one, from
// the device it let in; the same one again is no error, so an answer that was lost is asked for
// again with the key that is there.

import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { RequestError } from "../../client.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  changePassphrase,
  createConfirmKey,
  type PublicJwk,
  passphraseProblem,
  readConfirmKey,
  unlockConfirmKey,
} from "../../confirm-key.ts";
import { forgetNoConfirmKey } from "../../confirm-key-none.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { mayBeRegistered } from "../confirm-key-by-code.ts";
import { type LanDevice, lanDevice } from "../confirming.ts";
import { neverSet } from "../no-confirm-key.ts";
import { askPassphrase, keyTrouble } from "../passphrase.ts";
import { isSession } from "../setup-run.ts";
import type { Language } from "../words/catalogue.ts";
import { devicePassphraseWords } from "../words/device-passphrase.ts";

export interface PassphraseDeps {
  /** Tests only: this device and its way to the hub. */
  device?: () => Promise<Pick<LanDevice, "control">>;
}

export function devicePassphraseCommand(deps: PassphraseDeps = {}): Command {
  return {
    name: "device passphrase",
    summary:
      "set or change the batolin passphrase of this computer (its confirm key's, on a LAN hub)",
    usage: "batolin device passphrase [--passphrase-file <path>] [--new-passphrase-file <path>]",
    options: {
      "passphrase-file": { type: "string" },
      "new-passphrase-file": { type: "string" },
    },
    chinese: true,
    async run(ctx, { values, positionals }) {
      const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
      const say = devicePassphraseWords(language);
      if (positionals.length > 0) throw new UsageError(say("no_arguments"));
      if (await isSession(ctx, null)) {
        throw new RequestError({
          code: "not_allowed",
          message: "batolin device passphrase is for operators: run it in your own terminal",
        });
      }
      const { dir } = theRegistration(prepareHome(resolveHome(ctx.env)).path);
      const file = (v: unknown) => (typeof v === "string" ? v : undefined);
      const given = {
        old: file(values["passphrase-file"]),
        next: file(values["new-passphrase-file"]),
      };
      try {
        const done = neverSet(dir)
          ? await setFirst(ctx, dir, given, language, deps)
          : await change(ctx, dir, given, language);
        if (done === null) {
          ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
          return EXIT.ok;
        }
        ctx.emit({}, () => devicePassphraseWords(out)(done));
        return EXIT.ok;
      } catch (e) {
        if (!(e instanceof ConfirmKeyError)) throw e;
        throw new RequestError({ code: "bad_request", message: keyTrouble(e, language) });
      }
    },
  };
}

export const devicePassphrase: Command = devicePassphraseCommand();

/** As their files were given; not given, asked for in the terminal. */
interface Given {
  old: string | undefined;
  next: string | undefined;
}

/** Null: the person gave up, and nothing changed. */
async function change(
  ctx: CommandContext,
  dir: string,
  given: Given,
  language: Language,
): Promise<"changed" | null> {
  const say = devicePassphraseWords(language);
  const current = readConfirmKey(dir);
  if (current === null) throw new RequestError({ code: "not_found", message: say("no_key") });
  const old = await askPassphrase(ctx, {
    ...{ language, prompt: say("old"), file: given.old, option: "--passphrase-file" },
  });
  if (old === null) return null;
  // The current one checked before a new one is asked for.
  unlockConfirmKey(current, old);
  const next = await fresh(ctx, given.next, language);
  if (next === null) return null;
  changePassphrase(dir, old, next);
  return "changed";
}

async function fresh(
  ctx: CommandContext,
  file: string | undefined,
  language: Language,
  /** Said once before it is typed, in place of what is said of any new one. */
  why?: string,
): Promise<string | null> {
  const prompt = devicePassphraseWords(language)("next");
  const next = await askPassphrase(ctx, {
    ...{ language, prompt, fresh: true, file, option: "--new-passphrase-file" },
    ...(why === undefined ? {} : { why }),
  });
  const problem = next === null ? null : passphraseProblem(next, language);
  if (problem !== null) throw new UsageError(problem);
  return next;
}

/** The first confirm key, made here and registered with the hub; refused, it goes again. */
async function setFirst(
  ctx: CommandContext,
  dir: string,
  given: Given,
  language: Language,
  deps: PassphraseDeps,
): Promise<"set" | null> {
  const say = devicePassphraseWords(language);
  const { control } = await (
    deps.device ?? (() => lanDevice(ctx, "batolin device passphrase", language, false))
  )();
  const had = readConfirmKey(dir);
  let jwk: PublicJwk;
  if (had === null) {
    const next = await fresh(ctx, given.next, language, say("first"));
    if (next === null) return null;
    jwk = createConfirmKey(dir, next);
  } else {
    // Made the last time, and not known to be registered: theirs, if they can open it.
    const old = await askPassphrase(ctx, {
      ...{ language, prompt: say("last_time"), option: "--new-passphrase-file" },
      file: given.next,
    });
    if (old === null) return null;
    unlockConfirmKey(had, old);
    jwk = had.public_jwk;
  }
  try {
    await control("confirm_key.first", { confirm_jwk: jwk });
  } catch (err) {
    if (mayBeRegistered(err)) {
      ctx.stderr.write(`batolin: ${say("no_answer")}\n`);
      throw err;
    }
    // Refused: a key that no hub knows would confirm nothing.
    if (had === null) unlinkSync(join(dir, CONFIRM_KEY_FILE));
    const { code, message } = err as RequestError;
    throw new RequestError({ code, message: say("not_set", { why: message }) });
  }
  forgetNoConfirmKey(dir);
  return "set";
}
