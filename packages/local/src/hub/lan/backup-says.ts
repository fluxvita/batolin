// What a backup, or a restore, is refused for (5.11, decision 0052): the texts by key, in English, and
// the errors that carry one with what is filled in. The hub's core knows no language but this: the
// command line has the Chinese of each beside it (cli/words/hub-backup.ts, hub-restore.ts).

export const BACKUP_SAYS = {
  too_short: "a backup's passphrase is at least {count} characters",
  too_long: "a passphrase is at most {count} characters",
  no_hub: "there is no hub on this computer to back up",
  no_hub_in: "there is no hub in {path}",
  handing_over: "the hub is being handed over: back it up once that has ended",
  handed_over: "the hub was handed over: back it up on the computer that has it now",
  accept_first: "a hand-over to this computer is not finished: batolin hub accept first",
  not_whole: "the hub's storage refers to what it does not have: not backed up",
  scrypt: "the passphrase could not be worked on: {why}",
  newer: "the backup was made by a newer batolin: upgrade this one first",
  newer_by: "the backup was made by a newer batolin ({version}): upgrade this one first",
  no_backup: "this is not a backup of a batolin hub",
  not_opened: "that is not this backup's passphrase, or the file was changed",
  holds_no_hub: "the backup cannot be used: it does not hold a hub",
  no_time: "the backup cannot be used: it does not say when it was made, or by which batolin",
  no_device: "the backup cannot be used: it does not say which device had the hub",
  no_network: "the backup cannot be used: it names no network",
  bad_epoch: "the backup cannot be used: its epoch is not one",
  no_listen: "the backup cannot be used: it does not say where the hub listened",
  bad_certificate: "the backup cannot be used: its certificate: {why}",
  no_certificate: "the backup cannot be used: it has no certificate",
  other_certificate: "the backup cannot be used: its certificate is not the hub's",
  other_key: "the backup cannot be used: its private key is not the certificate's",
  no_state: "the backup cannot be used: its state is not there",
  bad_state: "the backup cannot be used: its state is not whole",
} as const;

export const RESTORE_SAYS = {
  no_such_device: "--revoke {given}: the backup has no such device",
  needs_address: "the hub needs an address other devices reach, and a port: --listen",
  no_admin: "the backup has no administrator",
  in_place: "{path} is there already: nothing was put in its place",
  // As the check of the address says it.
  bad_address: "{why}",
} as const;

const fill = (text: string, given: Readonly<Record<string, string>>) =>
  text.replace(/\{(\w+)\}/g, (all, name: string) => given[name] ?? all);

/** A backup that cannot be made, or read: why, for a person. */
export class BackupError extends Error {
  readonly why: keyof typeof BACKUP_SAYS;
  readonly given: Readonly<Record<string, string>>;
  constructor(why: keyof typeof BACKUP_SAYS, given: Readonly<Record<string, string>> = {}) {
    super(fill(BACKUP_SAYS[why], given));
    this.why = why;
    this.given = given;
  }
}

/** A hub that cannot be restored as asked: why, for a person. */
export class RestoreError extends Error {
  readonly why: keyof typeof RESTORE_SAYS;
  readonly given: Readonly<Record<string, string>>;
  constructor(why: keyof typeof RESTORE_SAYS, given: Readonly<Record<string, string>> = {}) {
    super(fill(RESTORE_SAYS[why], given));
    this.why = why;
    this.given = given;
  }
}
