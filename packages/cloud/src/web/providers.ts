// The small interface the control plane uses identity providers through (5.1): start a login,
// and take back what the provider says of the user. One adapter per kind: any OIDC provider,
// GitHub, Feishu.

import type { LoginIdentity } from "./accounts.ts";

/** What a login in progress carries from its start to its callback (stored, single use). */
export interface LoginStart {
  /** `${origin}/login/<provider>/callback`. */
  redirectUri: string;
  state: string;
  /** The PKCE verifier; its S256 challenge goes to the provider. */
  verifier: string;
  /** OIDC only: the nonce the ID token must carry. */
  nonce: string | null;
}

export interface IdentityProvider {
  readonly id: string;
  /** Whether the login carries a nonce (OIDC). */
  readonly usesNonce: boolean;
  /** Where to send the browser to log in. */
  authorizationUrl(start: LoginStart): Promise<URL>;
  /**
   * The identity, from the callback's address (code, state, iss) and the login's start. Throws
   * LoginError when the provider refused, or anything it gave does not check out.
   */
  finish(callback: URL, start: LoginStart): Promise<LoginIdentity>;
}

/** A login that did not succeed; `message` is for the log, not for the page. */
export class LoginError extends Error {}
