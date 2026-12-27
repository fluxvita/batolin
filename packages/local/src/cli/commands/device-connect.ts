// `batolin device connect` (4.13, 4.14 device.connect): the local process connects to the cloud
// again, e.g. after its connection was replaced (5.10). On a LAN it looks for the hub at once; one
// with another certificate, which the device would follow only after a wait, is followed now when
// the person at it says that the code is right (decision 0052). --back undoes such a step.

import type { Client } from "../../client.ts";
import { RequestError } from "../../client.ts";
import type { CloudStatus, OtherHub } from "../../cloud/cloud-link.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { readLine, yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { hubWaitsThere } from "../doctor-lan.ts";
import { visible } from "../picker.ts";
import { waiting } from "../waiting.ts";
import { connectsNoMore } from "./doctor.ts";
import { interactive } from "./hub.ts";

/** Replaced by tests: the person, and how long the hub is looked for. */
export const deviceConnectHooks = {
  interactive,
  yes: yesNo,
  line: readLine,
  waitMs: 20_000,
  lookMs: 250,
};

const code = (s: string) => s.replace(/-/g, "").toUpperCase();

export const deviceConnect: Command = {
  name: "device connect",
  summary:
    "connect to the cloud or LAN hub again, look for the hub now, or go back to the last one",
  usage: "batolin device connect [--certificate <certificate code> | --back]",
  options: { certificate: { type: "string" }, back: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const given = values["certificate"] as string | undefined;
    if (given !== undefined && values["back"] === true) {
      throw new UsageError("--certificate and --back are two things: give one");
    }
    const client = await ctx.connect();
    if (values["back"] === true) return goBack(ctx, client);
    await client.request("device.connect", {}, { signal: ctx.signal });
    const upstream = upstreamForEnv(ctx.env);
    if (upstream !== "the hub") {
      ctx.emit({}, () => `connecting to ${upstream} again; see batolin local status`);
      return EXIT.ok;
    }
    const s = await waiting(ctx, "Looking for the hub on this network", () => looked(ctx, client));
    const state = s.state === "connected" ? "connected" : s.hub_waiting ? "hub_waiting" : null;
    // The hub is there, and does not take this device; or its own files are of no use.
    const why = connectsNoMore("en", s);
    if (why !== null) {
      // This very command is what doctor says of it: here it was taken again just now.
      const message =
        s.state === "replaced"
          ? "another connection took this device's place again: this data directory is in use on another computer too, or somebody has its key. If it is not you, revoke this device from another of yours: batolin device revoke <this device>"
          : why.message;
      throw new RequestError({ code: "not_allowed", message });
    }
    if (state === null && s.other_hubs.length > 0) return over(ctx, client, s, given);
    if (state === null && given !== undefined) {
      throw new RequestError({
        code: "not_found",
        message: "no hub of this network was found: nothing changed",
      });
    }
    ctx.emit({ state: state ?? s.state }, () =>
      state === "connected"
        ? `connected to the hub at ${visible(s.origin ?? "?")}`
        : state === "hub_waiting"
          ? hubWaitsThere(visible(s.origin ?? "?"), "en")
          : "the hub was not found; it is looked for again at intervals: see batolin doctor",
    );
    return EXIT.ok;
  },
};

/** The connection's state once there is something to say, or the time is over. */
async function looked(ctx: CommandContext, client: Client): Promise<CloudStatus> {
  const end = Date.now() + deviceConnectHooks.waitMs;
  for (;;) {
    const { cloud } = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      cloud: CloudStatus;
    };
    const s = { ...cloud, other_hubs: cloud.other_hubs ?? [] };
    const passing = s.state === "offline" || s.state === "connecting";
    if (!passing || s.hub_waiting || s.other_hubs.length > 0 || Date.now() >= end) return s;
    await new Promise((r) => setTimeout(r, deviceConnectHooks.lookMs));
  }
}

/** Hubs with another certificate, and not the pinned one: over to one of them, if it is theirs. */
async function over(
  ctx: CommandContext,
  client: Client,
  s: CloudStatus,
  given: string | undefined,
): Promise<number> {
  const others = s.other_hubs;
  let to =
    given === undefined ? undefined : others.find((o) => code(o.certificate) === code(given));
  if (given !== undefined && to === undefined) {
    throw new UsageError(
      `--certificate ${given}: none found has that code (${others.map((o) => o.certificate).join(", ")}): nothing changed`,
    );
  }
  if (to === undefined) {
    ctx.stderr.write(
      [
        `The hub this device knows, at ${visible(s.origin ?? "?")}, is not there. ${others.length === 1 ? "Another was" : `${others.length} others were`} found, made with its key:`,
        ...others.map(
          (o, i) =>
            `  ${others.length === 1 ? "" : `${i + 1}. `}certificate ${o.certificate}, at ${visible(o.origin)}${o.until === null ? "; this device went back from it once" : ""}`,
        ),
        "It is yours if you restored the hub from a backup, or gave it a new certificate, and batolin hub status on that computer shows the same code. If not, somebody has a backup of your hub, and could read what this device sends.",
        "",
      ].join("\n"),
    );
    if (!deviceConnectHooks.interactive(ctx)) {
      throw new UsageError("not in a terminal: give --certificate <certificate code>");
    }
    to = (await which(ctx, others)) ?? undefined;
    if (to === undefined) {
      ctx.stderr.write("batolin: nothing changed\n");
      return EXIT.ok;
    }
  }
  const { origin, certificate } = to;
  const r = (await client.request("device.connect", { certificate }, { signal: ctx.signal })) as {
    state?: unknown;
  };
  if (r.state === "pinned") {
    ctx.emit(
      { state: "pinned" },
      () => "the hub this device knows is there again: it stays with it",
    );
    return EXIT.ok;
  }
  ctx.emit({ state: "followed", address: origin, certificate }, () =>
    [
      `this device goes to the hub at ${visible(origin)} now, certificate ${certificate}`,
      "Should this have been a mistake: batolin device connect --back, within 30 days",
    ].join("\n"),
  );
  return EXIT.ok;
}

async function which(ctx: CommandContext, others: OtherHub[]): Promise<OtherHub | null> {
  const [only] = others;
  if (others.length === 1 && only !== undefined) {
    const question = `Does it show ${only.certificate} there, and shall this device go to it?`;
    return (await deviceConnectHooks.yes(ctx, question)) ? only : null;
  }
  const answer = await deviceConnectHooks.line(
    ctx,
    "The one that shows its code there, by number (Enter for none): ",
  );
  if (answer === null || answer.trim() === "") return null;
  const its = /^\d+$/.test(answer.trim()) ? others[Number(answer) - 1] : undefined;
  if (its === undefined)
    throw new UsageError(`${visible(answer)} is none of them: nothing changed`);
  return its;
}

async function goBack(ctx: CommandContext, client: Client): Promise<number> {
  const r = (await client.request("device.connect", { back: true }, { signal: ctx.signal })) as {
    back_to?: unknown;
    certificate?: unknown;
  };
  // A local process from before 0.5.0 takes no notice of `back`.
  if (typeof r.back_to !== "string") {
    throw new RequestError({
      code: "internal",
      message: "nothing changed: the local process is of an older version. batolin start first",
    });
  }
  ctx.emit(r, () =>
    [
      `this device is back with the hub at ${visible(String(r.back_to))}, certificate ${visible(String(r.certificate))}, and does not follow the other one again`,
      "What this device sent meanwhile went to the other hub, and could be read there: going back does not undo that.",
      "If the other hub was not yours, somebody has a backup of your hub: batolin hub rekey, on a device of the administrator",
    ].join("\n"),
  );
  return EXIT.ok;
}
