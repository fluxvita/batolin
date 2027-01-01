// batolin's plugin as an open dsh has it loaded, when that is not this batolin's (4.13 doctor, start;
// 4.14 local.status `host_plugins`): another plugin, not only one of another version. dsh goes on
// with the one it has loaded until it is restarted, or loads its plugins anew: which it does by
// itself only when something in its profile changes.

import { isSamePlugin } from "../adapters/dsh/plugin-files.ts";
import type { HostPlugin } from "../local/adapters.ts";
import { type CommandTable, looksLikeHostProcess } from "../local/proctree.ts";
import { pluginVersion } from "./commands/dsh-account.ts";
import { personTime } from "./person-time.ts";
import type { Language } from "./words/catalogue.ts";
import { doctorWords } from "./words/doctor.ts";

/** What local.status says of them; an older local process leaves it out. */
type Loaded = { host_plugins?: (HostPlugin & { host: string })[] };

/** How long after an upgrade an open dsh is given to connect again: its plugin tries after 1 s, then
 * 2 and 4 (initial value). */
export const OPEN_AGAIN_MS = 8_000;
const LOOK_MS = 200;

export interface LoadedPluginNote {
  /** Turned away for its version: its sessions are out of reach. */
  refused: boolean;
  message: string;
}

/** The plugin's version on disk, in a profile (dsh-account.ts pluginVersion); tests give their own. */
export type OnDisk = (dshHome: string, profile: string) => string | null | undefined;

/**
 * One for each dsh that runs with another plugin than that of `version`; the same said once. Which
 * one is open, by its process, and that the plugin on disk is up to date: "the old plugin" alone was
 * taken for the one on disk. Where that is old as well, a restart loads nothing new.
 */
export function otherPlugins(
  language: Language,
  local: Loaded,
  version: string,
  onDisk: OnDisk = pluginVersion,
): LoadedPluginNote[] {
  const say = doctorWords(language);
  const notes = (local.host_plugins ?? [])
    .filter((p) => p.refused || !isSamePlugin(p.version, version))
    .map((p) => {
      const which =
        p.profile === null
          ? say("plugin_home", { host: p.host, home: p.home })
          : say("plugin_profile", { host: p.host, profile: p.profile });
      const disk = p.profile === null ? undefined : onDisk(p.home, p.profile);
      const its = { which, was: String(p.version), batolin: version };
      const key = p.refused ? "plugin_refused" : "plugin_not_reloaded";
      const told = () => {
        // Which one it is on disk is not known, or it is not there any more.
        if (typeof disk !== "string") return say(`${key}_disk_unknown`, its);
        if (!isSamePlugin(disk, version)) return say("plugin_old_on_disk", { ...its, disk });
        // An older adapter or plugin does not say in which process.
        if (p.pid == null || p.started_at == null) return say(key, { ...its, version: disk });
        const time = personTime(p.started_at / 1000);
        return say(`${key}_which`, { ...its, version: disk, time, pid: String(p.pid) });
      };
      return { refused: p.refused, message: told() };
    });
  return notes.filter((n, i) => notes.findIndex((m) => m.message === n.message) === i);
}

/** How many of this user's processes in `table` are a dsh's. */
export function openDshs(
  table: CommandTable | null,
  uid: number,
  hostProcess: Parameters<typeof looksLikeHostProcess>[2],
): number {
  return [...(table?.values() ?? [])].filter(
    (p) => p.uid === uid && looksLikeHostProcess(p.exe, p.args, hostProcess),
  ).length;
}

/**
 * What start says at its end of the dsh that are open (4.13 step 2). `upgraded`: the plugin in a
 * profile, or the local process, was replaced in this run. The `open` ones are connecting again
 * then, so they are waited for, until `until`; if not all have come back and none of those that did
 * is old, that one may be is said all the same: silence would pass for the new one being in use.
 * Not when the plugins replaced were the same as the new (`replacedSame`): a restart loads nothing
 * new then.
 */
export async function pluginsAtEnd(
  language: Language,
  o: {
    ask: () => Promise<Loaded>;
    version: string;
    upgraded: boolean;
    replacedSame: boolean;
    open: number;
    until: number;
  },
): Promise<string[]> {
  let local = await o.ask();
  const back = () => (local.host_plugins ?? []).filter((p) => p.host === "dsh").length;
  const missing = () => o.upgraded && back() < o.open;
  while (missing() && Date.now() < o.until) {
    await new Promise((r) => setTimeout(r, LOOK_MS));
    local = await o.ask();
  }
  const said = otherPlugins(language, local, o.version).map((n) => n.message);
  if (said.length > 0 || o.replacedSame || !missing()) return said;
  return [doctorWords(language)("plugin_may_be_old", { version: o.version })];
}
