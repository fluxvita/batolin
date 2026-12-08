// batolin-cloud --config <path>: starts the cloud process and runs until SIGINT or SIGTERM.
// batolin-cloud reset-passkeys --config <path> --provider <id> --account <account>: an
// administrator's reset of a user's passkeys when all are lost (5.1, 5.10); prints the code.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkHome } from "@fluxvita/batolin/src/home.ts";
import { openDatabase } from "@fluxvita/batolin/src/sqlite.ts";
import { type Cloud, startCloud } from "./cloud.ts";
import { type CloudConfig, parseConfig, providerSecrets } from "./config.ts";
import { CONTROL_MIGRATIONS } from "./storage.ts";
import { RESET_CODE_MS, resetPasskeys } from "./web/passkey-reset.ts";

const USAGE = `usage: batolin-cloud --config <path>
       batolin-cloud reset-passkeys --config <path> --provider <id> --account <account>`;

/** `--name value` pairs, exactly the names given, each once. */
function flags(argv: readonly string[], names: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.replace(/^--/, "") ?? "";
    const value = argv[i + 1];
    if (!argv[i]?.startsWith("--") || !names.includes(name) || out.has(name) || !value) {
      throw new Error(USAGE);
    }
    out.set(name, value);
  }
  for (const n of names) if (!out.has(n)) throw new Error(USAGE);
  return out;
}

function readConfig(path: string): { file: string; config: CloudConfig } {
  const file = resolve(path);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(`cannot read ${file}: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
  return { file, config: parseConfig(text, file) };
}

/**
 * Resets the passkeys of the user (provider, account): run on the cloud's machine, beside the
 * running process (the databases are SQLite in WAL mode). Prints the reset code once.
 */
function resetCommand(argv: readonly string[]): void {
  const f = flags(argv, ["config", "provider", "account"]);
  const { config } = readConfig(f.get("config") as string);
  const provider = config.providers.find((p) => p.id === f.get("provider"));
  if (provider === undefined)
    throw new Error(`no provider ${f.get("provider")} in the configuration`);
  const home = checkHome(config.dataDir, undefined, { socket: false });
  // Only the control plane's database: the relay's is not this command's.
  const control = openDatabase(join(home.path, "control.db"), { migrations: CONTROL_MIGRATIONS });
  try {
    const row = control
      .prepare("SELECT user_id FROM user_identities WHERE issuer = ? AND subject = ?")
      .get(provider.issuer, f.get("account") as string) as { user_id: string } | undefined;
    if (row === undefined) {
      throw new Error(`no user with the ${provider.id} account ${f.get("account")}`);
    }
    const code = resetPasskeys(control, row.user_id);
    process.stdout.write(
      `The passkeys of the ${provider.id} account ${f.get("account")} are removed and their web sessions ended.\n` +
        `Reset code (give it to them; valid ${RESET_CODE_MS / 60_000} minutes, once, void after 5 wrong tries):\n${code}\n`,
    );
  } finally {
    control.close();
  }
}

async function main(): Promise<void> {
  // Files the process creates are its own only (SQLite's -wal and -shm included).
  process.umask(0o077);
  const argv = process.argv.slice(2);
  if (argv[0] === "reset-passkeys") {
    try {
      resetCommand(argv.slice(1));
    } catch (err) {
      process.stderr.write(`batolin-cloud: ${(err as Error).message}\n`);
      process.exitCode = 1;
    }
    return;
  }
  let cloud: Cloud;
  try {
    const f = flags(argv, ["config"]);
    const { file, config } = readConfig(f.get("config") as string);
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
