// What devices.ts (making the directory) and entry.ts (checking it) agree on.

/** The temporary directory of one test, holding every device's data directory and HOME. */
export const E2E_ROOT_ENV = "BL_E2E_ROOT";
/** Set to 1: the command's streams pass for a terminal (entry.ts). */
export const E2E_TERMINAL_ENV = "BL_E2E_TERMINAL";
/** The directory's name begins with this (short: a socket's path is 104 bytes at most on macOS). */
export const E2E_PREFIX = "ble-";
/** A file in it, saying these tests made it. */
export const E2E_MARKER = "e2e-root";
