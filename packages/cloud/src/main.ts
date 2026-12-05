// batolin-cloud --config <path>: starts the cloud process and runs until SIGINT or SIGTERM.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Cloud, startCloud } from "./cloud.ts";
import { parseConfig, providerSecrets } from "./config.ts";

const USAGE = "usage: batolin-cloud --config <path>";

function configPath(argv: readonly string[]): string {
  if (argv.length !== 2 || argv[0] !== "--config" || !argv[1]) throw new Error(USAGE);
  return resolve(argv[1]);
}

async function main(): Promise<void> {
  // Files the process creates are its own only (SQLite's -wal and -shm included).
  process.umask(0o077);
  let cloud: Cloud;
  try {
    const file = configPath(process.argv.slice(2));
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (err) {
      throw new Error(`cannot read ${file}: ${(err as NodeJS.ErrnoException).code ?? err}`);
    }
    const config = parseConfig(text, file);
    // Each provider's client secret, from its environment variable; a missing one refuses.
    const secrets = providerSecrets(config, process.env);
    cloud = await startCloud(config, { configFile: file, secrets });
  } catch (err) {
    process.stderr.write(`batolin-cloud: refusing to start: ${(err as Error).message}\n`);
    process.exitCode = 1;
    return;
  }
  const stop = () => {
    void cloud.close().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

await main();
