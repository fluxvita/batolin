// The passkey kinds of proposals (5.10: passkey.add, passkey.remove), a public deployment's:
// their params checked and their effect, on the passkeys this deployment's web side keeps
// (passkey-store.ts). Given to the proposals (proposals.ts PasskeyKinds), which a LAN hub makes
// without them (5.11: it has no passkeys).

import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import type {
  PasskeyAddParams,
  PasskeyKinds,
} from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import { PasskeyStore } from "./passkey-store.ts";
import { PASSKEY_ALGS } from "./webauthn.ts";

/** `given` has exactly `keys` (bad_request otherwise). */
function only(given: Record<string, unknown>, keys: readonly string[]): void {
  const extra = Object.keys(given).filter((k) => !keys.includes(k));
  if (extra.length > 0) throw new ControlError("bad_request", `unknown params: ${extra}`);
  for (const k of keys) {
    if (!(k in given)) throw new ControlError("bad_request", `params.${k} is missing`);
  }
}

export function passkeyKinds(db: DatabaseSync, now?: () => number): PasskeyKinds {
  const store = () => new PasskeyStore(db, now);
  return {
    checkAdd(user, given) {
      only(given, [
        "credential_id",
        "public_key",
        "alg",
        "aaguid",
        "backup_eligible",
        "backup_state",
        "transports",
      ]);
      const g = given;
      const b64 = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_-]{1,1400}$/.test(v);
      if (
        !b64(g["credential_id"]) ||
        !b64(g["public_key"]) ||
        !(PASSKEY_ALGS as readonly number[]).includes(g["alg"] as number) ||
        typeof g["aaguid"] !== "string" ||
        typeof g["backup_eligible"] !== "boolean" ||
        typeof g["backup_state"] !== "boolean" ||
        !Array.isArray(g["transports"]) ||
        (g["transports"] as unknown[]).some((x) => typeof x !== "string")
      ) {
        throw new ControlError("bad_request", "params are not a registered passkey's");
      }
      const s = store();
      // Another is added with an existing one; the first is first trust, not a proposal.
      if (s.count(user) === 0) {
        throw new ControlError("not_allowed", "the first passkey is not added by a proposal");
      }
      if (s.get(g["credential_id"] as string) !== null) {
        throw new ControlError("not_allowed", "this passkey is recorded already");
      }
      return given as unknown as PasskeyAddParams;
    },
    checkRemove(user, given) {
      only(given, ["credential_id"]);
      const id = given["credential_id"];
      const s = store();
      const p = typeof id === "string" ? s.get(id) : null;
      if (p === null || p.userId !== user) {
        throw new ControlError("not_found", "no such passkey of this user");
      }
      if (s.count(user) < 2) {
        throw new ControlError("not_allowed", "the last passkey cannot be removed");
      }
      return { credential_id: id as string };
    },
    add(user, p) {
      const s = store();
      // Unique in the deployment, checked again here: of two adding the same credential, one.
      const added = s.add({
        credentialId: p.credential_id,
        userId: user,
        publicKey: Buffer.from(p.public_key, "base64url"),
        alg: p.alg,
        signCount: 0,
        aaguid: p.aaguid,
        backupEligible: p.backup_eligible,
        backupState: p.backup_state,
        transports: p.transports,
      });
      if (!added) throw new ControlError("not_allowed", "this passkey is recorded already");
      s.notify(user, { event: "passkey.added" });
    },
    remove(user, credentialId) {
      const s = store();
      // Not the last one, checked in this transaction: of two removals that would leave none,
      // one fails.
      if (s.count(user) < 2) {
        throw new ControlError("not_allowed", "the last passkey cannot be removed");
      }
      const removed = db
        .prepare("DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?")
        .run(credentialId, user);
      if (Number(removed.changes) !== 1) {
        throw new ControlError("not_found", "no such passkey of this user");
      }
      s.notify(user, { event: "passkey.removed" });
    },
  };
}
