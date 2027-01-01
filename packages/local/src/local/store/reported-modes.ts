// The permission mode each live session last said it is in (4.14 `mode`; decision 0065), as its
// hook gives it with every prompt and at every turn's end. By instance, and kept, so that batolin
// starting again does not forget it.

import type { DatabaseSync } from "node:sqlite";
import type { Identities } from "./identities.ts";
import { Setting } from "./setting.ts";

export class ReportedModes {
  private readonly kept: Setting;
  private readonly identities: Identities;

  constructor(db: DatabaseSync, identities: Identities) {
    this.kept = new Setting(db, "reported_modes");
    this.identities = identities;
  }

  of(seq: number): string | null {
    return this.kept.read<string>()[String(seq)] ?? null;
  }

  set(seq: number, mode: string): void {
    const all = this.kept.read<string>();
    if (all[String(seq)] === mode) return;
    const live = Object.entries(all).filter(
      ([s]) => this.identities.instance(Number(s))?.ended === null,
    );
    this.kept.write({ ...Object.fromEntries(live), [String(seq)]: mode });
  }
}
