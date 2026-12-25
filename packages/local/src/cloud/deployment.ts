// What a person is told this device is joined to (cloud.json's mode): a LAN hub is "the hub", a
// public deployment (or none yet) "the cloud". Text a person reads says the one it is.

import { resolveHome } from "../home.ts";
import { theRegistration } from "./registrations.ts";

export type Upstream = "the hub" | "the cloud";

/** "the hub" for a LAN hub's mode; "the cloud" otherwise (a public deployment, or none). */
export function upstreamOf(mode: string | null | undefined): Upstream {
  return mode === "lan" ? "the hub" : "the cloud";
}

/** What the device whose data directory is `home` is joined to, by its cloud.json. */
export function upstreamIn(home: string): Upstream {
  try {
    const f = theRegistration(home).cloud;
    return upstreamOf(f.kind === "present" ? f.file.mode : null);
  } catch {
    return "the cloud";
  }
}

/** The same for the command line, by the data directory its environment names. */
export function upstreamForEnv(env: NodeJS.ProcessEnv): Upstream {
  try {
    return upstreamIn(resolveHome(env));
  } catch {
    return "the cloud";
  }
}

/**
 * Where a person sees whether a proposal that may have been submitted is there: a public
 * deployment's pages, or a LAN hub's list of what waits to be confirmed (batolin confirm).
 */
export function lookForIt(upstream: Upstream): string {
  return upstream === "the hub"
    ? "batolin confirm lists it if it is waiting to be confirmed"
    : "look on the cloud's pages";
}
