// The OpenCode adapter (4.14; decision 0027 "OpenCode"): each batch an `opencode acp`, driven over
// ACP (adapters/acp/batch.ts), with batolin's rules for its seat's mode in its environment and
// batolin's tool named to it as an MCP server. What the session may do is decided before it starts
// (prepare.ts); where that cannot be made sure of, nothing is started.

import { CLI_ENTRY } from "../../hook-entry.ts";
import { type BatchOptions, isSessionId, type McpServer, runBatch } from "../acp/batch.ts";
import type { AdapterDeclaration, LaunchStart } from "../claude-code/types.ts";
import { hostCommand } from "../host-command.ts";
import {
  type Batch,
  type BatchOutcome,
  PerBatchAdapter,
  type PerBatchOptions,
  type Reach,
} from "../per-batch.ts";
import { noDirectory } from "../start-error.ts";
import { DEFAULT_PERMISSION_MODE, declaration, HOST } from "./declaration.ts";
import { looking } from "./look.ts";
import { asking, noProgram, prepare } from "./prepare.ts";
import { PERMISSION_MODES, type PermissionMode, SERVER } from "./rules.ts";
import { toolReady } from "./tool-ready.ts";

/**
 * For all that is looked at before a batch. With the wait for the tool (TOOL_MS) it leaves time to
 * spare of what the local process gives a launch (4.15, 60 s): given up there, another is started,
 * and what is wrong is never told.
 */
export const PREPARE_MS = 20_000;
/** A turn with no sign of going on for so long, and no tool running, is cancelled (0027). */
export const QUIET_MS = 5 * 60_000;

export interface RunInfo {
  exe: string;
  cwd: string;
  env: Record<string, string>;
  mode: PermissionMode;
  model: string | null;
  reach: Reach;
}

export interface OpenCodeOptions extends PerBatchOptions {
  /** Replaced in tests. */
  run?: typeof runBatch;
  prepare?: typeof prepare;
  toolReady?: typeof toolReady;
}

/** Why a seat's session cannot reach batolin (4.14 `reply_blocked`), for its tool to say. */
const BLOCKED: Readonly<Record<string, string>> = {
  declared: "its declaration says so",
  collaborators: "other people take part in its line",
  line_pending: "it is not known yet whether other people take part in its line",
  platform: "this is not done on this system yet",
  socket_path: "the path of its endpoint would be too long",
  socket_failed: "its endpoint could not be made",
};

/** Told to an `edit` seat's session in a batch that runs read-only, before what it is sent. */
export const READS_ONLY =
  "From batolin: for now you can only read files, because your working directory is too large to be checked in time. Do not try to change files or look for another way: if that is what you are asked, say that you cannot, and why.";

export function toolServer(reach: Reach, listed: string): McpServer {
  const way =
    reach.socket !== null
      ? ["--seat-socket", reach.socket]
      : ["--no-seat-socket", BLOCKED[reach.blocked ?? ""] ?? "it was given no way there"];
  // By the arguments alone, which go to this one process: what is in an environment is handed on.
  return {
    name: SERVER,
    command: process.execPath,
    args: [CLI_ENTRY, "mcp", "--host", HOST, "--listed", listed, ...way],
    env: [],
  };
}

/** OpenCode asks its model's service again: an update that says so, and nothing else of the turn. */
export const isRetry: NonNullable<BatchOptions["isRetry"]> = ({ _meta: meta }) =>
  typeof meta === "object" && meta !== null && "opencode/retry" in meta;

/** The class (4.16) of the error a turn ended with, by the name OpenCode gives it. */
export function errorClass(error: { code: number; data: unknown }): string {
  if (error.code === -32000) return "account";
  if (error.code === -32003) return "quota";
  const { data } = error;
  const name = typeof data === "object" && data !== null && "errorName" in data && data.errorName;
  if (name === "provider.rate-limit" || name === "provider.internal") return "transient";
  return name === "provider.transport" ? "transient" : "unknown";
}

export class OpenCodeAdapter extends PerBatchAdapter<RunInfo> {
  protected readonly firstPrompt =
    "You are a batolin seat. Read the batolin tool's guide (action: guide), and AGENTS.md in your working directory if there is one.";
  private readonly run_: typeof runBatch;
  private readonly prepare: typeof prepare;
  private readonly toolReady: typeof toolReady;

  constructor(options: OpenCodeOptions) {
    super(options);
    this.run_ = options.run ?? runBatch;
    this.prepare = options.prepare ?? prepare;
    this.toolReady = options.toolReady ?? toolReady;
  }

  protected declaration(): AdapterDeclaration {
    return declaration();
  }

  protected isSession(id: string): boolean {
    return isSessionId(id);
  }

  protected accountOf(): Record<string, string> {
    return {};
  }

  protected runInfo(start: LaunchStart, reach: Reach): RunInfo | string {
    const [argv0, ...more] = start.argv;
    if (argv0 === undefined || argv0 === "") return "start.argv is empty";
    // Its options could take what the seat may do out of batolin's hands.
    if (more.length > 0) return "start.argv is opencode alone: what it is run with is batolin's";
    const mode = start.permission_mode ?? DEFAULT_PERMISSION_MODE;
    if (!isMode(mode)) return `start.permission_mode is one of ${PERMISSION_MODES.join(", ")}`;
    const own = Object.keys(start.env).filter((name) => name.startsWith("OPENCODE_"));
    if (own.length > 0)
      return `start.env: ${own.join(", ")}: OpenCode's settings are batolin's here`;
    const { exe, env } = hostCommand(argv0, HOST, this.o.hostExe, { ...start.env });
    // How its commands find batolin is by who runs them: the endpoint is the tool's alone.
    delete env["BATOLIN_SOCKET"];
    return { exe, cwd: start.cwd, env, mode, model: start.options?.["model"] || null, reach };
  }

  protected async runBatch(b: Batch<RunInfo>): Promise<BatchOutcome> {
    const { exe, cwd, env, mode, model, reach } = b.info;
    const none = { sessionId: b.resume, entered: "no" as const, turnError: null };
    // Before OpenCode is asked anything there, which then only fails.
    const missing = noDirectory(cwd) ?? noProgram({ exe, cwd });
    if (missing !== null) return { ...none, failure: "not_started", error: missing };
    const looks = AbortSignal.any([b.signal, AbortSignal.timeout(PREPARE_MS)]);
    const ready = await this.prepare(
      { exe, cwd, env, mode, model },
      asking({ exe, cwd }, looks),
      looking({ exe, cwd }, looks),
    );
    if (b.signal.aborted) return { ...none, failure: "not_started", error: "stopped" };
    if (typeof ready === "string") return { ...none, failure: "bad_start", error: ready };
    for (const note of ready.notes) this.o.log(`${cwd}: ${note}`);
    // Said to a person and to the session: else it tries again and again what it may not do.
    const lasting = ready.mode === mode ? null : "read_only_for_now";
    b.onNote(lasting);
    const { onRead, resume, signal, timeoutMs } = b;
    const prompt = lasting === null ? b.prompt : `${READS_ONLY}\n\n${b.prompt}`;
    const tool = this.toolReady();
    const r = await this.run_({
      ready: () => tool.wait(signal),
      ...{ exe, args: ["acp"], cwd, env: ready.env, resume, prompt, signal, timeoutMs, onRead },
      ...{ version: this.o.version, mcpServers: [toolServer(reach, tool.file)] },
      // OpenCode has the message from when it is sent, also where the turn then fails.
      ...{ keepsPrompt: true, quietMs: QUIET_MS, isRetry },
      onProgress: ({ retrying }) => {
        b.onNote(retrying ? "retrying" : lasting);
        if (retrying)
          this.o.log(`${cwd}: the model's service does not answer; OpenCode asks again`);
      },
      onRefused: (kind) => this.o.log(`${cwd}: refused a permission it asked for (${kind})`),
    }).finally(tool.done);
    // Whatever it was at as it ended, how it ran is what holds.
    b.onNote(lasting);
    const bad = r.promptError !== null || r.stop === null || r.stop === "cancelled";
    return {
      sessionId: r.sessionId ?? b.resume,
      entered: r.entered,
      failure: r.entered === "yes" ? null : (r.failure ?? "not_started"),
      error: r.error,
      turnError:
        r.entered !== "yes" || !(bad || r.stop !== "end_turn")
          ? null
          : r.promptError !== null
            ? errorClass(r.promptError)
            : bad
              ? "unknown"
              : "request",
    };
  }
}

const isMode = (mode: string): mode is PermissionMode =>
  (PERMISSION_MODES as readonly string[]).includes(mode);
