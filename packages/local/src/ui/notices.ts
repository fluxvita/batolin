// Hub and cloud notices for batolin ui (4.13 "中枢或云端的通知", #1004):
//   - Validates `notice.list` and `notice.dismiss` requests from the page.
//   - Reuses `cli/notices.ts` (`worthTelling`, `noticeText`, `ofOwnAccount`, `notYou`) so the page
//     shows the exact same localized wording as the command line and excludes this device's own
//     first confirm key from both the list and the `waiting` count.

import type { Language } from "../cli/language.ts";
import { noticeText, notYou, ofOwnAccount, worthTelling } from "../cli/notices.ts";
import { type Client, RequestError } from "../client.ts";
import { type Upstream, upstreamIn, upstreamOf } from "../cloud/deployment.ts";
import { NOTICES_MAX } from "../local/person-notices.ts";

/** Summary of waiting hub notices pushed on `local.status`, `local.follow`, and `board.follow`. */
export interface NoticesSummary {
  waiting: number;
  rev: number;
}

/** One notice handed to the page, enriched with CLI wording and account-safety metadata. */
export interface UiNotice extends Record<string, unknown> {
  text: string;
  of_own_account: boolean;
  not_you: string | null;
}

const LIST_KEYS = new Set(["said", "limit", "before"]);
const DISMISS_KEYS = new Set(["ids"]);

function badRequest(message: string): RequestError {
  return new RequestError({ code: "bad_request", message });
}

/** Validates `notice.list` params from the page, rejecting unknown keys or wrong types. */
export function noticeListParams(given: Record<string, unknown>): {
  said?: boolean;
  limit?: number;
  before?: string;
} {
  for (const k of Object.keys(given)) {
    if (!LIST_KEYS.has(k)) throw badRequest(`notice.list does not take ${k}`);
  }
  const out: { said?: boolean; limit?: number; before?: string } = {};
  if (given["said"] !== undefined) {
    if (typeof given["said"] !== "boolean") throw badRequest("said must be true or false");
    out.said = given["said"];
  }
  if (given["limit"] !== undefined) {
    const n = given["limit"];
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > NOTICES_MAX) {
      throw badRequest(`limit must be an integer from 1 to ${NOTICES_MAX}`);
    }
    out.limit = n;
  }
  if (given["before"] !== undefined) {
    if (typeof given["before"] !== "string" || given["before"] === "") {
      throw badRequest("before must be a cursor from notice.list");
    }
    out.before = given["before"];
  }
  return out;
}

/** Validates `notice.dismiss` params from the page: `ids` only, containing exactly one non-empty notice id. */
export function noticeDismissParams(given: Record<string, unknown>): { ids: [string] } {
  for (const k of Object.keys(given)) {
    if (!DISMISS_KEYS.has(k)) throw badRequest(`notice.dismiss does not take ${k}`);
  }
  const ids = given["ids"];
  if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || ids[0] === "") {
    throw badRequest("notice.dismiss from the page takes exactly one non-empty notice id in ids");
  }
  return { ids: [ids[0]] };
}

/** Parses `local.status.notices`; returns `null` when absent or malformed (older local process). */
export function parseNoticesSummary(raw: unknown): NoticesSummary | null {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const waiting = rec["waiting"];
  const rev = rec["rev"];
  if (
    typeof waiting !== "number" ||
    !Number.isSafeInteger(waiting) ||
    waiting < 0 ||
    typeof rev !== "number" ||
    !Number.isSafeInteger(rev) ||
    rev < 0
  ) {
    return null;
  }
  return { waiting, rev };
}

/**
 * Adds the CLI's localized sentence, whether the notice is about the person's own account, and the
 * `notYou` advice (omitted for `hub.*` notices whose own sentence already says what to do).
 */
export function enrichNotice(
  n: Record<string, unknown>,
  upstream: Upstream,
  language: Language = "en",
): UiNotice {
  const own = ofOwnAccount(n);
  const action = typeof n["action"] === "string" ? n["action"] : "";
  return {
    ...n,
    text: noticeText(n, upstream, language),
    of_own_account: own,
    not_you: own && !action.startsWith("hub.") ? notYou(upstream, language) : null,
  };
}

interface CloudHint {
  mode?: unknown;
  device_id?: unknown;
}

interface NoticeEnv {
  home: string | null;
  signal: AbortSignal;
  cloud?: CloudHint | null;
  language?: Language;
}

async function resolveCloud(
  client: Pick<Client, "request">,
  env: NoticeEnv,
): Promise<{ upstream: Upstream; deviceId: string | null }> {
  const hint = env.cloud;
  const hasMode = typeof hint?.mode === "string";
  const hasDevice = typeof hint?.device_id === "string";
  if (hasMode && hasDevice) {
    return {
      upstream: upstreamOf(hint.mode as string),
      deviceId: hint.device_id as string,
    };
  }
  let statusCloud: CloudHint | undefined;
  try {
    const status = (await client.request("local.status", {}, { signal: env.signal })) as {
      cloud?: CloudHint | null;
    } | null;
    statusCloud = status?.cloud ?? undefined;
  } catch {
    statusCloud = undefined;
  }
  const mode =
    typeof statusCloud?.mode === "string"
      ? statusCloud.mode
      : typeof hint?.mode === "string"
        ? hint.mode
        : null;
  const upstream =
    mode !== null ? upstreamOf(mode) : env.home !== null ? upstreamIn(env.home) : "the cloud";
  const deviceId =
    typeof statusCloud?.device_id === "string"
      ? statusCloud.device_id
      : typeof hint?.device_id === "string"
        ? hint.device_id
        : null;
  return { upstream, deviceId };
}

async function filterNotices(
  notices: readonly Record<string, unknown>[],
  home: string | null,
  getDeviceId: () => Promise<string | null>,
): Promise<readonly Record<string, unknown>[]> {
  if (home === null) return notices.filter((n) => n["approved_here"] !== true);
  return worthTelling(notices, home, getDeviceId);
}

/**
 * Fetches `notice.list` for the page, removing this device's own first confirm key via
 * `worthTelling` and attaching `text`, `of_own_account`, and `not_you` from `cli/notices.ts`.
 * When filtering empties a page that still has a `next` cursor, advances so pagination never stalls.
 */
export async function listNoticesForPage(
  client: Pick<Client, "request">,
  given: Record<string, unknown>,
  env: NoticeEnv,
): Promise<{ notices: UiNotice[]; next: string | null }> {
  const params = noticeListParams(given);
  let resolved: Promise<{ upstream: Upstream; deviceId: string | null }> | null = null;
  const cloud = () => {
    resolved ??= resolveCloud(client, env);
    return resolved;
  };
  let before = params.before;
  for (;;) {
    const req: Record<string, unknown> = {
      ...(params.said === undefined ? {} : { said: params.said }),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
      ...(before === undefined ? {} : { before }),
    };
    const raw = (await client.request("notice.list", req, { signal: env.signal })) as {
      notices?: unknown;
      next?: unknown;
    } | null;
    const rawList = Array.isArray(raw?.notices)
      ? raw.notices.filter(
          (x): x is Record<string, unknown> =>
            x !== null && typeof x === "object" && !Array.isArray(x),
        )
      : [];
    const next = typeof raw?.next === "string" ? raw.next : null;
    const kept = await filterNotices(rawList, env.home, async () => (await cloud()).deviceId);
    if (kept.length === 0 && next !== null && next !== before) {
      before = next;
      continue;
    }
    if (kept.length === 0) return { notices: [], next };
    const { upstream } = await cloud();
    const language = env.language ?? "en";
    return {
      notices: kept.map((n) => enrichNotice(n, upstream, language)),
      next,
    };
  }
}

/**
 * Adjusts `local.status.notices` so `waiting` excludes this device's own first confirm key (and
 * any `approved_here` entries) before reaching the page. Returns `null` when the local process does
 * not support notices.
 */
export async function adjustNoticesSummary(
  client: Pick<Client, "request">,
  rawNotices: unknown,
  env: NoticeEnv,
): Promise<NoticesSummary | null> {
  const summary = parseNoticesSummary(rawNotices);
  if (summary === null) return null;
  if (summary.waiting === 0) return summary;

  let dropped = 0;
  let before: string | null = null;
  let seenDeviceId: Promise<string | null> | null = null;
  const getDeviceId = () => {
    seenDeviceId ??= resolveCloud(client, env).then((c) => c.deviceId);
    return seenDeviceId;
  };

  try {
    do {
      const req: Record<string, unknown> = {
        said: false,
        limit: NOTICES_MAX,
        ...(before === null ? {} : { before }),
      };
      const raw = (await client.request("notice.list", req, { signal: env.signal })) as {
        notices?: unknown;
        next?: unknown;
      } | null;
      if (raw === null || typeof raw !== "object" || !Array.isArray(raw.notices)) {
        return summary;
      }
      const list = raw.notices.filter(
        (x): x is Record<string, unknown> =>
          x !== null && typeof x === "object" && !Array.isArray(x),
      );
      const kept = await filterNotices(list, env.home, getDeviceId);
      dropped += list.length - kept.length;
      const next = typeof raw.next === "string" ? raw.next : null;
      if (next === before) break;
      before = next;
    } while (before !== null);
  } catch (err) {
    if (err instanceof RequestError && err.code === "unknown_op") {
      return null;
    }
    return summary;
  }

  return {
    waiting: Math.max(0, summary.waiting - dropped),
    rev: summary.rev,
  };
}
