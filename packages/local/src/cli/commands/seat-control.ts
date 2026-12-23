// `batolin seat start <seat>`, `seat stop <seat>`, `seat clear <seat>` (4.8, 4.13; 4.14
// seat.start, seat.stop, seat.clear): an operator starts, stops or clears a declared seat. Who
// may is the local process's to decide.

import { type Command, EXIT, UsageError } from "../command.ts";
import { confirm } from "./hook-setup.ts";

function control(name: "stop" | "clear", summary: string, done: (seat: string) => string): Command {
  return {
    name: `seat ${name}`,
    summary,
    usage: `batolin seat ${name} <seat> [--line <line>]`,
    async run(ctx, { positionals }) {
      if (positionals.length !== 1) throw new UsageError("give one seat");
      const seat = positionals[0] as string;
      const client = await ctx.connect();
      const r = await client.request(`seat.${name}`, { seat }, { signal: ctx.signal });
      ctx.emit(r, () => done(seat));
      return EXIT.ok;
    },
  };
}

const resumed = (seat: string) =>
  `resumed automatic starts of ${seat}; it starts now if it should run`;

/** `seat start`, with `--new-session` giving the seat's last conversation up (4.8, 4.13). */
export const seatStart: Command = {
  name: "seat start",
  summary:
    "resume a declared seat's automatic starts (it starts now if it should run); --new-session: in a new session, without the last one's conversation",
  usage: "batolin seat start <seat> [--new-session [--yes]] [--line <line>]",
  options: { "new-session": { type: "boolean" }, yes: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one seat");
    const seat = positionals[0] as string;
    const fresh = values["new-session"] === true;
    if (!fresh && values["yes"] === true) throw new UsageError("--yes goes with --new-session");
    if (fresh && values["yes"] !== true) {
      if ((ctx.stdin as { isTTY?: boolean }).isTTY !== true) {
        throw new UsageError("seat start --new-session needs --yes when not run in a terminal");
      }
      ctx.stderr.write(
        `${seat} starts in a new session: what was said in its last one is not carried over (that session is left as it is).\n`,
      );
      if (!(await confirm(ctx, "Start a new session?"))) {
        ctx.emit({}, () => "nothing done: you said no");
        return EXIT.ok;
      }
    }
    const client = await ctx.connect();
    const r = await client.request(
      "seat.start",
      { seat, ...(fresh ? { new_session: true } : {}) },
      { signal: ctx.signal },
    );
    ctx.emit(r, () => (fresh ? `${resumed(seat)}, in a new session` : resumed(seat)));
    return EXIT.ok;
  },
};

export const seatStop = control(
  "stop",
  "stop a declared seat's instance batolin started, and pause its automatic starts",
  (seat) =>
    `stopped ${seat}: an instance batolin started is stopped, and automatic starts are paused until batolin seat start`,
);

export const seatClear = control(
  "clear",
  "clear a declared seat's failed state, failed start and restart history, so the launcher tries again",
  (seat) =>
    `cleared ${seat}: failed, its failed start and its restart history; the launcher tries again`,
);
