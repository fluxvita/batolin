// What the adapters have declared in their hello (4.14 `adapter`), by host kind, kept for the
// life of the local process: the declaration of the last adapter of each kind that connected.
// The launcher's WakeSource reads `default_capabilities` from it for a seat with no instance
// (4.8: 4.6 item 4 then goes by the host's defaults); the adapter interface reads the rest.

import type { AdapterDeclaration, Capabilities } from "../protocol/hello.ts";

export class AdapterDeclarations {
  private readonly byHost = new Map<string, AdapterDeclaration>();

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
