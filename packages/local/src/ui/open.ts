// Opening batolin ui in the browser (4.13 `batolin ui`): the address with the token goes into a
// temporary HTML file only its owner can read (0600, in `<data dir>/ui/`, 0700), which jumps to
// it (location.replace, with meta refresh as the fallback); the browser registered for `http` is
// given that file's path. The token is never in a process's command line. The `.html` handler
// is not used (often an editor): macOS asks LaunchServices for the `http` handler and opens the
// file with `open -b <bundle id>`; Linux asks `xdg-settings` and runs `gtk-launch`. When there is
// no registered handler (a new Mac has none until a browser is made the default), or another
// platform, or it fails, nothing is opened: the caller prints the address.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Runs a program (no shell); resolves with its exit code and standard output. */
export type Runner = (
  cmd: string,
  args: readonly string[],
) => Promise<{ code: number; stdout: string }>;

export const runProgram: Runner = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      const code = err === null ? 0 : typeof err.code === "number" ? err.code : 1;
      resolve({ code, stdout: String(stdout) });
    });
  });

/** The program and arguments that open `file` in the `http` browser, or null when unknown. */
export async function browserCommand(
  file: string,
  o: { platform?: NodeJS.Platform; run?: Runner; home?: string } = {},
): Promise<{ cmd: string; args: string[] } | null> {
  const platform = o.platform ?? process.platform;
  const run = o.run ?? runProgram;
  if (platform === "darwin") {
    const plist = join(
      o.home ?? homedir(),
      "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist",
    );
    const r = await run("plutil", ["-convert", "json", "-o", "-", plist]);
    if (r.code !== 0) return null;
    const id = httpHandler(r.stdout);
    return id === null ? null : { cmd: "open", args: ["-b", id, file] };
  }
  if (platform === "linux") {
    const r = await run("xdg-settings", ["get", "default-web-browser"]);
    const desktop = r.stdout.trim();
    if (r.code !== 0 || !/^[A-Za-z0-9._-]+\.desktop$/.test(desktop)) return null;
    return { cmd: "gtk-launch", args: [desktop, file] };
  }
  return null;
}

/** The bundle id LaunchServices has for the `http` scheme, from its plist as JSON, or null. */
export function httpHandler(json: string): string | null {
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch {
    return null;
  }
  const handlers = (doc as { LSHandlers?: unknown })?.LSHandlers;
  if (!Array.isArray(handlers)) return null;
  for (const h of handlers as Record<string, unknown>[]) {
    if (h?.["LSHandlerURLScheme"] !== "http") continue;
    const id = h["LSHandlerRoleAll"];
    if (typeof id === "string" && /^[A-Za-z0-9.-]+$/.test(id)) return id;
  }
  return null;
}

/** The launcher file: where it is, and its removal (once; never fails). */
export interface Launcher {
  path: string;
  remove(): void;
}

/**
 * Writes the launcher file for `url` in `<home>/ui/`: the directory made 0700 if missing, and
 * refused unless it is a directory (not a link) of this user with no permission for group or
 * other; the file created new (never an existing one), 0600. Throws with the reason.
 */
export function writeLauncher(
  home: string,
  url: string,
  uid: number = process.getuid?.() ?? -1,
): Launcher {
  const dir = uiDir(home, uid);
  const path = join(dir, `open-${randomBytes(8).toString("hex")}.html`);
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, launcherHtml(url));
  } finally {
    closeSync(fd);
  }
  let removed = false;
  return {
    path,
    remove() {
      if (removed) return;
      removed = true;
      rmSync(path, { force: true });
    },
  };
}

/**
 * `<home>/ui/`, batolin ui's own files (the launcher, seat.enter's scripts): made 0700 if missing,
 * and refused unless it is a directory (not a link) of this user with no permission for group or
 * other. Throws with the reason.
 */
export function uiDir(home: string, uid: number = process.getuid?.() ?? -1): string {
  const dir = join(home, "ui");
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (uid !== -1 && st.uid !== uid) throw new Error(`${dir} is not owned by this user`);
  if ((st.mode & 0o077) !== 0) {
    throw new Error(`${dir} has mode ${(st.mode & 0o777).toString(8)}: group or other may use it`);
  }
  return dir;
}

/** The launcher page: straight on to `url` (only URL characters: no escaping needed beyond JSON). */
export function launcherHtml(url: string): string {
  if (
    !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/[A-Za-z0-9_-]+\/#token=[A-Za-z0-9_-]+$/.test(url)
  ) {
    throw new Error("not a batolin ui address");
  }
  return `<!doctype html>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0;url=${url}">
<title>batolin ui</title>
<script>location.replace(${JSON.stringify(url)});</script>
`;
}
