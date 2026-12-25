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
import { readLine, yesNo } from "../asking.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { visible } from "../picker.ts";
import { connectHere, interactive, operatorHubDir } from "./hub.ts";
import { putAside, refuseUnfinished } from "./hub-remove.ts";

/** Replaced by tests: the person, and the network. */
export const hubSupersededHooks = {
  interactive,
  yes: yesNo,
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
  summary: "say whether another hub made with this one's key is yours",
  usage: "batolin hub superseded [--restored <certificate code> | --not-me]",
  options: { restored: { type: "string" }, "not-me": { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
    if (values["restored"] !== undefined && values["not-me"] === true) {
      throw new UsageError("--restored and --not-me are two answers: give one");
    }
    const dir = await operatorHubDir(ctx, "hub superseded");
    const home = join(dir, "..");
    const hub = readHub(dir);
    if (hub === null) {
      ctx.emit({ state: "none" }, () => "no hub on this machine");
      return EXIT.ok;
    }
    const s = await hubStatus(dir);
    refuseUnfinished(dir, s);
    if (s !== null && s.moved_away !== null) {
      throw refused("this hub was handed over: the other one is its successor", [
        "batolin hub status says where it went",
      ]);
    }
    // One said not to be theirs may be said to be after all, by its code.
    const known = () => (values["restored"] === undefined ? othersToAnswer(dir) : seen(dir, hub));
    if (known().length === 0) {
      const { discover, observe, addressCheck } = hubSupersededHooks;
      await lookForOthers(dir, hub, { discover, observe, addressCheck });
    }
    const others = known();
    if (others.length === 0) {
      ctx.emit({ state: "none", others: [] }, () =>
        [
          "no other hub made with this one's key has been seen",
          "It is looked for by mDNS: on a network that does not pass it, none is found",
        ].join("\n"),
      );
      return EXIT.ok;
    }
    return answerSuperseded(ctx, { home, dir, others }, values);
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
): Promise<number> {
  const { others } = a;
  const given = values["restored"];
  if (typeof given === "string") {
    const code = (s: string) => s.replace(/-/g, "").toUpperCase();
    const mine = others.find((o) => code(o.code) === code(given));
    if (mine === undefined) {
      throw new UsageError(
        `--restored ${given}: none of them has that code (${others.map((o) => o.code).join(", ")}): nothing changed`,
      );
    }
    return restored(ctx, a, mine);
  }
  if (values["not-me"] === true) return notMine(ctx, a);
  ctx.stderr.write(
    [
      `Another hub of this network was seen, made with this one's key${others.length === 1 ? "" : `: ${others.length} of them`}. Where it is and since when are by its own word:`,
      ...others.map(
        (o, i) =>
          `  ${others.length === 1 ? "" : `${i + 1}. `}certificate ${o.code}, at ${o.origin}, since ${new Date(o.at * 1000).toISOString()}`,
      ),
      "If you restored this hub from a backup, run batolin hub status on that computer: it is yours only if it shows the same code.",
      "",
    ].join("\n"),
  );
  if (!hubSupersededHooks.interactive(ctx)) {
    throw new UsageError("not in a terminal: give --restored <certificate code>, or --not-me");
  }
  const mine = await whichIsMine(ctx, others);
  if (mine !== null) return restored(ctx, a, mine);
  ctx.stderr.write(
    "Then somebody has a backup of this hub, or its key. This one goes on, and is to get a new certificate.\n",
  );
  if (await hubSupersededHooks.yes(ctx, "Is none of them yours, for certain?")) {
    return notMine(ctx, a);
  }
  ctx.stderr.write("batolin: nothing changed\n");
  return EXIT.ok;
}

async function whichIsMine(ctx: CommandContext, others: Other[]): Promise<Other | null> {
  const [only] = others;
  if (others.length === 1 && only !== undefined) {
    const question = `Did you restore it, and does it show ${only.code} there?`;
    return (await hubSupersededHooks.yes(ctx, question)) ? only : null;
  }
  const answer = await hubSupersededHooks.line(
    ctx,
    "The one you restored, which shows its code there, by number (Enter for none): ",
  );
  if (answer === null || answer.trim() === "") return null;
  const at = /^\d+$/.test(answer.trim()) ? Number(answer) - 1 : -1;
  const mine = others[at];
  if (mine === undefined)
    throw new UsageError(`${visible(answer)} is none of them: nothing changed`);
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
async function restored(ctx: CommandContext, a: Asked, to: Other): Promise<number> {
  const { home, dir } = a;
  const hub = readHub(dir);
  const s = await hubStatus(dir);
  if (hub === null || s === null) throw refused("the hub's files are gone: nothing changed");
  const stopped = await stopHub(dir);
  if (stopped.state === "timeout" || stopped.state === "unsure") {
    throw new RequestError({
      code: "internal",
      message: `the hub (pid ${stopped.pid}) has not stopped: nothing changed. batolin hub stop, then this again`,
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
  const aside = await putAside(home, dir, s, "superseded");
  const follows = own !== null && (inTime || !pinsThis);
  if (follows) await connectHere(ctx);
  const others = a.others.filter((o) => o.fingerprint !== to.fingerprint && !o.not_mine);
  const result = {
    ...{ state: "superseded", by: to.code, address: to.origin, put_aside: aside },
    ...{ undelivered: waiting, follows },
  };
  ctx.emit(result, () =>
    [
      `this hub is over: the network's hub is the one at ${to.origin}, certificate ${to.code}`,
      `Its files are put aside: ${aside}. They hold its private key and all its state; batolin deletes nothing of it. Delete it yourself once you are sure.`,
      ...(waiting === null || waiting === 0
        ? []
        : [
            `${waiting} message${waiting === 1 ? "" : "s"} it had not delivered ${waiting === 1 ? "stays" : "stay"} there, and ${waiting === 1 ? "its sender is" : "their senders are"} not told. What was changed on this hub since the backup is not in the other one either.`,
          ]),
      "Its other devices look for the new hub by themselves, and follow it once they have not found this one for 10 minutes; at once with batolin device connect on them.",
      ...(follows || own === null
        ? []
        : [
            `This computer cannot follow by itself any more (more than 30 days): batolin device rejoin <this device> on another of your devices, then batolin device join --lan ${to.origin.slice("https://".length)} --rejoin here`,
          ]),
      ...(others.length === 0
        ? []
        : [
            `Not yours: ${others.map((o) => `${o.code} at ${o.origin}`).join(", ")}. Somebody has a backup of this hub. The new one has another certificate; have your devices on soon, so that each finds it before the other.`,
          ]),
      `Should this have been a mistake: batolin hub restore ${aside} --stale`,
    ].join("\n"),
  );
  return EXIT.ok;
}

/** None is theirs: somebody has the key. This hub goes on, and says so until it has another. */
async function notMine(ctx: CommandContext, a: Asked): Promise<number> {
  const { home, dir, others } = a;
  const hub = readHub(dir);
  if (hub === null) throw refused("the hub's files are gone: nothing changed");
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
          message: `the answer is kept, and the hub has not gone on yet: batolin hub status (its log: ${s.log})`,
        });
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    await connectHere(ctx);
  }
  if (!running && hubEnabled(dir)) {
    const started = await spawnHub(home, ctx.env);
    if (!started.ok) {
      throw new RequestError({
        code: "internal",
        message: `the answer is kept, and the hub did not start: ${started.reason}`,
      });
    }
    running = true;
    await connectHere(ctx);
  }
  ctx.emit({ state: "not_mine", codes: others.map((o) => o.code), running }, () =>
    [
      running
        ? "this hub goes on"
        : "the answer is kept; the hub is stopped, and batolin hub start starts it",
      "Somebody has a backup of it, and can pass for it. Give it a new certificate now: batolin hub rekey, on a device of the administrator. Until then batolin doctor goes on saying so.",
      "A device that went with the other one joins again: batolin device rejoin <device>, then batolin device join --lan <address> --rejoin on it.",
    ].join("\n"),
  );
  return EXIT.ok;
}
