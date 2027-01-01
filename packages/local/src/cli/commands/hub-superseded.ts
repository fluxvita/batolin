// `batolin hub superseded` (5.11, decision 0052 section 6): another hub of this network has been
// seen, made with this one's key. Either the person restored it, and this one is over; or somebody
// has a backup of it. From here the two look the same, so the person says which, in their own
// terminal, by the code of the other's certificate; hub start asks the same when it meets one.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AdvisedError, RequestError } from "../../client.ts";
import { writeCloudFile } from "../../cloud/cloud-file.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { hubEnabled, hubStatus, spawnHub, stopHub } from "../../hub/lan/control.ts";
import { type Hub, readHub } from "../../hub/lan/hub-data.ts";
import { discover } from "../../hub/lan/mdns/service.ts";
import { movedAddressProblem } from "../../hub/lan/moved.ts";
import { observeHub } from "../../hub/lan/observe.ts";
import {
  answerNotMine,
  lookForOthers,
  type Other,
  othersSeen,
  unanswered,
} from "../../hub/lan/superseded.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { readLine, yesNoIn } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { hubWords } from "../words/hub.ts";
import { supersededWords } from "../words/hub-superseded.ts";
import { connectHere, interactive, operatorHubDir } from "./hub.ts";
import { putAside, refuseUnfinished } from "./hub-remove.ts";

/** Replaced by tests: the person, and the network. */
export const hubSupersededHooks = {
  interactive,
  yes: (ctx: CommandContext, question: string, language: Language) =>
    yesNoIn(language)(ctx, question),
  line: readLine,
  discover: () => discover(),
  observe: (origin: string) => observeHub(origin),
  addressCheck: movedAddressProblem as (address: unknown) => string | null,
  now: () => new Date(),
};

/** How long the hub may take to go on once it is answered. */
const GOES_ON_MS = 15_000;

const refused = (message: string, advice: string[] = []) =>
  new AdvisedError("not_allowed", message, advice);

const seen = (dir: string, hub: Hub) => othersSeen(dir, hub, hubSupersededHooks.addressCheck);

/** The other hubs that the hub in `dir` waits for an answer about. */
export function othersToAnswer(dir: string): Other[] {
  const hub = readHub(dir);
  return hub === null ? [] : unanswered(seen(dir, hub));
}

export const hubSuperseded: Command = {
  name: "hub superseded",
  chinese: true,
  summary: "say whether another hub made with this one's key is yours",
  usage: "batolin hub superseded [--restored <certificate code> | --not-me]",
  options: { restored: { type: "string" }, "not-me": { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    const language = await ctx.language("stderr");
    const [say, out] = [supersededWords(language), supersededWords(await ctx.language("stdout"))];
    const [more] = positionals;
    if (more !== undefined) throw new UsageError(say("unexpected", { given: visible(more) }));
    if (values["restored"] !== undefined && values["not-me"] === true) {
      throw new UsageError(say("one_answer"));
    }
    const dir = await operatorHubDir(ctx, "hub superseded");
    const home = join(dir, "..");
    const hub = readHub(dir);
    if (hub === null) {
      ctx.emit({ state: "none" }, () => out("no_hub"));
      return EXIT.ok;
    }
    const s = await hubStatus(dir);
    refuseUnfinished(dir, s, language);
    if (s !== null && s.moved_away !== null) {
      throw refused(say("handed_over"), [say("handed_over_see")]);
    }
    // One said not to be theirs may be said to be after all, by its code.
    const known = () => (values["restored"] === undefined ? othersToAnswer(dir) : seen(dir, hub));
    if (known().length === 0) {
      const { discover, observe, addressCheck } = hubSupersededHooks;
      await lookForOthers(dir, hub, { discover, observe, addressCheck });
    }
    const others = known();
    if (others.length === 0) {
      ctx.emit({ state: "none", others: [] }, () => [out("none_seen"), out("none_how")].join("\n"));
      return EXIT.ok;
    }
    return answerSuperseded(ctx, { home, dir, others }, values, language);
  },
};

interface Asked {
  home: string;
  dir: string;
  others: Other[];
}

/** The question, answered by `values` or by the person, and what follows from the answer. */
export async function answerSuperseded(
  ctx: CommandContext,
  a: Asked,
  values: Record<string, unknown>,
  /** The command's: hub start asks this too. */
  language: Language,
): Promise<number> {
  const say = supersededWords(language);
  const { others } = a;
  const given = values["restored"];
  if (typeof given === "string") {
    const code = (s: string) => s.replace(/-/g, "").toUpperCase();
    const mine = others.find((o) => code(o.code) === code(given));
    if (mine === undefined) {
      throw new UsageError(
        say("not_that_code", {
          given: visible(given),
          codes: inARow(
            others.map((o) => o.code),
            language,
          ),
        }),
      );
    }
    return restored(ctx, a, mine, language);
  }
  if (values["not-me"] === true) return notMine(ctx, a, language);
  ctx.stderr.write(
    [
      others.length === 1 ? say("seen_one") : say("seen_more", { count: String(others.length) }),
      ...others.map((o, i) => {
        const time = localTime(o.at * 1000);
        const its = say("other", { code: o.code, origin: o.origin, time });
        return `  ${others.length === 1 ? "" : `${i + 1}. `}${its}`;
      }),
      say("compare"),
      "",
    ].join("\n"),
  );
  if (!hubSupersededHooks.interactive(ctx)) {
    throw new UsageError(say("no_terminal"));
  }
  const mine = await whichIsMine(ctx, others, language);
  if (mine !== null) return restored(ctx, a, mine, language);
  ctx.stderr.write(`${say("then_somebody")}\n`);
  if (await hubSupersededHooks.yes(ctx, say("for_certain"), language)) {
    return notMine(ctx, a, language);
  }
  ctx.stderr.write(`batolin: ${say("nothing_changed")}\n`);
  return EXIT.ok;
}

async function whichIsMine(
  ctx: CommandContext,
  others: Other[],
  language: Language,
): Promise<Other | null> {
  const say = supersededWords(language);
  const [only] = others;
  if (others.length === 1 && only !== undefined) {
    const question = say("did_you", { code: only.code });
    return (await hubSupersededHooks.yes(ctx, question, language)) ? only : null;
  }
  const answer = await hubSupersededHooks.line(ctx, say("which"));
  if (answer === null || answer.trim() === "") return null;
  const at = /^\d+$/.test(answer.trim()) ? Number(answer) - 1 : -1;
  const mine = others[at];
  if (mine === undefined) throw new UsageError(say("not_one", { given: visible(answer) }));
  return mine;
}

/** The messages the hub in `dir` still has for some device; null when it cannot be read. */
function undelivered(dir: string): number | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(join(dir, "relay.db"), { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    const r = db
      .prepare("SELECT count(DISTINCT message_id) AS n FROM items WHERE kind = 'deliver'")
      .get() as { n: number };
    return r.n;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Theirs: this hub ends, its files put aside, and this computer's device goes to the other. */
async function restored(
  ctx: CommandContext,
  a: Asked,
  to: Other,
  language: Language,
): Promise<number> {
  const outLanguage = await ctx.language("stdout");
  const [say, out] = [supersededWords(language), supersededWords(outLanguage)];
  const { home, dir } = a;
  const hub = readHub(dir);
  const s = await hubStatus(dir);
  if (hub === null || s === null) throw refused(say("files_gone"));
  const stopped = await stopHub(dir);
  if (stopped.state === "timeout" || stopped.state === "unsure") {
    throw new RequestError({
      code: "internal",
      message: say("not_stopped", { pid: String(stopped.pid) }),
    });
  }
  const waiting = undelivered(dir);
  // This computer's device first: cut short before the hub is put aside, this again finishes it.
  const { dir: place, cloud } = theRegistration(home);
  const own = cloud.kind === "present" ? cloud.file : null;
  const pinsThis = own?.fingerprint === hub.file.certificate.fingerprint;
  const inTime = hubSupersededHooks.now().getTime() < to.exp * 1000;
  if (own !== null && pinsThis && inTime) {
    writeCloudFile(place, {
      ...own,
      ...{ origin: to.origin, certificate: to.certificate },
      ...{ fingerprint: to.fingerprint, epoch: to.epoch },
    });
  }
  const aside = await putAside(home, dir, s, "superseded", language);
  const follows = own !== null && (inTime || !pinsThis);
  if (follows) await connectHere(ctx, hubWords(language));
  const others = a.others.filter((o) => o.fingerprint !== to.fingerprint && !o.not_mine);
  const result = {
    ...{ state: "superseded", by: to.code, address: to.origin, put_aside: aside },
    ...{ undelivered: waiting, follows },
  };
  ctx.emit(result, () =>
    [
      out("over", { origin: to.origin, code: to.code }),
      out("aside", { path: aside }),
      ...(waiting === null || waiting === 0 ? [] : [out("undelivered", { n: waiting })]),
      out("others_follow"),
      ...(follows || own === null
        ? []
        : [out("cannot_follow", { address: to.origin.slice("https://".length) })]),
      ...(others.length === 0 ? [] : [out("not_yours", { others: codesAt(others, outLanguage) })]),
      out("mistake", { path: aside }),
    ].join("\n"),
  );
  return EXIT.ok;
}

const codesAt = (others: Other[], language: Language) => {
  const say = supersededWords(language);
  const each = others.map((o) => say("code_at", { code: o.code, origin: o.origin }));
  return ours(inARow(each, language));
};

/** None is theirs: somebody has the key. This hub goes on, and says so until it has another. */
async function notMine(ctx: CommandContext, a: Asked, language: Language): Promise<number> {
  const [say, out] = [supersededWords(language), supersededWords(await ctx.language("stdout"))];
  const { home, dir, others } = a;
  const hub = readHub(dir);
  if (hub === null) throw refused(say("files_gone"));
  const prints = others.map((o) => o.fingerprint);
  // Read before the answer is there: one that waits goes on as soon as it is.
  const before = await hubStatus(dir);
  answerNotMine(dir, hub, prints, hubSupersededHooks.addressCheck);
  let running = before?.running === true;
  // The one that waited goes on by itself, its answer being there (waiting.ts).
  if (before?.waiting === true) {
    const end = Date.now() + GOES_ON_MS;
    for (let s = before; !s.running || s.waiting; s = (await hubStatus(dir)) ?? before) {
      if (Date.now() >= end) {
        throw new RequestError({
          code: "internal",
          message: say("kept_not_yet", { path: s.log }),
        });
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    await connectHere(ctx, hubWords(language));
  }
  if (!running && hubEnabled(dir)) {
    const started = await spawnHub(home, ctx.env);
    if (!started.ok) {
      throw new RequestError({
        code: "internal",
        message: say("kept_not_started", { why: started.reason }),
      });
    }
    running = true;
    await connectHere(ctx, hubWords(language));
  }
  ctx.emit({ state: "not_mine", codes: others.map((o) => o.code), running }, () =>
    [out(running ? "goes_on" : "kept_stopped"), out("rekey"), out("went_with_it")].join("\n"),
  );
  return EXIT.ok;
}
