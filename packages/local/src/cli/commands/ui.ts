// `batolin ui [--port <port>] [--no-open]` (4.13 `batolin ui`): the local web interface, read
// only in this version (decision 0022). Runs in the foreground until Ctrl-C; operators only. The
// server, its checks and the page are ../../ui/.

import { DisabledError } from "../../client.ts";
import { isDisabled, resolveEndpoint } from "../../home.ts";
import { uiAssets } from "../../ui/assets.ts";
import { CliBackend } from "../../ui/backend.ts";
import { browserCommand, type Launcher, runProgram, writeLauncher } from "../../ui/open.ts";
import { TOKEN_TTL_MS, UiServer } from "../../ui/server.ts";
import { Terminals } from "../../ui/terminal.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { operator, refuseSession } from "./account.ts";

/** How the browser is opened (tests replace it). */
export const uiHooks = {
  browserCommand,
  run: runProgram,
  /** Called with the server and its backend once it listens (tests). */
  listening: (_server: UiServer, _backend: CliBackend) => {},
};

export const ui: Command = {
  name: "ui",
  summary: "open batolin's web interface in the browser",
  usage: "batolin ui [--port <port>] [--no-open]",
  options: { port: { type: "string" }, "no-open": { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const port = portOf(values["port"]);
    const home = resolveEndpoint(ctx.env).home;
    // Disabled (batolin uninstall): not connected, and the page says so until batolin start,
    // whether or not a local process still runs.
    let first = null;
    if (home !== null && isDisabled(home)) refuseSession(ctx, "batolin ui");
    else {
      try {
        first = await operator(ctx, "batolin ui");
      } catch (err) {
        if (!(err instanceof DisabledError)) throw err;
      }
    }
    // seat.enter's terminals (4.13 "进入"): their scripts in the data directory, removed at the end.
    const terminals = home === null ? null : new Terminals({ home });
    const say = (line: string) => ctx.stderr.write(`${line}\n`);
    const backend = new CliBackend({
      ctx,
      home,
      say,
      ...(terminals === null ? {} : { terminals }),
    });
    let launcher: Launcher | null = null;
    const server = new UiServer({
      port,
      backend,
      assets: uiAssets(),
      say,
      tokenGone: () => launcher?.remove(),
    });
    try {
      await server.listen();
    } catch (err) {
      backend.stop();
      terminals?.removeAll();
      const code = (err as NodeJS.ErrnoException).code;
      say(
        code === "EADDRINUSE"
          ? `batolin ui: port ${port} is in use`
          : `batolin ui: cannot listen on 127.0.0.1:${port}: ${code ?? String(err)}`,
      );
      return EXIT.error;
    }
    backend.begin(first);
    uiHooks.listening(server, backend);
    const minutes = TOKEN_TTL_MS / 60_000;
    if (values["no-open"] === true || home === null) {
      printAddress(ctx, server.url, minutes, false);
    } else {
      launcher = await open(ctx, home, server.url);
      if (launcher === null) printAddress(ctx, server.url, minutes, true);
      else {
        ctx.stdout.write(
          `batolin ui: opened in your browser (port ${server.listeningPort}); Ctrl-C stops it\n`,
        );
      }
    }
    await new Promise<void>((resolve) => {
      if (ctx.signal.aborted) return resolve();
      ctx.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    launcher?.remove();
    backend.stop();
    terminals?.removeAll();
    await server.stop();
    return EXIT.ok;
  },
};

function portOf(value: unknown): number {
  if (value === undefined) return 0;
  const n = Number(value);
  if (typeof value !== "string" || !/^\d+$/.test(value) || n < 1 || n > 65535) {
    throw new UsageError("--port takes a port number, 1 to 65535");
  }
  return n;
}

function printAddress(ctx: CommandContext, url: string, minutes: number, failed: boolean): void {
  ctx.stdout.write(
    `${failed ? "batolin ui: could not open a browser; open this address yourself (or use --no-open next time):\n" : ""}${url}\nThe address works once, within ${minutes} minutes. Ctrl-C stops batolin ui.\n`,
  );
}

/** The launcher file opened in the `http` browser; null (nothing left behind) when it cannot be. */
async function open(ctx: CommandContext, home: string, url: string): Promise<Launcher | null> {
  let launcher: Launcher;
  try {
    launcher = writeLauncher(home, url);
  } catch (err) {
    ctx.stderr.write(
      `batolin ui: cannot write the file that opens the browser: ${(err as Error).message}\n`,
    );
    return null;
  }
  const command = await uiHooks.browserCommand(launcher.path, { run: uiHooks.run });
  if (command === null) {
    launcher.remove();
    return null;
  }
  const r = await uiHooks.run(command.cmd, command.args);
  if (r.code !== 0) {
    launcher.remove();
    return null;
  }
  return launcher;
}
