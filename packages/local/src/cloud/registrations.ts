// The clouds and hubs this device is registered with (decision 0043, 4.15 "云端登记"). One at most
// today; everything that used to read cloud.json asks here, and says which registration it means,
// so that a second one is added in this file and not in each of them.
//
// A registration is a directory: cloud.json, device-key.json, confirm-key.json and leaving.json lie
// in it together. The first one's is the data directory itself, as it always was. What takes a
// directory to read one of those files is given the registration's (`dir`), never the data
// directory by habit.

import { type CloudFile, type CloudFileState, readCloudFile } from "./cloud-file.ts";

export interface Registration {
  /** The directory its files are in. */
  dir: string;
  /** Its cloud.json, as it is. */
  cloud: CloudFileState;
}

/** A registration whose cloud.json is there and can be used. */
export interface UsableRegistration {
  dir: string;
  file: CloudFile;
}

/** The registration whose files are in `dir`, given by one of those below. */
export const registrationIn = (dir: string): Registration => ({ dir, cloud: readCloudFile(dir) });

/** Every registration there is a cloud.json of, one that cannot be used too; none: not joined. */
export function registrations(home: string): Registration[] {
  const first = registrationIn(home);
  return first.cloud.kind === "absent" ? [] : [first];
}

/** Those that can be used. */
export function usableRegistrations(home: string): UsableRegistration[] {
  return registrations(home).flatMap(({ dir, cloud }) =>
    cloud.kind === "present" ? [{ dir, file: cloud.file }] : [],
  );
}

/**
 * Where a new registration's files go: the first place, which is free as long as a device has one
 * registration at most (whoever makes one looks before whether there is one already).
 */
export function newRegistrationDir(home: string): string {
  return home;
}

/**
 * The registration that a command, a request or a page is about when none is named: the only one.
 * Not registered anywhere: the place the first would have, with cloud.json `absent`. With several
 * this is where one has to be named (4.13 `--hub`): it never guesses.
 */
export function theRegistration(home: string): Registration {
  return registrations(home)[0] ?? { dir: newRegistrationDir(home), cloud: { kind: "absent" } };
}
