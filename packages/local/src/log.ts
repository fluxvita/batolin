import { lstatSync, renameSync } from "node:fs";
import { appendOwnFile } from "./files.ts";

const MAX_LOG_BYTES = 1024 * 1024;

/** The local process's own operational log; rotated past 1 MiB, one generation kept. */
export class LocalLog {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  write(message: string): void {
    try {
      if (lstatSync(this.path).size > MAX_LOG_BYTES) renameSync(this.path, `${this.path}.1`);
    } catch {
      // No log yet.
    }
    try {
      appendOwnFile(this.path, `${new Date().toISOString()} ${message}\n`);
    } catch {
      // Logging must never take the local process down.
    }
  }
}
