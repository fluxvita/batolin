/**
 * What the local process answers whatever arrives while it is stopping (4.13 `local.stop`): a
 * client whose hello it answers waits for it to go and connects again.
 */
export const STOPPING = { code: "internal", message: "the local process is stopping" } as const;
