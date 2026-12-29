// `batolin ui --app` (4.13 "桌面应用", decision 0060): run by the desktop app, a window on the page.
// It is given the address by its standard output, a pipe, and nothing else is: no file, no command
// line. And it is gone when the app is, however that went: its standard input ends, or, where
// another of the app's children holds the other end, its parent is another process.

import { fstatSync } from "node:fs";
import type { Readable } from "node:stream";

/**
 * What the app and this command have agreed on (the line below, and the list of what the page may
 * tell the app): one more only when an app of the other number could not go on. Not `ui.info`'s
 * `api`, which is between the page and this process.
 */
export const APP_CONTRACT = 1;

/** How often the parent is looked at (4.13; initial value). */
const PARENT_LOOK_MS = 2_000;

/** Whether a standard stream is a pipe, or one of a pair of sockets, as a program's child is given. */
export function isPiped(fd: 0 | 1): boolean {
  try {
    const s = fstatSync(fd);
    return s.isFIFO() || s.isSocket();
  } catch {
    return false;
  }
}

export interface AppWatch {
  /** Aborted once the app is gone. */
  gone: AbortSignal;
  /** No longer looked at; standard input let go, so that it keeps nothing running. */
  stop(): void;
}

/** From now on: until `stdin` ends, or `parent` is not what it was. What is read is not looked at. */
export function watchApp(
  stdin: Readable,
  parent: () => number = () => process.ppid,
  lookMs: number = PARENT_LOOK_MS,
): AppWatch {
  const ended = new AbortController();
  const end = () => ended.abort(new Error("the app is gone"));
  for (const event of ["end", "close", "error"]) stdin.on(event, end);
  stdin.resume();
  const first = parent();
  // Gone before it was looked at: taken over by the system's first process already.
  if (first === 1) end();
  const look = setInterval(() => {
    if (parent() !== first) end();
  }, lookMs);
  return {
    gone: ended.signal,
    stop() {
      clearInterval(look);
      stdin.destroy();
    },
  };
}
