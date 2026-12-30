// batolin ui's proof of presence by passphrase (4.13 "人在场的证明", 5.11 "人在场"): this
// device's confirm key unlocked for one request, under the guardrails the spec gives, kept here
// for the whole process (one per batolin ui, not per request):
//
// - the passphrase NFC-normalized and its length checked (12 to 1024 code points) first;
// - one unlock at a time (scrypt takes about 128 MiB), off the event loop; more than
//   QUEUE_MAX requests waiting: busy;
// - a wrong passphrase (bad_passphrase) makes the same session wait before its next unlock: 1 s,
//   doubling, at most 60 s, waited before the turn (another session's unlock goes on meanwhile);
//   every FAILURE_HINT in a row the terminal is told, as for failed session exchanges. A right
//   one clears the count.
//
// The passphrase and the unlocked key live in the one request: nothing here keeps either.
// Guardrails, not a security boundary (8): a program that can read the confirm key file can try
// passphrases at its own pace without batolin ui.

import type { KeyObject } from "node:crypto";
import { whyNoKey } from "../cli/no-confirm-key.ts";
import { RequestError } from "../client.ts";
import {
  type ConfirmKeyFile,
  passphraseProblem,
  readConfirmKey,
  unlockConfirmKeyAsync,
  WrongPassphraseError,
} from "../confirm-key.ts";

/** Requests waiting for an unlock before busy (initial value, guardrail). */
export const QUEUE_MAX = 4;
/** The first wait after a wrong passphrase, doubling (ms, initial value, guardrail). */
export const BACKOFF_FIRST_MS = 1_000;
/** The longest wait (ms, initial value, guardrail). */
export const BACKOFF_MAX_MS = 60_000;
/** Wrong passphrases in a row (one session's) before the terminal is told (initial value). */
export const FAILURE_HINT = 5;

export interface PresenceOptions {
  /** A line for the terminal batolin ui runs in. */
  say(line: string): void;
  /** Waits `ms`; tests give their own. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** The unlocking itself (unlockConfirmKeyAsync); tests give their own. */
  unlock?: (file: ConfirmKeyFile, passphrase: string) => Promise<KeyObject>;
}

export class Presence {
  private readonly o: PresenceOptions;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** Whether an unlock has the turn (one at a time). */
  private held = false;
  /** The unlocks waiting for the turn, in order. */
  private readonly queue: (() => void)[] = [];
  /** By session: wrong passphrases in a row, and when the next unlock may start. */
  private readonly failures = new Map<string, { count: number; next: number }>();

  constructor(o: PresenceOptions) {
    this.o = o;
    this.sleep = o.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = o.now ?? Date.now;
  }

  /**
   * This device's confirm key (its registration's, in `dir`) unlocked with `passphrase` for `session`'s request.
   * Throws RequestError: no_confirm_key, bad_passphrase, busy.
   */
  async unlock(session: string, dir: string, passphrase: string): Promise<KeyObject> {
    const file = readConfirmKey(dir);
    if (file === null) {
      throw new RequestError({
        code: "no_confirm_key",
        message: whyNoKey(
          dir,
          "en",
          "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join --lan)",
        ),
      });
    }
    // The wait after this session's wrong passphrases, before the turn is taken: another
    // session's unlock is not held up by it (4.13: this session's next one waits).
    const wait = (this.failures.get(session)?.next ?? 0) - this.now();
    if (wait > 0) await this.sleep(wait);
    if (this.held) {
      if (this.queue.length >= QUEUE_MAX) {
        throw new RequestError({
          code: "busy",
          message: "other confirmations are being checked: try again in a moment",
        });
      }
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.held = true;
    try {
      if (passphraseProblem(passphrase, "en") !== null) throw this.wrong(session);
      try {
        const key = await (this.o.unlock ?? unlockConfirmKeyAsync)(file, passphrase);
        this.failures.delete(session);
        return key;
      } catch (e) {
        if (e instanceof WrongPassphraseError) throw this.wrong(session);
        throw e;
      }
    } finally {
      // The turn goes to the next one waiting, or is free.
      const next = this.queue.shift();
      if (next === undefined) this.held = false;
      else next();
    }
  }

  /** A wrong passphrase counted for `session`: its next unlock waits; the terminal told. */
  private wrong(session: string): RequestError {
    const count = (this.failures.get(session)?.count ?? 0) + 1;
    const wait = Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.min(count - 1, 16));
    this.failures.set(session, { count, next: this.now() + wait });
    if (count % FAILURE_HINT === 0) {
      this.o.say(
        `batolin ui: ${count} wrong batolin passphrases in a row from one page; if that was not you, something else may be trying this address`,
      );
    }
    return new RequestError({
      code: "bad_passphrase",
      message: "that is not the batolin passphrase of this computer: nothing signed",
    });
  }
}
