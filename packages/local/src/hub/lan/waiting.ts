// A LAN hub that waits for a person's answer (5.11 "中枢看见接替自己的", 0052 section 6): another hub
// was made with its key, by its person or by somebody else. It is there, and does nothing: it
// listens and is advertised with its own certificate, and answers every request of a device with
// 503 `hub_waiting`. Nothing is taken, delivered or changed.
//
// It is there for its devices' sake. A hub that is gone is looked for, and the other one found: its
// devices would go over to it by themselves, one by one, before anybody had answered. While they
// see the certificate they have pinned they stay (cloud/cloud-link.ts).

import { sweepReplaceTemps } from "../../files.ts";
import { VERSION } from "../../version.ts";
import { sendJson } from "../http.ts";
import {
  ADDR_FILE,
  HolderRequests,
  handle,
  newHolderKey,
  type Route,
  recordAddr,
  removeOwnAddr,
} from "../process.ts";
import { listenProblem } from "./addresses.ts";
import { keepAwake } from "./awake.ts";
import { readHub } from "./hub-data.ts";
import { LanHubStartError, Listening } from "./listening.ts";
import { holderRoute, holdHub, type LanHubOptions, movedRoute, STATUS_REQUEST } from "./start.ts";
import { answerTo } from "./superseded.ts";

/** What a waiting hub answers a device with, in both the forms devices read a refusal's code. */
export const HUB_WAITING = "hub_waiting";

export interface WaitingHub {
  origins(): string[];
  close(): Promise<void>;
}

/** How often the answer is looked for (superseded.json). */
const ANSWERED_MS = 500;

export interface WaitingHubOptions
  extends Pick<LanHubOptions, "log" | "now" | "mdns" | "interfaces" | "followMs" | "addressCheck"> {
  /** A person said that none of them is theirs: to be closed, and the hub started (main.ts). */
  onAnswered?: () => void;
}

/** Runs the hub in `dir` as one that waits, until it is closed. Refuses as startLanHub does. */
export async function startWaitingHub(
  dir: string,
  options: WaitingHubOptions = {},
): Promise<WaitingHub> {
  const log = options.log ?? ((line: string) => process.stderr.write(`batolin hub: ${line}\n`));
  const held = await holdHub(dir);
  const cleanup: (() => void)[] = [held.release];
  const undo = () => {
    for (const f of cleanup.reverse()) f();
  };
  let listening: Listening | null = null;
  try {
    sweepReplaceTemps(held.path, ADDR_FILE);
    const hub = readHub(held.path);
    if (hub === null) throw new LanHubStartError(`${held.path} has no hub`);
    const { address } = hub.file.listen;
    const wrong = address === null ? null : listenProblem(address);
    if (wrong !== null) throw new LanHubStartError(`cannot listen on ${address}: ${wrong}`);
    const isAnswered = answerTo(held.path, hub, options.addressCheck);
    const key = newHolderKey();
    // Awake as a hub that works: asleep, it is gone for its devices.
    const awake = keepAwake({ allow: hub.file.allow_idle_sleep === true, log });
    cleanup.push(() => awake.stop());
    const status = holderRoute(
      new HolderRequests(key, options.now),
      STATUS_REQUEST,
      (_req, res) => {
        sendJson(res, 200, {
          ...{ pid: process.pid, version: VERSION, epoch: hub.file.epoch, waiting: true },
          ...{ online_devices: 0, pending_joins: 0, idle_sleep: awake.status() },
        });
      },
    );
    const refuse: Route = (_req, res) => {
      sendJson(res, 503, {
        ...{ error: HUB_WAITING, batolin_error: HUB_WAITING },
        error_description:
          "this hub waits for a person's answer: batolin hub superseded, on its computer",
      });
      return true;
    };
    const all = [movedRoute(held.path, options.now ?? Date.now), refuse];
    const network = new Listening({
      ...{ dir: held.path, hub, log },
      // A WebSocket's upgrade comes here as any request: no server of device connections is there.
      answer: (host, req, res) => {
        const own = host === "127.0.0.1";
        void handle(req, res, own ? key : null, own ? [status, ...all] : all, log);
      },
      ...(options.mdns === undefined ? {} : { mdns: options.mdns }),
      ...(options.interfaces === undefined ? {} : { interfaces: options.interfaces }),
      ...(options.followMs === undefined ? {} : { followMs: options.followMs }),
    });
    listening = network;
    await network.open();
    const { port } = network;
    recordAddr(held.path, { pid: process.pid, host: "127.0.0.1", port, key, tls: true });
    cleanup.push(() => removeOwnAddr(held.path, key));
    log(`waiting for a person's answer on ${network.origins().join(", ")}: nothing is taken`);
    let said = "";
    const answered = setInterval(() => {
      try {
        if (!isAnswered()) return;
      } catch (err) {
        // Not an answer: it waits on. Said once for each reason.
        if (said !== String(err)) log(`looking for the answer: ${String(err)}`);
        said = String(err);
        return;
      }
      clearInterval(answered);
      options.onAnswered?.();
    }, ANSWERED_MS);
    answered.unref();
    let closing: Promise<void> | null = null;
    return {
      origins: () => network.origins(),
      close: () => {
        clearInterval(answered);
        closing ??= (async () => {
          await network.stopFollowing();
          await network.stopAdvertising();
          await network.closeServers();
          undo();
        })();
        return closing;
      },
    };
  } catch (err) {
    await listening?.stopFollowing();
    await listening?.stopAdvertising();
    await listening?.closeServers();
    undo();
    throw err;
  }
}
