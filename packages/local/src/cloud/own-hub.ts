// A device registered already, asked to join something else (4.13 `device join`): whether what it
// is registered to is the hub that runs from this very data directory, and what to do then.
//
// Its hub refuses to revoke its administrator's last device, so "reset the key first" leads
// nowhere there: the hub is stopped, and the key replaced with --force.

import { isIPv4 } from "node:net";
import { join } from "node:path";
import type { Language } from "../cli/words/catalogue.ts";
import { joinWords } from "../cli/words/device-join.ts";
import { AdvisedError } from "../client.ts";
import { DEFAULT_PORT } from "../hub/lan/addresses.ts";
import { HUB_DIR } from "../hub/lan/control.ts";
import { type Hub, readHub } from "../hub/lan/hub-data.ts";
import type { CloudFile } from "./cloud-file.ts";
import { usableRegistrations } from "./registrations.ts";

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

/** Whether the hub `device` is registered to is the one in this data directory. */
export function onOwnHub(home: string, device: string | null): boolean {
  return usableRegistrations(home).some(
    ({ file }) => file.device_id === device && ownHub(home, file) !== null,
  );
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

/**
 * The hub's address for another computer, its port always there; null: it listens on this one only.
 * On the hub's own computer cloud.json has 127.0.0.1, which is nobody else's way to it.
 */
export function hubOrigin(home: string, file: CloudFile): string | null {
  const own = ownHub(home, file);
  if (own === null) {
    const { hostname, port } = new URL(file.origin);
    return `https://${hostname}:${port === "" ? 443 : port}`;
  }
  const { address } = own.file.listen;
  if (address === null || isLoopback(address)) return null;
  return `https://${address.includes(":") ? `[${address}]` : address}:${own.file.port}`;
}

/** `origin` as a person gives it to device join --lan: the hub's own port left out. */
export function shownAddress(origin: string): string {
  return new URL(origin).host.replace(new RegExp(`:${DEFAULT_PORT}$`), "");
}

/**
 * The refusal of a device registered as `file` says that is to join elsewhere, and how it would:
 * `command` joins what was asked for. Nothing has been changed.
 */
export function leaveFirst(
  home: string,
  file: CloudFile,
  command: string,
  language: Language,
): AdvisedError {
  const say = joinWords(language);
  const fill = command.includes("<name>") ? [say("fill_in")] : [];
  if (ownHub(home, file) === null) {
    return new AdvisedError(
      "not_allowed",
      say("elsewhere", { hub: file.origin, id: file.device_id }),
      [say("to_move"), "  batolin device reset-key", `  ${command}`, ...fill, say("moves_away")],
    );
  }
  return new AdvisedError("not_allowed", say("own_hub", { hub: file.origin }), [
    say("to_give_up"),
    "  batolin hub stop",
    "  batolin device reset-key --force",
    `  ${command}`,
    ...fill,
    say("hub_stops"),
    say("to_keep"),
  ]);
}
