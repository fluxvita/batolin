// A local account's name (5.11 "人"), on its own so the device side can check one (a hub's
// confirm_by, cloud/confirm-by.ts) without loading the hub's accounts.

/**
 * A local account's name: lowercase letters, digits, `.`, `_`, `-`, 1 to 32, a letter or digit
 * first.
 */
export const LAN_NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/;
