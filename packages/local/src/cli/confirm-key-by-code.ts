// `batolin device confirm-key reset --code <code>` (4.13, 5.11 "忘了口令"): a person who forgot the
// passphrase on every device, with the reset code their hub's administrator gave them. A new
// passphrase, a new confirm key, and the code handed over with the key's public half on this
// device's own connection (confirm_key.reset). The old key file is put away before (renamed) and
// comes back when the hub refuses; with no answer the new one stays, and confirm-key-code.json
// says that it was not answered for: run again, the same key is handed over, not a third one.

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
import { readOwnFile, replaceOwnFile } from "../files.ts";
import { readSecretCode } from "../hub/lan/secret-code.ts";
import { type CommandContext, EXIT, UsageError } from "./command.ts";
import { lanDevice } from "./confirming.ts";
import { askPassphrase } from "./passphrase.ts";
import { secretCodeGiven } from "./secret-code-asked.ts";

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
const unknown = (err: unknown) =>
  !(err instanceof RequestError) ||
  err.code === "timeout" ||
  err.code === "internal" ||
  (err.code === "offline" && err.details["sent"] !== false);

export async function resetByCode(
  ctx: CommandContext,
  o: { code: string; passphraseFile: string | undefined; now: () => Date },
): Promise<number> {
  const device = await lanDevice(ctx, "batolin device confirm-key reset", false);
  const { dir } = device;
  const code = readSecretCode(
    await secretCodeGiven(ctx, o.code, { what: "reset code", option: "--code" }),
  );
  // Not echoed: it may be most of a code that is good.
  if (code === null) {
    throw new UsageError("--code takes the whole reset code the administrator gave you");
  }
  if (code.fingerprint !== device.fingerprint) {
    throw new RequestError({
      code: "not_allowed",
      message:
        "this reset code is not of the hub this device is on (or the hub was set up anew since): nothing was sent",
    });
  }
  const path = join(dir, CONFIRM_KEY_FILE);
  const before = unanswered(dir);
  const has = ownKey(dir);
  let jwk: PublicJwk;
  let retired: string | null;
  const again = before !== null && has?.public_jwk.x === before.x;
  if (again) {
    ({ retired } = before);
    jwk = has.public_jwk;
    ctx.stderr.write(
      "batolin: the hub did not answer the last time: the key made then is handed over again, under the passphrase you gave it\n",
    );
  } else {
    const passphrase = await askPassphrase(ctx, {
      prompt: "New batolin passphrase for this computer",
      fresh: true,
      file: o.passphraseFile,
      option: "--passphrase-file",
    });
    if (passphrase === null) {
      ctx.stderr.write("batolin: nothing changed\n");
      return EXIT.ok;
    }
    const problem = passphraseProblem(passphrase);
    if (problem !== null) throw new UsageError(problem);
    retired = retireConfirmKey(dir, o.now());
    try {
      jwk = createConfirmKey(dir, passphrase);
    } catch (err) {
      if (retired !== null) renameSync(join(dir, retired), path);
      if (!(err instanceof ConfirmKeyError)) throw err;
      throw new RequestError({ code: "bad_request", message: `${err.message}: nothing changed` });
    }
    const note: Unanswered = { x: jwk.x, retired };
    replaceOwnFile(dir, CONFIRM_KEY_CODE_FILE, `${JSON.stringify(note)}\n`);
  }
  try {
    await device.control("confirm_key.reset", { reset_key: code.secret, confirm_jwk: jwk });
  } catch (err) {
    if (unknown(err)) {
      ctx.stderr.write(
        "batolin: the hub did not answer: the new key may be registered or not. Run the same command again, within the hour the code lasts\n",
      );
      throw err;
    }
    // The key of the time before stays, whatever is refused now: the person knows its passphrase,
    // and the next code registers it.
    if (again) throw err;
    // Refused, so not registered: as it was before.
    if (retired === null) gone(path);
    else renameSync(join(dir, retired), path);
    gone(join(dir, CONFIRM_KEY_CODE_FILE));
    throw err;
  }
  gone(join(dir, CONFIRM_KEY_CODE_FILE));
  const kept = retired === null ? null : join(dir, retired);
  ctx.emit(
    {
      state: "reset",
      device_id: device.deviceId,
      ...(kept === null ? {} : { replaced: kept }),
    },
    () =>
      [
        "This device confirms with its new passphrase now.",
        ...(kept === null ? [] : [`The old key, good for nothing any more, is kept as ${kept}.`]),
        "Your other devices send and receive as before, but confirm nothing. For one to confirm again, revoke it here (batolin device revoke <name>), then on it: batolin device reset-key, and batolin device join --lan.",
      ].join("\n"),
  );
  return EXIT.ok;
}
