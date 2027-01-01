// `batolin device connect` (4.13, 4.14 device.connect): the local process connects to the cloud
// again, e.g. after its connection was replaced (5.10). On a LAN it looks for the hub at once; one
// with another certificate, which the device would follow only after a wait, is followed now when
// the person at it says that the code is right (decision 0052). --back undoes such a step.

import type { Client } from "../../client.ts";
import { RequestError } from "../../client.ts";
import type { CloudStatus, OtherHub } from "../../cloud/cloud-link.ts";
import { upstreamForEnv } from "../../cloud/deployment.ts";
import { readLine, yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { hubKnowsNot, hubWaitsThere, keptOff } from "../doctor-lan.ts";
import { visible } from "../picker.ts";
import { shownUpstream } from "../proposal-wait.ts";
import { waiting } from "../waiting.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { connectWords } from "../words/device-connect.ts";
import { sharedWords } from "../words/shared.ts";
import { connectsNoMore } from "./doctor.ts";
import { interactive } from "./hub.ts";

/** Replaced by tests: the person, and how long the hub is looked for. */
export const deviceConnectHooks = {
  interactive,
  yes: (ctx: CommandContext, question: string, language: Language) =>
    yesNoIn(language)(ctx, question),
  line: readLine,
  waitMs: 20_000,
  lookMs: 250,
};

const code = (s: string) => s.replace(/-/g, "").toUpperCase();

export const deviceConnect: Command = {
  name: "device connect",
  chinese: true,
  summary:
    "connect to the cloud or LAN hub again, look for the hub now, or go back to the last one",
  usage: "batolin device connect [--certificate <certificate code> | --back]",
  options: { certificate: { type: "string" }, back: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    // What is asked and refused goes to the terminal by standard error, the result by the other.
    const [language, outLanguage] = [await ctx.language("stderr"), await ctx.language("stdout")];
    const [say, out] = [connectWords(language), connectWords(outLanguage)];
    if (positionals.length > 0) throw new UsageError(say("no_arguments"));
    const given = values["certificate"] as string | undefined;
    if (given !== undefined && values["back"] === true) {
      throw new UsageError(say("two_things"));
    }
    const client = await ctx.connect();
    if (values["back"] === true) return goBack(ctx, client, language);
    await client.request("device.connect", {}, { signal: ctx.signal });
    const upstream = upstreamForEnv(ctx.env);
    if (upstream !== "the hub") {
      ctx.emit({}, () =>
        out("connecting", { upstream: ours(shownUpstream(upstream, outLanguage)) }),
      );
      return EXIT.ok;
    }
    const s = await waiting(ctx, say("looking"), () => looked(ctx, client));
    const state = s.state === "connected" ? "connected" : s.hub_waiting ? "hub_waiting" : null;
    // The hub is there, and does not take this device; or its own files are of no use.
    const why = connectsNoMore(language, s);
    if (why !== null) {
      // This very command is what doctor says of it: here it was taken again just now.
      const message = s.state === "replaced" ? say("replaced") : why.message;
      throw new RequestError({ code: "not_allowed", message });
    }
    if (state === null && s.other_hubs.length > 0) return over(ctx, client, s, given, language);
    if (state === null && given !== undefined) {
      throw new RequestError({
        code: "not_found",
        message: say("none_found"),
      });
    }
    if (state === null && s.not_known) {
      throw new RequestError({
        code: "not_allowed",
        message: hubKnowsNot(visible(s.origin ?? "?"), language),
      });
    }
    const off = keptOff(s, outLanguage);
    const kept =
      off === null ? null : sharedWords(outLanguage)("kept_off_again", { what: ours(off) });
    ctx.emit({ state: state ?? s.state }, () =>
      state === "connected"
        ? out("connected", { origin: visible(s.origin ?? "?") })
        : state === "hub_waiting"
          ? hubWaitsThere(visible(s.origin ?? "?"), outLanguage)
          : (kept ?? out("not_found")),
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
    if (!passing || s.hub_waiting || s.not_known || s.other_hubs.length > 0 || Date.now() >= end)
      return s;
    await new Promise((r) => setTimeout(r, deviceConnectHooks.lookMs));
  }
}

/** Hubs with another certificate, and not the pinned one: over to one of them, if it is theirs. */
async function over(
  ctx: CommandContext,
  client: Client,
  s: CloudStatus,
  given: string | undefined,
  language: Language,
): Promise<number> {
  const [say, out] = [connectWords(language), connectWords(await ctx.language("stdout"))];
  const others = s.other_hubs;
  let to =
    given === undefined ? undefined : others.find((o) => code(o.certificate) === code(given));
  if (given !== undefined && to === undefined) {
    throw new UsageError(
      say("not_that_code", {
        given: visible(given),
        codes: inARow(
          others.map((o) => o.certificate),
          language,
        ),
      }),
    );
  }
  if (to === undefined) {
    const origin = visible(s.origin ?? "?");
    ctx.stderr.write(
      [
        others.length === 1
          ? say("found_one", { origin })
          : say("found_more", { origin, count: String(others.length) }),
        ...others.map((o, i) => {
          const its = say(o.until === null ? "other_left" : "other", {
            code: o.certificate,
            origin: visible(o.origin),
          });
          return `  ${others.length === 1 ? "" : `${i + 1}. `}${its}`;
        }),
        say("whose"),
        "",
      ].join("\n"),
    );
    if (!deviceConnectHooks.interactive(ctx)) {
      throw new UsageError(say("no_terminal"));
    }
    to = (await which(ctx, others, language)) ?? undefined;
    if (to === undefined) {
      ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
      return EXIT.ok;
    }
  }
  const { origin, certificate } = to;
  const r = (await client.request("device.connect", { certificate }, { signal: ctx.signal })) as {
    state?: unknown;
  };
  if (r.state === "pinned") {
    ctx.emit({ state: "pinned" }, () => out("stays"));
    return EXIT.ok;
  }
  ctx.emit({ state: "followed", address: origin, certificate }, () =>
    [out("goes", { origin: visible(origin), code: certificate }), out("mistake")].join("\n"),
  );
  return EXIT.ok;
}

async function which(
  ctx: CommandContext,
  others: OtherHub[],
  language: Language,
): Promise<OtherHub | null> {
  const say = connectWords(language);
  const [only] = others;
  if (others.length === 1 && only !== undefined) {
    const question = say("does_it", { code: only.certificate });
    return (await deviceConnectHooks.yes(ctx, question, language)) ? only : null;
  }
  const answer = await deviceConnectHooks.line(ctx, say("which"));
  if (answer === null || answer.trim() === "") return null;
  const its = /^\d+$/.test(answer.trim()) ? others[Number(answer) - 1] : undefined;
  if (its === undefined) throw new UsageError(say("not_one", { given: visible(answer) }));
  return its;
}

async function goBack(ctx: CommandContext, client: Client, language: Language): Promise<number> {
  const out = connectWords(await ctx.language("stdout"));
  const r = (await client.request("device.connect", { back: true }, { signal: ctx.signal })) as {
    back_to?: unknown;
    certificate?: unknown;
  };
  // A local process from before 0.5.0 takes no notice of `back`.
  if (typeof r.back_to !== "string") {
    throw new RequestError({
      code: "internal",
      message: connectWords(language)("older"),
    });
  }
  ctx.emit(r, () =>
    [
      out("back", { origin: visible(String(r.back_to)), code: visible(String(r.certificate)) }),
      out("sent_there"),
      out("not_yours"),
    ].join("\n"),
  );
  return EXIT.ok;
}
