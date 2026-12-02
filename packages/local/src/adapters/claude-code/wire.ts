// The Claude Code adapter and hook on top of the protocol client (client.ts): the AdapterLink of
// the main loop (link.ts), the hook's Exchange (hook/run.ts), and the hook settings writer.
//
// Neither the adapter nor the hook ever starts the local process (`autospawn: false`): the local
// process starts its built-in adapters (4.14), and the hook runs in every session on every turn
// (hook/run.ts).

import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { Client, RequestError as ClientRequestError } from "../../client.ts";
import { openOwnFile, readOwnFile, UnsafeFileError } from "../../files.ts";
import { checkHome } from "../../home.ts";
import type { Exchange, Reply } from "./hook/run.ts";
import {
  type AdapterEvent,
  type AdapterHello,
  type AdapterLink,
  RequestError,
  type WriteSettings,
} from "./link.ts";

/** Where the endpoint is looked up: a data directory, or the environment (4.14 order). */
export interface Endpoint {
  home?: string;
  env?: NodeJS.ProcessEnv;
}

function endpointOptions(endpoint: Endpoint): { home?: string; env?: NodeJS.ProcessEnv } {
  const out: { home?: string; env?: NodeJS.ProcessEnv } = {};
  if (endpoint.home !== undefined) out.home = endpoint.home;
  if (endpoint.env !== undefined) out.env = endpoint.env;
  return out;
}

function toLinkError(error: unknown): unknown {
  return error instanceof ClientRequestError ? new RequestError(error.code, error.message) : error;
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
          // The loop handles each event's work on its own; failures there are logged by it.
          void onEvent(fields as unknown as AdapterEvent).catch(() => {});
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
      return replies;
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    } finally {
      clearTimeout(timer);
      client?.close();
    }
  };
}

/** The name of a temporary file settingsWriter makes for `target` (a file name). */
function tempName(target: string): string {
  return `.${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
}

/** Matches temporary files settingsWriter makes for `target`. */
function isTempName(target: string, name: string): boolean {
  const prefix = `.${target}.`;
  if (!name.startsWith(prefix) || !name.endsWith(".tmp")) return false;
  return /^\d+\.[0-9a-f]{12}$/.test(name.slice(prefix.length, -".tmp".length));
}

/** Writes `data` into a new file of our own (O_EXCL, no link followed) and flushes it to disk. */
function writeNewOwnFile(path: string, data: string): void {
  const fd = openOwnFile(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Flushes a directory's entries (the rename) to disk, where the platform allows it. */
function syncDirectory(path: string): void {
  try {
    const fd = openSync(path, constants.O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Not supported for directories here; the rename itself is still atomic.
  }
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
    const tmp = join(checked.path, tempName(basename(path)));
    try {
      writeNewOwnFile(tmp, content);
      if (readOwnFile(tmp) !== content) {
        throw new UnsafeFileError(`${tmp} does not hold what was written`);
      }
      renameSync(tmp, path);
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {
        // Not there.
      }
      throw error;
    }
    syncDirectory(checked.path);
    if (readOwnFile(path) !== content) {
      throw new UnsafeFileError(`${path} does not hold the settings after the rename`);
    }
  };
}

/**
 * Removes temporary files a settingsWriter left for `target` (a path in the data directory) when
 * it was interrupted: only in the checked data directory itself, only names it makes, only
 * regular files owned by this user. Returns how many were removed.
 */
export function sweepSettingsTemps(home: string, target: string): number {
  const checked = checkHome(home);
  const name = basename(target);
  const euid = process.geteuid?.() ?? -1;
  let removed = 0;
  for (const entry of readdirSync(checked.path)) {
    if (!isTempName(name, entry)) continue;
    const path = join(checked.path, entry);
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.uid !== euid) continue;
      unlinkSync(path);
      removed++;
    } catch {
      // Gone meanwhile.
    }
  }
  return removed;
}
