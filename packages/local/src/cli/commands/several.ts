// `batolin start`'s last step (4.13 "几台电脑", decision 0041): several computers used together. It
// only runs the commands there are, in order: here, hub start, line share, line use, device
// approve; on another computer, device join --lan, device lines add, line use. Every question,
// confirmation page, passphrase and check code of theirs stays, and no passphrase is kept for the
// next. What is done already is seen in the files and the local process, never remembered, so
// start --several goes on wherever it was left.

import { realpathSync } from "node:fs";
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
import type { Choice, Question, Steps } from "../look.ts";
import { enterWithin, visible } from "../picker.ts";
import { aLine } from "../start-questions.ts";
import { waiting } from "../waiting.ts";
import { deviceApprove } from "./device-approve.ts";
import { deviceJoin, nearbyHubs, whichHub } from "./device-join.ts";
import { deviceLinesAdd } from "./device-lines.ts";
import { hubStart, joinCommand } from "./hub.ts";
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
): Promise<{ failed: boolean; stopped: string[] | null; line: string | null }> {
  const step = new Step(ctx, o, { ...defaults(o.steps), ...deps });
  try {
    await step.go();
    return { failed: false, stopped: null, line: step.line };
  } catch (err) {
    const quiet = err instanceof GaveUp || err instanceof AbortedError || ctx.signal.aborted;
    await step.settle();
    const why =
      quiet && !(err instanceof GaveUp && err.message !== "")
        ? ""
        : `: ${err instanceof Error ? err.message : String(err)}`;
    const stopped = [
      `Stopped here${why}`,
      // What to do first, a step a line (main.ts does so for the command itself).
      ...(err instanceof AdvisedError ? err.advice : []),
      ...(step.done.length > 0 ? [`Done, and kept: ${step.done.join("; ")}`] : []),
      ...(step.left.length > 0 ? [`Not done: ${step.left.join("; ")}`] : []),
      `Go on: ${SEVERAL}${step.single === null ? "" : ` (only this: ${step.single})`}`,
    ];
    return { failed: !quiet, stopped, line: step.line };
  }
}

class Step {
  readonly done: string[] = [];
  /** What is still to come, the next one first. */
  left: string[] = [];
  /** The line the computers share, once it is known here; the first of several. */
  line: string | null = null;
  /** The command that does alone what is being done now. */
  single: string | null = null;
  private readonly ctx: CommandContext;
  private readonly o: Around;
  private readonly d: Required<SeveralDeps>;

  constructor(ctx: CommandContext, o: Around, d: Required<SeveralDeps>) {
    this.ctx = ctx;
    this.o = o;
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
      this.o.steps.step("Several computers", [
        "this computer is registered with a public cloud: this step is for a hub on the local network only, nothing done",
      ]);
      return;
    }
    if (part === null) {
      const picked = await this.d.choose(
        {
          title: "Several computers used together?",
          before: [
            "A hub connects your computers, so that sessions on them can message each other: one computer runs it, the others join.",
          ],
          after: [`Later: ${SEVERAL}`],
        },
        [
          { label: "Not now", hint: "default" },
          { label: "Start a hub on this computer" },
          { label: "Join a hub that is there already" },
        ],
      );
      if (picked === null) throw new GaveUp();
      if (picked === 0) {
        keepAnswer(this.o.home, { several: "later" });
        return;
      }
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
      // This one is English still: so are the commands it runs, said in Chinese alone or not.
      language: async () => "en",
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
        message: `batolin ${command.name} did not finish`,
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
      name === "" || isName(name) ? null : "a line name is [a-z0-9_-]+, at most 64 bytes",
    );
  }

  private async control(operation: string): Promise<unknown> {
    const client = await this.ctx.connect();
    return viaHub(this.ctx, client, "cloud.control", { operation, params: {} }, "en");
  }

  private async useLine(line: string): Promise<void> {
    if (line === this.o.line) return;
    this.single = `batolin line use ${line}`;
    const picked = await this.d.choose(
      {
        title: `Make ${line} your default line?`,
        before: ["Commands you type use it when you don't name another."],
        after: [`Later: batolin line use ${line}`],
      },
      [{ label: "Yes", hint: "default" }, { label: `No, keep ${this.o.line}` }],
    );
    if (picked === null) throw new GaveUp();
    if (picked !== 0) return;
    await this.run(lineUse, {}, [line], true);
    this.done.push(`${line} is the default line`);
    this.o.steps.step(`${line} is the default line`, [
      `sessions on another line stay there; to move one, say in it: join batolin's line ${line} as <name>`,
    ]);
  }

  // ---- the hub's computer ----

  private async asHub(): Promise<void> {
    const dir = hubDir(this.o.home);
    this.left = ["the hub on this computer", "a line to share", "the other computer approved"];
    this.single = "batolin hub start";
    const runs = (await runningHub(dir)) !== null;
    if (!runs) {
      this.doing = {
        what: "the hub runs on this computer",
        done: async () => (await runningHub(dir)) !== null,
        next: "batolin line share <line>",
      };
      await this.run(hubStart, {}, []);
      if ((await runningHub(dir)) === null) throw new GaveUp("no hub is set up");
    }
    this.did("the hub runs on this computer", !runs);

    this.single = "batolin line share <line>";
    const line = await this.sharedLine();
    this.line = line;
    await this.useLine(line);

    this.single = "batolin device approve";
    const status = await hubStatus(dir);
    const command = status === null ? null : joinCommand(status.listen, status.port);
    if (command === null) {
      // --listen 127.0.0.1 was chosen: nobody to wait for.
      this.o.steps.step("No other computer can join", [
        "the hub listens on 127.0.0.1 only (batolin hub stop, then batolin hub start --listen <address>)",
      ]);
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
    const shared = (await cloudLines(this.ctx, client, "en")).lines;
    const picked = await this.d.choose(
      {
        title: "Which line do your computers share?",
        before: [
          `${aLine("en")} Sessions on a shared line reach each other from any of your computers. Each computer has a line default of its own, which is not shared.`,
        ],
      },
      [
        ...mine.map((label) =>
          shared.includes(label) ? { label, hint: "on the hub already" } : { label },
        ),
        { label: "A new line…" },
      ],
    );
    if (picked === null) throw new GaveUp();
    let line = mine[picked];
    if (line === undefined) {
      line = await this.lineName({ title: "The new line's name" }, "team");
      if (line === "default") throw new GaveUp("default is each computer's own: not shared");
      // Its default rules file, as line init writes it (one there already is kept).
      await client.request("line.init", { line }, { signal: this.ctx.signal });
    }
    const there = shared.includes(line);
    if (!there) {
      this.single = `batolin line share ${line}`;
      this.doing = {
        what: `${line} is shared`,
        done: () => this.takesPart([line]),
        next: "batolin device approve",
      };
      const r = await this.run(lineShare, {}, [line]);
      if (r["state"] !== "confirmed") throw new GaveUp(`${line} is not shared`);
    }
    this.did(`${line} is shared`, !there);
    return line;
  }

  /** Each join that comes, by device approve, until Enter, Ctrl-C or the wait's end. */
  private async approveJoins(command: string, line: string): Promise<void> {
    const { steps } = this.o;
    const waits = (title: string, texts: string[]) => {
      steps.begin(title);
      for (const text of [...texts, "Enter: stop waiting; what is done stays."]) steps.say(text);
    };
    waits("Waiting for the other computer to join", [
      "There: install batolin, run batolin start, and choose “Join a hub that is there already”. It is asked about here as soon as it joins.",
      `If it does not find the hub: ${command}, then batolin device lines add ${line}`,
    ]);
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
      const came = await waiting(this.ctx, "Waiting", next, { bar: steps.bar });
      if (came === null) break;
      if (came.joining) {
        try {
          const r = await this.run(deviceApprove, {}, []);
          if (r["state"] === "confirmed") {
            this.did("a computer is approved");
            waits("Waiting for it to choose its lines, or for another computer to join", []);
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
        steps.say(`${inCurly(x.name)} takes part in ${x.line} now`);
      }
      if (came.fresh.length > 0) {
        steps.say("Press Enter if no other computer is to join.");
        deadline = Date.now() + this.d.joinsWaitMs;
      }
      // One left as it was is not asked about again at once, and Enter can stop it.
      if (await this.d.pause(this.ctx, JOINS_LOOK_MS)) break;
    }
    steps.pause();
    steps.step("Not waiting any more", ["batolin device approve approves one that joins later"]);
  }

  // ---- another computer ----

  private async asMember(): Promise<void> {
    this.left = ["this computer joined to the hub", "a line to take part in"];
    const joined = (await this.part()) !== null;
    if (!joined) {
      this.single = "batolin device join --lan";
      const address = await this.hubAddress();
      this.doing = {
        what: "this computer has joined the hub",
        done: async () => theRegistration(this.o.home).cloud.kind === "present",
        next: "batolin device lines add <line>",
      };
      await this.run(deviceJoin, { lan: true }, [address]);
      if ((await this.part()) === null) throw new GaveUp("not joined");
    }
    this.did("this computer has joined the hub", !joined);

    this.single = "batolin device lines add <line>";
    const wanted = await this.wantedLines();
    if (wanted.length === 0) {
      this.o.steps.step("No line added", ["batolin device lines add <line> any time"]);
      return;
    }
    this.single = `batolin device lines add ${wanted.join(" ")}`;
    this.doing = {
      what: `this computer takes part in ${wanted.join(", ")}`,
      done: () => this.takesPart(wanted),
      next: `batolin line use ${wanted[0]}`,
    };
    const r = await this.run(deviceLinesAdd, {}, wanted);
    if (r["state"] !== "confirmed") throw new GaveUp("no line added");
    this.did(`this computer takes part in ${wanted.join(", ")}`);
    this.line = wanted[0] as string;
    if (wanted.length === 1) await this.useLine(wanted[0] as string);
  }

  /** The hub's address: one found nearby, or typed. */
  private async hubAddress(): Promise<string> {
    this.o.steps.begin("Looking for hubs on the local network…");
    const hubs = await this.d.nearby(this.ctx, "en", {}, this.o.steps.bar);
    if (hubs.length === 0) this.o.steps.say("none answered");
    this.o.steps.pause();
    if (hubs.length > 0) {
      const picked = await this.d.choose(whichHub("en"), [
        ...hubs.map(({ label }) => ({ label })),
        { label: "Type an address…" },
      ]);
      if (picked === null) throw new GaveUp();
      const hub = hubs[picked];
      if (hub !== undefined) return hub.address;
    }
    const typed = await this.typed({
      title: "The hub's address",
      before: ["As its computer shows it: <address>[:<port>]. A check code is compared next."],
    });
    if (typed === "") throw new GaveUp("no address");
    return typed;
  }

  /**
   * The lines to take part in: chosen among the account's (line.available), none at first; typed
   * when the hub does not know the request (an older one) or lists none.
   */
  private async wantedLines(): Promise<string[]> {
    const { lines: here } = await cloudLines(this.ctx, await this.ctx.connect(), "en");
    let listed: string[] = [];
    try {
      const r = await this.control("line.available");
      listed = (Array.isArray(r) ? r : []).flatMap((l: { line?: unknown }) =>
        typeof l.line === "string" && isName(l.line) ? [l.line] : [],
      );
    } catch (err) {
      if (!(err instanceof RequestError && err.code === "unknown_op")) throw err;
    }
    const after = ["Later: batolin device lines add <line>"];
    if (listed.length === 0) {
      const name = await this.lineName(
        {
          title: "Which line does this computer take part in?",
          before: [
            `${aLine("en")} Its name as the other computer has it; Enter alone for none now.`,
          ],
          after,
        },
        "",
      );
      return name === "" || here.includes(name) ? [] : [name];
    }
    const rest = listed.filter((l) => !here.includes(l));
    if (rest.length === 0) {
      this.o.steps.step("Lines", [
        `this computer takes part in all your lines: ${here.map(visible).join(", ")}`,
      ]);
      return [];
    }
    const picked = await this.d.chooseSome(
      { title: "Which lines does this computer take part in?", before: [aLine("en")], after },
      rest.map((label) => ({ label, selected: false })),
      "none now",
    );
    if (picked === null) throw new GaveUp();
    return picked.map((i) => rest[i] as string);
  }
}
