// The names of one registration as several would have them asked (hubs.ts), for the tests that were
// there before: hubs-through.test.ts runs those once more with `through.on`, and they come to the
// same.

import type { CloudNames } from "../src/cloud/names.ts";
import { Hubs, type NamesPort, type OneHub } from "../src/local/hubs.ts";
import type { CloudLines } from "../src/local/store/cloud-lines.ts";

export const through = { on: false };

export function byLine(
  names: CloudNames,
  lines: Pick<CloudLines, "hubOf">,
  deviceId: () => string | null,
): NamesPort {
  if (!through.on) return names;
  const one = {
    ...{ hub: "", cloudNames: names, cloud: { deviceId }, leaving: { has: () => false } },
  } as unknown as OneHub;
  return new Hubs([one], lines, { throughAlways: true }).cloudNames;
}
