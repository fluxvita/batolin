// `batolin status [<line>] [--follow]`, `batolin seat show <seat>` and `batolin wait <seat>
// --until <states> [--after <id>] [--timeout <duration>]` (4.7, 4.13; 4.14 status.get,
// status.follow, seat.wait, the state object). A source's state object has only line, seat,
// state, since and usage, and is shown so.

import { table } from "../../render.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { duration, str } from "../text.ts";

/** A state object (4.14): a seat's, or a source's (no `instance`). */
type StateObject = Record<string, unknown> & {
  line: string;
  seat: string;
  state: string;
  since: string;
};

const isSource = (o: StateObject) => !("instance" in o);

/** `wait`'s limit unless --timeout says otherwise (4.13: 10 minutes, initial value). */
export const WAIT_DEFAULT_MS = 10 * 60_000;

/** The launcher's account in words: its code, then its parameters (4.14 `launcher`). */
function launcherText(view: unknown): string | null {
  if (typeof view !== "object" || view === null) return null;
  const { code, ...params } = view as Record<string, unknown>;
  const rest = Object.entries(params).map(([k, v]) => `${k} ${String(v)}`);
  return rest.length === 0 ? String(code) : `${String(code)} (${rest.join(", ")})`;
}

/** What a seat's row notes: waiting for a person, the launcher's account, unconfirmed ones. */
function note(o: StateObject): string {
  if (isSource(o)) return "";
  const parts: string[] = [];
  if (typeof o["waiting_for"] === "string") parts.push(`waiting for ${o["waiting_for"]}`);
  const launcher = launcherText(o["launcher"]);
  if (launcher !== null) parts.push(`launcher: ${launcher}`);
  if (typeof o["unconfirmed"] === "number" && o["unconfirmed"] > 0) {
    parts.push(`${o["unconfirmed"]} unconfirmed`);
  }
  return parts.join("; ");
}

/** The usage limits' remainders, as `<limit> <left>`; `-` when none are counted. */
function usageCell(o: StateObject): string {
  const usage = usageText(o["usage"]).map((u) => u.replace(/ left( \(resets .*\))?$/, ""));
  return usage.length === 0 ? "-" : usage.join(", ");
}

/** Unclaimed sessions of the same name (4.2), by name; `-` when none. */
function sameCell(o: StateObject): string {
  const same = Array.isArray(o["same_name"]) ? (o["same_name"] as { name: string }[]) : [];
  return same.length === 0 ? "-" : same.map((s) => s.name).join(", ");
}

function row(o: StateObject): string[] {
  const seat = !isSource(o);
  return [
    o.seat,
    seat ? "seat" : "source",
    o.state,
    o.since,
    seat ? String(o["instance"] ?? "-") : "-",
    seat ? String(o["undelivered"] ?? 0) : "-",
    usageCell(o),
    seat ? sameCell(o) : "-",
    note(o),
  ];
}

/** 4.13: state, instance, undelivered, usage left, same-name sessions. */
const HEADER = [
  "SEAT",
  "KIND",
  "STATE",
  "SINCE",
  "INSTANCE",
  "UNDELIVERED",
  "USAGE",
  "SAME",
  "NOTE",
];

export const status: Command = {
  name: "status",
  summary:
    "show the seats and sources of a line (the default one unless given), or follow their states (one seat: seat show)",
  usage:
    "batolin status [<line>] [--follow]   (--follow follows the seats and sources there are when it starts)",
  options: { follow: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 1) throw new UsageError("give at most one line");
    // The line is the connection's (hello `line`): seats and sources may only name their own.
    const line = positionals[0];
    const client = await ctx.connect(line === undefined ? {} : { line });
    const objects = (await client.request(
      "status.get",
      {},
      {
        signal: ctx.signal,
      },
    )) as StateObject[];
    if (values["follow"] !== true) {
      ctx.emit(objects, () =>
        objects.length === 0 ? "no seats or sources" : table(HEADER, objects.map(row)),
      );
      return EXIT.ok;
    }
    // status.follow names what it follows: the seats and sources there are now.
    const names = objects.map((o) => o.seat);
    if (names.length === 0) {
      ctx.emit([], () => "no seats or sources to follow");
      return EXIT.ok;
    }
    return follow(ctx, names, line);
  },
};

/**
 * status.follow until interrupted or ended by the local process. Text: a line per change (the
 * current states first); a `lost` on standard error, after which the current states come again.
 * --json: every stream event as it is, one per line.
 */
async function follow(
  ctx: CommandContext,
  seats: string[],
  line: string | undefined,
): Promise<number> {
  const client = await ctx.connect(line === undefined ? {} : { line });
  const stream = await client.stream(
    "status.follow",
    { seats },
    (event) => {
      if (ctx.json) {
        ctx.emit(event, () => "");
      } else if (event.event === "state") {
        const o = event["status"] as StateObject;
        const r = row(o);
        const cell = (name: string) => r[HEADER.indexOf(name)] ?? "";
        const parts = [cell("SINCE"), cell("SEAT"), cell("STATE"), cell("INSTANCE"), cell("NOTE")];
        ctx.stdout.write(`${parts.filter((c) => c !== "").join("  ")}\n`);
      } else if (event.event === "lost") {
        ctx.stderr.write(
          `batolin: ${String(event["count"])} updates were dropped: this reader fell behind; the current states follow\n`,
        );
      }
    },
    { signal: ctx.signal },
  );
  const interrupted = new Promise<null>((resolve) => {
    if (ctx.signal.aborted) resolve(null);
    ctx.signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  const ended = await Promise.race([stream.ended, interrupted]);
  if (ended === null) {
    await stream.close().catch(() => {});
    return EXIT.ok;
  }
  if (ended.reason !== "closed") {
    ctx.stderr.write(`batolin: the status stream ended: ${ended.reason}\n`);
  }
  return EXIT.ok;
}

/** A list in words, or `none`. */
const list = (items: string[]) => (items.length === 0 ? "none" : items.join("; "));

function showSeat(o: StateObject): string {
  if (isSource(o)) {
    return [
      `source: ${o.seat}`,
      `line: ${o.line}`,
      `state: ${o.state} (since ${o.since})`,
      `usage: ${list(usageText(o["usage"]))}`,
    ].join("\n");
  }
  const caps = o["capabilities"] as { push: string[]; take: string[]; confirms: boolean } | null;
  const open = o["open"] as { argv: string[]; env: Record<string, string> } | null;
  const sameName = (o["same_name"] as { session_id: string; pid: number; name: string }[]) ?? [];
  return [
    `seat: ${o.seat}`,
    `line: ${o.line}`,
    `state: ${o.state} (since ${o.since})`,
    `instance: ${String(o["instance"] ?? "-")}`,
    `host: ${String(o["host"] ?? "-")}`,
    `session: ${String(o["session_id"] ?? "-")}`,
    `last active: ${String(o["last_active"] ?? "-")}`,
    `capabilities: ${
      caps === null
        ? "-"
        : `push ${caps.push.join(", ") || "none"}; take ${caps.take.join(", ") || "none"}; ${
            caps.confirms ? "confirms" : "no confirmation"
          }`
    }`,
    `undelivered: ${String(o["undelivered"] ?? 0)}`,
    `unconfirmed: ${String(o["unconfirmed"] ?? 0)}`,
    `usage: ${list(usageText(o["usage"]))}`,
    `waiting for: ${String(o["waiting_for"] ?? "-")}`,
    `same-name sessions: ${list(sameName.map((s) => `${s.name} (session ${s.session_id}, pid ${s.pid})`))}`,
    `launcher: ${launcherText(o["launcher"]) ?? "-"}`,
    `open: ${open === null ? "-" : openText(open)}`,
  ].join("\n");
}

function usageText(usage: unknown): string[] {
  if (!Array.isArray(usage)) return [];
  return usage.map((u) => {
    const e = u as { limit?: unknown; left?: unknown; resets_at?: unknown };
    return `${String(e.limit)} ${String(e.left)} left${e.resets_at ? ` (resets ${String(e.resets_at)})` : ""}`;
  });
}

/** The command and the environment to run it in (4.14 `open`), for a person to copy. */
function openText(open: { argv: string[]; env: Record<string, string> }): string {
  const env = Object.entries(open.env).map(([k, v]) => `${k}=${quote(v)}`);
  return [...env, ...open.argv.map(quote)].join(" ");
}

/** A word as a POSIX shell reads it back: quoted unless it is plain. */
function quote(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

export const seatShow: Command = {
  name: "seat show",
  summary: "show one seat's (or source's) state in full, and how to open it",
  usage: "batolin seat show <seat> [--line <line>]",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one seat");
    const client = await ctx.connect();
    const objects = (await client.request(
      "status.get",
      { seat: positionals[0] },
      {
        signal: ctx.signal,
      },
    )) as StateObject[];
    ctx.emit(objects, () => objects.map(showSeat).join("\n\n"));
    return EXIT.ok;
  },
};

export const wait: Command = {
  name: "wait",
  summary: "wait until a seat (or source) is in one of the given states",
  usage:
    "batolin wait <seat> --until <state>[,<state>…] [--after <message id>] [--timeout <duration>] (default 10m; 0 waits without limit)",
  options: {
    until: { type: "string" },
    after: { type: "string" },
    timeout: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one seat");
    const until = str(values["until"]);
    if (until === undefined) throw new UsageError("--until is required, e.g. --until idle");
    const states = until.split(",").map((s) => s.trim());
    if (states.some((s) => s === "")) throw new UsageError("--until lists states, comma-separated");
    const limit =
      values["timeout"] === undefined ? WAIT_DEFAULT_MS : duration(values["timeout"], "--timeout");
    const after = str(values["after"]);
    const client = await ctx.connect();
    const o = (await client.request(
      "seat.wait",
      {
        seat: positionals[0],
        until: states,
        ...(after === undefined ? {} : { after }),
        // 0 waits without limit: no timeout_ms (4.13).
        ...(limit === 0 ? {} : { timeout_ms: limit }),
      },
      { signal: ctx.signal },
    )) as StateObject;
    ctx.emit(o, () => `${o.seat}: ${o.state} (since ${o.since})`);
    return EXIT.ok;
  },
};
