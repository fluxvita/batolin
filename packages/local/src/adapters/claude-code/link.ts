// What the adapter's main loop needs from the outside, as interfaces: the connection to the local
// process (real: the protocol client, wire.ts) and the host (real: host.ts).
// Tests drive the loop with in-memory stand-ins of both.

import type { InboxResult, WriteInboxOptions } from "./inbox.ts";
import type { HostCommand } from "./launch.ts";
import type { HostSession } from "./sessions.ts";
import type {
  AdapterDeclaration,
  DeliverEvent,
  HostEnv,
  InstanceRef,
  LaunchEvent,
} from "./types.ts";

/** The adapter's `hello` (specification 4.14). It carries no credential. */
export interface AdapterHello {
  op: "hello";
  v: 1;
  client: { kind: "adapter"; version: string };
  pid: number;
  adapter: AdapterDeclaration;
}

/** An error reply to a request, with the protocol's error code. */
export class RequestError extends Error {
  readonly code: string;
  /** The error's other fields (`lines` of unknown_name, say). */
  readonly details: Readonly<Record<string, unknown>>;
  constructor(code: string, message = code, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** The events of the `adapter.attach` stream (specification 4.14 "适配器"). */
export type AdapterEvent =
  /** `scan` is absent from a local process that predates `host_env`. */
  | { event: "instances"; instances: InstanceRef[]; scan?: HostEnv[] }
  | { event: "scan"; scan: HostEnv[] }
  | ({ event: "assigned" } & InstanceRef)
  /** One of the host's sessions to list from now on, if that process runs it (4.14). */
  | ({ event: "look_for" } & LookForEvent)
  /** The titles of its sessions wanted, for a person who lists them (4.14): adapter.titles. */
  | { event: "session_titles"; request_id: string }
  | ({ event: "deliver" } & DeliverEvent)
  | ({ event: "launch" } & LaunchEvent)
  | ({ event: "stop" } & InstanceRef)
  | ({ event: "transcript.open" } & TranscriptOpen)
  | { event: "transcript.close"; tid: string }
  | { event: "end"; reason?: string };

/**
 * 4.14 `look_for`: a session that joins, with its caller's host process; `by` "hook": the local
 * process knows from batolin's hook that the process runs it. Or one that joined before ("joined"),
 * its process checked then: it only has to be there still.
 */
export type LookForEvent =
  | { session_id: string; pid: number; started_at: number; by?: "hook" }
  | { session_id: string; by: "joined" };

/** 4.14 `transcript.open`: read this instance's record, the last `tail` entries, then follow. */
export interface TranscriptOpen {
  tid: string;
  instance: string;
  session_id: string;
  tail: number;
  /** Only when the follower asked for it: line breaks kept, longer replies. */
  line_breaks?: boolean;
}

/** One connection to the local process, after a successful `hello`. */
export interface AdapterLink {
  /** Sends a request and resolves its result, or rejects (RequestError for an error reply). */
  request(op: string, params: Record<string, unknown>): Promise<unknown>;
  /**
   * Opens the `adapter.attach` stream. Resolves once the request is answered; events then arrive
   * through `onEvent`, in order, starting with `instances`. `onEvent` returns a promise that
   * settles when the work the event started is done; the link need not wait for it.
   */
  attach(onEvent: (event: AdapterEvent) => Promise<void>): Promise<void>;
  /** Resolves when the connection is gone, whoever closed it. */
  readonly closed: Promise<void>;
  close(): void;
}

/**
 * Connects and says hello. Must never start the local process: the local process starts its
 * built-in adapters (4.14), so an adapter that cannot connect waits and retries.
 */
export type Connect = (hello: AdapterHello) => Promise<AdapterLink>;

/** A host command's output as it came (host.ts execRaw). */
export interface RawOutput {
  /** The exit code, or null when the command did not exit with one. */
  exit: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

/** The host, as the loop uses it. */
export interface Host {
  /** Runs a host command without a shell; resolves stdout and stderr, rejects on failure. */
  run(command: HostCommand): Promise<string>;
  /** Reads the host's session list with this environment (one configuration directory). */
  list(env: Record<string, string>): Promise<HostSession[]>;
  /**
   * The same list command's output as it came, failure included, for a launch that has to say
   * what the list showed when the started session was not recognised. Optional: without it a
   * launch uses list().
   */
  listRaw?(env: Record<string, string>): Promise<RawOutput>;
  /** The host version, or null. */
  version(env: Record<string, string>): Promise<string | null>;
  writeInbox(options: WriteInboxOptions): Promise<InboxResult>;
}

/**
 * Writes a session's settings file into the data directory: atomically, in the checked directory,
 * refusing links (specification 4.2; real: wire.ts settingsWriter).
 */
export type WriteSettings = (path: string, content: string) => Promise<void>;
