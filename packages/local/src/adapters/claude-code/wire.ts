// The Claude Code adapter and hook on top of the protocol client (client.ts): the AdapterLink of
// the main loop (link.ts), the hook's Exchange (hook/run.ts), and the hook settings writer.
//
// Neither the adapter nor the hook ever starts the local process (`autospawn: false`): the local
// process starts its built-in adapters (4.14), and the hook runs in every session on every turn
// (hook/run.ts).

import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import type { Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { Client, RequestError as ClientRequestError } from "../../client.ts";
import { readOwnFile, replaceOwnFile, sweepReplaceTemps, UnsafeFileError } from "../../files.ts";
import { checkHome } from "../../home.ts";
import { launchOfSettingsName } from "../../launch-settings.ts";
import { seen } from "../../seen.ts";
import type { Exchange, Reply } from "./hook/run.ts";
import {
  type AdapterEvent,
  type AdapterHello,
  type AdapterLink,
  RequestError,
  type WriteSettings,
} from "./link.ts";
import type { LaunchFailureCode } from "./types.ts";

/** Where the endpoint is looked up: a data directory, or the environment (4.14 order). */
export interface Endpoint {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** A connection already made (the builtin adapter's, inherited on fd 3, 4.13). */
  socket?: Socket;
}

function endpointOptions(endpoint: Endpoint): {
  home?: string;
  env?: NodeJS.ProcessEnv;
  socket?: Socket;
} {
  const out: { home?: string; env?: NodeJS.ProcessEnv; socket?: Socket } = {};
  if (endpoint.home !== undefined) out.home = endpoint.home;
  if (endpoint.env !== undefined) out.env = endpoint.env;
  if (endpoint.socket !== undefined) out.socket = endpoint.socket;
  return out;
}

function toLinkError(error: unknown): unknown {
  return error instanceof ClientRequestError
    ? new RequestError(error.code, error.message, error.details)
    : error;
}

/**
 * One event, handled. What the loop did not foresee (it logs and reports its own failures) is
 * logged, and a launch it broke off is reported failed: else the seat stays stopped, with nothing
 * said anywhere. One that has a result already takes no other (4.14).
 */
async function handled(
  client: Client,
  event: AdapterEvent,
  onEvent: (event: AdapterEvent) => Promise<void>,
): Promise<void> {
  try {
    await onEvent(event);
  } catch (error) {
    const what = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${new Date().toISOString()} ${event.event}: ${seen(what)}\n`);
    if (event.event !== "launch") return;
    const reason = `an error in batolin's adapter: ${what}`;
    const code: LaunchFailureCode = "adapter_error";
    await client.request("adapter.failed", { launch: event.launch, reason, code }).catch(() => {});
  }
}

/**
 * Connects as the adapter (hello with the declaration, no credential, never autospawning) and
 * returns the AdapterLink the main loop runs on. Rejects like Client.connect: RequestError for a
 * refused hello (`not_allowed`, `taken`), LocalUnavailable when nothing answers, UnsafeHomeError
 * when the data directory fails its check.
 */
export async function connectAdapter(
  hello: AdapterHello,
  endpoint: Endpoint = {},
): Promise<AdapterLink> {
  let client: Client;
  try {
    client = await Client.connect({
      ...endpointOptions(endpoint),
      client: hello.client,
      pid: hello.pid,
      adapter: hello.adapter,
      autospawn: false,
    });
  } catch (error) {
    throw toLinkError(error);
  }
  let markClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });
  client.onClose(() => markClosed());
  const close = (): void => {
    client.close();
    markClosed();
  };
  return {
    request: (op, params) =>
      client.request(op, params).catch((e) => Promise.reject(toLinkError(e))),
    attach: async (onEvent) => {
      let stream: Awaited<ReturnType<Client["stream"]>>;
      try {
        stream = await client.stream("adapter.attach", {}, (event) => {
          const { stream: _stream, ...fields } = event;
          void handled(client, fields as unknown as AdapterEvent, onEvent);
        });
      } catch (error) {
        throw toLinkError(error);
      }
      // The stream ending (`end`, or the connection lost) ends this link: the loop reconnects.
      void stream.ended.then(close);
    },
    closed,
    close,
  };
}

/**
 * The hook's Exchange: one connection, the plan's hello, then its requests in order, all within
 * the deadline. Never autospawns. An error reply becomes `{ok: false, code}`; a refused hello, an
 * unreachable local process, an unsafe data directory or the deadline reject (runHook stays
 * silent).
 */
export function clientExchange(endpoint: Endpoint = {}): Exchange {
  return async (plan, deadlineMs) => {
    // The deadline aborts the connect and every request: the client then destroys the socket,
    // so nothing is left half-open behind a hook that gave up.
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("the hook's deadline passed")),
      Math.max(0, deadlineMs),
    );
    const { signal } = controller;
    let client: Client | null = null;
    try {
      const options: Parameters<typeof Client.connect>[0] = {
        ...endpointOptions(endpoint),
        client: plan.hello.client,
        pid: plan.hello.pid,
        autospawn: false,
        signal,
      };
      if (plan.hello.session_hint) options.sessionHint = plan.hello.session_hint;
      if (plan.hello.credential) options.credential = plan.hello.credential;
      if (plan.hello.line) options.line = plan.hello.line;
      client = await Client.connect(options);
      const replies: Reply[] = [];
      for (const request of plan.requests) {
        const { op, ...params } = request;
        try {
          const result = await client.request(op, params, { signal });
          replies.push({ ok: true, result });
        } catch (error) {
          if (!(error instanceof ClientRequestError)) throw error;
          replies.push({ ok: false, code: error.code });
        }
      }
      return Object.assign(replies, {
        ...{ caller: client.caller, superseded: client.superseded },
        wasSeat: client.wasSeat,
      });
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    } finally {
      clearTimeout(timer);
      client?.close();
    }
  };
}

/**
 * Writes the hook settings file into the data directory `home` (already prepared by the local
 * process). The directory is checked first (4.2). An existing file with the same content is left
 * alone; otherwise the content goes into a new file of our own (O_EXCL, no link followed),
 * flushed to disk, read back through the same checks, and renamed over the target, so the target
 * is never seen half-written. The result is read back once more: a regular file of ours, one
 * link, the expected content. Whatever else is at the target (a link, a second hard link, a FIFO)
 * is replaced: the rename replaces the directory entry and never writes through it. Throws
 * otherwise.
 */
export function settingsWriter(home: string): WriteSettings {
  return async (path, content) => {
    const checked = checkHome(home);
    if (dirname(path) !== checked.path) {
      throw new UnsafeFileError(
        `${path} is not directly inside the data directory ${checked.path}`,
      );
    }
    let existing: string | null = null;
    try {
      existing = readOwnFile(path);
    } catch (error) {
      // Not ours, a link, several links, not a regular file: replaced below.
      if (!(error instanceof UnsafeFileError)) throw error;
    }
    if (existing === content) return;
    replaceOwnFile(checked.path, basename(path), content);
  };
}

/**
 * Removes the hook settings file earlier versions shared between all sessions
 * (`claude-code-hooks.json`, hooks only): only in the checked data directory, only this user's
 * regular file. Returns whether it was there. Sessions started with it are not resumed: the
 * launcher starts them afresh (it has no first launch for them).
 */
export function removeSharedHooksFile(home: string): boolean {
  const path = join(checkHome(home).path, "claude-code-hooks.json");
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.uid !== (process.geteuid?.() ?? -1)) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes temporary files a settingsWriter left for the sessions' settings files when it was
 * interrupted: only in the checked data directory itself, only names it makes for a session's
 * settings file, only regular files owned by this user. Returns how many were removed.
 */
export function sweepSettingsTemps(home: string): number {
  const dir = checkHome(home).path;
  const names = new Set<string>();
  for (const entry of readdirSync(dir)) {
    // A temporary file is `.<name>.<pid>.<hex>.tmp` (files.ts replaceOwnFile).
    const m = /^\.(.+)\.\d+\.[0-9a-f]{12}\.tmp$/.exec(entry);
    if (m?.[1] !== undefined && launchOfSettingsName(m[1]) !== null) names.add(m[1]);
  }
  let removed = 0;
  for (const name of names) removed += sweepReplaceTemps(dir, name);
  return removed;
}
