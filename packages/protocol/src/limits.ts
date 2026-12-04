// Protocol version and size limits of the local protocol (specification 4.14). The sizes are
// initial values; the local process tells each client its actual limits in the hello reply.

/** The protocol version this implementation speaks. */
export const PROTOCOL_VERSION = 1;
/** Every version this implementation accepts in hello. */
export const SUPPORTED_VERSIONS: readonly number[] = [1];

export interface Limits {
  /** Largest frame, in bytes, either side must accept. */
  frame: number;
  /** Largest message body, in bytes. */
  body: number;
  /** Largest batch, in bytes of its JSON encoding (4.6). */
  batch: number;
}

export const LIMITS: Readonly<Limits> = {
  frame: 4 * 1024 * 1024,
  body: 256 * 1024,
  batch: 1024 * 1024,
};
