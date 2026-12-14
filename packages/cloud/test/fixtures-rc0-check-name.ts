// rc.0's check of a name in a snapshot (sync.ts, as released in @fluxvita/batolin@0.2.0-rc.0),
// taken verbatim from `git show @fluxvita/batolin@0.2.0-rc.0:packages/local/src/cloud/sync.ts`
// for the test that a device of that version still syncs a line with prefixes held (5.10
// sync.pull `holds`). Only exported and its type spelled here: do not change the bodies.

import { isName } from "@fluxvita/batolin-protocol/names.ts";

interface CachedName {
  kind: "seat" | "source";
  name: string;
  device: string | null;
  holder: number;
  user?: string;
}

function show(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

export function checkName(value: unknown, bad: (why: string) => Error): CachedName {
  const o = value as Record<string, unknown> | null;
  const device = o?.["device"];
  const user = o?.["user"];
  if (
    o === null ||
    typeof o !== "object" ||
    (o["kind"] !== "seat" && o["kind"] !== "source") ||
    !isName(o["name"]) ||
    !(device === null || (typeof device === "string" && device !== "" && device.length <= 256)) ||
    !(user === undefined || (typeof user === "string" && user !== "" && user.length <= 512)) ||
    typeof o["holder"] !== "number" ||
    !Number.isSafeInteger(o["holder"]) ||
    o["holder"] < 1
  ) {
    throw bad(`a name that is not {kind, name, device, holder, user}: ${show(value)}`);
  }
  return {
    kind: o["kind"],
    name: o["name"],
    device: device as string | null,
    holder: o["holder"],
    ...(user === undefined ? {} : { user: user as string }),
  };
}
