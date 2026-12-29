// One local store with two registrations (decision 0043), each with its real parts (hub-parts.ts),
// for the tests of which hub a line is asked of. Their connections are the test's: what each hub is
// asked is kept, and answered as the test says. There is no way to have two but here.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { dispatchEvent, type LinkParams } from "../src/cloud/cloud-link.ts";
import { NameLocks } from "../src/cloud/names.ts";
import { deviceKey } from "../src/device-key.ts";
import { hubParts } from "../src/local/hub-parts.ts";
import { Hubs } from "../src/local/hubs.ts";
import { ChangeSignal } from "../src/local/local-follow.ts";
import { Store } from "../src/local/store/store.ts";
import { Sandbox } from "./helpers.ts";

type Reply = Record<string, unknown>;
/** By name, whose device it is. */
type Names = Record<string, string>;
type Hold = { prefix: string; device: string; max_names: number };

export interface TestHub {
  hub: string;
  /** Where the files of the registration are. */
  dir: string;
  /** This device's id there: another at each. */
  device: string;
  parts: ReturnType<typeof hubParts>;
  /** Whether it is connected now. */
  up: boolean;
  /** What it was asked: `<op> <line>/<name>`. */
  asked: string[];
  /** The same with all that was given. */
  sent: { op: string; params: Reply; id: string }[];
  /** An event it sends down. */
  tell: (frame: Reply) => void;
  /** Whether it takes a person's messages (0042). */
  people: boolean;
  /** Whether it takes quotes and files with them (0059). */
  quotes: boolean;
  answer: (op: string, params: Reply) => Reply;
}

export function twoHubs(
  t: TestContext,
  seats: { line: string; name: string }[] = [],
  o: { only?: "first"; throughAlways?: boolean } = {},
) {
  const store = Store.open(new Sandbox(t).paths.store, { fullfsync: false });
  t.after(() => store.close());
  return hubsOver(t, store, seats, o);
}

/** The two over a store that is there: a local process's (world.ts). */
export function hubsOver(
  t: TestContext,
  store: Store,
  seats: { line: string; name: string }[] = [],
  o: { only?: "first"; throughAlways?: boolean } = {},
) {
  const sb = new Sandbox(t);
  const config = { seats, wildcards: [] as { line: string; prefix: string; max_names: number }[] };
  const logs: string[] = [];
  const locks = new NameLocks();
  const make = (hub: string, origin: string): TestHub => {
    const dir = hub === "" ? sb.home : join(sb.home, "clouds", hub);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const device = deviceKey(dir).thumbprint;
    writeCloudFile(dir, { origin, device_id: device, device_name: "box" });
    const its = {
      hub,
      dir,
      device,
      up: true,
      asked: [],
      sent: [],
      people: true,
      quotes: true,
    } as unknown as TestHub;
    its.answer = () => ({ ok: true, result: { holder: 1 } });
    its.parts = hubParts({
      ...{ hub, dir, home: sb.home, store, locks },
      config: { view: () => ({ config }) as never },
      log: (l) => void logs.push(`${hub}: ${l}`),
      signals: { onQuota: () => {} } as never,
      accounts: () => [],
      localChanges: new ChangeSignal(),
      lineRemovedSink: { take: () => ({ own: false }), left: () => {} },
      makeLink: (p: LinkParams) => {
        its.tell = (frame) => void dispatchEvent(p.handlers ?? [], frame, () => {});
        return {
          get state() {
            return its.up ? ("connected" as const) : ("offline" as const);
          },
          ...{ start() {}, stop() {}, wake() {}, connectNow() {}, skew: () => null },
          ...{ takesPeople: () => its.people, takesParts: () => its.quotes },
          request: async (op: string, params: Reply = {}, named?: (id: string) => void) => {
            const id = `${hub}-${its.sent.length}`;
            named?.(id);
            its.sent.push({ op, params, id });
            its.asked.push(`${op} ${String(params["line"])}/${String(params["name"])}`);
            return its.answer(op, params);
          },
        };
      },
    });
    its.parts.cloud.start();
    t.after(() => its.parts.cloud.stop());
    return its;
  };
  const a = make("", "https://a.example");
  const b = make("second", "https://b.example");
  const pick = (h: TestHub) => ({ ...h.parts, hub: h.hub });
  const all = o.only === "first" ? ([pick(a)] as const) : ([pick(a), pick(b)] as const);
  const hubs = new Hubs(all as never, store.cloudLines, {
    throughAlways: o.throughAlways === true,
  });
  /** `line` of `h`'s as pulled, with these seats on it by whose device they are. */
  const pulled = (h: TestHub, line: string, names: Names = {}, holds: Hold[] = []) => {
    store.cloudLines.of(h.hub).put({
      ...{ line, version: 1, retention_days: 14, rulesText: '{"version": 1}', rulesProblem: null },
      names: Object.entries(names).map(([name, device]) => ({
        ...{ kind: "seat" as const, name, device, holder: 7, device_name: null, user: null },
      })) as never,
      ...{ subscriptions: [], holds },
    });
  };
  /** `line` is one of `h`'s from now on, and pulled. */
  const joined = (h: TestHub, line: string, ...more: [names?: Names, holds?: Hold[]]) => {
    const lines = store.cloudLines.of(h.hub);
    lines.setJoined([...lines.joined(), line]);
    pulled(h, line, ...more);
  };
  /** A hello of `h`'s hub that lists `lines`, by default those taken part in; done once all is. */
  const connect = (h: TestHub, lines = store.cloudLines.of(h.hub).joined()) =>
    h.parts.cloudSync.connected(
      { request: (op, params) => h.parts.cloud.request(op, params) },
      { lines },
    );
  return { sb, store, config, logs, a, b, hubs, joined, pulled, connect };
}
