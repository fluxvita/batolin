import { lstatSync, renameSync } from "node:fs";
import { appendOwnFile } from "./files.ts";

const MAX_LOG_BYTES = 1024 * 1024;

/** An operational log, the local process's or a builtin adapter's; rotated past 1 MiB, one kept. */
export class LocalLog {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  write(message: string): void {
    this.writeRaw(`${new Date().toISOString()} ${message}\n`);
  }

  /** Appends `text` as it is (lines already stamped, e.g. a builtin adapter's output). */
  writeRaw(text: string): void {
    try {
      if (lstatSync(this.path).size > MAX_LOG_BYTES) renameSync(this.path, `${this.path}.1`);
    } catch {
      // No log yet.
    }
    try {
      appendOwnFile(this.path, text);
    } catch {
      // Logging must never take the local process down.
    }
  }
}
