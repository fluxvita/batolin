// `batolin start`'s last step (4.13 "几台电脑", decision 0041): several computers used together. It
// only runs the commands there are, in order: here, hub start, line share, line use, device
// approve; on another computer, device join --lan, device lines add, line use; on another person's
// hub, device join --lan --pair, which goes on to their invitations. Every question,
// confirmation page, passphrase and check code of theirs stays, and no passphrase is kept for the
// next. What is done already is seen in the files and the local process, never remembered, so
// start --several goes on wherever it was left.

import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AbortedError, AdvisedError, Client, RequestError } from "../../client.ts";
import { theRegistration } from "../../cloud/registrations.ts";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { hubDir, hubStatus, runningHub } from "../../hub/lan/control.ts";
import { readHub } from "../../hub/lan/hub-data.ts";
import { linesTaken } from "../../local/hub-standing.ts";
import { inCurly } from "../../names.ts";
import { terminalOf } from "../asking.ts";
import { cloudLines } from "../cloud-lines.ts";
import { type Command, type CommandContext, EXIT, type OptionValues } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import { LANGUAGE_FILE } from "../language.ts";
import type { Choice, Question, Steps } from "../look.ts";
import { enterWithin, visible } from "../picker.ts";
import { waiting } from "../waiting.ts";
import { waitingInviteLine, waitingInvites } from "../waiting-invites.ts";
import { inARow, type Language, ours } from "../words/catalogue.ts";
import { type SeveralWords, severalWords } from "../words/several.ts";
import { deviceApprove } from "./device-approve.ts";
import { deviceJoin, deviceJoinCommand, nearbyHubs, whichHub } from "./device-join.ts";
import { deviceLinesAdd, whoseLines } from "./device-lines.ts";
import { hubStart, joinCommand } from "./hub.ts";
import type { Asked } from "./invites.ts";
import { lineUse } from "./line.ts";
import { lineShare } from "./line-share.ts";

/** What was answered, so that it is not asked again (4.13). */
export const START_FILE = "start.json";
/** How the step is come back to. */
export const SEVERAL = "batolin start --several";
/** How long the hub's computer waits for the others, and how often it looks (initial values). */
const JOINS_WAIT_MS = 15 * 60_000;
const JOINS_LOOK_MS = 5_000;
/** How long a stopped step looks for what was done all the same (initial value). */
const SETTLE_MS = 2_000;

/** What the step uses that tests replace: the person's answers, the commands, the network. */
export interface SeveralDeps {
  /** One of `choices` by its index; null: given up. */
  choose?: (q: Question, choices: Choice[]) => Promise<number | null>;
  /** Any of `choices`, none chosen at first; null: given up. */
  chooseSome?: (q: Question, choices: Choice[], none: string) => Promise<number[] | null>;
  /** A line typed, `initial` when nothing is; `wrong`: why it is not taken. Null: given up. */
  type?: (
    q: Question,
    initial: string,
    wrong: (text: string) => string | null,
  ) => Promise<string | null>;
  /** Waits up to `ms`; whether the person pressed Enter or Ctrl-C meanwhile. */
  pause?: (ctx: CommandContext, ms: number) => Promise<boolean>;
  run?: (
    ctx: CommandContext,
    command: Command,
    values: OptionValues,
    positionals: string[],
  ) => Promise<number | undefined>;
  nearby?: typeof nearbyHubs;
  joinsWaitMs?: number;
}

/** What start.json says (4.13 step 5): empty when it is not there or cannot be read. */
function startAnswers(home: string): Record<string, unknown> {
  try {
    const doc = JSON.parse(readOwnFile(join(home, START_FILE)) ?? "null") as unknown;
    return doc !== null && typeof doc === "object" && !Array.isArray(doc)
      ? (doc as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Keeps an answer there; every other key stays, those not known here too. */
function keepAnswer(home: string, answer: Record<string, unknown>): void {
  const doc = { ...startAnswers(home), version: 1, ...answer };
  replaceOwnFile(home, START_FILE, `${JSON.stringify(doc)}\n`);
}

/** Whether "not now" was answered before; a file that cannot be read counts as not. */
export function answeredLater(home: string): boolean {
  return startAnswers(home)["several"] === "later";
}

/** How often start says how to change the language (decision 0054, 2). */
const LANGUAGE_TOLD = 3;

/** Whether start is to say it now, counted: not to one who chose, nor more than so often. */
export function tellsLanguage(home: string): boolean {
  if (existsSync(join(home, LANGUAGE_FILE))) return false;
  const told = startAnswers(home)["language_told"];
  const n = typeof told === "number" ? told : 0;
  if (n >= LANGUAGE_TOLD) return false;
  try {
    keepAnswer(home, { language_told: n + 1 });
  } catch {
    // Not counted: said once more than it need be, and nothing else of start's fails for it.
  }
  return true;
}

/** An account found: its host, and its directory (null: a host with one login has none). */
export interface Found {
  host: string;
  dir: string | null;
}

/** By host, the accounts found that a person did not want (4.13 step 2); true: that of one login. */
function declinedAccounts(home: string): Record<string, string[] | true> {
  const doc = startAnswers(home)["declined"];
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return {};
  const out: Record<string, string[] | true> = {};
  for (const [host, v] of Object.entries(doc)) {
    if (v === true) out[host] = true;
    else if (Array.isArray(v)) out[host] = v.filter((x): x is string => typeof x === "string");
  }
  return out;
}

/** As kept and compared: its real path, or itself when it is not there. */
function realOf(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

export function isDeclined(home: string, f: Found): boolean {
  const v = declinedAccounts(home)[f.host];
  return f.dir === null ? v === true : Array.isArray(v) && v.includes(realOf(f.dir));
}

/** Found, and not wanted: not asked about again for its own sake. */
export function decline(home: string, found: readonly Found[]): void {
  if (found.length === 0) return;
  const declined = declinedAccounts(home);
  for (const { host, dir } of found) {
    const v = declined[host];
    declined[host] =
      dir === null ? true : [...new Set([...(Array.isArray(v) ? v : []), realOf(dir)])];
  }
  keepAnswer(home, { declined });
}

/** Taken in after all: no longer one that was not wanted. */
export function undecline(home: string, f: Found): void {
  if (!isDeclined(home, f)) return;
  const { [f.host]: v, ...others } = declinedAccounts(home);
  const gone = f.dir === null ? null : realOf(f.dir);
  const left = Array.isArray(v) ? v.filter((d) => d !== gone) : [];
  keepAnswer(home, { declined: left.length === 0 ? others : { ...others, [f.host]: left } });
}

/** By dsh account (DSH_HOME), its profiles that batolin's plugin was not wanted in (4.13 step 2). */
function unwantedProfiles(home: string): Record<string, unknown> {
  const doc = startAnswers(home)["dsh_profiles_declined"];
  return doc !== null && typeof doc === "object" && !Array.isArray(doc)
    ? (doc as Record<string, unknown>)
    : {};
}

export function profilesDeclined(home: string, dshHome: string): string[] {
  const list = unwantedProfiles(home)[dshHome];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

/** Exactly these from now on: those asked about and not chosen, none when all were. */
export function keepProfilesDeclined(home: string, dshHome: string, names: string[]): void {
  if (names.length === 0 && profilesDeclined(home, dshHome).length === 0) return;
  keepAnswer(home, { dsh_profiles_declined: { ...unwantedProfiles(home), [dshHome]: names } });
}

/** The accounts that No was answered for, or whose permission was taken back (4.13 step 2). */
export function allowAnswered(home: string): ReadonlySet<string> {
  const list = startAnswers(home)["allow_batolin_asked"];
  return new Set(Array.isArray(list) ? list.filter((x) => typeof x === "string") : []);
}

/** batolin start does not ask again whether these may run batolin's commands unasked. */
export function answeredAllow(home: string, dirs: readonly string[]): void {
  if (dirs.length === 0) return;
  keepAnswer(home, { allow_batolin_asked: [...new Set([...allowAnswered(home), ...dirs])] });
}

/** Whether this computer takes part in a line with others already (4.13 step 5). */
export async function sharesLine(client: Client, signal: AbortSignal): Promise<boolean> {
  const { cloud } = (await client.request("local.status", {}, { signal })) as {
    cloud?: { state?: unknown; lines?: unknown } | null;
  };
  return cloud?.state !== "none" && Array.isArray(cloud?.lines) && cloud.lines.length > 0;
}

/** This computer's part: a hub's own computer, a member of one, a public cloud's, none. */
export type Part = "hub" | "member" | "cloud" | null;

/**
 * This computer's part, from what its local process says it is registered to: the one place this
 * step learns it. With hub files here, it is that hub's computer only while registered to it, at
 * 127.0.0.1 and its port: one that gave its hub up and joined another's is a member there.
 */
export async function partOf(client: Client, home: string, signal: AbortSignal): Promise<Part> {
  const { cloud } = (await client.request("local.status", {}, { signal })) as {
    cloud?: { state?: unknown; mode?: unknown; origin?: unknown } | null;
  };
  if (cloud == null || cloud.state === "none") return null;
  if (cloud.mode === "cloud") return "cloud";
  if (typeof cloud.origin !== "string") return "member";
  const at = new URL(cloud.origin);
  const own = at.hostname === "127.0.0.1" ? readHub(hubDir(home)) : null;
  return own !== null && Number(at.port) === own.file.port ? "hub" : "member";
}

/** The person gave the step up (Ctrl-C, nothing typed, a command declined): no failure. */
class GaveUp extends Error {}

const defaults = (steps: Steps): Required<SeveralDeps> => ({
  choose: async (q, choices) => {
    const at = await steps.one(q, choices);
    return typeof at === "number" ? at : null;
  },
  chooseSome: async (q, choices, none) => {
    const { ending } = await steps.some(q, choices, { none });
    return ending === "done" ? choices.flatMap((c, i) => (c.selected ? [i] : [])) : null;
  },
  type: async (q, initial, wrong) => {
    const r = await steps.type(q, initial, wrong);
    return typeof r === "string" ? null : r.text;
  },
  pause: (ctx, ms) => enterWithin(terminalOf(ctx), ms),
  run: async (ctx, command, values, positionals) =>
    (await command.run(ctx, { values, positionals })) ?? undefined,
  nearby: nearbyHubs,
  joinsWaitMs: JOINS_WAIT_MS,
});

/** What the step is given: where the answers are kept, the default line, and what it draws on. */
interface Around {
  home: string;
  line: string;
  steps: Steps;
  /** What it says, and the commands it runs. */
  language: Language;
}

/**
 * The step. Whether something failed (start then exits 1); given up at any point is no failure:
 * what is done stays, and `stopped` says so: why, what is done, what is not, and how to go on.
 * `line`: the one the computers share.
 */
export async function severalComputers(
  ctx: CommandContext,
  o: Around,
  deps: SeveralDeps = {},
): Promise<{
  failed: boolean;
  stopped: string[] | null;
  line: string | null;
  accepted: Asked["joined"];
}> {
  const step = new Step(ctx, o, { ...defaults(o.steps), ...deps });
  try {
    await step.go();
    return { failed: false, stopped: null, line: step.line, accepted: step.accepted };
  } catch (err) {
    const quiet = err instanceof GaveUp || err instanceof AbortedError || ctx.signal.aborted;
    await step.settle();
    const { say } = step;
    const listed = (all: string[]) =>
      ours(all.reduce((a, b) => say("one_more", { all: ours(a), next: ours(b) })));
    const why =
      quiet && !(err instanceof GaveUp && err.message !== "")
        ? say("stopped")
        : say("stopped_why", { why: err instanceof Error ? err.message : String(err) });
    const stopped = [
      why,
      // What to do first, a step a line (main.ts does so for the command itself).
      ...(err instanceof AdvisedError ? err.advice : []),
      ...(step.done.length > 0 ? [say("done", { list: listed(step.done) })] : []),
      ...(step.left.length > 0 ? [say("left", { list: listed(step.left) })] : []),
      step.single === null ? say("go_on") : say("go_on_only", { command: step.single }),
    ];
    return { failed: !quiet, stopped, line: step.line, accepted: step.accepted };
  }
}

class Step {
  readonly done: string[] = [];
  /** What is still to come, the next one first. */
  left: string[] = [];
  /** The line the computers share, once it is known here; the first of several. */
  line: string | null = null;
  /** The invitations accepted in this run: where its person is to have a session join. */
  readonly accepted: Asked["joined"] = [];
  /** The command that does alone what is being done now. */
  single: string | null = null;
  readonly say: SeveralWords;
  private readonly ctx: CommandContext;
  private readonly o: Around;
  private readonly d: Required<SeveralDeps>;

  constructor(ctx: CommandContext, o: Around, d: Required<SeveralDeps>) {
    this.ctx = ctx;
    this.o = o;
    this.say = severalWords(o.language);
    this.d = d;
  }

  /**
   * What is being done now, as `left` has it first: what it is once done, how to see that it is,
   * and the command that goes on from there.
   */
  private doing: { what: string; done: () => Promise<boolean>; next: string } | null = null;

  /**
   * Stopped: a command may have done its part all the same, and been stopped in what it waited for
   * after it (a hub that runs, a computer joined, neither connected yet). Looked at, not assumed.
   */
  async settle(): Promise<void> {
    const now = this.doing;
    if (now === null || !(await now.done().catch(() => false))) return;
    this.left.shift();
    this.done.push(now.what);
    this.single = now.next;
  }

  /** The next thing to do is done, or was already (`kept` then false): one line of it. */
  private did(what: string, kept = true): void {
    this.doing = null;
    this.left.shift();
    if (kept) this.done.push(what);
    this.o.steps.step(what.replace(/^(the|this|a) /, (w) => w[0]?.toUpperCase() + w.slice(1)));
  }

  async go(): Promise<void> {
    let part = await this.part();
    if (part === "cloud") {
      this.o.steps.step(this.say("computers"), [this.say("on_cloud")]);
      return;
    }
    if (part === null) {
      const picked = await this.d.choose(
        {
          title: this.say("ask"),
          before: [this.say("ask_why")],
          after: [this.say("ask_later")],
        },
        [
          { label: this.say("not_now"), hint: this.say("by_default") },
          { label: this.say("start_hub") },
          { label: this.say("join_hub"), hint: this.say("your_own") },
          { label: this.say("pair_hub"), hint: this.say("join_theirs") },
        ],
      );
      if (picked === null) throw new GaveUp();
      if (picked === 0) {
        keepAnswer(this.o.home, { several: "later" });
        return;
      }
      if (picked === 3) return this.asGuest();
      part = picked === 1 ? "hub" : "member";
    }
    return part === "hub" ? this.asHub() : this.asMember();
  }

  /**
   * Runs `command`; its last result. A command that fails without a word fails the step. What it
   * asks and shows is its own, a code to compare or a passphrase among it: nothing is drawn beside
   * it, only an empty line before and after (0049).
   */
  private async run(
    command: Command,
    values: OptionValues,
    positionals: string[],
    /** Its result is said by the step alone. */
    quiet = false,
  ): Promise<Record<string, unknown>> {
    let last: unknown = null;
    const ctx: CommandContext = {
      ...this.ctx,
      emit: (result, text) => {
        last = result;
        if (!quiet) this.ctx.emit(result, text);
      },
    };
    if (!quiet) this.o.steps.apart();
    const code = (await this.d.run(ctx, command, values, positionals)) ?? EXIT.ok;
    if (!quiet) this.o.steps.apart();
    if (this.ctx.signal.aborted) throw new GaveUp();
    if (code !== EXIT.ok) {
      throw new RequestError({
        code: "internal",
        message: this.say("not_finished", { command: command.name }),
      });
    }
    return (last ?? {}) as Record<string, unknown>;
  }

  /** Whether this computer takes part in `lines`; asked anew, as the run's own signal may be over. */
  private async takesPart(lines: string[]): Promise<boolean> {
    const client = await Client.connect({
      client: { kind: "cli" },
      home: this.o.home,
      autospawn: false,
      signal: AbortSignal.timeout(SETTLE_MS),
    });
    try {
      const { cloud } = (await client.request("local.status")) as { cloud?: { lines?: unknown } };
      const here = cloud?.lines;
      return Array.isArray(here) && lines.every((l) => here.includes(l));
    } finally {
      client.close();
    }
  }

  private async part(): Promise<Part> {
    return partOf(await this.ctx.connect(), this.o.home, this.ctx.signal);
  }

  private async typed(
    q: Question,
    initial = "",
    wrong: (text: string) => string | null = () => null,
  ): Promise<string> {
    const answer = await this.d.type(q, initial, wrong);
    if (answer === null) throw new GaveUp();
    return answer;
  }

  /** A line's name typed; `empty` for Enter alone. */
  private lineName(q: Question, empty: string): Promise<string> {
    return this.typed(q, empty, (name) =>
      name === "" || isName(name) ? null : this.say("line_form"),
    );
  }

  private async control(operation: string): Promise<unknown> {
    const client = await this.ctx.connect();
    return viaHub(this.ctx, client, "cloud.control", { operation, params: {} }, this.o.language);
  }

  private async useLine(line: string): Promise<void> {
    if (line === this.o.line) return;
    this.single = `batolin line use ${line}`;
    const picked = await this.d.choose(
      {
        title: this.say("make_default", { line }),
        before: [this.say("default_why")],
        after: [this.say("default_later", { line })],
      },
      [
        { label: this.say("yes"), hint: this.say("by_default") },
        { label: this.say("no_keep", { line: this.o.line }) },
      ],
    );
    if (picked === null) throw new GaveUp();
    if (picked !== 0) return;
    await this.run(lineUse, {}, [line], true);
    const now = this.say("is_default", { line });
    this.done.push(now);
    this.o.steps.step(now, [this.say("others_stay", { line })]);
  }

  // ---- the hub's computer ----

  private async asHub(): Promise<void> {
    const dir = hubDir(this.o.home);
    this.left = [this.say("to_hub"), this.say("to_share"), this.say("to_approve")];
    this.single = "batolin hub start";
    const runs = (await runningHub(dir)) !== null;
    if (!runs) {
      this.doing = {
        what: this.say("hub_runs"),
        done: async () => (await runningHub(dir)) !== null,
        next: "batolin line share <line>",
      };
      await this.run(hubStart, {}, []);
      if ((await runningHub(dir)) === null) throw new GaveUp(this.say("no_hub"));
    }
    this.did(this.say("hub_runs"), !runs);

    this.single = "batolin line share <line>";
    const line = await this.sharedLine();
    this.line = line;
    await this.useLine(line);

    this.single = "batolin device approve";
    const status = await hubStatus(dir);
    const command = status === null ? null : joinCommand(status.listen, status.port);
    if (command === null) {
      // --listen 127.0.0.1 was chosen: nobody to wait for.
      this.o.steps.step(this.say("nobody_joins"), [this.say("loopback")]);
      return;
    }
    await this.approveJoins(command, line);
  }

  /** The line shared: one of this computer's (on the hub already: as it is), or a new one. */
  private async sharedLine(): Promise<string> {
    const client = await this.ctx.connect();
    const mine = (
      (await client.request("line.list", {}, { signal: this.ctx.signal })) as { line: string }[]
    )
      .map((l) => l.line)
      .filter((l) => l !== "default");
    const shared = (await cloudLines(this.ctx, client, this.o.language)).lines;
    const picked = await this.d.choose(
      {
        title: this.say("which_shared"),
        before: [this.say("shared_why")],
      },
      [
        ...mine.map((label) =>
          shared.includes(label) ? { label, hint: this.say("on_hub") } : { label },
        ),
        { label: this.say("new_line") },
      ],
    );
    if (picked === null) throw new GaveUp();
    let line = mine[picked];
    if (line === undefined) {
      line = await this.lineName({ title: this.say("new_name") }, "team");
      if (line === "default") throw new GaveUp(this.say("default_own"));
      // Its default rules file, as line init writes it (one there already is kept).
      await client.request("line.init", { line }, { signal: this.ctx.signal });
    }
    const there = shared.includes(line);
    if (!there) {
      this.single = `batolin line share ${line}`;
      this.doing = {
        what: this.say("is_shared", { line }),
        done: () => this.takesPart([line]),
        next: "batolin device approve",
      };
      const r = await this.run(lineShare, {}, [line]);
      if (r["state"] !== "confirmed") throw new GaveUp(this.say("not_shared", { line }));
    }
    this.did(this.say("is_shared", { line }), !there);
    return line;
  }

  /** Each join that comes, by device approve, until Enter, Ctrl-C or the wait's end. */
  private async approveJoins(command: string, line: string): Promise<void> {
    const { steps } = this.o;
    const waits = (title: string, texts: string[]) => {
      steps.begin(title);
      for (const text of [...texts, this.say("enter_stops")]) steps.say(text);
    };
    waits(this.say("waiting_join"), [this.say("there"), this.say("not_found", { command, line })]);
    const taken = () => linesTaken(this.o.home) ?? [];
    const key = (x: { device: string; line: string }) => `${x.device} ${x.line}`;
    const told = new Set(taken().map(key));
    let deadline = Date.now() + this.d.joinsWaitMs;
    /** Until there is something to say or do: a join, a computer in a line, Enter, the wait's end. */
    const next = async () => {
      while (!this.ctx.signal.aborted && Date.now() < deadline) {
        const joins = await this.control("join.list").catch((err: unknown) => {
          // The connection went, and is not back yet: only read, so asked again.
          if (err instanceof RequestError && err.code === "offline") return null;
          throw err;
        });
        const joining = Array.isArray(joins) && joins.length > 0;
        // The other computer is done once it takes part in a line: said, for the person is there.
        const fresh = taken().filter((x) => !told.has(key(x)));
        if (joining || fresh.length > 0) return { joining, fresh };
        if (await this.d.pause(this.ctx, JOINS_LOOK_MS)) return null;
      }
      return null;
    };
    for (;;) {
      const came = await waiting(this.ctx, this.say("waiting"), next, { bar: steps.bar });
      if (came === null) break;
      if (came.joining) {
        try {
          const r = await this.run(deviceApprove, {}, []);
          if (r["state"] === "confirmed") {
            this.did(this.say("approved"));
            waits(this.say("waiting_more"), []);
          }
        } catch (err) {
          // Gone meanwhile (withdrawn, expired): the next one is waited for.
          if (!(err instanceof RequestError && err.code === "not_found")) throw err;
          steps.say(err.message);
        }
        deadline = Date.now() + this.d.joinsWaitMs;
      }
      for (const x of came.fresh) {
        told.add(key(x));
        steps.say(this.say("takes_part", { device: inCurly(x.name), line: x.line }));
      }
      if (came.fresh.length > 0) {
        steps.say(this.say("enter_done"));
        deadline = Date.now() + this.d.joinsWaitMs;
      }
      // One left as it was is not asked about again at once, and Enter can stop it.
      if (await this.d.pause(this.ctx, JOINS_LOOK_MS)) break;
    }
    // Enter pressed before the next look: who took part meanwhile is said all the same.
    for (const x of taken().filter((x) => !told.has(key(x))))
      steps.say(this.say("takes_part", { device: inCurly(x.name), line: x.line }));
    steps.pause();
    steps.step(this.say("no_more"), [this.say("approve_later")]);
  }

  // ---- another computer ----

  private async asMember(): Promise<void> {
    this.left = [this.say("to_join"), this.say("to_take_part")];
    const joined = (await this.part()) !== null;
    if (!joined) {
      this.single = "batolin device join --lan";
      const address = await this.hubAddress();
      this.doing = {
        what: this.say("joined"),
        done: async () => theRegistration(this.o.home).cloud.kind === "present",
        next: "batolin device lines add <line>",
      };
      await this.run(deviceJoin, { lan: true }, [address]);
      if ((await this.part()) === null) throw new GaveUp(this.say("not_joined"));
    }
    this.did(this.say("joined"), !joined);

    // Gone on with: an invitation not answered is what there is to do, not a line to choose.
    const invites = joined ? await this.invites() : [];
    if (invites.length > 0) {
      const lines = invites.map((i) => waitingInviteLine(i, this.o.language));
      this.o.steps.step(this.say("lines"), lines);
      return;
    }
    this.single = "batolin device lines add <line>";
    const { wanted, here, said } = await this.wantedLines();
    if (wanted.length === 0) {
      if (said) return;
      const lines = inARow(here, this.o.language);
      this.o.steps.step(
        here.length === 0 ? this.say("none_added") : this.say("none_added_more", { lines }),
        [this.say("any_time")],
      );
      return;
    }
    this.single = `batolin device lines add ${wanted.join(" ")}`;
    const takesPart = this.say("part_in", { lines: inARow(wanted, this.o.language) });
    this.doing = {
      what: takesPart,
      done: () => this.takesPart(wanted),
      next: `batolin line use ${wanted[0]}`,
    };
    const r = await this.run(deviceLinesAdd, {}, wanted);
    if (r["state"] !== "confirmed") throw new GaveUp(this.say("no_line"));
    this.did(takesPart);
    this.line = wanted[0] as string;
    if (wanted.length !== 1) return;
    // Another person's is never made the default one: what names no line would go to them. Whose it
    // is, as the hub has it now: one typed may not have been there before.
    const line = wanted[0] as string;
    const whose = await whoseLines(this.ctx, await this.ctx.connect(), this.o.language);
    if (whose(line) === "own") await this.useLine(line);
  }

  private async invites() {
    const client = await this.ctx.connect();
    return waitingInvites(
      (await client.request("local.status", {}, { signal: this.ctx.signal })) as object,
    );
  }

  /** The lines the account may take part in, as its hub lists them; null: an older hub, which cannot. */
  private async available(): Promise<string[] | null> {
    try {
      const r = await this.control("line.available");
      return (Array.isArray(r) ? r : []).flatMap((l: { line?: unknown }) =>
        typeof l.line === "string" && isName(l.line) ? [l.line] : [],
      );
    } catch (err) {
      if (err instanceof RequestError && err.code === "unknown_op") return null;
      throw err;
    }
  }

  /**
   * On another person's hub, with the pairing code they gave. What the owner can read and do, the
   * code, the passphrase and each invitation are device join's to say and ask: nothing of them comes
   * here. Which lines it is in, the invitations say; and none of theirs is made the default one.
   */
  private async asGuest(): Promise<void> {
    this.left = [this.say("to_join_code")];
    const alone = "batolin device join --lan --pair -";
    this.single = alone;
    const address = await this.hubAddress(this.say("code_tells"));
    this.single = `batolin device join --lan ${visible(address)} --pair -`;
    this.doing = {
      what: this.say("joined"),
      done: async () => theRegistration(this.o.home).cloud.kind === "present",
      next: "batolin invite ls",
    };
    try {
      const join = deviceJoinCommand({ onAsked: ({ joined }) => this.accepted.push(...joined) });
      await this.run(join, { lan: true, pair: "-" }, [address]);
    } catch (err) {
      // Not the hub the code is for, it may be: that address again would be refused again.
      if (err instanceof RequestError && err.code === "bad_credential") this.single = alone;
      throw err;
    }
    if ((await this.part()) === null) throw new GaveUp(this.say("not_joined"));
    this.did(this.say("joined"));
    const { lines } = await cloudLines(this.ctx, await this.ctx.connect(), this.o.language);
    if (lines.length > 0) return;
    const some = ((await this.available()) ?? []).length > 0;
    this.o.steps.step(this.say("lines"), [this.say(some ? "any_time" : "nothing_yet")]);
  }

  /** The hub's address: one found nearby, or typed; `how`: what there is to know of choosing. */
  private async hubAddress(how?: string): Promise<string> {
    this.o.steps.begin(this.say("looking"));
    const hubs = await this.d.nearby(this.ctx, this.o.language, {}, this.o.steps.bar);
    if (hubs.length === 0) this.o.steps.say(this.say("none_answered"));
    this.o.steps.pause();
    if (hubs.length > 0) {
      const which = whichHub(this.o.language);
      const picked = await this.d.choose(how === undefined ? which : { ...which, before: [how] }, [
        ...hubs.map(({ label }) => ({ label })),
        { label: this.say("type_address") },
      ]);
      if (picked === null) throw new GaveUp();
      const hub = hubs[picked];
      if (hub !== undefined) return hub.address;
    }
    const typed = await this.typed({
      title: this.say("address"),
      before: [how ?? this.say("address_how")],
    });
    if (typed === "") throw new GaveUp(this.say("no_address"));
    return typed;
  }

  /**
   * The lines to take part in: chosen among the account's, none at first; typed where the hub is an
   * older one, which does not list them. With those it takes part in already, named in the question
   * (#898); `said`: there is no other to choose, and that is said.
   */
  private async wantedLines(): Promise<{ wanted: string[]; here: string[]; said: boolean }> {
    const joined = await cloudLines(this.ctx, await this.ctx.connect(), this.o.language);
    const here = joined.lines.map(visible);
    const lines = inARow(here, this.o.language);
    const more = here.length > 0;
    const listed = await this.available();
    const after = [this.say("lines_later")];
    if (listed === null) {
      const name = await this.lineName(
        {
          title: more ? this.say("which_more", { lines }) : this.say("which_line"),
          before: [this.say("line_typed")],
          after,
        },
        "",
      );
      return { wanted: name === "" || here.includes(name) ? [] : [name], here, said: false };
    }
    if (listed.length === 0) {
      this.o.steps.step(
        more ? this.say("none_added_more", { lines }) : this.say("none_added"),
        more ? [this.say("any_time")] : [this.say("nothing_yet"), this.say("any_time")],
      );
      return { wanted: [], here, said: true };
    }
    const rest = listed.filter((l) => !here.includes(l));
    if (rest.length === 0) {
      this.o.steps.step(this.say("lines"), [this.say("part_in_all", { lines })]);
      return { wanted: [], here, said: true };
    }
    const picked = await this.d.chooseSome(
      {
        title: more ? this.say("which_more", { lines }) : this.say("which_lines"),
        before: [this.say("a_line")],
        after,
      },
      rest.map((label) => ({ label, selected: false })),
      this.say(more ? "none_more" : "none_now"),
    );
    if (picked === null) throw new GaveUp();
    return { wanted: picked.map((i) => rest[i] as string), here, said: false };
  }
}
