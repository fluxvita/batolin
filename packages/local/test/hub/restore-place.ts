// box's LAN hub, its backup, and another computer to restore it on: the network and the person made
// up, so that whatever `batolin hub restore` asks and refuses can be played (5.11, decision 0052).

import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { it, type TestContext } from "node:test";
import { hubRestoreHooks } from "../../src/cli/commands/hub-restore.ts";
import { main } from "../../src/cli/main.ts";
import { type CloudFile, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { deviceKey } from "../../src/device-key.ts";
import { HOME_ENV } from "../../src/home.ts";
import { makeBackup, openBackup } from "../../src/hub/lan/backup.ts";
import { hubDir, initializeHub } from "../../src/hub/lan/control.ts";
import { readHub } from "../../src/hub/lan/hub-data.ts";
import { certificateCode } from "../../src/hub/lan/join-check-code.ts";
import { readKeptMoved } from "../../src/hub/lan/kept-moved.ts";
import type { ObservedHub } from "../../src/hub/lan/observe.ts";
import { installRestored, restoreHub } from "../../src/hub/lan/restore.ts";
import { readAll, Sandbox, writeFileSync } from "../helpers.ts";
import { TEST_COMMANDS } from "../test-commands.ts";
import { confirmJwk } from "./confirm-jwk.ts";

const PASS = "correct horse battery staple";
export const BOX = "A".repeat(43);
export const REAL = { ...hubRestoreHooks };
export const LISTEN = {
  address: "192.0.2.7",
  explicit: true,
  interface: null,
  network: null,
  gateway: null,
};

/** box's hub, its backup, and another computer to restore on, the network and the person faked. */
export function place(
  t: TestContext,
  change: (db: DatabaseSync, here: string) => void = () => {},
  /** The device of the computer the hub was on, given this one's; null: the backup does not say. */
  own: (here: string) => string | null = () => null,
) {
  const [box, spare] = [new Sandbox(t), new Sandbox(t)];
  mkdirSync(spare.home, { recursive: true, mode: 0o700 });
  initializeHub(box.home, {
    port: 7443,
    listen: LISTEN,
    admin: "julian",
    device: { id: BOX, name: "box", confirmKey: confirmJwk() },
  });
  const here = deviceKey(spare.home).thumbprint;
  const db = new DatabaseSync(join(hubDir(box.home), "control.db"));
  change(db, here);
  db.close();
  const text = makeBackup(hubDir(box.home), PASS, own(here));
  const files = { backup: join(box.home, "kept.backup"), pass: join(box.home, "pass") };
  writeFileSync(files.backup, text, { mode: 0o600 });
  writeFileSync(files.pass, `${PASS}\n`, { mode: 0o600 });
  const backup = openBackup(text, PASS);
  t.after(() => Object.assign(hubRestoreHooks, REAL));
  const asked: string[] = [];
  /** At which origins a hub answers, and as what. */
  const net = new Map<string, { certificate: Buffer; moved?: unknown }>();
  Object.assign(hubRestoreHooks, {
    discover: async () => [],
    observe: async (origin: string): Promise<ObservedHub> => {
      const at = net.get(origin);
      if (at === undefined) throw new Error("nobody there");
      const { certificate, moved = null } = at;
      return { certificate, moved: async () => moved, close: () => {} };
    },
  });
  /** In a terminal, each question answered as `answers` says (by a part of it); others, no. */
  const terminal = (answers: Record<string, boolean>) =>
    Object.assign(hubRestoreHooks, {
      interactive: () => true,
      yes: async (_: unknown, question: string) => {
        asked.push(question);
        return Object.entries(answers).find(([part]) => question.includes(part))?.[1] ?? false;
      },
      line: async (_: unknown, question: string) => {
        asked.push(question);
        return null;
      },
    });
  const files0 = () => readdirSync(spare.home).sort();
  const run = async (args: string[] = [], env: NodeJS.ProcessEnv = {}, tty = false) => {
    const before = files0();
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    if (tty) for (const s of [stdout, stderr]) Object.assign(s, { isTTY: true });
    const code = await main(
      ["hub", "restore", files.backup, "--backup-passphrase-file", files.pass, ...args],
      {
        env: { [HOME_ENV]: spare.home, PATH: "/usr/bin:/bin", ...env },
        stdin: Readable.from([]),
        stdout,
        stderr,
      },
      TEST_COMMANDS,
    );
    // Whatever it said, none of these restores anything.
    assert.deepEqual(files0(), before, "nothing changed");
    return { code, err: readAll(stderr) };
  };
  return { spare: spare.home, here, backup, files, net, terminal, asked, run };
}
export type Place = ReturnType<typeof place>;

export const member = (p: Place, o: Partial<CloudFile> = {}) =>
  writeCloudFile(p.spare, {
    origin: "https://192.0.2.7:7443",
    device_id: p.here,
    device_name: "spare",
    mode: "lan",
    certificate: p.backup.der.toString("base64url"),
    fingerprint: p.backup.hub.certificate.fingerprint,
    network_id: p.backup.hub.network_id,
    epoch: p.backup.hub.epoch,
    ...o,
  });

/** A hub made from the same backup already, at 192.0.2.9: its certificate's code. */
export function another(t: TestContext, p: Place): string {
  const sb = new Sandbox(t);
  mkdirSync(sb.home, { recursive: true, mode: 0o700 });
  restoreHub(sb.home, p.backup, { listen: { ...LISTEN, address: "192.0.2.9" }, port: 7443 });
  const dir = installRestored(sb.home);
  const hub = readHub(dir);
  assert.ok(hub !== null);
  p.net.set("https://192.0.2.7:7443", { certificate: hub.der, moved: readKeptMoved(dir) });
  return certificateCode(hub.file.certificate.fingerprint);
}

export const device = (db: DatabaseSync, id: string, user: string, revoked: string | null = null) =>
  db
    .prepare("INSERT INTO devices (id, user, name, created, revoked_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, user, "spare", "2026-01-01T00:00:00.000Z", revoked);
export const admin = (db: DatabaseSync) =>
  (db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as { value: string }).value;
