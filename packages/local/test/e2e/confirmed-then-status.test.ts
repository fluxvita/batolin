import assert from "node:assert/strict";
import { it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CONFIRMED, hubUp, localsUp } from "./steps.ts";

// Fails if status, asked right after something was confirmed on this computer, still says that it
// waits to be confirmed (#922). Two in a row: the hub tells of changes once a second at most.
it("a proposal just confirmed: status does not say that it waits", {
  skip: NOT_AMONG_FEW,
  timeout: 120_000,
}, async (t) => {
  const all = devices(t);
  const box = all.device("box");
  await localsUp(all, [box]);
  await hubUp(all, box, await freePort("127.0.0.1"));
  for (const line of ["team", "lab"]) await box.ok(["line", "init", line]);
  for (const line of ["team", "lab"]) {
    await box.ok(["line", "share", line], { answers: CONFIRMED });
    const { stdout } = await box.ok(["status"]);
    assert.doesNotMatch(stdout, /waits? for this device/);
    const s = await box.json<{ cloud: { confirmable: number | null } }>(["local", "status"]);
    assert.equal(s.cloud.confirmable, 0, line);
  }
  all.done();
});
