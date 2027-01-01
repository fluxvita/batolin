// `batolin device confirm-key reset --code <code>` (4.13, 5.11 "忘了口令"): a person who forgot the
// passphrase on every device, with the reset code their hub's administrator gave them. A new
// passphrase, a new confirm key, and the code handed over with the key's public half on this
// device's own connection (confirm_key.reset). The old key file is put away before (renamed) and
// comes back when the hub refuses; with no answer the new one stays, and confirm-key-code.json says
// that it was not answered for: run again, the same key is handed over, and another made only when
// the hub says that this one is void.

import { renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import { RequestError } from "../client.ts";
import {
  CONFIRM_KEY_FILE,
  ConfirmKeyError,
  createConfirmKey,
  type PublicJwk,
  passphraseProblem,
  readConfirmKey,
  retireConfirmKey,
} from "../confirm-key.ts";
import { forgetNoConfirmKey } from "../confirm-key-none.ts";
import { readOwnFile, replaceOwnFile } from "../files.ts";
import { readSecretCode } from "../hub/lan/secret-code.ts";
import { type CommandContext, EXIT, UsageError } from "./command.ts";
import { lanDevice } from "./confirming.ts";
import { askPassphrase } from "./passphrase.ts";
import { secretCodeGiven } from "./secret-code-asked.ts";
import { confirmKeyWords } from "./words/confirm-key.ts";

/** In the registration's directory while the hub has not answered for the key made here. */
export const CONFIRM_KEY_CODE_FILE = "confirm-key-code.json";

interface Unanswered {
  /** The new key's `x`: another key made since is not the one this is about. */
  x: string;
  /** The old key's file, put away; null: there was none. */
  retired: string | null;
}

function unanswered(dir: string): Unanswered | null {
  const text = readOwnFile(join(dir, CONFIRM_KEY_CODE_FILE));
  if (text === null) return null;
  const parsed = parseJson(text);
  const v = (parsed.ok ? parsed.value : null) as Record<string, unknown> | null;
  const retired = v?.["retired"];
  if (typeof v?.["x"] !== "string") return null;
  // A name of ours in this directory, never a path: it is renamed back.
  if (retired !== null && !/^confirm-key\.replaced-[A-Za-z0-9._-]+\.json$/.test(String(retired))) {
    return null;
  }
  return { x: v["x"], retired: retired as string | null };
}

/** This device's key, null too for a file that is not one: it is put away as any other. */
function ownKey(dir: string) {
  try {
    return readConfirmKey(dir);
  } catch (err) {
    if (err instanceof ConfirmKeyError) return null;
    throw err;
  }
}

const gone = (path: string) => {
  try {
    unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
};

/** Whether the hub may have registered the key all the same: it did not say that it refused. */
export const mayBeRegistered = (err: unknown) =>
  !(err instanceof RequestError) ||
  err.code === "timeout" ||
  err.code === "internal" ||
  (err.code === "offline" && err.details["sent"] !== false);

export async function resetByCode(
  ctx: CommandContext,
  o: { code: string; passphraseFile: string | undefined; now: () => Date },
): Promise<number> {
  const [language, out] = [await ctx.language("stderr"), await ctx.language("stdout")];
  const [say, result] = [confirmKeyWords(language), confirmKeyWords(out)];
  const device = await lanDevice(ctx, "batolin device confirm-key reset", language, false);
  const { dir } = device;
  const code = readSecretCode(
    await secretCodeGiven(ctx, o.code, {
      asked: say("code_asked"),
      notHidden: say("code_not_hidden"),
    }),
  );
  // Not echoed: it may be most of a code that is good.
  if (code === null) {
    throw new UsageError(say("code_whole"));
  }
  if (code.fingerprint !== device.fingerprint) {
    throw new RequestError({
      code: "not_allowed",
      message: say("other_hub"),
    });
  }
  const path = join(dir, CONFIRM_KEY_FILE);
  const before = unanswered(dir);
  const has = ownKey(dir);
  /**
   * A new key under a new passphrase, noted as not answered for. `retired`: the file the old key is
   * in, when a key made here since is what this one takes the place of; that one goes. Null: the
   * person gave up, and nothing changed.
   */
  const make = async (put?: { retired: string | null }) => {
    const passphrase = await askPassphrase(ctx, {
      prompt: say("passphrase"),
      language,
      fresh: true,
      file: o.passphraseFile,
      option: "--passphrase-file",
    });
    if (passphrase === null) return null;
    const problem = passphraseProblem(passphrase, language);
    if (problem !== null) throw new UsageError(problem);
    const away = retireConfirmKey(dir, o.now());
    let jwk: PublicJwk;
    try {
      jwk = createConfirmKey(dir, passphrase);
    } catch (err) {
      if (away !== null) renameSync(join(dir, away), path);
      if (!(err instanceof ConfirmKeyError)) throw err;
      throw new RequestError({
        code: "bad_request",
        message: say("key_failed", { why: err.message }),
      });
    }
    const note: Unanswered = { x: jwk.x, retired: put === undefined ? away : put.retired };
    replaceOwnFile(dir, CONFIRM_KEY_CODE_FILE, `${JSON.stringify(note)}\n`);
    if (put !== undefined && away !== null) gone(join(dir, away));
    return { jwk, retired: note.retired };
  };
  const give = (jwk: PublicJwk) =>
    device.control("confirm_key.reset", { reset_key: code.secret, confirm_jwk: jwk });
  const nothing = () => {
    ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
    return EXIT.ok;
  };
  const again = before !== null && has?.public_jwk.x === before.x;
  let key: { jwk: PublicJwk; retired: string | null } | null;
  if (again) {
    key = { jwk: has.public_jwk, retired: before.retired };
    ctx.stderr.write(`batolin: ${say("same_key")}\n`);
  } else key = await make();
  if (key === null) return nothing();
  /** Whether the key is of this time: refused, it goes, and the old one comes back. */
  let made = !again;
  try {
    try {
      await give(key.jwk);
    } catch (err) {
      if (made || !(err instanceof RequestError && err.code === "taken")) throw err;
      // It was registered the last time, and is void since: the account was reset once more.
      ctx.stderr.write(`batolin: ${say("key_void")}\n`);
      const next = await make({ retired: key.retired });
      if (next === null) return nothing();
      key = next;
      made = true;
      await give(key.jwk);
    }
  } catch (err) {
    if (mayBeRegistered(err)) {
      ctx.stderr.write(`batolin: ${say("no_answer")}\n`);
      throw err;
    }
    // The key of the time before stays, whatever is refused now: the person knows its passphrase,
    // and the next code registers it.
    if (!made) throw err;
    // Refused, so not registered: as it was before.
    if (key.retired === null) gone(path);
    else renameSync(join(dir, key.retired), path);
    gone(join(dir, CONFIRM_KEY_CODE_FILE));
    throw err;
  }
  const { retired } = key;
  gone(join(dir, CONFIRM_KEY_CODE_FILE));
  forgetNoConfirmKey(dir);
  const kept = retired === null ? null : join(dir, retired);
  ctx.emit(
    {
      state: "reset",
      device_id: device.deviceId,
      ...(kept === null ? {} : { replaced: kept }),
    },
    () =>
      [
        result("confirms"),
        ...(kept === null ? [] : [result("old_kept", { path: kept })]),
        result("others"),
      ].join("\n"),
  );
  return EXIT.ok;
}
