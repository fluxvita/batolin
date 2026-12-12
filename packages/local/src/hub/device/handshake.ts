// The device connection's handshake (5.10 "连接"): the WebSocket upgrade of `/v1/device`
// carries `Authorization: DPoP <access token>` and a `DPoP` proof. Checking them (the token,
// the proof bound to it, a revoked device, the admission list, the offline limit) is
// authentication's (DeviceAuth.authenticate), injected here as `Authenticate`, which also
// words a refusal; the connection layer sends it as given and does not upgrade.

import type { Authenticated, DistinctHeaders, HandshakeRefused } from "./auth.ts";

/** The path devices connect to (5.10). */
export const DEVICE_PATH = "/v1/device";

/**
 * What a handshake is checked on: its method, and every header with all its values (a
 * repeated Authorization or DPoP shows, RFC 9449 allowing one).
 */
export interface HandshakeRequest {
  method: string;
  headersDistinct: DistinctHeaders;
}

/** A handshake checked: the device and user it is, and its token's end; or the refusal. */
export type Handshake = Authenticated | HandshakeRefused;

/** Checks a handshake; authentication implements it. */
export type Authenticate = (req: HandshakeRequest) => Promise<Handshake>;
