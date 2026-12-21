// What the adapters have declared in their hello (4.14 `adapter`), by host kind: the declaration
// of the last adapter of each kind that connected, read back from the store at start (an
// adapter offline or not reconnected yet is still known by it).
// The launcher's WakeSource reads `default_capabilities` from it for a seat with no instance
// (4.8: 4.6 item 4 then goes by the host's defaults); the adapter interface reads the rest.

import type { AdapterFacts } from "../protocol/config.ts";
import type { AdapterDeclaration, Capabilities } from "../protocol/hello.ts";

export class AdapterDeclarations {
  private readonly byHost = new Map<string, AdapterDeclaration>();

  constructor(earlier: readonly AdapterDeclaration[] = []) {
    for (const d of earlier) this.record(d);
  }

  /** An adapter of `declaration.host` said hello with this declaration. */
  record(declaration: AdapterDeclaration): void {
    this.byHost.set(declaration.host, declaration);
  }

  /** Every declaration recorded, one per host kind. */
  all(): AdapterDeclaration[] {
    return [...this.byHost.values()];
  }

  get(host: string): AdapterDeclaration | undefined {
    return this.byHost.get(host);
  }

  /** The default capabilities its adapter declared for a host kind; undefined if unknown. */
  defaultCapabilities(host: string): Capabilities | undefined {
    return this.byHost.get(host)?.default_capabilities;
  }
}

/** What the host-dependent checks of 4.15 read from an adapter's declaration. */
export function hostFacts(d: AdapterDeclaration, recorded: readonly string[] = []): AdapterFacts {
  return {
    account_env: d.account_env,
    session_env: d.session_env,
    // Every session-only variable recorded, of any host, as the instances' environment clears
    // them (4.11): one touched in env or env_pass is reported, not dropped silently.
    session_only_env: [...new Set([...d.session_only_env, ...recorded])],
    permission_modes: d.permission_modes,
    start_options: d.start_options ?? [],
  };
}
