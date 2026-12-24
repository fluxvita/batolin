// batolin's plugin as an open dsh has it loaded, when that is not this batolin's (4.13 doctor, start;
// 4.14 local.status `host_plugins`). dsh goes on with the one it has loaded until it is restarted,
// or loads its plugins anew: which it does by itself only when something in its profile changes.

import type { HostPlugin } from "../local/adapters.ts";

export interface LoadedPluginNote {
  /** Turned away for its version: its sessions are out of reach. */
  refused: boolean;
  message: string;
}

/** One for each dsh that runs with another version than `version`; the same said once. */
export function otherPlugins(
  local: { host_plugins?: (HostPlugin & { host: string })[] },
  version: string,
): LoadedPluginNote[] {
  const notes = (local.host_plugins ?? [])
    .filter((p) => p.version !== version)
    .map((p) => {
      const which =
        p.profile === null ? `a ${p.host} with ${p.home}` : `${p.host} (profile ${p.profile})`;
      const runs = `${which} still runs batolin's plugin ${p.version}`;
      return {
        refused: p.refused,
        message: p.refused
          ? `${runs}, which does not work with batolin ${version}: no message reaches its sessions until you restart it`
          : `${runs}: restart it to load ${version}`,
      };
    });
  return notes.filter((n, i) => notes.findIndex((m) => m.message === n.message) === i);
}
