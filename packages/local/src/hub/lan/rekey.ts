// `hub.rekey` (5.11, decision 0052): a LAN hub that takes a new certificate where it is, its
// backup or the backup's passphrase being in other hands. One epoch on, at the same address, with a
// hub.moved signed by the old key, by which its devices follow; the old key is gone then, and every
// backup made before is of no use.
//
// - Confirmed by the administrator. In the confirmation's transaction the new certificate is made
//   and written to rekey.json (hub-data.ts), named by its proposal: nothing is changed yet.
// - The transaction in: the hub's files are replaced (applyRekey), hub.moved is pushed to every
//   device and its connection ends, and the hub is started anew in the same process (main.ts).
// - Cut short anywhere, the next start settles it (settleRekey): confirmed, it is carried through;
//   not, rekey.json goes. Nothing listens before.

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { replaceOwnFile, syncDirectory } from "../../files.ts";
import { BUSY_TIMEOUT_MS } from "../../sqlite.ts";
import { ControlError } from "../control/errors.ts";
import type { Proposals } from "../proposals/proposals.ts";
import { readAcceptRecord } from "./accept-record.ts";
import { lanAdmin } from "./accounts.ts";
import { endAllAdmissions } from "./admissions.ts";
import { makeCertificate, pemOf } from "./certificate.ts";
import {
  CERT_FILE,
  type Hub,
  KEY_FILE,
  REKEY_FILE,
  type Rekeyed,
  readHub,
  readHubFile,
  readRekeyed,
  writeHubFile,
  writeRekeyed,
} from "./hub-data.ts";
import { keepMoved } from "./kept-moved.ts";
import {
  type AddressCheck,
  MOVED_LONGEST_S,
  type Moved,
  movedAddressProblem,
  signMoved,
} from "./moved.ts";

/** The hub's files as `r` says: done again after a cut, the same. rekey.json goes last. */
function applyRekey(dir: string, r: Rekeyed): void {
  // From here on readHub gives the new one, whatever of the files is replaced.
  writeRekeyed(dir, { ...r, applying: true });
  const file = readHubFile(dir);
  if (file === null) throw new Error("hub.json is gone");
  replaceOwnFile(dir, KEY_FILE, r.key);
  replaceOwnFile(dir, CERT_FILE, pemOf(Buffer.from(r.certificate, "base64url")));
  writeHubFile(dir, { ...file, epoch: r.epoch, certificate: { fingerprint: r.fingerprint } });
  keepMoved(dir, r.moved);
  syncDirectory(dir);
  rmSync(join(dir, REKEY_FILE), { force: true });
  syncDirectory(dir);
}

/** What a rekey cut short left in `dir`, carried through or undone; before anything listens. */
export function settleRekey(dir: string, log: (line: string) => void): void {
  if (!existsSync(join(dir, REKEY_FILE))) return;
  const r = readRekeyed(dir);
  if (r !== null && (r.applying || confirmed(dir, r.proposal_id))) {
    applyRekey(dir, r);
    log(`the new certificate of ${r.proposal_id} taken: epoch ${r.epoch}`);
    return;
  }
  rmSync(join(dir, REKEY_FILE), { force: true });
  log("a new certificate that was not confirmed: removed");
}

function confirmed(dir: string, id: string): boolean {
  const db = new DatabaseSync(join(dir, "control.db"), { timeout: BUSY_TIMEOUT_MS });
  try {
    const row = db.prepare("SELECT state FROM proposals WHERE id = ?").get(id) as
      | { state: string }
      | undefined;
    return row?.state === "confirmed";
  } finally {
    db.close();
  }
}

export interface RekeyOptions {
  db: DatabaseSync;
  /** The hub's directory. */
  dir: string;
  /** The hub as this process runs it. */
  hub: Hub;
  proposals: Proposals;
  /** Handing over, or handed over. */
  handing: () => boolean;
  movedAll: (event: Record<string, unknown>) => void;
  /** The files are replaced and the devices told: the hub is to be started anew. */
  again: () => void;
  addressCheck?: AddressCheck;
  now?: () => number;
  log: (line: string) => void;
}

export class Rekey {
  private readonly o: RekeyOptions;
  private moved: Moved | null = null;

  constructor(o: RekeyOptions) {
    this.o = o;
  }

  /** Whether the certificate this process runs with is replaced: nothing more is changed here. */
  done(): boolean {
    return this.moved !== null;
  }

  /** For whoever connects before the hub is started anew. */
  movedEvent(): Record<string, unknown> | null {
    return this.moved === null ? null : { event: "hub.moved", moved: this.moved };
  }

  /** hub.rekey's checks as it is submitted, and again as it is confirmed. */
  check(by: { user: string }, params: Record<string, unknown> = {}): Record<string, never> {
    if (Object.keys(params).length > 0) {
      throw new ControlError("bad_request", "hub.rekey takes no params");
    }
    if (lanAdmin(this.o.db) !== by.user) {
      throw new ControlError("not_allowed", "only the administrator renews the hub's certificate");
    }
    const accepting = readAcceptRecord(this.o.dir);
    if (this.o.handing() || this.done() || (accepting !== null && accepting.stage !== "started")) {
      throw new ControlError("hub_moving", "a hand-over is under way");
    }
    this.address();
    return {};
  }

  /** Where the devices find it: as now, by hub.json (the address is followed). */
  private address(): string {
    const { listen } = readHub(this.o.dir)?.file ?? this.o.hub.file;
    const { address } = listen;
    // As it is listened on: hub.json has the port once the first start picked it.
    const port = readHub(this.o.dir)?.file.port ?? this.o.hub.file.port;
    if (address === null) {
      throw new ControlError(
        "not_allowed",
        "the hub listens on this computer only, so the other devices could not follow its new certificate. Give it an address they reach first (batolin hub stop, then batolin hub start --listen <address>). If no other device was ever in this network, there is nothing to do",
      );
    }
    const origin = `https://${address.includes(":") ? `[${address}]` : address}:${port}`;
    const problem = (this.o.addressCheck ?? movedAddressProblem)(origin);
    if (problem !== null) throw new ControlError("not_allowed", problem);
    return origin;
  }

  /** In the confirmation's transaction: made and written, nothing replaced. */
  prepare(proposalId: string, by: { user: string }, now: number): void {
    this.check(by);
    const { file, keyPem } = this.o.hub;
    const made = makeCertificate(file.network_id.slice(0, 8));
    const epoch = file.epoch + 1;
    const certificate = made.der.toString("base64url");
    const at = Math.floor(now / 1000);
    const { fingerprint } = made;
    const moved = signMoved(keyPem, {
      v: 1,
      ...{ network_id: file.network_id, epoch, address: this.address(), fingerprint, certificate },
      at,
      // The longest: a device that is off has only this to follow by (0052).
      exp: at + MOVED_LONGEST_S,
    });
    writeRekeyed(this.o.dir, {
      ...{ v: 1, proposal_id: proposalId, applying: false },
      ...{ epoch, fingerprint, certificate, key: made.keyPem, moved },
    });
    // As a hand-over: what waits was made for the hub as it was (a join's codes name its
    // certificate).
    this.o.proposals.cancelPending("hub_moved", proposalId, now);
    endAllAdmissions(this.o.db, now);
  }

  /** Confirmed, its transaction in and the reply on its way: carried out. */
  carryOut(proposalId: string): void {
    const r = readRekeyed(this.o.dir);
    if (r === null || r.proposal_id !== proposalId || this.done()) return;
    this.moved = r.moved;
    try {
      applyRekey(this.o.dir, r);
    } catch (err) {
      // Started anew all the same: that settles it, or says why it cannot.
      this.o.log(`the new certificate: ${String(err)}`);
    }
    this.o.log(`a new certificate (${proposalId}): epoch ${r.epoch}, starting anew`);
    this.o.movedAll({ event: "hub.moved", moved: r.moved });
    this.o.again();
  }
}
