// A computer without a confirm key (5.11 "第一把确认密钥"): let in with an invitation and none set yet, or
// it had one and lost it. What to do about it is not the same.

import { registrationIn } from "../cloud/registrations.ts";
import { noConfirmKeyYet } from "../confirm-key-none.ts";
import type { Language } from "./words/catalogue.ts";
import { devicePassphraseWords } from "./words/device-passphrase.ts";

/** Whether the device registered in `dir` was let in without a confirm key and has set none. */
export function neverSet(dir: string): boolean {
  const { cloud } = registrationIn(dir);
  return cloud.kind === "present" && noConfirmKeyYet(dir, cloud.file.device_id);
}

/** Why there is none, and what to do: `lost` unless none was ever set. */
export const whyNoKey = (dir: string, language: Language, lost: string): string =>
  neverSet(dir) ? devicePassphraseWords(language)("none_yet") : lost;
