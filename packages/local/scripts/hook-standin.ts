// Stand-ins for the hook probes, made before the protocol client and the local process's request
// handling existed; the probes still use them. Not used by batolin itself.
//
// - standinExchange: connects to BATOLIN_SOCKET, sends hello and the requests as line-delimited
//   JSON (4.14), collects the replies. It never starts a local process. It skips the data-directory
//   checks of 4.2 that the real client does: the probes point it at a socket they made themselves.
// - startFakeLocal: a fake local process on a unix socket that answers hello as a seat or as an
//   unclaimed session, records every frame, and answers `inbox.take` with given batches.

import { createConnection, createServer, type Server } from "node:net";
import type { Exchange, Reply } from "../src/adapters/claude-code/hook/run.ts";

function lines(onLine: (line: string) => void): (chunk: Buffer) => void {
  let buffer = "";
  return (chunk) => {
    buffer += chunk.toString("utf8");
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      onLine(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
    }
  };
}

export function standinExchange(socketPath: string | undefined): Exchange {
  return (plan, deadlineMs) =>
    new Promise((resolve, reject) => {
      if (!socketPath) {
        reject(new Error("no socket"));
        return;
      }
      const socket = createConnection({ path: socketPath });
      const replies: Reply[] = [];
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("deadline"));
      }, deadlineMs);
      const finish = (error: Error | null): void => {
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve(replies);
      };
      let helloDone = false;
      socket.on("error", (e) => finish(e));
      socket.on(
        "data",
        lines((line) => {
          const frame = JSON.parse(line) as {
            id: string | null;
            ok: boolean;
            result?: unknown;
            error?: { code: string };
          };
          if (!helloDone) {
            if (!frame.ok) {
              finish(new Error(frame.error?.code ?? "hello refused"));
              return;
            }
            helloDone = true;
            for (const [i, r] of plan.requests.entries()) {
              socket.write(`${JSON.stringify({ id: String(i), ...r })}\n`);
            }
            if (plan.requests.length === 0) finish(null);
            return;
          }
          const i = Number(frame.id);
          replies[i] = frame.ok
            ? { ok: true, result: frame.result }
            : { ok: false, code: frame.error?.code ?? "?" };
          if (replies.filter(Boolean).length === plan.requests.length) finish(null);
        }),
      );
      socket.on("connect", () => socket.write(`${JSON.stringify(plan.hello)}\n`));
    });
}

export interface FakeLocal {
  server: Server;
  frames: Record<string, unknown>[];
  close(): Promise<void>;
}

export interface FakeOptions {
  caller: "seat" | "unclaimed";
  /** Batches for `inbox.take`, consumed one take at a time. */
  takes?: { ids: string[]; mode: string; text: string }[][];
}

export function startFakeLocal(path: string, options: FakeOptions): Promise<FakeLocal> {
  const frames: Record<string, unknown>[] = [];
  const takes = [...(options.takes ?? [])];
  const server = createServer((conn) => {
    conn.on("error", () => {});
    conn.on(
      "data",
      lines((line) => {
        const frame = JSON.parse(line) as Record<string, unknown>;
        frames.push({ ...frame, received_at: Date.now() });
        const reply = (body: Record<string, unknown>) => conn.write(`${JSON.stringify(body)}\n`);
        if (frame["op"] === "hello") {
          reply({
            id: null,
            ok: true,
            v: 1,
            caller:
              options.caller === "seat"
                ? { kind: "seat", line: "default", name: "dev", instance: "1.1" }
                : { kind: "unclaimed" },
          });
          return;
        }
        if (options.caller === "unclaimed" && frame["op"] !== "seat.register") {
          reply({
            id: frame["id"],
            ok: false,
            error: { code: "not_allowed", message: "unclaimed session" },
          });
          return;
        }
        if (frame["op"] === "inbox.take") {
          reply({
            id: frame["id"],
            ok: true,
            result: { batches: takes.shift() ?? [], next: null },
          });
          return;
        }
        reply({ id: frame["id"], ok: true, result: null });
      }),
    );
  });
  return new Promise((resolve) =>
    server.listen(path, () =>
      resolve({ server, frames, close: () => new Promise((r) => server.close(() => r())) }),
    ),
  );
}
