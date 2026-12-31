import assert from "node:assert/strict";
import { connect as tcp } from "node:net";
import { describe, it } from "node:test";
import type { TLSSocket } from "node:tls";
import { CLOSE_GRACE_MS } from "../../src/hub/lan/listening.ts";
import { CLOSE_TIMEOUT_MS } from "../../src/websocket.ts";
import { rig } from "./lan-rig.ts";

// A LAN hub told to stop, with somebody on it who does not go (#1249): it does not wait for them. On
// real computers one that had answered the close and then gone kept the network without a hub.

describe("a hub that stops", () => {
  // Fails if whoever keeps their side of the connection open keeps the hub from stopping: with the
  // close answered, not answered, or not through its handshake yet.
  for (const who of ["answered the close", "says nothing", "never said who it is"]) {
    it(`a device that ${who}, and does not end its side`, { timeout: 30_000 }, async (t) => {
      const r = await rig(t);
      if (who === "never said who it is") {
        const s = tcp({ host: "127.0.0.1", port: r.cloud.port, allowHalfOpen: true });
        t.after(() => s.destroy());
        s.on("error", () => {});
        await new Promise<void>((done) => s.once("connect", () => done()));
        // Taken by the hub as well: what comes after it was served.
        (await r.connect(r.members.other)).close();
      } else {
        const ch = await r.connect(r.members.spare);
        const s = (ch as unknown as { ws: { _socket: TLSSocket } }).ws._socket;
        const destroy = s.destroy.bind(s);
        t.after(() => void destroy());
        Object.assign(s, { allowHalfOpen: true, end: () => s, destroy: () => s });
        if (who === "says nothing") s.write = () => true;
      }
      const at = Date.now();
      await r.cloud.close();
      const took = Date.now() - at;
      assert.ok(took < Math.max(CLOSE_GRACE_MS, CLOSE_TIMEOUT_MS) + 2_000, `${took} ms`);
    });
  }
});
