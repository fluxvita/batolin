// Loaded by the processes of a device that looks for its hub (Device.also), on the network of
// one-lan.ts, where there is no multicast: mDNS finds the hub whose directory is
// BL_E2E_HUB_FOUND, with what that hub advertises (5.11 "发现"), read from its own hub.json. All
// that the device does with what it found is batolin's own.

import "./one-lan.ts";
import { registerHooks } from "node:module";

const dir = process.env["BL_E2E_HUB_FOUND"];
if (dir === undefined) throw new Error("finds-hub: not set up");

registerHooks({
  load(url, context, next) {
    const r = next(url, context);
    if (!url.endsWith("/src/hub/lan/mdns/service.ts")) return r;
    const text = String(r.source);
    const source = text.replace(/^export async function discover\(/m, "async function asked(");
    if (source === text) throw new Error("finds-hub: no discover in service.ts");
    return {
      ...r,
      source: `${source}
import { readFileSync as readHubFile } from "node:fs";
void asked;
export async function discover(): Promise<Found[]> {
  const hub = JSON.parse(readHubFile(${JSON.stringify(`${dir}/hub.json`)}, "utf8"));
  return [{
    address: hub.listen.address,
    port: hub.port,
    networkId: hub.network_id,
    fingerprint10: hub.certificate.fingerprint.slice(0, 10),
  }];
}
`,
    };
  },
});
