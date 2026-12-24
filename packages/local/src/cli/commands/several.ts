// `batolin start`'s last step (4.13 "几台电脑", decision 0041): several computers used together. It
// only runs the commands there are, in order: here, hub start, line share, line use, device
// approve; on another computer, device join --lan, device lines add, line use. Every question,
// confirmation page, passphrase and check code of theirs stays, and no passphrase is kept for the
// next. What is done already is seen in the files and the local process, never remembered, so
// start --several goes on wherever it was left.

import { realpathSync } from "node:fs";
import { join } from "node:path";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { AbortedError, AdvisedError, type Client, RequestError } from "../../client.ts";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { hubDir, hubStatus, runningHub } from "../../hub/lan/control.ts";
import { readHub } from "../../hub/lan/hub-data.ts";
import { linesTaken } from "../../local/hub-standing.ts";
import { cloudLines } from "../cloud-lines.ts";
import { type Command, type CommandContext, EXIT, type OptionValues } from "../command.ts";
import { viaHub } from "../hub-connection.ts";
import type { Question } from "../look.ts";
import { checklist, chooseOne, enterWithin, type Terminal, typeLine, visible } from "../picker.ts";
import { deviceApprove } from "./device-approve.ts";
import { deviceJoin, nearbyHubs } from "./device-join.ts";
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

/** What the step uses that tests replace: the person's answers, the commands, the network. */
export interface SeveralDeps {
  /** One of `options` by its index; null: given up. */
  choose?: (
    ctx: CommandContext,
    title: string,
    options: string[],
    about?: Pick<Question, "before" | "after">,
  ) => Promise<number | null>;
  /** Any of `options`, none chosen at first; null: given up. */
  chooseSome?: (ctx: CommandContext, title: string, options: string[]) => Promise<number[] | null>;
  /** A line typed; null: given up. */
  type?: (ctx: CommandContext, prompt: string) => Promise<string | null>;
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

const terminal = (ctx: CommandContext): Terminal => ({
  input: ctx.stdin as Terminal["input"],
  output: ctx.stdout,
  signal: ctx.signal,
});

const DEFAULTS: Required<SeveralDeps> = {
  choose: async (ctx, title, options, about) => {
    for (const line of about?.before ?? []) ctx.stdout.write(`${line}\n`);
    const r = await chooseOne(terminal(ctx), title, options, about?.after);
    return typeof r === "number" ? r : null;
  },
  chooseSome: async (ctx, title, options) => {
    const items = options.map((label) => ({ label, selected: false }));
    const { ending } = await checklist(terminal(ctx), [{ title, items }], "None of them now");
    if (ending === "extra") return [];
    return ending === "done" ? items.flatMap((it, i) => (it.selected ? [i] : [])) : null;
  },
  type: async (ctx, prompt) => {
    const r = await typeLine(terminal(ctx), prompt);
    return r === "eof" || r === "interrupted" || r === "no_raw" ? null : r;
  },
  pause: (ctx, ms) => enterWithin(terminal(ctx), ms),
  run: async (ctx, command, values, positionals) =>
    (await command.run(ctx, { values, positionals })) ?? undefined,
  nearby: nearbyHubs,
  joinsWaitMs: JOINS_WAIT_MS,
};

/**
 * The step. Whether something failed (start then exits 1); given up at any point is no failure:
 * what is done stays, and how to go on is said (`stopped`). `line`: the one the computers share.
 */
export async function severalComputers(
  ctx: CommandContext,
  o: { home: string; line: string; say: (text: string) => void },
  deps: SeveralDeps = {},
): Promise<{ failed: boolean; stopped: boolean; line: string | null }> {
  const step = new Step(ctx, o, { ...DEFAULTS, ...deps });
  try {
    await step.go();
    return { failed: false, stopped: false, line: step.line };
  } catch (err) {
    const quiet = err instanceof GaveUp || err instanceof AbortedError || ctx.signal.aborted;
    o.say(
      quiet
        ? `stopped here${err instanceof GaveUp && err.message !== "" ? `: ${err.message}` : ""}`
        : `stopped here: ${err instanceof Error ? err.message : String(err)}`,
    );
    // What to do first, a step a line (main.ts does so for the command itself).
    if (err instanceof AdvisedError) for (const step of err.advice) o.say(step);
    if (step.done.length > 0) o.say(`done, and kept: ${step.done.join("; ")}`);
    o.say(`to go on: ${SEVERAL}${step.single === null ? "" : ` (only this: ${step.single})`}`);
    return { failed: !quiet, stopped: true, line: step.line };
  }
}

class Step {
  readonly done: string[] = [];
  /** The line the computers share, once it is known here; the first of several. */
  line: string | null = null;
  /** The command that does alone what is being done now. */
  single: string | null = null;
  private readonly ctx: CommandContext;
  private readonly o: { home: string; line: string; say: (text: string) => void };
  private readonly d: Required<SeveralDeps>;

  constructor(
    ctx: CommandContext,
    o: { home: string; line: string; say: (text: string) => void },
    d: Required<SeveralDeps>,
  ) {
    this.ctx = ctx;
    this.o = o;
    this.d = d;
  }

  async go(): Promise<void> {
    let part = await this.part();
    if (part === "cloud") {
      this.o.say(
        "this computer is registered with a public cloud: this step is for a hub on the local network only, nothing done",
      );
      return;
    }
    if (part === null) {
      const picked = await this.d.choose(
        this.ctx,
        "Several computers used together?",
        ["Not now (default)", "Start a hub on this computer", "Join a hub that is there already"],
        {
          before: [
            "A hub connects your computers, so that sessions on them can message each other: one computer runs it, the others join.",
          ],
          after: [`Later: ${SEVERAL}`],
        },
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

  /** Runs `command`; its last result. A command that fails without a word fails the step. */
  private async run(
    command: Command,
    values: OptionValues,
    positionals: string[],
  ): Promise<Record<string, unknown>> {
    let last: unknown = null;
    const ctx: CommandContext = {
      ...this.ctx,
      emit: (result, text) => {
        last = result;
        this.ctx.emit(result, text);
      },
    };
    const code = (await this.d.run(ctx, command, values, positionals)) ?? EXIT.ok;
    if (this.ctx.signal.aborted) throw new GaveUp();
    if (code !== EXIT.ok) {
      throw new RequestError({
        code: "internal",
        message: `batolin ${command.name} did not finish`,
      });
    }
    return (last ?? {}) as Record<string, unknown>;
  }

  private async part(): Promise<Part> {
    return partOf(await this.ctx.connect(), this.o.home, this.ctx.signal);
  }

  private async typed(prompt: string): Promise<string> {
    const answer = await this.d.type(this.ctx, prompt);
    if (answer === null) throw new GaveUp();
    return answer;
  }

  /** A line's name typed; `empty` for Enter alone. */
  private async lineName(prompt: string, empty: string): Promise<string> {
    for (;;) {
      const name = (await this.typed(prompt)) || empty;
      if (name === "" || isName(name)) return name;
      this.o.say("a line name is [a-z0-9_-]+, at most 64 bytes");
    }
  }

  private async control(operation: string): Promise<unknown> {
    const client = await this.ctx.connect();
    return viaHub(this.ctx, client, "cloud.control", { operation, params: {} });
  }

  private async useLine(line: string): Promise<void> {
    if (line === this.o.line) return;
    this.single = `batolin line use ${line}`;
    const answer = await this.typed(
      `Make ${line} the current line (commands that name no line act on it)? [Y/n] `,
    );
    if (!/^(y(es)?)?$/i.test(answer)) return;
    await this.run(lineUse, {}, [line]);
    this.done.push(`${line} is the current line`);
    this.o.say(
      `sessions already on another line stay there: rename each to ${line}:<name> to move it`,
    );
  }

  // ---- the hub's computer ----

  private async asHub(): Promise<void> {
    const dir = hubDir(this.o.home);
    this.single = "batolin hub start";
    if ((await runningHub(dir)) === null) {
      await this.run(hubStart, {}, []);
      if ((await runningHub(dir)) === null) throw new GaveUp("no hub is set up");
      this.done.push("the hub runs on this computer");
    } else this.o.say("the hub is running on this computer");

    this.single = "batolin line share <line>";
    const line = await this.sharedLine();
    this.line = line;
    await this.useLine(line);

    this.single = "batolin device approve";
    const status = await hubStatus(dir);
    const command = status === null ? null : joinCommand(status.listen, status.port);
    if (command === null) {
      // --listen 127.0.0.1 was chosen: nobody to wait for.
      this.o.say(
        "the hub listens on 127.0.0.1 only: no other computer can join it (batolin hub stop, then batolin hub start --listen <address>)",
      );
      return;
    }
    this.o.say(
      "On the other computer: install batolin, run batolin start, and choose “Join a hub that is there already”.",
    );
    this.o.say(`If it does not find the hub: ${command}, then batolin device lines add ${line}`);
    await this.approveJoins();
  }

  /** The line shared: one of this computer's (on the hub already: as it is), or a new one. */
  private async sharedLine(): Promise<string> {
    const client = await this.ctx.connect();
    const mine = (
      (await client.request("line.list", {}, { signal: this.ctx.signal })) as { line: string }[]
    )
      .map((l) => l.line)
      .filter((l) => l !== "default");
    const shared = (await cloudLines(this.ctx, client)).lines;
    const picked = await this.d.choose(
      this.ctx,
      "The line your computers share (each computer has a default of its own, which is not shared):",
      [...mine.map((l) => (shared.includes(l) ? `${l}  (on the hub already)` : l)), "A new line…"],
    );
    if (picked === null) throw new GaveUp();
    let line = mine[picked];
    if (line === undefined) {
      line = await this.lineName("The new line's name [team]: ", "team");
      if (line === "default") throw new GaveUp("default is each computer's own: not shared");
      // Its default rules file, as line init writes it (one there already is kept).
      await client.request("line.init", { line }, { signal: this.ctx.signal });
    }
    if (shared.includes(line)) return line;
    this.single = `batolin line share ${line}`;
    const r = await this.run(lineShare, {}, [line]);
    if (r["state"] !== "confirmed") throw new GaveUp(`${line} is not shared`);
    this.done.push(`${line} is shared`);
    return line;
  }

  /** Each join that comes, by device approve, until Enter, Ctrl-C or the wait's end. */
  private async approveJoins(): Promise<void> {
    this.o.say("waiting for the other computer to join (Enter: stop waiting)");
    const taken = () => linesTaken(this.o.home) ?? [];
    const key = (x: { device: string; line: string }) => `${x.device} ${x.line}`;
    const told = new Set(taken().map(key));
    let deadline = Date.now() + this.d.joinsWaitMs;
    while (!this.ctx.signal.aborted && Date.now() < deadline) {
      const joins = await this.control("join.list").catch((err: unknown) => {
        // The connection went, and is not back yet: only read, so asked again.
        if (err instanceof RequestError && err.code === "offline") return null;
        throw err;
      });
      if (Array.isArray(joins) && joins.length > 0) {
        try {
          const r = await this.run(deviceApprove, {}, []);
          if (r["state"] === "confirmed") {
            this.done.push("a computer is approved");
            this.o.say("waiting for the next one (Enter: stop waiting)");
          }
        } catch (err) {
          // Gone meanwhile (withdrawn, expired): the next one is waited for.
          if (!(err instanceof RequestError && err.code === "not_found")) throw err;
          this.o.say(err.message);
        }
        deadline = Date.now() + this.d.joinsWaitMs;
      }
      // The other computer is done once it takes part in a line: said, for the person is there.
      const fresh = taken().filter((x) => !told.has(key(x)));
      for (const x of fresh) {
        told.add(key(x));
        this.o.say(`“${visible(x.name)}” takes part in ${x.line} now`);
      }
      if (fresh.length > 0) {
        this.o.say("press Enter if no other computer is to join");
        deadline = Date.now() + this.d.joinsWaitMs;
      }
      if (await this.d.pause(this.ctx, JOINS_LOOK_MS)) break;
    }
    this.o.say("not waiting any more: batolin device approve approves one that joins later");
  }

  // ---- another computer ----

  private async asMember(): Promise<void> {
    if ((await this.part()) === null) {
      this.single = "batolin device join --lan";
      await this.run(deviceJoin, { lan: true }, [await this.hubAddress()]);
      if ((await this.part()) === null) throw new GaveUp("not joined");
      this.done.push("this computer has joined the hub");
    } else this.o.say("this computer has joined a hub");

    this.single = "batolin device lines add <line>";
    const wanted = await this.wantedLines();
    if (wanted.length === 0) {
      this.o.say("no line added (batolin device lines add <line> any time)");
      return;
    }
    this.single = `batolin device lines add ${wanted.join(" ")}`;
    const r = await this.run(deviceLinesAdd, {}, wanted);
    if (r["state"] !== "confirmed") throw new GaveUp("no line added");
    this.done.push(`this computer takes part in ${wanted.join(", ")}`);
    this.line = wanted[0] as string;
    if (wanted.length === 1) await this.useLine(wanted[0] as string);
  }

  /** The hub's address: one found nearby, or typed. */
  private async hubAddress(): Promise<string> {
    this.o.say("looking for hubs on the local network…");
    const hubs = await this.d.nearby(this.ctx);
    if (hubs.length > 0) {
      const picked = await this.d.choose(
        this.ctx,
        "The hub to join (its check code is compared next):",
        [...hubs.map((h) => h.label), "Type an address…"],
      );
      if (picked === null) throw new GaveUp();
      const hub = hubs[picked];
      if (hub !== undefined) return hub.address;
    } else this.o.say("no hub answered nearby");
    const typed = await this.typed(
      "The hub's address, as its computer shows it (<address>[:<port>]): ",
    );
    if (typed === "") throw new GaveUp("no address");
    return typed;
  }

  /**
   * The lines to take part in: chosen among the account's (line.available), none at first; typed
   * when the hub does not know the request (an older one) or lists none.
   */
  private async wantedLines(): Promise<string[]> {
    const { lines: here } = await cloudLines(this.ctx, await this.ctx.connect());
    let listed: string[] = [];
    try {
      const r = await this.control("line.available");
      listed = (Array.isArray(r) ? r : []).flatMap((l: { line?: unknown }) =>
        typeof l.line === "string" && isName(l.line) ? [l.line] : [],
      );
    } catch (err) {
      if (!(err instanceof RequestError && err.code === "unknown_op")) throw err;
    }
    if (listed.length === 0) {
      const name = await this.lineName(
        "The line to take part in, as the other computer names it (Enter: none now): ",
        "",
      );
      return name === "" || here.includes(name) ? [] : [name];
    }
    const rest = listed.filter((l) => !here.includes(l));
    if (rest.length === 0) {
      this.o.say(`this computer takes part in all your lines: ${here.map(visible).join(", ")}`);
      return [];
    }
    const picked = await this.d.chooseSome(
      this.ctx,
      "The lines this computer takes part in:",
      rest,
    );
    if (picked === null) throw new GaveUp();
    return picked.map((i) => rest[i] as string);
  }
}
