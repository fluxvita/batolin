// The parts of the guide that are one host's (4.13 "guide 按宿主给"), of every host whose adapter comes
// with batolin (a test holds this to BUILTIN_HOSTS). An external adapter has none: it would put
// words of its own into sessions.

import { GUIDE_PART as ANTIGRAVITY } from "../adapters/antigravity/guide.ts";
import { GUIDE_PART as CLAUDE_CODE } from "../adapters/claude-code/guide.ts";
import { GUIDE_PART as CODEX } from "../adapters/codex/guide.ts";
import { GUIDE_PART as DSH } from "../adapters/dsh/guide.ts";
import type { GuidePart } from "../adapters/guide-part.ts";
import { UsageError } from "./command.ts";

export const GUIDE_PARTS: Readonly<Record<string, GuidePart>> = {
  antigravity: ANTIGRAVITY,
  "claude-code": CLAUDE_CODE,
  codex: CODEX,
  dsh: DSH,
};

/** Said where the host is not known. */
export const PARTS_BY_NAME = `Some things differ from host to host. If you know yours, read its part:
  batolin guide --host <host>         ${Object.keys(GUIDE_PARTS).join(", ")}`;

/** The host named by --host, or a usage error that lists those there are. */
export function hostWithPart(host: string): string {
  if (Object.hasOwn(GUIDE_PARTS, host)) return host;
  throw new UsageError(
    `no guide for host ${host}; there is one for: ${Object.keys(GUIDE_PARTS).join(", ")}`,
  );
}
