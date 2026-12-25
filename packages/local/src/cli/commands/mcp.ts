// `batolin mcp` (4.13 "MCP 工具", decision 0056): batolin's tool for a session, as an MCP server its
// host runs. For a seat batolin starts, whose adapter gives it the seat's own endpoint, or says why
// it has none; it then connects there and nowhere else. Nothing it inherits says who it is.

import { Client } from "../../client.ts";
import { serve } from "../../tool/server.ts";
import { callTool, inOrder } from "../../tool/tool.ts";
import { VERSION } from "../../version.ts";
import { type Command, EXIT, UsageError } from "../command.ts";

export const mcp: Command = {
  name: "mcp",
  summary: "batolin's tool for a session, as an MCP server its host runs",
  usage: "batolin mcp --seat-socket <path> | --no-seat-socket <why>",
  options: {
    "seat-socket": { type: "string" },
    "no-seat-socket": { type: "string" },
  },
  hidden: true,
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const { "seat-socket": socket, "no-seat-socket": none } = values;
    if ((typeof socket === "string") === (typeof none === "string"))
      throw new UsageError("give one of --seat-socket and --no-seat-socket, as batolin does");
    if ((ctx.stdin as { isTTY?: boolean }).isTTY === true)
      throw new UsageError("this is for a session's host to run, not for a terminal");
    const over = await serve({
      ...{ input: ctx.stdin, output: ctx.stdout, version: VERSION },
      inOrder,
      call: (args, ended) =>
        callTool(args, {
          connect: (signal) =>
            Client.connect({
              client: { kind: "mcp", version: VERSION },
              // The endpoint alone: no pid, no credential, no session's marker, no other batolin.
              ...{ env: { BATOLIN_SOCKET: String(socket) }, autospawn: false, pid: null, signal },
            }),
          ...(typeof none === "string" ? { blocked: none } : {}),
          signal: AbortSignal.any([ctx.signal, ended]),
        }),
    });
    if (over === null) return EXIT.ok;
    ctx.stderr.write(`batolin mcp: ended: ${over}\n`);
    return EXIT.error;
  },
};
