// A device registered already, asked to join something else (4.13 `device join`): whether what it
// is registered to is the hub that runs from this very data directory, and what to do then.
//
// Its hub refuses to revoke its administrator's last device, so "reset the key first" leads
// nowhere there: the hub is stopped, and the key replaced with --force.

import { isIPv4 } from "node:net";
import { join } from "node:path";
import { AdvisedError } from "../client.ts";
import { DEFAULT_PORT } from "../hub/lan/addresses.ts";
import { HUB_DIR } from "../hub/lan/control.ts";
import { type Hub, readHub } from "../hub/lan/hub-data.ts";
import type { CloudFile } from "./cloud-file.ts";

/** The hub in this data directory when `file` (cloud.json) is pinned to it; else null. */
export function ownHub(home: string, file: CloudFile): Hub | null {
  if (file.mode !== "lan") return null;
  try {
    const hub = readHub(join(home, HUB_DIR));
    return hub !== null && hub.file.certificate.fingerprint === file.fingerprint ? hub : null;
  } catch {
    // Its files refused: not known to be this one's.
    return null;
  }
}

/** This computer itself, by any of its loopback names. */
const isLoopback = (host: string) =>
  host === "localhost" || host === "::1" || (isIPv4(host) && host.startsWith("127."));

/**
 * Whether `origin` (https://host:port) is `hub`, here: the address it listens on, or any loopback
 * one with its port (it listens on 127.0.0.1 only, but no other computer is meant by those).
 */
export function listensAt(hub: Hub, origin: string): boolean {
  const url = new URL(origin);
  const port = url.port === "" ? 443 : Number(url.port);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return port === hub.file.port && (isLoopback(host) || host === hub.file.listen.address);
}

/** `origin` as a person gives it to device join --lan: the hub's own port left out. */
export function shownAddress(origin: string): string {
  return new URL(origin).host.replace(new RegExp(`:${DEFAULT_PORT}$`), "");
}

/**
 * The refusal of a device registered as `file` says that is to join elsewhere, and how it would:
 * `command` joins what was asked for. Nothing has been changed.
 */
export function leaveFirst(home: string, file: CloudFile, command: string): AdvisedError {
  const fill = command.includes("<name>")
    ? ["Fill in <name>: your account on the hub joined (its first is its administrator's)."]
    : [];
  if (ownHub(home, file) === null) {
    return new AdvisedError(
      "not_allowed",
      `this device is registered to ${file.origin} as ${file.device_id}, and a device belongs to one hub or cloud: nothing changed`,
      [
        "To move it:",
        "  batolin device reset-key",
        `  ${command}`,
        ...fill,
        "The first revokes it there (you confirm that): the names of its seats there are let go, and its lines are no longer synced; they stay on this computer.",
      ],
    );
  }
  return new AdvisedError(
    "not_allowed",
    `this computer has a hub of its own and is registered to that one (${file.origin}), and a device belongs to one hub: nothing changed`,
    [
      "To give that hub up and join the other:",
      "  batolin hub stop",
      "  batolin device reset-key --force",
      `  ${command}`,
      ...fill,
      "The hub here then stays stopped: other devices on it can no longer connect to it, and the lines shared on it are no longer synced; they stay on this computer. --force, because a hub does not let its administrator's last device go.",
      "To keep that network, hand its hub to another of its devices first: batolin hub handover <device>",
    ],
  );
}
