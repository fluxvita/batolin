// The identity providers' ids, bound once used (5.10 configuration, `providers`). A stable user
// identifier is `<provider id>:<account>` (4.15), written in rules, invitations and sync.pull: if
// an id came to mean another identity source, `github:123` would land on someone else. So the
// first use of an id (a user created, an invitation bound to it, rules naming it) records its
// kind, issuer and, for Feishu and OIDC (whose account identifiers are per client), its client
// id, in the same transaction as that write; at startup each recorded id must still be
// configured, the same, compared as strings exactly. A deployment with users and no records yet
// gets them from the configuration as it is, the first time. A self-check against the deployer's
// slips: a guardrail.

import type { DatabaseSync } from "node:sqlite";
import type { Providers } from "@fluxvita/batolin/src/hub/control/plane.ts";
import type { ProviderConfig } from "./config.ts";

/** The client id is part of the binding for these kinds only. */
const PER_CLIENT = new Set(["feishu", "oidc"]);

const clientIdOf = (p: ProviderConfig): string | null =>
  PER_CLIENT.has(p.kind) ? p.clientId : null;

/**
 * Records the provider `id` as configured, if it is configured and not recorded yet; to be
 * called inside the transaction of the write that uses it. An id not configured is left alone
 * (nothing can match it).
 */
export function recordProviderId(
  db: DatabaseSync,
  providers: readonly ProviderConfig[],
  id: string,
): void {
  const p = providers.find((q) => q.id === id);
  if (p === undefined) return;
  db.prepare(
    `INSERT INTO provider_ids (id, kind, issuer, client_id, recorded) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
  ).run(p.id, p.kind, p.issuer, clientIdOf(p), new Date().toISOString());
}

/** The provider id of each stable identifier given (the part before the first colon). */
export function recordProviderIdsOf(
  db: DatabaseSync,
  providers: readonly ProviderConfig[],
  users: Iterable<string>,
): void {
  for (const u of users) {
    const colon = u.indexOf(":");
    if (colon > 0) recordProviderId(db, providers, u.slice(0, colon));
  }
}

/**
 * At startup: the first time (no records at all), records what was used before records were kept
 * (users' providers, invitations' bindings) as configured; then checks every record against the
 * configuration. An id used and not recorded is wrong: at that first time, because it is not
 * configured; any later time, because every use records it in its own transaction, so one
 * missing was not recorded as it was then (an id configured again since could mean another
 * identity source). Returns what is wrong, one line each; empty when nothing is.
 */
export function checkProviderIds(db: DatabaseSync, providers: readonly ProviderConfig[]): string[] {
  const wrong: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const first =
      (db.prepare("SELECT count(*) AS n FROM provider_ids").get() as { n: number }).n === 0;
    const used = new Set<string>();
    for (const r of db.prepare("SELECT DISTINCT provider FROM user_identities").all() as {
      provider: string;
    }[]) {
      used.add(r.provider);
    }
    for (const r of db.prepare("SELECT bind FROM invites WHERE bind IS NOT NULL").all() as {
      bind: string;
    }[]) {
      used.add(r.bind.slice(0, Math.max(0, r.bind.indexOf(":"))));
    }
    const recorded = db.prepare("SELECT 1 FROM provider_ids WHERE id = ?");
    for (const id of [...used].sort()) {
      if (id === "" || recorded.get(id) !== undefined) continue;
      if (first && providers.some((p) => p.id === id)) {
        recordProviderId(db, providers, id);
      } else {
        wrong.push(
          first
            ? `the provider ${id} has been used and is not configured`
            : `the provider ${id} has been used and has no record of what it was then: an identifier of it can no longer be told to be the same person's`,
        );
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  const rows = db
    .prepare("SELECT id, kind, issuer, client_id FROM provider_ids ORDER BY id")
    .all() as { id: string; kind: string; issuer: string; client_id: string | null }[];
  for (const r of rows) {
    const p = providers.find((q) => q.id === r.id);
    if (p === undefined) {
      wrong.push(`the provider ${r.id} has been used and is no longer configured`);
      continue;
    }
    if (p.kind !== r.kind) {
      wrong.push(`the provider ${r.id}: kind is ${p.kind}, was ${r.kind} when first used`);
    }
    if (p.issuer !== r.issuer) {
      wrong.push(`the provider ${r.id}: issuer is ${p.issuer}, was ${r.issuer} when first used`);
    }
    if (r.client_id !== null && clientIdOf(p) !== r.client_id) {
      wrong.push(
        `the provider ${r.id}: client_id is ${p.clientId}, was ${r.client_id} when first used`,
      );
    }
  }
  return wrong;
}

/** The control plane's view of the configured providers (control/plane.ts Providers). */
export function configuredProviders(
  db: DatabaseSync,
  providers: readonly ProviderConfig[],
): Providers {
  return {
    // No provider configured (tests): every id is taken, as before.
    known: (id) => providers.length === 0 || providers.some((p) => p.id === id),
    record: (users) => recordProviderIdsOf(db, providers, users),
  };
}
