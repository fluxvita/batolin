// What is kept of a declared seat's start.env in the launch records (4.8, 4.11): the variables by
// name, each with a digest of its value, so that a changed start is noticed and a value can be
// checked against the one a launch had, without the value itself. The salt lies beside the digests:
// a short or guessable value can still be tried out by who has the file. A guardrail, no encryption.

import { createHmac } from "node:crypto";

/** A value's digest, by its variable's name: two seats with one key do not show it. */
export type Digest = (name: string, value: string) => string;

export const digestWith =
  (salt: Uint8Array): Digest =>
  (name, value) =>
    createHmac("sha256", salt).update(`${name}\0${value}`).digest("base64url");

/**
 * Kept as they are: directories, which tell the account a seat runs in (the hosts' account_env,
 * 4.14) and what its sandbox may write (4.8). The same for every host, whatever is connected.
 */
const AS_IS: ReadonlySet<string> = new Set([
  ...["CLAUDE_CONFIG_DIR", "DSH_HOME", "CODEX_HOME"],
  ...["TMPDIR", "TMP", "TEMP"],
]);
export const keptAsIs = (name: string): boolean => AS_IS.has(name);

/** A variable in a start's fingerprint: with its value, or with the digest in its place. */
type Entry = [name: string, value: string] | [name: string, value: null, digest: string];

export const envEntries = (env: Readonly<Record<string, string>>, digest: Digest): Entry[] =>
  Object.keys(env)
    .sort()
    .map((k) => {
      const value = env[k] as string;
      return keptAsIs(k) ? [k, value] : [k, null, digest(k, value)];
    });

/** The place of the environment in a fingerprint (plan.ts startFingerprint). */
const ENV_AT = 5;

function entriesOf(fingerprint: string): [string, unknown, unknown?][] | null {
  try {
    const all = JSON.parse(fingerprint) as unknown[];
    const env = Array.isArray(all) ? all[ENV_AT] : null;
    const good = (e: unknown) => Array.isArray(e) && typeof e[0] === "string";
    return Array.isArray(env) && env.every(good) ? env : null;
  } catch {
    return null;
  }
}

/** A fingerprint kept with the values, as one with the digests; null for what is none. */
export function withoutValues(fingerprint: string, digest: Digest): string | null {
  const env = entriesOf(fingerprint);
  if (env === null) return null;
  const all = JSON.parse(fingerprint) as unknown[];
  all[ENV_AT] = env.map((e) =>
    typeof e[1] !== "string" || keptAsIs(e[0]) ? e : [e[0], null, digest(e[0], e[1])],
  );
  return JSON.stringify(all);
}

/**
 * The same of a RunSpec (driver.ts), null for what is none. What the launch's fingerprint does not
 * have was put in by batolin, the account's directory (4.8), and stays.
 */
export function specWithoutValues(
  spec: string,
  fingerprint: string,
  digest: Digest,
): string | null {
  try {
    const o = JSON.parse(spec) as Record<string, unknown>;
    const env = o["env"];
    if (typeof env !== "object" || env === null || Array.isArray(env)) return null;
    const declared = entriesOf(fingerprint)?.map(([name]) => name) ?? null;
    const plain: Record<string, string> = {};
    const digests = { ...((o["env_digests"] as Record<string, string> | undefined) ?? {}) };
    for (const [k, v] of Object.entries(env)) {
      if (typeof v !== "string") return null;
      if (keptAsIs(k) || (declared !== null && !declared.includes(k))) plain[k] = v;
      else digests[k] = digest(k, v);
    }
    return JSON.stringify({ ...o, env: plain, env_digests: digests });
  } catch {
    return null;
  }
}
