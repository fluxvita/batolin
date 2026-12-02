// The shapes of the local protocol (specification 4.14) that the Claude Code adapter consumes and
// produces. Only the fields the host-facing modules need are written out here; the full protocol
// types live with the local process once its request handling exists.

/** A delivery mode (specification 4.6). */
export type DeliveryMode = "now" | "turn" | "passive" | "hold";

/** What a seat can do, per path (specification 4.14, "能力"). */
export interface Capabilities {
  push: DeliveryMode[];
  take: DeliveryMode[];
  confirms: boolean;
}

/** One entry of `adapter.sessions`: `status` and `state` are the host's raw values. */
export interface AdapterSession {
  session_id: string;
  pid: number;
  name: string | null;
  status: string | null;
  state: string | null;
}

/** The `adapter` field of `hello` (specification 4.14, "版本与握手"). */
export interface AdapterDeclaration {
  host: string;
  host_process: { exe: string[]; exclude_args: string[] };
  session_env: string[];
  default_capabilities: Capabilities;
  /**
   * The opening tags the host wraps messages in. The local process breaks them in every body so a
   * body cannot forge the host's wrapping (specification 4.6, 4.14).
   */
  host_tags: string[];
}

/** An instance as named in adapter events: always line, seat and instance together. */
export interface InstanceRef {
  line: string;
  seat: string;
  instance: string;
  session_id: string;
  pid: number;
}

/** The `start` object of a `launch` event. `env` is complete and used as given. */
export interface LaunchStart {
  argv: string[];
  cwd: string;
  permission_mode: string | null;
  prompt: string;
  env: Record<string, string>;
}

/** A `launch` event, without the envelope fields. */
export interface LaunchEvent {
  launch: string;
  line: string;
  seat: string;
  start: LaunchStart;
  resume: string | null;
}

/** A `deliver` event, without the envelope fields. `text` is already wrapped and batched. */
export interface DeliverEvent extends InstanceRef {
  mode: DeliveryMode;
  ids: string[];
  text: string;
}
