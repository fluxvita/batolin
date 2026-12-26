// What devices.ts (making the directory) and entry.ts (checking it) agree on.

/** The temporary directory of one test, holding every device's data directory and HOME. */
export const E2E_ROOT_ENV = "BL_E2E_ROOT";
/** Set to 1: the command's streams pass for a terminal (entry.ts). */
export const E2E_TERMINAL_ENV = "BL_E2E_TERMINAL";
/** How many columns that terminal has; none said, it does not say either. */
export const E2E_COLUMNS_ENV = "BL_E2E_COLUMNS";
/** The directory's name begins with this (short: a socket's path is 104 bytes at most on macOS). */
export const E2E_PREFIX = "ble-";
/** The URL of one more module every process of a device loads, after loopback.ts (newer.ts). */
export const E2E_ALSO_ENV = "BL_E2E_ALSO";
/** The URL of the batolin sources a command runs, `…/src/`; this checkout's when not set. */
export const E2E_SRC_ENV = "BL_E2E_SRC";
/** Set on globalThis by loopback.ts: this process has the loopback interface alone and no UDP. */
export const E2E_CONFINED = Symbol.for("batolin.e2e.loopback");
/** A file in it, saying these tests made it. */
export const E2E_MARKER = "e2e-root";
/** The stand-in host whose sessions are processes of their own (host.ts, host-session.ts). */
export const HOST = "testhost";
