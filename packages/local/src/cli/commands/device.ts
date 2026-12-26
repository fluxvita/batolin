// `batolin device show` (5.1): this device's key, by its public key's thumbprint (RFC 7638), or
// that there is none yet. It only reads: the key is made when the device joins, never here.
// `batolin device connect` (4.13, 4.14 device.connect): the local process connects to the cloud
// again, e.g. after its connection was replaced (5.10).

import { existsSync } from "node:fs";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { type DeviceKeyState, readDeviceKey } from "../../device-key.ts";
import { checkHome, resolveHome } from "../../home.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import type { Language } from "../words/catalogue.ts";
import { doctorWords } from "../words/doctor.ts";

/** This device's key where it is registered, or will be (the data directory checked, 4.2). */
export function deviceKeyIn(env: NodeJS.ProcessEnv): DeviceKeyState {
  const home = resolveHome(env);
  // No data directory yet: no key either.
  if (!existsSync(home)) return { kind: "absent" };
  return readDeviceKey(theRegistration(checkHome(home).path).dir);
}

/** The device key in words, for doctor and device show. */
export function deviceKeyText(language: Language, state: DeviceKeyState): string {
  const say = doctorWords(language);
  switch (state.kind) {
    case "present":
      return say("key_is", { id: state.key.thumbprint });
    case "absent":
      return say("key_none");
    case "unusable":
      return say("key_refused", { why: state.reason });
  }
}

/** The device key as --json gives it. */
export function deviceKeyJson(state: DeviceKeyState): Record<string, unknown> {
  switch (state.kind) {
    case "present":
      return { state: "present", thumbprint: state.key.thumbprint };
    case "absent":
      return { state: "absent" };
    case "unusable":
      return { state: "unusable", reason: state.reason };
  }
}

export const deviceShow: Command = {
  name: "device show",
  summary: "show this device's key (its public key's thumbprint), or that there is none yet",
  usage: "batolin device show",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const state = deviceKeyIn(ctx.env);
    ctx.emit(deviceKeyJson(state), () => deviceKeyText("en", state));
    // A refused key file is an error-level problem (4.13), as in doctor.
    return state.kind === "unusable" ? EXIT.problems : EXIT.ok;
  },
};

export const deviceConnect: Command = {
  name: "device connect",
  summary: "connect to the cloud or LAN hub again (after this device's connection was replaced)",
  usage: "batolin device connect",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const client = await ctx.connect();
    const result = await client.request("device.connect");
    ctx.emit(
      result,
      () => `connecting to ${upstreamForEnv(ctx.env)} again; see batolin local status`,
    );
    return EXIT.ok;
  },
};
