// The shapes of the local protocol (specification 4.14) that the Claude Code adapter consumes and
// produces. Only the fields the host-facing modules need are written out here; the full protocol
// types live with the local process once its request handling exists.

/** A delivery mode (specification 4.6): a batch's mode may be hold. */
export type DeliveryMode = "now" | "turn" | "passive" | "hold";

/** A mode a capability can name (4.14 "能力"): hold is not a capability. */
export type CapabilityMode = Exclude<DeliveryMode, "hold">;

/** What a seat can do, per path (specification 4.14, "能力"). */
export interface Capabilities {
  push: CapabilityMode[];
  take: CapabilityMode[];
  confirms: boolean;
}

/**
 * An instance's account environment (4.14 "账号环境"): only the variables the adapter declares in
 * `account_env`; an empty value means the default.
 */
export type HostEnv = Record<string, string>;

/**
 * One entry of `adapter.sessions`: `status` and `state` are the host's raw values, `host_env` the
 * environment the session was listed under.
 */
export interface AdapterSession {
  session_id: string;
  /** Null from a per_batch host for a conversation with no process now (4.14). */
  pid: number | null;
  name: string | null;
  status: string | null;
  state: string | null;
  host_env?: HostEnv;
  /** The host's own id for the session (the short id `claude agents` lists), when it has one. */
  host_id?: string;
  /** The directory it works in, when the host lists it (4.14). */
  cwd?: string;
}

/** `cwd` as a listed session has it: known, or not there at all; never guessed at (4.14). */
export const cwdPart = (cwd: string | null | undefined): Pick<AdapterSession, "cwd"> =>
  cwd == null || cwd === "" ? {} : { cwd };

/** The `adapter` field of `hello` (specification 4.14, "版本与握手"). */
export interface AdapterDeclaration {
  host: string;
  /** `resident_args`: what marks the host's resident process among `exclude_args` (4.14). */
  host_process: {
    exe: string[];
    exclude_args: string[];
    resident_args: string[];
    /** 4.14: the ends of paths its program is at, where its name is not the host's. */
    exe_paths?: string[];
    /** 4.14 `include_args`: for a host run by a general interpreter (dsh under `node`). */
    include_args?: string[];
    /** 4.14: the scripts by which an interpreter among `exe` is the host. */
    scripts?: Record<string, string[]>;
    /** 4.14: which excluded processes run sessions themselves; left out: none. */
    multi_session_args?: string[];
  };
  session_env: string[];
  default_capabilities: Capabilities;
  /** The variables that select the host's account and configuration directory (4.14). */
  account_env: string[];
  /** Every variable that belongs to one session (4.11, 4.14). */
  session_only_env: string[];
  /** Every permission mode the host knows (4.14); 4.15 checks a seat's permission_mode by it. */
  permission_modes: string[];
  /** Those of permission_modes that skip confirmation (4.11). */
  skip_permission_modes: string[];
  /** 4.14 `asks`: which modes run commands without asking, and in which the host decides. */
  asks?: { never: string[]; host_decides: string[] };
  sandbox_write_modes?: string[];
  /** Those without one, whose rules let the working directory be changed (4.8). */
  guarded_write_modes?: string[];
  default_permission_mode?: string;
  read_only_permission_modes?: string[];
  seat_socket_modes?: string[];
  /** Why (4.14): for its sandbox (absent too), or for batolin's tool, a host without one. */
  seat_socket_for?: "sandbox" | "tool";
  /**
   * How to open a session the host's own way (4.14 `open_command`): an argv template with one
   * placeholder, `{session_id}` or `{host_id}`, exactly once, filled in literally by the local
   * process, never through a shell; null when the host has no such way.
   */
  open_command: string[] | null;
  /**
   * How to enter a running session (4.14 `attach_command`): an argv template with `{host_id}`
   * exactly once; absent when the host has none.
   */
  attach_command?: string[] | null;
  /**
   * The opening tags the host wraps messages in. The local process breaks them in every body so a
   * body cannot forge the host's wrapping (specification 4.6, 4.14).
   */
  host_tags: string[];
  /** 4.14 `accounts`: left out for one account per configuration directory (Claude Code). */
  accounts?: "config_dir" | "single";
  /** 4.14 `instances`: left out for resident session processes (Claude Code). */
  instances?: "resident" | "per_batch";
  /** 4.14 `session_start_hint`: left out when the hook hints at a start (Claude Code). */
  session_start_hint?: boolean;
  /** 4.14 `open_by_status`: left out where a session's process tells whether it is open. */
  open_by_status?: boolean;
  /** 4.14 `lists_some_sessions`: its lists leave some out; it is asked for one (`look_for`). */
  lists_some_sessions?: boolean;
  /** 4.14 `session_titles`: it gives the titles its lists leave out, asked for them. */
  session_titles?: boolean;
  /** 4.14 `transcript`: whether the adapter reads its sessions' records. */
  transcript?: boolean;
  /** 4.14 `session_permission_modes`: the modes a session may declare a seat with. */
  session_permission_modes?: string[];
  /** 4.14 `start_options`: the keys this host takes in a seat's `start.options` (4.15). */
  start_options?: string[];
  /** 4.14 `default_account`: explicit when the default account counts only once taken in. */
  default_account?: "implicit" | "explicit";
  /** 4.14 `install_dirs`: the host's own installer's directories, for batolin start. */
  install_dirs?: string[];
}

/** An instance as named in adapter events: always line, seat and instance together. */
/**
 * The failure classes of `adapter.failed`'s `code` (4.14), one list for every host: the same name
 * means the same on each. host_untrusted marks the seat failed; the others are ordinary failed
 * starts, given to the person as start_failed's reason (4.7).
 */
export type LaunchFailureCode =
  | "host_untrusted"
  | "bad_start"
  | "not_started"
  | "no_session"
  | "still_running"
  | "resume_copy"
  | "bad_resume"
  | "not_logged_in"
  | "settings_unwritable"
  | "adapter_error";

export interface InstanceRef {
  line: string;
  seat: string;
  instance: string;
  session_id: string;
  pid: number;
  /** Absent from a local process that predates `host_env`. */
  host_env?: HostEnv;
  /**
   * In the `instances` event, for a per_batch host's instance batolin started: its latest
   * launch (4.14), so its batches go on as launched. With a credential of its own only as the
   * adapter comes, and only for a host without `session_env` (4.11).
   */
  launch?: LaunchEvent;
}

/** The `start` object of a `launch` event. `env` is complete and used as given. */
export interface LaunchStart {
  argv: string[];
  cwd: string;
  permission_mode: string | null;
  prompt: string;
  env: Record<string, string>;
  /** 4.15 `start.options`: host-specific strings, keys as the adapter declared (absent: none). */
  options?: Record<string, string>;
}

/** A `launch` event, without the envelope fields. */
export interface LaunchEvent {
  launch: string;
  line: string;
  seat: string;
  start: LaunchStart;
  resume: string | null;
  /** The launch that first started this session (4.14); names its settings file. */
  first_launch: string;
  /** Its own endpoint, for a seat in one of `seat_socket_modes` (4.14); null when it has none. */
  seat_socket?: string | null;
  /** Why it has none (4.14 `reply_blocked`). */
  reply_blocked?: string | null;
  /**
   * In the `instances` event, where start.env has a credential issued again (4.11): what names it,
   * said back in seat.report with a batch begun with it, and with that batch's end.
   */
  credential_ref?: string;
}

/** A `deliver` event, without the envelope fields. `text` is already wrapped and batched. */
export interface DeliverEvent extends InstanceRef {
  mode: DeliveryMode;
  ids: string[];
  text: string;
  /** The same batch for a person to read (4.14); absent from a local process that predates it. */
  shown?: Shown;
}

/**
 * A batch as a host that shows received messages to a person shows it (4.14 `deliver`): made by
 * the local process beside `text`, never sent to the model.
 */
export interface Shown {
  /** The batch's senders, each as after `From` (4.6), joined with `, `. */
  sender: string;
  /** `<line>:<seat>` when the batch has one sender and it is a seat, else null. */
  session: string | null;
  text: string;
}
