import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { bindable, freePort } from "./ports.ts";

// Fails if a port for a hub is given from the ephemeral range (where any listen(0) or outgoing
// connection running alongside may be given it before the hub listens: EADDRINUSE), or one that
// cannot be listened on now on every address asked.
test("freePort: below the ephemeral ranges, bindable now", async () => {
  for (let i = 0; i < 20; i++) {
    const port = await freePort("127.0.0.1");
    assert.ok(port >= 1024 && port < 32_768, String(port));
    assert.equal(await bindable("127.0.0.1", port), true);
  }
  // One taken is not given.
  const taken = createServer();
  const port = await freePort("127.0.0.1");
  await new Promise<void>((r) => taken.listen(port, "127.0.0.1", () => r()));
  try {
    assert.equal(await bindable("127.0.0.1", port), false);
  } finally {
    await new Promise((r) => taken.close(r));
  }
});
