// The cloud's addresses, from its origin (5.10): https only, nothing after the host and port.
// The token endpoint, the device authorization endpoint and the device connection all hang off
// it; the origin itself is a proposal's aud.

/** The cloud's origin is not one the device may use. */
export class CloudAddressError extends Error {}

export interface CloudAddress {
  /** https://host[:port], in its normal form. */
  origin: string;
  /** POST /oauth/token. */
  tokenEndpoint: string;
  /** POST /oauth/device_authorization. */
  deviceAuthorization: string;
  /** wss://host[:port]/v1/device. */
  deviceSocket: string;
}

/** The addresses of the cloud at `origin`. Throws CloudAddressError unless https://host[:port]. */
export function cloudAddress(origin: string): CloudAddress {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new CloudAddressError(`not an address: ${JSON.stringify(origin)}`);
  }
  // 5.10: the cloud's address is https only; http:// is refused.
  if (url.protocol !== "https:") {
    throw new CloudAddressError(`the cloud's address must be https://, not ${url.protocol}//`);
  }
  if (
    url.username !== "" ||
    url.password !== "" ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new CloudAddressError(
      `the cloud's address is https://host[:port] alone: ${JSON.stringify(origin)}`,
    );
  }
  return {
    origin: url.origin,
    tokenEndpoint: `${url.origin}/oauth/token`,
    deviceAuthorization: `${url.origin}/oauth/device_authorization`,
    deviceSocket: `wss://${url.host}/v1/device`,
  };
}
