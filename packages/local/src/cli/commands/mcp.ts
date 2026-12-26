// `batolin mcp` (4.13 "MCP 工具", decision 0056): batolin's tool for a session, as an MCP server its
// host runs. For a seat batolin starts, its adapter gives it the seat's own endpoint, or says why it
// has none; it then connects there and nowhere else. With neither, a person set it up in their
// host: it connects as any client, and the local process finds the session above it. Nothing it
// inherits says who it is.

import { writeFileSync } from "node:fs";
import { Client, RequestError } from "../../client.ts";
import { withoutSessionVariables } from "../../env.ts";
import { LOCAL_STOP_WAIT_MS } from "../../local/stop.ts";
import { serve } from "../../tool/server.ts";
import { callTool, definition, inOrder } from "../../tool/tool.ts";
import { VERSION } from "../../version.ts";
import { type Command, EXIT, UsageError } from "../command.ts";

/** The tool of a seat batolin starts, by its own endpoint alone: no other batolin, no pid. */
const atEndpoint = (socket: string) => (signal: AbortSignal) =>
  Client.connect({
    client: { kind: "mcp", version: VERSION },
    ...{ env: { BATOLIN_SOCKET: socket }, autospawn: false, pid: null, signal },
  });

/**
 * The tool a person set up. Asked first, without a pid: an older local process passes `agent` over,
 * and would take a server run apart from its session for the operator, whose notices it would hand
 * over too. Without a pid nobody is.
 */
const asAgent = (env: NodeJS.ProcessEnv) => async (signal: AbortSignal) => {
  const connect = async (pid: number | null) => {
    const client = await Client.connect({
      client: { kind: "mcp", version: VERSION, agent: true },
      ...{ env, pid, signal, stoppingWaitMs: LOCAL_STOP_WAIT_MS },
    });
    if (client.agent) return client;
    client.close();
    const message =
      "the batolin that runs is older than this tool, and cannot tell whose call this is: nothing was done. Ask your user to run batolin start";
    throw new RequestError({ code: "unsupported_version", message });
  };
  (await connect(null)).close();
  return await connect(process.pid);
};

/** Says so to who waits for it, who made the directory it is in. That nobody does is no matter. */
const mark = (file: string) => () => {
  try {
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  } catch {
    // Said already, or no longer waited for.
  }
};

export const mcp: Command = {
  name: "mcp",
  summary: "batolin's tool for a session, as an MCP server its host runs",
  usage: "batolin mcp [--seat-socket <path> | --no-seat-socket <why>] [--host <host>]",
  options: {
    "seat-socket": { type: "string" },
    "no-seat-socket": { type: "string" },
    // Which host runs it, for the guide (4.13): given by the adapter of a seat batolin starts.
    host: { type: "string" },
    // A file made once its host knows the tool (adapters/opencode/tool-ready.ts): the adapter's.
    listed: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const { "seat-socket": socket, "no-seat-socket": none } = values;
    if (typeof socket === "string" && typeof none === "string")
      throw new UsageError("give one of --seat-socket and --no-seat-socket, or neither");
    if ((ctx.stdin as { isTTY?: boolean }).isTTY === true)
      throw new UsageError("this is for a session's host to run, not for a terminal");
    const named = typeof values["host"] === "string" ? values["host"] : null;
    const own = typeof socket !== "string" && typeof none !== "string";
    const over = await serve({
      ...{ input: ctx.stdin, output: ctx.stdout, version: VERSION },
      ...{ inOrder, tool: definition(own) },
      ...(typeof values["listed"] === "string" ? { onListed: mark(values["listed"]) } : {}),
      call: (args, ended) =>
        callTool(args, {
          own,
          host: async () => named ?? (own ? ((await ctx.hostAbove?.()) ?? null) : null),
          connect: own ? asAgent(withoutSessionVariables(ctx.env)) : atEndpoint(String(socket)),
          ...(typeof none === "string" ? { blocked: none } : {}),
          signal: AbortSignal.any([ctx.signal, ended]),
        }),
    });
    if (over === null) return EXIT.ok;
    ctx.stderr.write(`batolin mcp: ended: ${over}\n`);
    return EXIT.error;
  },
};
