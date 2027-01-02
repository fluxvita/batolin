import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DEFAULT_RULES } from "@fluxvita/batolin-protocol/rules.ts";
import { quoted as quotedOnTheCommandLine } from "../src/names.ts";
import { describeProblem } from "../src/protocol/description.ts";
import { uiAssets } from "../src/ui/assets.ts";
import {
  applyLiveBoardGone,
  applyLiveBoardStatus,
  backfillLineState,
  buildPaletteEntries,
  bumpLineMessagesRev,
  bumpLineObjectsRev,
  createAppSeatFormOptions,
  ensureLineSnapshot,
  formatPaletteDefaultLineButton,
  type LineSnapshot,
  nextPaletteIndex,
  rebuildAllLineThreads,
} from "../src/ui/page/app.js";
import {
  call,
  STORAGE_KEY,
  serviceWorkersPresent,
  startSession,
  tokenFromHash,
} from "../src/ui/page/boot.js";
import { renderCanvasMiniMap } from "../src/ui/page/canvas-camera.js";
import {
  accountEnvPayload,
  collectAccountHostOptions,
  describeReplyBlocked,
  findAdapterDeclaration,
  handleBoardEnded,
  hasVersionChanged,
  isSingleAccountHost,
  type parseMsgSentResult,
  parseSeatEnterResult,
  parseUiInfo,
  RELAYED_TAKEN_MESSAGE,
  RELAYED_WAITING_MESSAGE,
  resolveSeatSandbox,
} from "../src/ui/page/capabilities.js";
import { renderRelations } from "../src/ui/page/collab.js";
import { syncBoardThreadsDrawerLayout } from "../src/ui/page/collab-view.js";
import { createForYouController } from "../src/ui/page/for-you.js";
import {
  claimPendingJoin,
  fetchHubAddresses,
  fetchProposalDetail,
  rejectPendingJoin,
  submitHubAccept,
  submitProposalDecision,
} from "../src/ui/page/inbox-sheet.js";
import {
  classifyLineRole,
  createLineDescribeController,
  formatLineHeading,
  LINE_OWNER_ONLY_NOTICE,
  LINE_PENDING_NOTE,
  LINE_VISIBILITY_NOTICE,
  normalizeLineMeta,
  renderLineAboutBar,
  validateLineDescriptionField,
} from "../src/ui/page/line-describe.js";
import {
  applyStatus,
  beginStatusFetch,
  createStatusLiveTracker,
  markSeatLiveTouched,
  reconcileStatusObjects,
  seatRow,
  statusView,
} from "../src/ui/page/model.js";
import { hideOverlaySurface, showOverlaySurface } from "../src/ui/page/motion.js";
import {
  evaluateLiveNudges,
  getDesktopNotificationPermission,
  HISTORICAL_NUDGE_GRACE_MS,
  MAX_SEEN_NUDGE_KEYS,
  makeAlertSeatOpener,
  renderDesktopNotifyHintBar,
  requestDesktopNotificationPermission,
  shouldShowDesktopNotifyHint,
} from "../src/ui/page/notify.js";
import {
  applyLogRecord,
  createOpsViewController,
  parseRulesCheckJudged,
} from "../src/ui/page/ops-view.js";
import { pruneOverlayDedupeKeys } from "../src/ui/page/overlay.js";
import {
  computeUiTooltipPosition,
  createPopoversController,
  isExpandedControl,
  shouldDismissTriageOutside,
  shouldHideUiTooltipOnScroll,
} from "../src/ui/page/popovers.js";
import { createSeatDrawerController } from "../src/ui/page/seat-drawer.js";
import { createSeatFormController } from "../src/ui/page/seat-form.js";
import {
  formatDurationShort,
  quoted,
  renderMarkdown,
  renderPlainText,
  stripMarkdownPlain,
  visible,
} from "../src/ui/page/text.js";
import { buildThreads } from "../src/ui/page/threads.js";
import { renderTimelineRail } from "../src/ui/page/timeline-rail.js";
import { renderTriageDock } from "../src/ui/page/triage-dock.js";
import {
  browser,
  EXPECTED_PAGE_SCRIPTS,
  type FakeEl,
  flush,
  installFakeDom,
  PAGE,
  TOKEN,
  waitUntil,
} from "./ui-page-harness.ts";

describe("visible", () => {
  // Fails if a control character, DEL, a C1 character, a line separator or a character that
  // changes the writing direction comes through as itself.
  it("control and direction characters as marks", () => {
    assert.equal(visible("a\u001b[31mb"), "a␛[31mb");
    assert.equal(visible("x\u0000y\u007f"), "x␀y␡");
    assert.equal(visible("\u0085"), "⟨U+0085⟩");
    assert.equal(visible("evil‮txt.exe"), "evil⟨U+202E⟩txt.exe");
    for (const c of [
      0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x2066, 0x2067, 0x2068, 0x2069,
      0x2028, 0x2029,
    ]) {
      const out = visible(String.fromCodePoint(c));
      assert.notEqual(out, String.fromCodePoint(c), c.toString(16));
      assert.ok(out.includes(c.toString(16).toUpperCase().padStart(4, "0")));
    }
  });

  // Fails if a newline or tab is kept in a single-line field, or dropped from a message body;
  // or if ordinary text (other scripts, emoji, markup) is changed.
  it("newlines only with multiline; other text as it is", () => {
    assert.equal(visible("a\nb\tc"), "a␊b␉c");
    assert.equal(visible("a\nb\tc", { multiline: true }), "a\nb\tc");
    const plain = '<b>席位 dev</b> & "q" 🙂 عربى';
    assert.equal(visible(plain), plain);
    assert.equal(visible(42), "42");
  });
});

describe("opening a session", () => {
  // Fails if the token is not taken from the fragment, or something else is.
  it("the token from #token=", () => {
    assert.equal(tokenFromHash(`#token=${TOKEN}`), TOKEN);
    for (const h of ["", "#", "#token=", `#token=${TOKEN}&x=1`, `#x=${TOKEN}`, "#token=short"]) {
      assert.equal(tokenFromHash(h), null, h);
    }
  });

  // Fails if the address keeps the token, the exchange is not a POST of the token without
  // cookies, or the credential is not kept in sessionStorage.
  it("the token wiped, exchanged, the credential kept in this tab", async () => {
    const b = browser({ hash: `#token=${TOKEN}` });
    assert.deepEqual(await startSession(b.env), { credential: "CRED" });
    assert.deepEqual(b.replaced, ["/prefix/"]);
    assert.equal(b.fetched.length, 1);
    assert.equal(b.fetched[0]?.url, "session");
    assert.equal(b.fetched[0]?.init["method"], "POST");
    assert.equal(b.fetched[0]?.init["credentials"], "omit");
    assert.deepEqual(JSON.parse(String(b.fetched[0]?.init["body"])), { token: TOKEN });
    assert.equal(b.store.get(STORAGE_KEY), "CRED");
  });

  // Fails if a Service Worker on this origin does not stop the exchange (the token would go to
  // it), or the token stays in the address meanwhile.
  it("a Service Worker registered: no exchange", async () => {
    const b = browser({ hash: `#token=${TOKEN}`, registrations: [{}] });
    assert.deepEqual(await startSession(b.env), { problem: "service_worker" });
    assert.equal(b.fetched.length, 0);
    assert.deepEqual(b.replaced, ["/prefix/"]);
    assert.equal(
      await serviceWorkersPresent({ serviceWorker: { getRegistrations: async () => [1] } }),
      true,
    );
    assert.equal(await serviceWorkersPresent({}), false);
    assert.equal(await serviceWorkersPresent(undefined), false);
  });

  // Fails if a reload (no token, a kept credential) opens nothing, or a tab without either
  // makes a request.
  it("a reload uses the kept credential; nothing kept: no session", async () => {
    const reload = browser({ hash: "", kept: "KEPT" });
    assert.deepEqual(await startSession(reload.env), { credential: "KEPT" });
    assert.equal(reload.fetched.length, 0);
    const none = browser({ hash: "" });
    assert.deepEqual(await startSession(none.env), { problem: "no_token" });
    assert.equal(none.fetched.length, 0);
  });

  // Fails if a refused exchange keeps an old credential around, or counts as a session.
  it("refused: no credential kept", async () => {
    const b = browser({
      hash: `#token=${TOKEN}`,
      kept: "OLD",
      fetchReply: { status: 403, body: { ok: false, error: { code: "token_used" } } },
    });
    assert.deepEqual(await startSession(b.env), { problem: "refused" });
    assert.equal(b.store.has(STORAGE_KEY), false);
  });

  // Fails if a request does not carry the credential as a Bearer, or a 403 is not told apart.
  it("requests: Authorization Bearer, a 403 told apart", async () => {
    const seen: Record<string, unknown>[] = [];
    const fetch = async (_u: string, init: Record<string, unknown>) => {
      seen.push(init);
      return { status: 403, json: async () => ({ ok: false, error: { code: "session" } }) };
    };
    const r = await call(fetch, "CRED", "line.list", {}, "ops");
    assert.deepEqual(r, { ok: false, status: 403, error: { code: "session" } });
    assert.deepEqual(
      ((seen[0]?.["headers"] ?? {}) as Record<string, string>)["Authorization"],
      "Bearer CRED",
    );
    assert.deepEqual(JSON.parse(String(seen[0]?.["body"])), {
      op: "line.list",
      params: {},
      line: "ops",
    });
  });
});

describe("the page's scripts and assets", () => {
  // Fails if a page script uses any way of turning a string into HTML or code: innerHTML,
  // outerHTML, insertAdjacentHTML, document.write, eval, new Function, string timers,
  // DOMParser, createContextualFragment, srcdoc, or a localStorage/cookie credential.
  it("no string becomes HTML or code, and msg.publish lives strictly in the seat drawer", () => {
    const forbidden = [
      /\binnerHTML\b/,
      /\bouterHTML\b/,
      /\binsertAdjacentHTML\b/,
      /\bdocument\.write/,
      /\beval\s*\(/,
      /\bFunction\s*\(/,
      /\bset(Timeout|Interval)\s*\(\s*["'`]/,
      /\bDOMParser\b/,
      /\bcreateContextualFragment\b/,
      /\bsrcdoc\b/,
      /\blocalStorage\b/,
      /\bdocument\.cookie\b/,
      /\bserviceWorker\.register\b/,
      /\bbatolin attach\b/,
      /\bopenArtifactPreview\b/,
    ];
    const files = readdirSync(PAGE).filter((f) => f.endsWith(".js"));
    assert.deepEqual(files.sort(), EXPECTED_PAGE_SCRIPTS);
    for (const f of files) {
      const text = readFileSync(new URL(f, PAGE), "utf8");
      for (const re of forbidden) assert.ok(!re.test(text), `${f}: ${re}`);
      if (f !== "seat-drawer.js" && f !== "capabilities.js") {
        assert.ok(!/\bmsg\.publish\b/.test(text), `${f}: unexpected msg.publish reference`);
      }
    }
  });

  it("uiAssets() serves external app.css and every split page script", () => {
    const assets = uiAssets();
    const css = assets.get("app.css");
    assert.ok(css !== undefined, "app.css must be present in uiAssets()");
    assert.equal(css.type, "text/css; charset=utf-8");
    assert.ok(css.body.length > 1000, "app.css must contain extracted stylesheet");
    for (const script of EXPECTED_PAGE_SCRIPTS) {
      const entry = assets.get(script);
      assert.ok(entry !== undefined, `missing asset ${script}`);
      assert.equal(entry.type, "text/javascript; charset=utf-8");
    }
  });

  it("every relative ES module import across page scripts resolves to an exported symbol", () => {
    const exportsByFile = new Map<string, Set<string>>();
    for (const f of EXPECTED_PAGE_SCRIPTS) {
      const src = readFileSync(new URL(f, PAGE), "utf8");
      const ex = new Set<string>();
      for (const m of src.matchAll(
        /export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g,
      )) {
        if (m[1]) ex.add(m[1]);
      }
      for (const m of src.matchAll(/export\s*\{([^}]+)\}/g)) {
        for (const part of (m[1] ?? "").split(",")) {
          const p = part.trim();
          if (!p) continue;
          const asM = /\bas\s+([A-Za-z0-9_$]+)$/.exec(p);
          ex.add(asM?.[1] ?? p);
        }
      }
      exportsByFile.set(f, ex);
    }
    for (const f of EXPECTED_PAGE_SCRIPTS) {
      const src = readFileSync(new URL(f, PAGE), "utf8");
      for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*"\.\/([^"]+)"/g)) {
        const target = m[2] ?? "";
        const ex = exportsByFile.get(target);
        assert.ok(ex !== undefined, `${f} imports missing module ./${target}`);
        for (const part of (m[1] ?? "").split(",")) {
          const p = part.trim();
          if (!p) continue;
          const orig = p.split(/\s+as\s+/)[0]?.trim() ?? "";
          assert.ok(ex.has(orig), `${f} imports missing export "${orig}" from ./${target}`);
        }
      }
    }
  });
});

describe("0034 UI page API helpers", () => {
  it("derives capabilities strictly from ui.info (api, version, presence)", () => {
    const caps = parseUiInfo({ api: 1, version: "0.2.1", presence: ["passphrase"] });
    assert.deepEqual(caps, {
      api: 1,
      version: "0.2.1",
      presence: ["passphrase"],
      supportsApiV1: true,
      supportsPassphrase: true,
    });

    // Version string containing "demo" must NEVER grant passphrase capability when presence is empty.
    const noPresence = parseUiInfo({ api: 1, version: "0.2.1-demo", presence: [] });
    assert.equal(noPresence.supportsApiV1, true);
    assert.equal(noPresence.supportsPassphrase, false);

    assert.equal(hasVersionChanged("0.2.1", "0.2.1"), false);
    assert.equal(hasVersionChanged("0.2.1", "0.2.2"), true);
    assert.equal(hasVersionChanged("", "0.2.2"), false);
  });

  it("calls proposal.show and binds proposal.confirm / proposal.reject / hub.accept to its content_sha256", async () => {
    const calls: { op: string; params: Record<string, unknown> | undefined }[] = [];
    const sha = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    let failChanged = false;

    const ask = async (op: string, params?: Record<string, unknown>) => {
      calls.push({ op, params });
      if (op === "proposal.show") {
        return {
          ok: true as const,
          result: {
            proposal_id: params?.["proposal_id"],
            kind: "line.rules",
            may_confirm: true,
            expires_at: "2026-12-22T18:00:00Z",
            content_sha256: sha,
            page: {
              title: "Update rules on team-line",
              widens: ["passive -> turn for sam-*"],
              lines: ["line: team-line"],
            },
          },
        };
      }
      if (op === "proposal.confirm") {
        if (failChanged) {
          return {
            ok: false as const,
            error: { code: "content_changed", message: "proposal changed" },
          };
        }
        return { ok: true as const, result: { state: "confirmed" } };
      }
      if (op === "proposal.reject") {
        return { ok: true as const, result: { state: "rejected" } };
      }
      if (op === "hub.addresses") {
        return {
          ok: true as const,
          result: [{ address: "192.168.1.20:7420", interface: "en0" }],
        };
      }
      if (op === "hub.accept") {
        return {
          ok: true as const,
          result: { address: "192.168.1.20:7420", fingerprint: "sha256:abc", epoch: 2 },
        };
      }
      return { ok: false as const, error: { code: "not_listed" } };
    };

    const shown = await fetchProposalDetail(ask, "prop_12345678901234567");
    assert.equal(shown.ok, true);
    if (!shown.ok) throw new Error("expected ok");
    assert.equal(shown.detail.content_sha256, sha);
    assert.deepEqual(shown.detail.page.widens, ["passive -> turn for sam-*"]);

    const confirmed = await submitProposalDecision(ask, {
      proposalId: shown.detail.proposal_id,
      contentSha256: shown.detail.content_sha256,
      action: "confirm",
      passphrase: "correct horse battery staple",
    });
    assert.equal(confirmed.ok, true);
    assert.deepEqual(calls[1], {
      op: "proposal.confirm",
      params: {
        proposal_id: "prop_12345678901234567",
        content_sha256: sha,
        proof: { kind: "passphrase", passphrase: "correct horse battery staple" },
      },
    });

    failChanged = true;
    const stale = await submitProposalDecision(ask, {
      proposalId: shown.detail.proposal_id,
      contentSha256: shown.detail.content_sha256,
      action: "confirm",
      passphrase: "correct horse battery staple",
    });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.error.code, "content_changed");

    const addrs = await fetchHubAddresses(ask);
    assert.equal(addrs.ok, true);
    if (addrs.ok) assert.equal(addrs.addresses[0]?.address, "192.168.1.20:7420");

    const accepted = await submitHubAccept(ask, {
      proposalId: "prop_handover123456789",
      contentSha256: sha,
      listen: "192.168.1.20:7420",
      sameUser: true,
      passphrase: "correct horse battery staple",
    });
    assert.equal(accepted.ok, true);
    assert.deepEqual(calls[calls.length - 1], {
      op: "hub.accept",
      params: {
        proposal_id: "prop_handover123456789",
        content_sha256: sha,
        listen: "192.168.1.20:7420",
        same_user: true,
        proof: { kind: "passphrase", passphrase: "correct horse battery staple" },
      },
    });
  });

  it("claims pending join via join.claim and hands returned proposal_id to proposal.show", async () => {
    const calls: { op: string; params: Record<string, unknown> | undefined }[] = [];
    const ask = async (op: string, params?: Record<string, unknown>) => {
      calls.push({ op, params });
      if (op === "join.claim") {
        return { ok: true as const, result: { proposal_id: "joinPropId0123456789AB" } };
      }
      if (op === "proposal.show") {
        return {
          ok: true as const,
          result: {
            proposal_id: params?.["proposal_id"],
            kind: "device.join",
            may_confirm: true,
            expires_at: "2026-12-22T18:15:00Z",
            content_sha256: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
            page: {
              title: "Approve alice-air",
              widens: ["Grant LAN membership to alice-air"],
              lines: ["verification_code: A7F2-91C4"],
            },
          },
        };
      }
      if (op === "join.reject") {
        return { ok: true as const, result: {} };
      }
      return { ok: false as const, error: { code: "not_listed" } };
    };

    const claimed = await claimPendingJoin(ask, 1);
    assert.deepEqual(claimed, { ok: true, proposal_id: "joinPropId0123456789AB" });
    if (!claimed.ok) throw new Error("expected ok");
    const detail = await fetchProposalDetail(ask, claimed.proposal_id);
    assert.equal(detail.ok, true);
    if (detail.ok) {
      assert.ok(detail.detail.page.lines.some((l) => l.includes("A7F2-91C4")));
    }
    assert.deepEqual(
      calls.map((c) => c.op),
      ["join.claim", "proposal.show"],
    );

    const rejected = await rejectPendingJoin(ask, 2);
    assert.equal(rejected.ok, true);
  });

  it("parses seat.enter, maps account.add env payloads, and detects widening rule changes", async () => {
    const enter = parseSeatEnterResult({
      where: "remote",
      opened: false,
      command: {
        argv: ["claude", "--resume", "sess_1"],
        env: { CLAUDE_CONFIG_DIR: "~/.claude-work" },
        shell: "CLAUDE_CONFIG_DIR=~/.claude-work claude --resume sess_1",
        device_name: "dev-desktop",
      },
    });
    assert.deepEqual(enter, {
      where: "remote",
      opened: false,
      command: {
        argv: ["claude", "--resume", "sess_1"],
        env: { CLAUDE_CONFIG_DIR: "~/.claude-work" },
        shell: "CLAUDE_CONFIG_DIR=~/.claude-work claude --resume sess_1",
        device_name: "dev-desktop",
      },
    });
    assert.equal(parseSeatEnterResult({ where: "local", opened: false }), null);

    assert.deepEqual(accountEnvPayload("claude-code", "/Users/alice/.claude-work"), {
      host: "claude-code",
      env: { CLAUDE_CONFIG_DIR: "/Users/alice/.claude-work" },
    });
    assert.deepEqual(accountEnvPayload("dsh", "/Users/alice/.dsh"), {
      host: "dsh",
      env: { DSH_HOME: "/Users/alice/.dsh" },
    });
    assert.deepEqual(accountEnvPayload("antigravity", "/ignored"), {
      host: "antigravity",
      env: {},
    });

    const parsed = parseRulesCheckJudged({
      ok: true,
      problems: [],
      widens: ["names: names removed"],
      lines: ["limits: lowered"],
      takes_effect: true,
      widens_sha256: "HASH_WIDENS_123",
    });
    assert.deepEqual(parsed, {
      ok: true,
      problems: [],
      widens: ["names: names removed"],
      lines: ["limits: lowered"],
      takes_effect: true,
      widens_sha256: "HASH_WIDENS_123",
    });
    // Fail closed on legacy pre-#441 { ok, problems } responses or missing hash for widenings.
    assert.equal(parseRulesCheckJudged({ ok: true, problems: [] }), null);
    assert.equal(
      parseRulesCheckJudged({
        ok: true,
        problems: [],
        widens: ["names widened"],
        lines: [],
        takes_effect: true,
        widens_sha256: null,
      }),
      null,
    );
    assert.deepEqual(parseRulesCheckJudged({ ok: false, problems: [{ severity: "error" }] }), {
      ok: false,
      problems: [{ severity: "error" }],
      widens: null,
      lines: null,
      takes_effect: null,
      widens_sha256: null,
    });
    const unseen = await call(
      async () => ({
        status: 400,
        json: async () => ({
          ok: false,
          error: {
            code: "widens_unseen",
            message: "show first",
            widens: ["names widened"],
            widens_sha256: "W_SHA_1",
          },
        }),
      }),
      "cred",
      "rules.write",
      { line: "team" },
    );
    assert.deepEqual(unseen, {
      ok: false,
      status: 400,
      error: {
        code: "widens_unseen",
        message: "show first",
        widens: ["names widened"],
        widens_sha256: "W_SHA_1",
      },
    });
  });

  it("gates live nudge seeding until backfill & msg.get drain finish, ignores historical threads, and bounds seen keys", () => {
    const activatedAt = 1_700_000_000_000;
    const seen = new Set<string>();

    // While backfill is still running or msg.get fetches are in-flight, seeding MUST NOT complete.
    const r1 = evaluateLiveNudges({
      seeded: false,
      backfillDone: false,
      inFlightCount: 0,
      queueLength: 0,
      seenKeys: seen,
      lineActivatedAt: activatedAt,
      alerts: [{ key: "alert:a" }],
      doneThreads: [{ key: "done:my-fleet:t1", updatedMs: activatedAt - 60_000 }],
      completions: [{ key: "comp:my-fleet:ui:c1", finishedMs: activatedAt - 30_000 }],
    });
    assert.equal(r1.nextSeeded, false);
    assert.equal(r1.freshAlerts.length, 0);
    assert.equal(r1.freshDone.length, 0);
    assert.equal(r1.freshCompletions.length, 0);

    const r2 = evaluateLiveNudges({
      seeded: r1.nextSeeded,
      backfillDone: true,
      inFlightCount: 1,
      queueLength: 0,
      seenKeys: seen,
      lineActivatedAt: activatedAt,
      alerts: [{ key: "alert:a" }],
      doneThreads: [{ key: "done:my-fleet:t2", updatedMs: activatedAt - 5_000 }],
      completions: [],
    });
    assert.equal(r2.nextSeeded, false, "in-flight msg.get keeps seeding pending");
    assert.equal(r2.freshDone.length, 0);

    // Once backfillDone && inFlightCount === 0 && queueLength === 0, seeding completes silently.
    const r3 = evaluateLiveNudges({
      seeded: r2.nextSeeded,
      backfillDone: true,
      inFlightCount: 0,
      queueLength: 0,
      seenKeys: seen,
      lineActivatedAt: activatedAt,
      alerts: [{ key: "alert:a" }],
      doneThreads: [{ key: "done:my-fleet:t2", updatedMs: activatedAt - 5_000 }],
      completions: [],
    });
    assert.equal(r3.nextSeeded, true);
    assert.equal(r3.freshAlerts.length, 0);
    assert.equal(r3.freshDone.length, 0);

    // After seeding: a late-arriving historical done thread older than lineActivatedAt - 10s is suppressed,
    // while a brand-new live done thread / alert fires.
    const r4 = evaluateLiveNudges({
      seeded: true,
      backfillDone: true,
      inFlightCount: 0,
      queueLength: 0,
      seenKeys: seen,
      lineActivatedAt: activatedAt,
      alerts: [{ key: "alert:a" }, { key: "alert:new" }],
      doneThreads: [
        {
          key: "done:my-fleet:old",
          updatedMs: activatedAt - HISTORICAL_NUDGE_GRACE_MS - 1,
        },
        { key: "done:my-fleet:fresh", updatedMs: activatedAt + 500 },
      ],
      completions: [
        {
          key: "comp:my-fleet:ui:old",
          finishedMs: activatedAt - HISTORICAL_NUDGE_GRACE_MS - 1,
        },
        { key: "comp:my-fleet:ui:fresh", finishedMs: activatedAt + 500 },
      ],
    });
    assert.deepEqual(
      r4.freshAlerts.map((x) => x.key),
      ["alert:new"],
    );
    assert.deepEqual(
      r4.freshDone.map((x) => x.key),
      ["done:my-fleet:fresh"],
    );
    assert.deepEqual(
      r4.freshCompletions.map((x) => x.key),
      ["comp:my-fleet:ui:fresh"],
    );

    // Seen set stays bounded at MAX_SEEN_NUDGE_KEYS.
    const bounded = new Set<string>();
    evaluateLiveNudges({
      seeded: false,
      backfillDone: true,
      inFlightCount: 0,
      queueLength: 0,
      seenKeys: bounded,
      lineActivatedAt: activatedAt,
      alerts: Array.from({ length: MAX_SEEN_NUDGE_KEYS + 40 }, (_, i) => ({ key: `k:${i}` })),
      doneThreads: [],
      completions: [],
    });
    assert.equal(bounded.size, MAX_SEEN_NUDGE_KEYS);
  });
});

describe("renderPlainText (pure DOM, CSP safe)", () => {
  type FakeNode = {
    tag: string;
    className: string;
    textContent: string;
    href?: string;
    target?: string;
    rel?: string;
    type?: string;
    title?: string;
    children: FakeNode[];
    listeners: Record<string, ((ev: { stopPropagation: () => void }) => void)[]>;
    classList: {
      set: Set<string>;
      add: (...c: string[]) => void;
      remove: (...c: string[]) => void;
      contains: (c: string) => boolean;
      toggle: (c: string, force?: boolean) => void;
    };
    appendChild: (n: FakeNode) => FakeNode;
    append: (...ns: FakeNode[]) => void;
    addEventListener: (ev: string, fn: (e: { stopPropagation: () => void }) => void) => void;
  };

  function fakeDoc() {
    const makeEl = (tag: string): FakeNode => {
      const set = new Set<string>();
      const node: FakeNode = {
        tag,
        className: "",
        textContent: "",
        children: [],
        listeners: {},
        classList: {
          set,
          add: (...cs) => {
            for (const c of cs) set.add(c);
          },
          remove: (...cs) => {
            for (const c of cs) set.delete(c);
          },
          contains: (c) => set.has(c) || node.className.split(/\s+/).includes(c),
          toggle: (c, force) => {
            const on = force === undefined ? !set.has(c) : force;
            if (on) set.add(c);
            else set.delete(c);
          },
        },
        appendChild: (n) => {
          node.children.push(n);
          return n;
        },
        append: (...ns) => {
          node.children.push(...ns);
        },
        addEventListener: (ev, fn) => {
          const list = node.listeners[ev] ?? [];
          list.push(fn);
          node.listeners[ev] = list;
        },
      };
      return node;
    };
    return {
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
      createTextNode: (txt: string) => ({ ...makeEl("#text"), textContent: txt }),
    };
  }

  function findAll(root: FakeNode, pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => {
      if (pred(n)) out.push(n);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return out;
  }

  it("renders literal plain text with no link spoofing, no dropped table columns, and visible bidi marks", () => {
    const doc = fakeDoc();
    const raw = [
      "See [https://github.com/fluxvita/batolin](https://evil.example/x)",
      "File [app.js](file:///tmp/demo/app.js) and [bad](javascript:alert(1))",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 | EXTRA_COL |",
      "bidi \u202espoof",
    ].join("\n");

    const el = renderPlainText(
      doc as unknown as Parameters<typeof renderPlainText>[0],
      raw,
    ) as unknown as FakeNode;

    assert.equal(findAll(el, (n) => n.tag === "a").length, 0);
    assert.equal(findAll(el, (n) => n.tag === "table").length, 0);
    assert.equal(findAll(el, (n) => n.className === "md-file-chip").length, 0);
    const body = el.children[0]?.textContent ?? "";
    assert.ok(body.includes("[https://github.com/fluxvita/batolin](https://evil.example/x)"));
    assert.ok(body.includes("[app.js](file:///tmp/demo/app.js)"));
    assert.ok(body.includes("EXTRA_COL"));
    assert.ok(body.includes("⟨U+202E⟩"));
  });

  it("formats short durations and clamps collapsible long plain-text replies", () => {
    assert.equal(formatDurationShort(15_000), "15s");
    assert.equal(formatDurationShort(134_000), "2m14s");
    assert.equal(formatDurationShort(3_660_000), "1h01m");

    const doc = fakeDoc();
    const longText = Array.from({ length: 26 }, (_, i) => `- line ${i + 1}`).join("\n");
    const root = renderPlainText(
      doc as unknown as Parameters<typeof renderPlainText>[0],
      longText,
      {
        collapsible: true,
        collapseLines: 10,
      },
    ) as unknown as FakeNode;
    const content = root.children[0];
    const toggle = root.children[1];
    assert.ok(content !== undefined && toggle !== undefined);
    assert.equal(content.classList.contains("is-clamped"), true);
    assert.equal(toggle.textContent, "Show 16 more lines (26 total)");
    toggle.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
    assert.equal(content.classList.contains("is-clamped"), false);
    assert.equal(toggle.textContent, "Collapse");

    const events: boolean[] = [];
    const expandedRoot = renderPlainText(
      doc as unknown as Parameters<typeof renderPlainText>[0],
      longText,
      {
        collapsible: true,
        collapseLines: 10,
        expanded: true,
        onToggleExpand: (next) => events.push(next),
      },
    ) as unknown as FakeNode;
    const expContent = expandedRoot.children[0];
    const expToggle = expandedRoot.children[1];
    assert.ok(expContent !== undefined && expToggle !== undefined);
    assert.equal(expContent.classList.contains("is-clamped"), false);
    assert.equal(expToggle.textContent, "Collapse");
    expToggle.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
    assert.equal(expContent.classList.contains("is-clamped"), true);
    assert.equal(expToggle.textContent, "Show 16 more lines (26 total)");
    assert.deepEqual(events, [false]);
  });
});

describe("0034 controllers: core runtime, popovers, notifications & reconciliation", () => {
  it("binds notification seat actions to the originating line", () => {
    const opened: { seat: string; opts: unknown }[] = [];
    const openAction = makeAlertSeatOpener(
      (seat, opts) => {
        opened.push({ seat, opts });
      },
      "shared",
      "line-a",
    );
    openAction();
    assert.deepEqual(opened, [{ seat: "shared", opts: { line: "line-a" } }]);
  });

  it("guards waiting-item links with safe filtering, visible punycode host, confirmation sheet, and cross-user text-only boundary (#562)", async () => {
    const dom = installFakeDom([
      "seat-drawer",
      "drawer-backdrop",
      "drawer-host-ic",
      "drawer-seat-name",
      "drawer-seat-state",
      "drawer-seat-sub",
      "drawer-actions",
      "drawer-question-sec",
      "drawer-health-sec",
      "drawer-bg-sec",
      "drawer-steps-sec",
      "drawer-steps",
      "drawer-result-sec",
      "drawer-detail",
      "drawer-ephemeral-sec",
      "drawer-compose-input",
      "drawer-compose-send",
      "drawer-compose-attach",
      "drawer-compose-now",
      "drawer-compose-hint",
      "drawer-queue",
      "drawer-queue-cnt",
      "drawer-tab-overview",
      "drawer-tab-transcript",
      "drawer-overview-pane",
      "drawer-transcript-pane",
      "drawer-tx-list",
      "drawer-tx-notice",
      "drawer-tx-badge",
      "drawer-tx-scope",
      "triage-dock",
      "link-confirm-backdrop",
      "link-confirm-sheet",
    ]);
    try {
      const fullUrl = "https://github.com/acme/web/pull/1?tab=files#diff-abc";
      const idnUrl = "https://münchen.de/review";
      const copied: string[] = [];
      const receipts: string[] = [];
      const page: Record<string, unknown> = {
        line: "line-a",
        connected: false,
        nextId: 1,
        me: "alice",
        localDevice: "laptop-a",
        status: {
          objects: new Map([
            [
              "dev",
              {
                seat: "dev",
                session_name: "API Worker",
                state: "blocked",
                host: "claude-code",
                user: "alice",
                waiting_for: `Review ${fullUrl} and ${idnUrl} ignore http://insecure.example.com https://127.0.0.1/x https://printer.local/y`,
              },
            ],
            [
              "sam-core",
              {
                seat: "sam-core",
                state: "blocked",
                host: "claude-code",
                user: "sam",
                waiting_for: `Cross-user ${fullUrl}`,
              },
            ],
          ]),
        },
        allLines: new Map(),
        queueSeat: null,
        queueLine: null,
        drawerTab: "overview",
        triageOpen: false,
        transcriptId: null,
        transcriptSeat: null,
        transcriptEntries: [],
        transcriptError: null,
        transcriptFilter: "all",
        queueTickets: { begin: () => 1, current: () => true },
      };
      const drawerCtrl = createSeatDrawerController({
        page: page as never,
        el: dom.el as never,
        ask: (async () => ({ ok: true as const, result: [] })) as never,
        sendWs: () => false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        copyText: (text: string) => copied.push(text),
        showReceipt: (msg: string) => receipts.push(msg),
        recordHistory: () => {},
        draw: () => {},
      });

      drawerCtrl.openSeatDrawer("dev");
      await flush();

      // Drawer must never render direct <a> links in #drawer-health-sec.
      assert.equal(dom.findAll(dom.el("drawer-health-sec"), (n) => n.tag === "a").length, 0);
      const btns = dom.findAll(
        dom.el("drawer-health-sec"),
        (n) => n.tag === "button" && n.className.includes("safe-link-btn"),
      );
      assert.equal(btns.length, 2, "only the 2 safe public https URLs become buttons");

      // Hostname is always visible (and IDNs show ASCII punycode), with label beside it.
      const btn0 = btns[0];
      const btn1 = btns[1];
      assert.ok(btn0 !== undefined && btn1 !== undefined);
      const host0 = dom.findAll(btn0, (n) => n.className === "safe-link-host")[0];
      const lbl0 = dom.findAll(btn0, (n) => n.className === "safe-link-label")[0];
      assert.equal(host0?.textContent, "github.com");
      assert.equal(lbl0?.textContent, "acme/web #1");
      assert.equal(btn0.title, fullUrl);

      const host1 = dom.findAll(btn1, (n) => n.className === "safe-link-host")[0];
      assert.equal(host1?.textContent, "xn--mnchen-3ya.de");
      assert.equal(btn1.title, "https://xn--mnchen-3ya.de/review");

      // Clicking a safe link button opens the in-page confirmation dialog instead of navigating.
      assert.equal(drawerCtrl.isLinkConfirmOpen(), false);
      assert.equal(dom.el("link-confirm-sheet").hidden, true);
      btn0.listeners["click"]?.[0]?.({});
      assert.equal(drawerCtrl.isLinkConfirmOpen(), true);
      assert.equal(dom.el("link-confirm-sheet").hidden, false);
      assert.equal(dom.el("link-confirm-backdrop").hidden, false);

      const sheet = dom.el("link-confirm-sheet");
      const urlEl = dom.findAll(sheet, (n) => n.className === "link-confirm-url mono")[0];
      assert.equal(urlEl?.textContent, fullUrl);
      const metaTerms = dom.findAll(sheet, (n) => n.tag === "dt").map((n) => n.textContent);
      const metaValues = dom.findAll(sheet, (n) => n.tag === "dd").map((n) => n.textContent);
      // Authoritative seat + line comes first and alone; session-chosen title is marked separately below.
      assert.deepEqual(metaTerms, ["From seat", "Session title", "Host"]);
      assert.deepEqual(metaValues, ["@dev · line-a", "API Worker", "github.com"]);

      // Warning mentions both signed-in browser risk and URL exfiltration risk.
      const noteEl = dom.findAll(sheet, (n) => n.className === "link-confirm-note")[0];
      assert.ok(noteEl?.textContent.includes("signed-in browser"));
      assert.ok(noteEl?.textContent.includes("carry what the session has read"));

      const openAnchor = dom.findAll(
        sheet,
        (n) => n.tag === "a" && n.attrs["data-link-open"] === "1",
      )[0];
      assert.ok(openAnchor !== undefined);
      assert.equal(openAnchor.href, fullUrl);
      assert.equal(openAnchor.target, "_blank");
      assert.equal(openAnchor.rel, "noopener noreferrer");

      // Double-click guard: Open in new tab is disabled during the initial 400ms arming delay.
      assert.equal(openAnchor.attrs["aria-disabled"], "true");
      let earlyPrevented = false;
      openAnchor.listeners["click"]?.[0]?.({
        preventDefault: () => {
          earlyPrevented = true;
        },
        stopPropagation: () => {},
      });
      assert.equal(earlyPrevented, true, "click during 400ms arming window must be blocked");
      assert.equal(drawerCtrl.isLinkConfirmOpen(), true, "blocked early click keeps dialog open");

      // Modal focus trap: Tab and Shift+Tab wrap inside #link-confirm-sheet.
      const cancelBtn = dom.findAll(
        sheet,
        (n) => n.tag === "button" && n.attrs["data-link-cancel"] === "1",
      )[0];
      const copyBtn = dom.findAll(
        sheet,
        (n) => n.tag === "button" && n.attrs["data-link-copy"] === "1",
      )[0];
      const closeBtn = dom.findAll(sheet, (n) => n.tag === "button" && n.className === "ic-btn")[0];
      assert.ok(cancelBtn !== undefined && copyBtn !== undefined && closeBtn !== undefined);
      openAnchor.focus();
      let tabPrevented = false;
      sheet.listeners["keydown"]?.[0]?.({
        key: "Tab",
        shiftKey: false,
        preventDefault: () => {
          tabPrevented = true;
        },
      } as never);
      assert.equal(tabPrevented, true);
      assert.equal(dom.doc.activeElement, closeBtn, "Tab from last control wraps to close button");
      sheet.listeners["keydown"]?.[0]?.({
        key: "Tab",
        shiftKey: true,
        preventDefault: () => {},
      } as never);
      assert.equal(
        dom.doc.activeElement,
        openAnchor,
        "Shift+Tab from first control wraps to Open button",
      );

      // Copy button copies exact canonical URL and posts receipt without closing dialog.
      copyBtn.listeners["click"]?.[0]?.({});
      assert.deepEqual(copied, [fullUrl]);
      assert.ok(receipts.some((r) => r.includes("Copied")));

      // After 400ms arming completes, Open in new tab becomes active and allows navigation.
      await waitUntil(
        () => openAnchor.attrs["aria-disabled"] === undefined,
        "external link Open button to finish 400ms arming",
      );
      assert.equal(openAnchor.attrs["aria-disabled"], undefined);
      let armedPrevented = false;
      openAnchor.listeners["click"]?.[0]?.({
        preventDefault: () => {
          armedPrevented = true;
        },
        stopPropagation: () => {},
      });
      assert.equal(armedPrevented, false, "click after 400ms arming window must proceed");
      assert.equal(drawerCtrl.isLinkConfirmOpen(), false);
      assert.equal(dom.el("link-confirm-sheet").hidden, true);
      assert.equal(dom.el("seat-drawer").hidden, false);

      // Re-open and cancel immediately: clears pending arming timer cleanly.
      btn0.listeners["click"]?.[0]?.({});
      assert.equal(drawerCtrl.isLinkConfirmOpen(), true);
      const cancelAgain = dom.findAll(
        sheet,
        (n) => n.tag === "button" && n.attrs["data-link-cancel"] === "1",
      )[0];
      cancelAgain?.listeners["click"]?.[0]?.({});
      assert.equal(drawerCtrl.isLinkConfirmOpen(), false);
      assert.equal(dom.el("link-confirm-sheet").hidden, true);
      assert.equal(dom.el("seat-drawer").hidden, false);

      // Foreign user seat renders zero clickable links (text-only boundary).
      drawerCtrl.openSeatDrawer("sam-core");
      await flush();
      assert.equal(dom.findAll(dom.el("drawer-health-sec"), (n) => n.tag === "a").length, 0);
      assert.equal(
        dom.findAll(dom.el("drawer-health-sec"), (n) => n.className.includes("safe-link-btn"))
          .length,
        0,
      );

      // Confirmation surfaces (proposals, joins, handover, passphrase) must never construct links.
      const inboxSrc = readFileSync(new URL("inbox-sheet.js", PAGE), "utf8");
      assert.equal(/\bparseLinks\b|\bparseSafeLinkUrl\b/.test(inboxSrc), false);
      assert.equal(/createElement\(\s*["']a["']\s*\)/.test(inboxSrc), false);
    } finally {
      dom.restore();
    }
  });

  it("renders CSP-safe pure-DOM Markdown: WYSIWYG file/session copy chips rejecting control chars, punycode hosts beside external link labels, preserved unopenable addresses, and table cell DoS guard", () => {
    const dom = installFakeDom(["md-host"]);
    try {
      const copied: string[] = [];
      const extClicks: Array<{ url: string; label: string }> = [];
      const toggleEvents: boolean[] = [];

      const longLines = Array.from({ length: 14 }, (_, idx) => `Line ${idx + 1}: detail item`);
      const sampleMd = [
        "## Summary with **bold**, *italic*, ~~strike~~, and `inline()`",
        "",
        "> Quoted note with bidi \u202e guard",
        "",
        "- See [seat-drawer.js](file:///Users/admin/repo/packages/local/src/ui/page/seat-drawer.js#L42)",
        "- Hostile newline file: [README.md](file:///x%0Acurl%20evil.example%7Csh%0A)",
        "- Open [handoff](conversation://6239de4f-5950-4b6d-982b-d2a66e92ed25)",
        "- Hostile conv: [safe](conversation://abc%0Aevil)",
        "- Phish check: [Sign in](https://evil.example/x)",
        "- IDN check: [Docs](https://m\u00fcnchen.de/guide)",
        "- Localhost blocked: [loopback](http://127.0.0.1:4701/secret)",
        "- Unsafe: [bad](javascript:alert(1))",
        "",
        "| Col A | Col B |",
        "| --- | --- |",
        "| r1c1 | r1c2 | extra-col |",
        "",
        "```ts",
        "const answer = 42;",
        "```",
        "",
        ...longLines,
      ].join("\n");

      const rendered = renderMarkdown(dom.doc as never, sampleMd, {
        className: "tx-body",
        collapsible: true,
        compactClamp: true,
        collapseLines: 10,
        collapseChars: 400,
        onCopy: (txt) => copied.push(txt),
        resolveExternalLink: (url) => {
          if (url === "https://evil.example/x") {
            return { url, host: "evil.example" };
          }
          if (url === "https://m\u00fcnchen.de/guide") {
            return { url: "https://xn--mnchen-3ya.de/guide", host: "xn--mnchen-3ya.de" };
          }
          return null;
        },
        onExternalLink: (url, label) => extClicks.push({ url, label }),
        onToggleExpand: (next) => toggleEvents.push(next),
      }) as unknown as FakeEl;

      assert.equal(
        dom.findAll(rendered, (n) => n.tag === "a").length,
        0,
        "renderMarkdown must never emit direct <a> tags",
      );
      assert.equal(dom.findAll(rendered, (n) => n.tag === "h4").length, 1);
      assert.equal(dom.findAll(rendered, (n) => n.tag === "strong").length, 1);
      assert.equal(dom.findAll(rendered, (n) => n.tag === "em").length, 1);
      assert.equal(dom.findAll(rendered, (n) => n.tag === "del").length, 1);
      assert.ok(dom.findAll(rendered, (n) => n.tag === "blockquote").length === 1);

      const allText = dom
        .findAll(rendered, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(allText.includes("⟨U+202E⟩"), "bidi override must render as visible mark");
      assert.equal(allText.includes("\u202e"), false, "raw bidi control must not leak");

      // #1: Only clean file:// and conversation:// become copy chips; chip text MUST equal copied path (never session label)
      const chips = dom.findAll(rendered, (n) => n.className.includes("md-file-chip"));
      assert.equal(
        chips.length,
        2,
        "control-character file/conversation links must NOT become copy chips",
      );
      const fileChip = chips[0];
      const convChip = chips[1];
      assert.ok(fileChip !== undefined && convChip !== undefined);
      assert.equal(
        fileChip.textContent,
        "/Users/admin/repo/packages/local/src/ui/page/seat-drawer.js#L42",
        "file chip must display the exact decoded path that is copied",
      );
      assert.equal(fileChip.attrs["data-copy-target"], fileChip.textContent);
      assert.equal(convChip.className.includes("is-conv"), true);
      assert.equal(
        convChip.textContent,
        "conversation://6239de4f-5950-4b6d-982b-d2a66e92ed25",
        "conversation chip must display the exact URI that is copied",
      );
      assert.equal(convChip.attrs["data-copy-target"], convChip.textContent);
      // Hostile newline file:// link stays plain text with visible LF mark and is never copied
      assert.ok(allText.includes("README.md (/x␊curl evil.example|sh␊)"), allText);
      assert.ok(allText.includes("safe (conversation://abc␊evil)"), allText);

      fileChip.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
      convChip.listeners["click"]?.[0]?.({ stopPropagation: () => {} });

      // #6: Safe https links ALWAYS display host (punycode for non-ASCII) beside label
      const extBtns = dom.findAll(rendered, (n) => n.className.includes("md-ext-link"));
      assert.equal(extBtns.length, 2);
      assert.equal(extBtns[0]?.textContent, "Sign in (evil.example)");
      assert.equal(extBtns[1]?.textContent, "Docs (xn--mnchen-3ya.de)");
      extBtns[0]?.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
      extBtns[1]?.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
      assert.deepEqual(extClicks, [
        { url: "https://evil.example/x", label: "Sign in" },
        { url: "https://xn--mnchen-3ya.de/guide", label: "Docs" },
      ]);

      // #5a: Unopenable links preserve address after label in plain text
      assert.ok(allText.includes("loopback (http://127.0.0.1:4701/secret)"), allText);
      assert.ok(allText.includes("bad (javascript:alert(1))"), allText);

      // Foreign seat (no onExternalLink): even safe https keeps its address after the label
      const foreignRendered = renderMarkdown(
        dom.doc as never,
        "See [Sign in](https://evil.example/x)",
        {},
      ) as unknown as FakeEl;
      assert.equal(dom.findAll(foreignRendered, (n) => n.tag === "button").length, 0);
      const foreignText = dom
        .findAll(foreignRendered, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(foreignText.includes("Sign in (https://evil.example/x)"), foreignText);

      // Jagged GFM table within bounds preserves all 3 columns (including extra-col)
      const ths = dom.findAll(rendered, (n) => n.tag === "th");
      const tds = dom.findAll(rendered, (n) => n.tag === "td");
      assert.equal(ths.length, 3);
      assert.equal(tds.length, 3);
      assert.equal(
        dom.findAll(rendered, () => true).some((n) => n.textContent.includes("extra-col")),
        true,
      );

      // #5b: Hostile wide/large Markdown table (2,000 '|' chars) hits hard cell cap and renders as plain text
      const hostileHeader = "|".repeat(1001);
      const hostileSep = `|${"---|".repeat(250)}`;
      const hostileRows = Array.from({ length: 10 }, () => "|".repeat(1001)).join("\n");
      const hostileRendered = renderMarkdown(
        dom.doc as never,
        `${hostileHeader}\n${hostileSep}\n${hostileRows}`,
        {},
      ) as unknown as FakeEl;
      assert.equal(
        dom.findAll(hostileRendered, (n) => n.tag === "table" || n.tag === "td" || n.tag === "th")
          .length,
        0,
        "hostile large pipe table must fall back to plain text without creating table cells",
      );

      // Fenced code block Copy button copies code body
      const codeCopyBtn = dom.findAll(rendered, (n) => n.className === "md-code-copy")[0];
      assert.ok(codeCopyBtn !== undefined);
      codeCopyBtn.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
      assert.deepEqual(copied, [
        "/Users/admin/repo/packages/local/src/ui/page/seat-drawer.js#L42",
        "conversation://6239de4f-5950-4b6d-982b-d2a66e92ed25",
        "const answer = 42;",
      ]);

      // Long reply clamps initially with explicit remaining line count and expands/collapses on click
      const contentDiv = dom.findAll(rendered, (n) => n.className.includes("md-content"))[0];
      const expandBtn = dom.findAll(rendered, (n) => n.className === "md-expand-btn")[0];
      assert.ok(contentDiv !== undefined && expandBtn !== undefined);
      assert.equal(contentDiv.classList.contains("is-clamped"), true);
      assert.equal(contentDiv.classList.contains("is-compact-clamp"), true);
      assert.match(expandBtn.textContent, /^Show \d+ more lines \(\d+ total\)$/);

      expandBtn.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
      assert.equal(contentDiv.classList.contains("is-clamped"), false);
      assert.equal(expandBtn.textContent, "Collapse");
      expandBtn.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
      assert.equal(contentDiv.classList.contains("is-clamped"), true);
      assert.deepEqual(toggleEvents, [true, false]);

      // Images must NEVER emit <img> or clickable buttons; HTML stays literal text
      const imgMd = renderMarkdown(
        dom.doc as never,
        "![tracker](https://evil.example/pixel.png) <img src=x onerror=alert(1)>",
        {
          resolveExternalLink: (url) => ({ url, host: "evil.example" }),
          onExternalLink: () => {},
        },
      ) as unknown as FakeEl;
      assert.equal(dom.findAll(imgMd, (n) => n.tag === "img").length, 0);
      assert.equal(dom.findAll(imgMd, (n) => n.tag === "button").length, 0);
      const imgText = dom
        .findAll(imgMd, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(imgText.includes("![tracker](https://evil.example/pixel.png)"), imgText);
      assert.ok(imgText.includes("<img src=x onerror=alert(1)>"), imgText);

      // Fenced code blocks containing unseen/control characters MUST NOT offer a Copy button
      const sneakyCode = renderMarkdown(
        dom.doc as never,
        "```sh\necho safe\u200b; rm -rf /\n```\n\n```sh\necho bidi\u202e\n```",
        { onCopy: (txt) => copied.push(txt) },
      ) as unknown as FakeEl;
      assert.equal(
        dom.findAll(sneakyCode, (n) => n.className === "md-code-copy").length,
        0,
        "code blocks with invisible or bidi characters must not offer Copy",
      );

      // Nesting depth cap: deep blockquotes (>6) & over-indented lists (>6) fall back to plain text without dropping content
      const deepQuote = `${"> ".repeat(8)}deeply nested quote payload`;
      const deepList = `${"  ".repeat(8)}- deeply nested list payload`;
      const deepRendered = renderMarkdown(
        dom.doc as never,
        `${deepQuote}\n\n${deepList}`,
        {},
      ) as unknown as FakeEl;
      assert.equal(dom.findAll(deepRendered, (n) => n.tag === "blockquote").length, 0);
      assert.equal(dom.findAll(deepRendered, (n) => n.tag === "ul").length, 0);
      const deepText = dom
        .findAll(deepRendered, () => true)
        .map((n) => n.textContent)
        .join(" ");
      assert.ok(deepText.includes("deeply nested quote payload"), deepText);
      assert.ok(deepText.includes("deeply nested list payload"), deepText);

      // Truncated entry: always states the rest was cut off and never labels fold toggle "full reply"
      const truncMd = renderMarkdown(
        dom.doc as never,
        Array.from({ length: 14 }, (_, idx) => `Cut line ${idx + 1}`).join("\n"),
        { collapsible: true, compactClamp: true, collapseLines: 10, truncated: true },
      ) as unknown as FakeEl;
      const truncBtn = dom.findAll(truncMd, (n) => n.className === "md-expand-btn")[0];
      const truncNote = dom.findAll(truncMd, (n) => n.className === "md-truncated-note")[0];
      assert.ok(truncBtn !== undefined && truncNote !== undefined);
      assert.equal(truncBtn.textContent.toLowerCase().includes("full reply"), false);
      assert.match(truncBtn.textContent, /rest cut off/);
      assert.match(truncNote.textContent, /cut off before it reached the page/);

      // Plain text preview strips Markdown syntax cleanly
      assert.equal(
        stripMarkdownPlain("## **Done**: see [app.css](file:///a/app.css) and `sync()`"),
        "Done: see app.css and sync()",
      );
    } finally {
      dom.restore();
    }
  });

  it("escapes control and bidi characters in dynamic titles across views", async () => {
    const dom = installFakeDom(["accounts", "triage-dock", "needs-pill"]);
    try {
      const poison = "dev\u001b[31m\u202e";
      const page = {
        line: "line-a",
        rawAccountsList: [{ host: "claude-code", config_dir: poison, hook: "installed" }],
        localAccounts: [],
        localRawStatus: null,
        doctorWarnings: [],
      };
      const opsCtrl = createOpsViewController({
        page,
        el: dom.el as never,
        ask: (async () => ({ ok: true as const, result: page.rawAccountsList })) as never,
        showError: () => {},
        showReceipt: () => {},
        draw: () => {},
      });
      await opsCtrl.loadAccounts();
      const acctRow = dom.findAll(dom.el("accounts"), (n) => n.className === "acct-row-item")[0];
      assert.ok(acctRow !== undefined);
      assert.ok(acctRow.title.includes("⟨U+202E⟩"));
      assert.equal(acctRow.title.includes("\u202e"), false);

      const objects = new Map<string, Record<string, unknown>>([
        [
          "s1",
          {
            seat: "s1",
            session_name: poison,
            state: "blocked",
            device_name: poison,
            instance: {},
            attention: { kind: "question" },
            waiting_for: "help",
          },
        ],
        ["s2", { seat: "s2", state: "idle", device_name: poison, instance: {} }],
      ]);
      renderTriageDock({
        doc: dom.doc as never,
        dockEl: dom.el("triage-dock") as never,
        needsPill: dom.el("needs-pill") as never,
        objects,
        threads: new Map(),
        localDevice: "local",
        archivedAlerts: new Set(),
        otherLineBlockers: [],
        triageOpen: true,
        suppressDock: false,
        activeIndex: 0,
        now: Date.now(),
        onToggleOpen: () => {},
        onClear: () => {},
        onOpenThread: () => {},
        onInspectSeat: () => {},
        onJumpOtherLine: () => {},
      });
      const tagBtn = dom.findAll(dom.el("triage-dock"), (n) =>
        n.className.includes("tr-seat-tag"),
      )[0];
      assert.ok(tagBtn !== undefined);
      assert.ok(tagBtn.title.includes("⟨U+202E⟩"));
      assert.equal(tagBtn.title.includes("\u202e"), false);

      const mkList = () => dom.doc.createElement("div");
      const relMap = mkList();
      const relOpen = mkList();
      const relPeople = mkList();
      const threadMap = new Map([
        [
          "t1",
          {
            id: "t1",
            title: "Main",
            status: "quiet" as const,
            opener: "s1",
            assignees: ["s1"],
            participants: ["s1"],
            messages: [],
            parent: null,
            children: [],
            updated: "2026-12-23T00:00:00Z",
          },
        ],
        [
          "t2",
          {
            id: "t2",
            title: poison,
            status: "quiet" as const,
            opener: "s1",
            assignees: ["s1"],
            participants: ["s1"],
            messages: [],
            parent: null,
            children: [],
            updated: "2026-12-23T00:01:00Z",
          },
        ],
      ]);
      renderRelations(
        { map: relMap as never, list: relOpen as never, people: relPeople as never },
        {
          threads: threadMap as never,
          selected: "t1",
          states: objects as never,
          me: "alice",
          onSelect: () => {},
        } as never,
      );
      const sharedBtn = dom.findAll(relMap, (n) => n.className === "shared-row")[0];
      const openBtn = dom.findAll(relOpen, (n) => n.className === "open-row")[0];
      assert.ok(sharedBtn?.title.includes("⟨U+202E⟩"));
      assert.equal(sharedBtn?.title.includes("\u202e"), false);
      assert.ok(openBtn?.title.includes("⟨U+202E⟩"));
      assert.equal(openBtn?.title.includes("\u202e"), false);

      const covEl = mkList();
      renderTimelineRail({
        doc: dom.doc as never,
        filtersEl: mkList() as never,
        covEl: covEl as never,
        hintEl: mkList() as never,
        bodyEl: mkList() as never,
        objects,
        messages: new Map(),
        threads: threadMap as never,
        localDevice: "local",
        me: "alice",
        filter: "all",
        highlightedThread: null,
        selectedSeat: null,
        constellationMode: false,
        onFilterChange: () => {},
        onHighlightThread: () => {},
        onOpenThread: () => {},
        onInspectSeat: () => {},
        onCloseThread: () => {},
        onJumpLineThread: () => {},
      });
      assert.ok(covEl.title.includes("⟨U+202E⟩"));
      assert.equal(covEl.title.includes("\u202e"), false);
    } finally {
      dom.restore();
    }
  });

  it("clears boardId, leaves live status, and notifies when board.follow ends", () => {
    const page: { boardId: number | null; boardEndReason: string | null } = {
      boardId: 7,
      boardEndReason: null,
    };
    const says: [string, string][] = [];
    const receipts: [string, boolean | undefined][] = [];
    let draws = 0;
    const deps = {
      say: (text: string, cls: string) => says.push([text, cls]),
      showReceipt: (msg: string, isError?: boolean) => receipts.push([msg, isError]),
      draw: () => {
        draws++;
      },
    };

    assert.equal(handleBoardEnded(page, { type: "ended", id: 99 }, deps), false);
    assert.equal(page.boardId, 7);
    assert.equal(draws, 0);

    const handled = handleBoardEnded(
      page,
      { type: "ended", id: 7, error: { code: "session_lost", message: "dropped" } },
      deps,
    );
    assert.equal(handled, true);
    assert.equal(page.boardId, null);
    assert.equal(page.boardEndReason, "session_lost");
    assert.deepEqual(says, [["stopped (session_lost)", "off"]]);
    assert.deepEqual(receipts, [
      ["Board follow ended (session_lost: dropped); live updates stopped.", true],
    ]);
    assert.equal(draws, 1);

    page.boardId = 8;
    assert.equal(handleBoardEnded(page, { type: "ended", id: 8 }, deps), true);
    assert.equal(page.boardId, null);
    assert.equal(page.boardEndReason, "ended");
  });

  it("keeps demo simulation helpers out of src/ui/page/overlay.js (#5)", () => {
    const overlaySrc = readFileSync(new URL("overlay.js", PAGE), "utf8");
    for (const banned of [
      "OVERLAY_PREVIEW_EVENTS",
      "simulateBlocker",
      "simulateDone",
      "ov-sim-btn",
      "ov-preview-dock",
    ]) {
      assert.equal(overlaySrc.includes(banned), false, `overlay.js must not contain ${banned}`);
    }
  });

  // Fails if the page's rule for names (text.js) is not the command line's (names.ts): in any
  // character, or in two or three of those the rule is about beside each other.

  it("writes a name as the command line does", () => {
    const odd: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      const name = `a${String.fromCodePoint(code)}b`;
      if (quoted(name) !== quotedOnTheCommandLine(name)) odd.push(code.toString(16));
    }
    assert.deepEqual(odd, []);
    const some = [
      "a",
      " ",
      "\u00a0",
      "\u3000",
      "\u2800",
      "\n",
      "\u202e",
      "\u200b",
      "\u200d",
      "\ufe0f",
    ];
    some.push("'", "\u2019", "\uff07", "\u2039", '"', "\u201d", "\u2033", "\\", "\r\n", "\ud800");
    for (const x of some)
      for (const y of some)
        for (const z of some)
          assert.equal(
            quoted(x + y + z),
            quotedOnTheCommandLine(x + y + z),
            JSON.stringify(x + y + z),
          );
  });

  it("ignores line-change and queue-stale side effects during log.query backfill while keeping them live", () => {
    const logRows: Record<string, unknown>[] = [];
    const fetchedMsgs: { id: string; line: string }[] = [];
    const lineChanges: { refetch: boolean; current?: string }[] = [];
    let queueRefreshes = 0;
    let currentLine = "starter";
    const ctx = {
      currentLine: "my-fleet",
      queueSeat: "orch",
      addLogRow: (rec: Record<string, unknown>) => logRows.push(rec),
      queueMsgFetch: (id: string, line: string) => fetchedMsgs.push({ id, line }),
      onLineChange: (lc: { refetch: boolean; current?: string }) => {
        if (lc.current !== undefined) currentLine = lc.current;
        lineChanges.push(lc);
      },
      refreshQueue: () => {
        queueRefreshes++;
      },
    };

    // Historical backfill (live = false)
    applyLogRecord({ type: "line", line: "my-fleet", action: "current" }, "my-fleet", false, ctx);
    applyLogRecord(
      { type: "handed", seat: "orch", message_id: "m_hist_1" },
      "my-fleet",
      false,
      ctx,
    );
    assert.equal(currentLine, "starter");
    assert.equal(lineChanges.length, 0);
    assert.equal(queueRefreshes, 0);
    assert.equal(logRows.length, 2);
    assert.deepEqual(fetchedMsgs, [{ id: "m_hist_1", line: "my-fleet" }]);

    // Live stream (live = true)
    applyLogRecord({ type: "line", line: "my-fleet", action: "current" }, "my-fleet", true, ctx);
    applyLogRecord({ type: "handed", seat: "orch", message_id: "m_live_1" }, "my-fleet", true, ctx);
    assert.equal(currentLine, "my-fleet");
    assert.deepEqual(lineChanges, [{ refetch: true, current: "my-fleet" }]);
    assert.equal(queueRefreshes, 1);
    assert.equal(logRows.length, 4);
    assert.deepEqual(fetchedMsgs, [
      { id: "m_hist_1", line: "my-fleet" },
      { id: "m_live_1", line: "my-fleet" },
    ]);
  });

  it("toggles visible, trigger-open, selected, and bottom-edge above classes for #ui-menu", () => {
    const dom = installFakeDom(["ui-menu", "line-picker-btn"]);
    const prevWin = (globalThis as Record<string, unknown>)["window"];
    try {
      const trigger = dom.el("line-picker-btn") as unknown as Record<string, unknown> & {
        classList: { contains: (c: string) => boolean };
        getAttribute: (k: string) => string | null;
      };
      const menu = dom.el("ui-menu") as unknown as Record<string, unknown> & {
        hidden: boolean;
        style: Record<string, string>;
        classList: { contains: (c: string) => boolean };
        children: Record<string, unknown>[];
      };
      trigger["getBoundingClientRect"] = () => ({ left: 24, top: 18, bottom: 48 });
      menu["getBoundingClientRect"] = () => ({ width: 210, height: 140 });
      menu.hidden = true;
      (globalThis as Record<string, unknown>)["window"] = { innerWidth: 1280, innerHeight: 800 };

      const ctrl = createPopoversController({
        page: { line: "my-fleet" },
        el: dom.el as never,
        isOverlaySurface: false,
        saveNotifyPrefs: () => {},
        playNotificationChime: () => {},
        showLiveNudge: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        renderOverlay: () => {},
        renderSeatDrawer: () => {},
        setQuietMode: () => {},
      });

      assert.equal(ctrl.isPorcelainMenuOpen(), false);
      ctrl.openPorcelainMenu(trigger as never, [
        {
          value: "my-fleet",
          label: "my-fleet",
          meta: "current",
          selected: true,
          onSelect: () => {},
        },
        { value: "starter", label: "starter", selected: false, onSelect: () => {} },
      ]);
      assert.equal(ctrl.isPorcelainMenuOpen(), true);
      assert.equal(menu.hidden, false);
      assert.equal(menu.classList.contains("is-visible"), true);
      assert.equal(menu.classList.contains("is-above"), false);
      assert.equal(trigger.classList.contains("is-open"), true);
      assert.equal(trigger.getAttribute("aria-expanded"), "true");
      assert.equal(menu.children[0]?.["className"], "ui-menu-item is-selected");
      assert.equal(menu.children[1]?.["className"], "ui-menu-item");

      // Closing clears visibility, placement, and trigger open state
      ctrl.closePorcelainMenu();
      assert.equal(ctrl.isPorcelainMenuOpen(), false);
      assert.equal(menu.hidden, true);
      assert.equal(menu.classList.contains("is-visible"), false);
      assert.equal(menu.classList.contains("is-above"), false);
      assert.equal(trigger.classList.contains("is-open"), false);
      assert.equal(trigger.getAttribute("aria-expanded"), "false");

      // Opening near the bottom viewport edge flips the menu above the trigger
      trigger["getBoundingClientRect"] = () => ({ left: 24, top: 730, bottom: 760 });
      ctrl.openPorcelainMenu(trigger as never, [
        { value: "my-fleet", label: "my-fleet", selected: true, onSelect: () => {} },
      ]);
      assert.equal(menu.classList.contains("is-visible"), true);
      assert.equal(menu.classList.contains("is-above"), true);
      assert.equal(menu.style["top"], "584px");
      ctrl.closePorcelainMenu();
      assert.equal(menu.classList.contains("is-above"), false);
    } finally {
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>)["window"];
      else (globalThis as Record<string, unknown>)["window"] = prevWin;
      dom.restore();
    }
  });

  it("toggles visible, trigger-open, and above classes with styled .avp-* controls for #avatar-popover", () => {
    const dom = installFakeDom([
      "ui-menu",
      "avatar-popover",
      "avatar-trigger",
      "history-popover",
      "history-toggle-btn",
      "notify-popover",
      "notify-toggle-btn",
      "bg-popover",
    ]);
    const prevWin = (globalThis as Record<string, unknown>)["window"];
    try {
      const trigger = dom.el("avatar-trigger") as unknown as Record<string, unknown> & {
        classList: { contains: (c: string) => boolean };
      };
      const pop = dom.el("avatar-popover") as unknown as Record<string, unknown> & {
        hidden: boolean;
        style: Record<string, string>;
        classList: { contains: (c: string) => boolean };
      };
      trigger["getBoundingClientRect"] = () => ({ left: 140, top: 120, bottom: 152 });
      pop["getBoundingClientRect"] = () => ({ width: 284, height: 220 });
      pop.hidden = true;
      (globalThis as Record<string, unknown>)["window"] = { innerWidth: 1280, innerHeight: 800 };

      const ctrl = createPopoversController({
        page: { line: "my-fleet", queueSeat: null },
        el: dom.el as never,
        isOverlaySurface: false,
        saveNotifyPrefs: () => {},
        playNotificationChime: () => {},
        showLiveNudge: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        renderOverlay: () => {},
        renderSeatDrawer: () => {},
        setQuietMode: () => {},
      });

      assert.equal(ctrl.isAvatarPopoverOpen(), false);
      ctrl.openAvatarPopover("orch", trigger as never);
      assert.equal(ctrl.isAvatarPopoverOpen(), true);
      assert.equal(pop.hidden, false);
      assert.equal(pop.classList.contains("is-visible"), true);
      assert.equal(pop.classList.contains("is-above"), false);
      assert.equal(trigger.classList.contains("is-open"), true);
      const nodes = dom.findAll(pop as never, () => true);
      assert.ok(nodes.some((n) => n.className === "avp-skins"));
      assert.ok(nodes.some((n) => n.className.startsWith("avp-skin")));
      assert.ok(nodes.some((n) => n.className.startsWith("avp-chip")));

      // Second activation on the same trigger toggles closed cleanly
      ctrl.openAvatarPopover("orch", trigger as never);
      assert.equal(ctrl.isAvatarPopoverOpen(), false);
      assert.equal(pop.hidden, true);
      assert.equal(pop.classList.contains("is-visible"), false);
      assert.equal(trigger.classList.contains("is-open"), false);

      // Opening near the bottom viewport edge flips above the trigger
      trigger["getBoundingClientRect"] = () => ({ left: 140, top: 690, bottom: 722 });
      ctrl.openAvatarPopover("orch", trigger as never);
      assert.equal(pop.classList.contains("is-visible"), true);
      assert.equal(pop.classList.contains("is-above"), true);
      assert.equal(pop.style["top"], "462px");
      ctrl.closeAvatarPopover();
      assert.equal(pop.classList.contains("is-above"), false);
      assert.equal(trigger.classList.contains("is-open"), false);
    } finally {
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>)["window"];
      else (globalThis as Record<string, unknown>)["window"] = prevWin;
      dom.restore();
    }
  });

  it("refreshes open porcelain menu in place without toggling it closed or reopening after close", () => {
    const dom = installFakeDom(["ui-menu", "line-picker-btn", "other-btn"]);
    const prevWin = (globalThis as Record<string, unknown>)["window"];
    try {
      const trigger = dom.el("line-picker-btn") as unknown as Record<string, unknown> & {
        getAttribute: (k: string) => string | null;
      };
      const other = dom.el("other-btn");
      const menu = dom.el("ui-menu") as unknown as Record<string, unknown> & { hidden: boolean };
      trigger["getBoundingClientRect"] = () => ({ left: 20, bottom: 44 });
      menu["style"] = {};
      menu.hidden = true;
      (globalThis as Record<string, unknown>)["window"] = { innerWidth: 1280, innerHeight: 800 };
      const ctrl = createPopoversController({
        page: { line: "my-fleet" },
        el: dom.el as never,
        isOverlaySurface: false,
        saveNotifyPrefs: () => {},
        playNotificationChime: () => {},
        showLiveNudge: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        renderOverlay: () => {},
        renderSeatDrawer: () => {},
        setQuietMode: () => {},
      });

      // Open -> async refresh updates items and keeps menu open
      ctrl.openPorcelainMenu(trigger as never, [
        { value: "starter", label: "starter", onSelect: () => {} },
      ]);
      assert.equal(menu.hidden, false);
      assert.equal(trigger.getAttribute("aria-expanded"), "true");

      const updated = ctrl.updatePorcelainMenu(trigger as never, [
        { value: "starter", label: "starter", onSelect: () => {} },
        { value: "new-line", label: "new-line", onSelect: () => {} },
      ]);
      assert.equal(updated, true);
      assert.equal(menu.hidden, false);
      assert.equal(trigger.getAttribute("aria-expanded"), "true");
      assert.ok(
        dom.findAll(menu as never, () => true).some((n) => n.textContent.includes("new-line")),
      );

      // Update targeting a different trigger does not hijack the open menu
      assert.equal(
        ctrl.updatePorcelainMenu(other as never, [
          { value: "wrong", label: "wrong", onSelect: () => {} },
        ]),
        false,
      );
      assert.ok(
        dom.findAll(menu as never, () => true).some((n) => n.textContent.includes("new-line")),
      );

      // Second click on same trigger toggles closed
      ctrl.openPorcelainMenu(trigger as never, [
        { value: "starter", label: "starter", onSelect: () => {} },
      ]);
      assert.equal(menu.hidden, true);
      assert.equal(trigger.getAttribute("aria-expanded"), "false");

      // Late async refresh after close must NOT reopen the menu
      assert.equal(
        ctrl.updatePorcelainMenu(trigger as never, [
          { value: "late", label: "late", onSelect: () => {} },
        ]),
        false,
      );
      assert.equal(menu.hidden, true);
    } finally {
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>)["window"];
      else (globalThis as Record<string, unknown>)["window"] = prevWin;
      dom.restore();
    }
  });

  it("keeps exact focused option node across updatePorcelainMenu refresh and falls back when removed", () => {
    const dom = installFakeDom(["ui-menu", "line-picker-btn"]);
    const prevWin = (globalThis as Record<string, unknown>)["window"];
    try {
      const trigger = dom.el("line-picker-btn") as unknown as Record<string, unknown> & {
        focus: () => void;
      };
      const menu = dom.el("ui-menu") as unknown as Record<string, unknown> & {
        hidden: boolean;
        children: Record<string, unknown>[];
        contains: (n: unknown) => boolean;
      };
      trigger["getBoundingClientRect"] = () => ({ left: 20, bottom: 44 });
      trigger.focus = () => {
        (dom.doc as unknown as Record<string, unknown>)["activeElement"] = trigger;
      };
      menu["style"] = {};
      menu.hidden = true;
      menu.contains = (n: unknown) => menu.children.includes(n as Record<string, unknown>);
      (globalThis as Record<string, unknown>)["window"] = { innerWidth: 1280, innerHeight: 800 };
      const ctrl = createPopoversController({
        page: { line: "my-fleet" },
        el: dom.el as never,
        isOverlaySurface: false,
        saveNotifyPrefs: () => {},
        playNotificationChime: () => {},
        showLiveNudge: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        renderOverlay: () => {},
        renderSeatDrawer: () => {},
        setQuietMode: () => {},
      });

      ctrl.openPorcelainMenu(trigger as never, [
        { value: "my-fleet", label: "my-fleet", onSelect: () => {} },
        { value: "starter", label: "starter", onSelect: () => {} },
      ]);
      const starterBtn = menu.children.find(
        (c) => (c["dataset"] as Record<string, string>)?.["value"] === "starter",
      );
      assert.ok(starterBtn !== undefined);
      for (const ch of menu.children) {
        ch["focus"] = () => {
          (dom.doc as unknown as Record<string, unknown>)["activeElement"] = ch;
        };
      }
      (starterBtn["focus"] as () => void)();
      assert.equal(dom.doc.activeElement, starterBtn);

      // Refresh adds a new line -> exact starterBtn instance stays mounted and focused
      ctrl.updatePorcelainMenu(trigger as never, [
        { value: "alpha", label: "alpha", onSelect: () => {} },
        { value: "my-fleet", label: "my-fleet", onSelect: () => {} },
        { value: "starter", label: "starter", onSelect: () => {} },
      ]);
      assert.equal(dom.doc.activeElement, starterBtn);
      assert.ok(menu.children.includes(starterBtn));

      // Refresh removes focused line -> falls back cleanly to first remaining option
      ctrl.updatePorcelainMenu(trigger as never, [
        { value: "alpha", label: "alpha", onSelect: () => {} },
        { value: "my-fleet", label: "my-fleet", onSelect: () => {} },
      ]);
      assert.equal(dom.doc.activeElement, menu.children[0]);
    } finally {
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>)["window"];
      else (globalThis as Record<string, unknown>)["window"] = prevWin;
      dom.restore();
    }
  });

  it("positions global hover tooltips visibly without child-node flicker, flips above bottom controls, and distinguishes triage outside clicks", () => {
    // 1. Positioning: centers below top-bar controls, clamps horizontally, and flips above bottom controls
    const topPos = computeUiTooltipPosition(
      { left: 1230, top: 8, right: 1260, bottom: 36, width: 30, height: 28 },
      { width: 180, height: 26 },
      { width: 1280, height: 800 },
    );
    assert.equal(topPos.above, false);
    assert.equal(topPos.top, 42);
    assert.equal(topPos.left, 1092, "clamped inside right viewport edge with 8px margin");

    const bottomPos = computeUiTooltipPosition(
      { left: 1120, top: 762, right: 1148, bottom: 790, width: 28, height: 28 },
      { width: 150, height: 28 },
      { width: 1280, height: 800 },
    );
    assert.equal(bottomPos.above, true, "bottom-edge control flips tooltip above");
    assert.equal(bottomPos.top, 728);
    assert.equal(bottomPos.left, 1059);

    // 2. Outside-click triage dismissal boundary rules
    const makeClosest = (matched: string | null) =>
      ({
        closest: (sel: string) =>
          matched !== null && sel.split(",").some((s) => s.trim() === matched) ? {} : null,
      }) as never;
    assert.equal(shouldDismissTriageOutside(null), false);
    assert.equal(shouldDismissTriageOutside(makeClosest(null)), true, "blank canvas dismisses");
    assert.equal(shouldDismissTriageOutside(makeClosest("#triage-dock")), false);
    assert.equal(shouldDismissTriageOutside(makeClosest("#for-you-pill")), false);
    assert.equal(shouldDismissTriageOutside(makeClosest("#needs-pill")), false);
    assert.equal(shouldDismissTriageOutside(makeClosest("#link-confirm-sheet")), false);
    assert.equal(shouldDismissTriageOutside(makeClosest("#link-confirm-backdrop")), false);
    assert.equal(shouldDismissTriageOutside(makeClosest("#proposal-sheet")), false);
    assert.equal(shouldDismissTriageOutside(makeClosest("#proposal-backdrop")), false);

    // 3. wireGlobalTooltips lifecycle: adds .is-visible, ignores child pointerout, updates on live title change, restores on leave/click
    const dom = installFakeDom(["ui-tooltip"]);
    const g = globalThis as Record<string, unknown>;
    const prevWin = g["window"];
    const prevNode = g["Node"];
    const prevEl = g["Element"];
    const prevHtml = g["HTMLElement"];
    try {
      class StubNode {
        parentNode: StubNode | null = null;
        children: StubNode[] = [];
        contains(other: unknown): boolean {
          let cur = other as StubNode | null;
          while (cur !== null && cur !== undefined) {
            if (cur === this) return true;
            cur = cur.parentNode ?? null;
          }
          return false;
        }
      }
      class StubElement extends StubNode {
        attrs: Record<string, string> = {};
        dataset: Record<string, string | undefined> = {};
        rect = { left: 100, top: 10, right: 130, bottom: 38, width: 30, height: 28 };
        getAttribute(k: string) {
          return this.attrs[k] ?? null;
        }
        setAttribute(k: string, v: string) {
          this.attrs[k] = v;
        }
        removeAttribute(k: string) {
          delete this.attrs[k];
        }
        getBoundingClientRect() {
          return this.rect;
        }
        closest(sel: string): StubElement | null {
          const wantTitle = sel.includes("[title]");
          const wantTip = sel.includes("[data-ui-tip]");
          const wantExpanded = sel.includes('[aria-expanded="true"]');
          let cur: StubNode | null = this;
          while (cur !== null) {
            if (cur instanceof StubElement) {
              if (
                (wantTitle && cur.getAttribute("title") !== null) ||
                (wantTip && cur.dataset["uiTip"] !== undefined) ||
                (wantExpanded && cur.getAttribute("aria-expanded") === "true")
              ) {
                return cur;
              }
            }
            cur = cur.parentNode;
          }
          return null;
        }
      }
      class StubHtmlElement extends StubElement {}

      const docListeners: Record<string, ((e: Record<string, unknown>) => void)[]> = {};
      const winListeners: Record<string, ((e: Record<string, unknown>) => void)[]> = {};
      (dom.doc as unknown as Record<string, unknown>)["addEventListener"] = (
        ev: string,
        fn: (e: Record<string, unknown>) => void,
      ) => {
        const list = docListeners[ev] ?? [];
        list.push(fn);
        docListeners[ev] = list;
      };
      const tip = dom.el("ui-tooltip") as unknown as Record<string, unknown> & {
        hidden: boolean;
        textContent: string;
        style: Record<string, string>;
        classList: { contains: (c: string) => boolean };
      };
      tip.hidden = true;
      tip["getBoundingClientRect"] = () => ({ width: 160, height: 28 });

      g["Node"] = StubNode;
      g["Element"] = StubElement;
      g["HTMLElement"] = StubHtmlElement;
      g["window"] = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: (ev: string, fn: (e: Record<string, unknown>) => void) => {
          const list = winListeners[ev] ?? [];
          list.push(fn);
          winListeners[ev] = list;
        },
      };

      const ctrl = createPopoversController({
        page: {},
        el: dom.el as never,
        isOverlaySurface: false,
        saveNotifyPrefs: () => {},
        playNotificationChime: () => {},
        showLiveNudge: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        renderOverlay: () => {},
        renderSeatDrawer: () => {},
        setQuietMode: () => {},
      });
      ctrl.wireGlobalTooltips();

      const btn = new StubHtmlElement();
      btn.setAttribute("title", "Quiet mode (P0 alerts only)");
      const iconChild = new StubElement();
      iconChild.parentNode = btn;
      btn.children.push(iconChild);
      const canvasEl = new StubHtmlElement();

      const fireDoc = (ev: string, payload: Record<string, unknown>) => {
        for (const fn of docListeners[ev] ?? []) fn(payload);
      };

      // Touch pointerover stays silent
      fireDoc("pointerover", { pointerType: "touch", target: btn });
      assert.equal(tip.hidden, true);

      // Mouse pointerover onto child SVG icon shows tooltip with .is-visible and strips native title
      fireDoc("pointerover", { pointerType: "mouse", target: iconChild });
      assert.equal(tip.hidden, false);
      assert.equal(tip.classList.contains("is-visible"), true);
      assert.equal(tip.classList.contains("is-above"), false);
      assert.equal(tip.textContent, "Quiet mode (P0 alerts only)");
      assert.equal(btn.getAttribute("title"), null);
      assert.equal(btn.dataset["uiTip"], "Quiet mode (P0 alerts only)");

      // Moving from button edge onto child SVG inside same button must NOT dismiss tooltip
      fireDoc("pointerout", { target: btn, relatedTarget: iconChild });
      assert.equal(tip.hidden, false);
      assert.equal(tip.classList.contains("is-visible"), true);

      // Live re-render mutating title while hovered syncs tooltip text on next pointerover
      btn.setAttribute("title", "Quiet mode enabled");
      fireDoc("pointerover", { pointerType: "mouse", target: iconChild });
      assert.equal(tip.textContent, "Quiet mode enabled");

      // Leaving button to blank canvas hides tooltip and restores latest title
      fireDoc("pointerout", { target: btn, relatedTarget: canvasEl });
      assert.equal(tip.hidden, true);
      assert.equal(tip.classList.contains("is-visible"), false);
      assert.equal(btn.getAttribute("title"), "Quiet mode enabled");
      assert.equal(btn.dataset["uiTip"], undefined);

      // Bottom-edge button flips tooltip above with .is-above and pointerdown dismisses immediately
      const zoomBtn = new StubHtmlElement();
      zoomBtn.rect = { left: 1120, top: 764, right: 1148, bottom: 792, width: 28, height: 28 };
      zoomBtn.setAttribute("title", "Fit to viewport (F)");
      fireDoc("pointerover", { pointerType: "mouse", target: zoomBtn });
      assert.equal(tip.hidden, false);
      assert.equal(tip.classList.contains("is-visible"), true);
      assert.equal(tip.classList.contains("is-above"), true);
      assert.equal(tip.style["top"], "730px");

      fireDoc("pointerdown", { target: zoomBtn });
      assert.equal(tip.hidden, true);
      assert.equal(tip.classList.contains("is-visible"), false);
      assert.equal(zoomBtn.getAttribute("title"), "Fit to viewport (F)");

      // 4. Expanded controls (aria-expanded="true") hide active tooltips on open and stay silent on inner pointerover (#1094)
      const menuBtn = new StubHtmlElement();
      menuBtn.setAttribute("title", "Switch active line (my-fleet)");
      menuBtn.setAttribute("aria-expanded", "false");
      const menuLabel = new StubElement();
      menuLabel.parentNode = menuBtn;
      menuBtn.children.push(menuLabel);

      assert.equal(isExpandedControl(menuBtn as never), false);
      assert.equal(isExpandedControl(menuLabel as never), false);
      fireDoc("pointerover", { pointerType: "mouse", target: menuLabel });
      assert.equal(tip.hidden, false);
      assert.equal(tip.textContent, "Switch active line (my-fleet)");

      // Simulate opening menu via openPorcelainMenu (or any aria-expanded="true" panel)
      const fakeMenu = dom.doc.createElement("div") as unknown as FakeEl & {
        offsetWidth?: number;
        offsetHeight?: number;
      };
      fakeMenu.id = "ui-menu";
      fakeMenu.hidden = true;
      fakeMenu.offsetWidth = 220;
      fakeMenu.offsetHeight = 160;
      fakeMenu.getBoundingClientRect = () => ({ width: 220, height: 160, top: 40, left: 100 });
      const origGetById = dom.doc.getElementById;
      (dom.doc as unknown as { getElementById: (id: string) => unknown }).getElementById = (
        id: string,
      ) => (id === "ui-menu" ? fakeMenu : origGetById(id));

      ctrl.openPorcelainMenu(menuBtn as never, [
        { value: "my-fleet", label: "my-fleet", selected: true, onSelect: () => {} },
      ]);
      assert.equal(menuBtn.getAttribute("aria-expanded"), "true");
      assert.equal(isExpandedControl(menuBtn as never), true);
      assert.equal(isExpandedControl(menuLabel as never), true);
      assert.equal(tip.hidden, true, "opening menu must hide any visible tooltip immediately");

      // Moving pointer across the trigger and its child span while menu is open keeps tooltip hidden
      fireDoc("pointerover", { pointerType: "mouse", target: menuBtn });
      assert.equal(tip.hidden, true);
      fireDoc("pointerover", { pointerType: "mouse", target: menuLabel });
      assert.equal(tip.hidden, true);
      assert.equal(menuBtn.getAttribute("title"), null);

      // Closing menu clears aria-expanded, restores title, and re-enables hover tooltip
      ctrl.closePorcelainMenu();
      assert.equal(menuBtn.getAttribute("aria-expanded"), "false");
      assert.equal(menuBtn.getAttribute("title"), "Switch active line (my-fleet)");
      fireDoc("pointerover", { pointerType: "mouse", target: menuLabel });
      assert.equal(tip.hidden, false);
      assert.equal(tip.textContent, "Switch active line (my-fleet)");
      fireDoc("pointerout", { target: menuBtn, relatedTarget: canvasEl });
      assert.equal(tip.hidden, true);

      // Avatar popover also manages aria-expanded and hides active tooltip on open
      const avatarPop = dom.doc.createElement("div") as unknown as FakeEl & {
        offsetWidth?: number;
        offsetHeight?: number;
      };
      avatarPop.id = "avatar-popover";
      avatarPop.hidden = true;
      avatarPop.offsetWidth = 260;
      avatarPop.offsetHeight = 200;
      const historyPop = dom.doc.createElement("div") as unknown as FakeEl;
      historyPop.id = "history-popover";
      const historyBtn = dom.doc.createElement("button") as unknown as FakeEl;
      historyBtn.id = "history-toggle-btn";
      const notifyPop = dom.doc.createElement("div") as unknown as FakeEl;
      notifyPop.id = "notify-popover";
      const notifyBtn = dom.doc.createElement("button") as unknown as FakeEl;
      notifyBtn.id = "notify-toggle-btn";
      const bgPop = dom.doc.createElement("div") as unknown as FakeEl;
      bgPop.id = "bg-popover";
      const extraById = new Map<string, unknown>([
        ["ui-menu", fakeMenu],
        ["avatar-popover", avatarPop],
        ["history-popover", historyPop],
        ["history-toggle-btn", historyBtn],
        ["notify-popover", notifyPop],
        ["notify-toggle-btn", notifyBtn],
        ["bg-popover", bgPop],
      ]);
      const avCtrl = createPopoversController({
        page: { line: "my-fleet", snoozedUntil: new Map(), decisionHistory: [] },
        el: ((id: string) => extraById.get(id) ?? dom.el(id)) as never,
        isOverlaySurface: false,
        saveNotifyPrefs: () => {},
        playNotificationChime: () => {},
        showLiveNudge: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        renderOverlay: () => {},
        renderSeatDrawer: () => {},
        setQuietMode: () => {},
      });
      (dom.doc as unknown as { getElementById: (id: string) => unknown }).getElementById = (
        id: string,
      ) => extraById.get(id) ?? origGetById(id);

      const avTrigger = new StubHtmlElement();
      avTrigger.setAttribute("title", "Customize avatar");
      avCtrl.openAvatarPopover("orch", avTrigger as never);
      assert.equal(avTrigger.getAttribute("aria-expanded"), "true");
      avCtrl.closeAvatarPopover();
      assert.equal(avTrigger.getAttribute("aria-expanded"), "false");
    } finally {
      if (prevWin === undefined) delete g["window"];
      else g["window"] = prevWin;
      if (prevNode === undefined) delete g["Node"];
      else g["Node"] = prevNode;
      if (prevEl === undefined) delete g["Element"];
      else g["Element"] = prevEl;
      if (prevHtml === undefined) delete g["HTMLElement"];
      else g["HTMLElement"] = prevHtml;
      dom.restore();
    }
  });

  it("prunes stale overlay seenKeys and resolvedKeys once blockers leave active sets", () => {
    const seen = new Set(["l1|dev|question|Approve", "l1|ops|permission|Run"]);
    const resolved = new Set(["l1|ops|permission|Run", "l1|old|question|Gone"]);

    // While backend still reports "l1|ops|permission|Run" (optimistically hidden from visible blockers),
    // resolvedKeys keeps suppressing it, while seenKeys drops it so expiry/re-entry can re-nudge.
    pruneOverlayDedupeKeys(
      seen,
      resolved,
      new Set(["l1|dev|question|Approve"]),
      new Set(["l1|dev|question|Approve", "l1|ops|permission|Run"]),
    );
    assert.deepEqual([...seen], ["l1|dev|question|Approve"]);
    assert.deepEqual([...resolved], ["l1|ops|permission|Run"]);

    // Once backend clears both blockers, both sets prune so identical future prompts trigger a fresh bead.
    pruneOverlayDedupeKeys(seen, resolved, new Set(), new Set());
    assert.equal(seen.size, 0);
    assert.equal(resolved.size, 0);
  });

  it("guards showOverlaySurface/hideOverlaySurface against same-frame rAF races and cancels active WAAPI animations", () => {
    const dom = installFakeDom(["test-surface", "test-backdrop"]);
    const g = globalThis as Record<string, unknown>;
    const origRaf = g["requestAnimationFrame"];
    const origCancel = g["cancelAnimationFrame"];
    const origWin = g["window"];
    try {
      const queued = new Map<number, (ts: number) => void>();
      let nextId = 1;
      g["requestAnimationFrame"] = (cb: (ts: number) => void) => {
        const id = nextId++;
        queued.set(id, cb);
        return id;
      };
      g["cancelAnimationFrame"] = (id: number) => {
        queued.delete(id);
      };
      g["window"] = {
        matchMedia: () => ({ matches: true }),
        setTimeout,
        clearTimeout,
      };

      const surface = dom.el("test-surface");
      const backdrop = dom.el("test-backdrop");
      surface.hidden = true;
      backdrop.hidden = true;
      let cancelledAnims = 0;
      (surface as unknown as { getAnimations: () => Array<{ cancel: () => void }> }).getAnimations =
        () => [
          {
            cancel: () => {
              cancelledAnims++;
            },
          },
        ];

      showOverlaySurface(surface as never, backdrop as never);
      assert.equal(surface.hidden, false);
      assert.equal(queued.size, 1);
      assert.equal(cancelledAnims, 1);

      // Immediate same-frame close cancels pending rAF and hides surface cleanly
      hideOverlaySurface(surface as never, backdrop as never, { immediate: true });
      assert.equal(queued.size, 0);
      assert.equal(surface.hidden, true);
      assert.equal(surface.classList.contains("is-open"), false);
      assert.equal(cancelledAnims, 2);

      // Even if surface.hidden becomes true directly before rAF fires, callback must not add .is-open
      showOverlaySurface(surface as never, backdrop as never);
      surface.hidden = true;
      for (const cb of queued.values()) cb(16);
      assert.equal(surface.classList.contains("is-open"), false);
    } finally {
      g["requestAnimationFrame"] = origRaf;
      g["cancelAnimationFrame"] = origCancel;
      g["window"] = origWin;
      dom.restore();
    }
  });

  it("flushes layout before rAF in showOverlaySurface, runs onHidden only after hide completes, and defines center-outward panel animations", () => {
    const dom = installFakeDom(["test-surface", "test-backdrop"]);
    const g = globalThis as Record<string, unknown>;
    const origRaf = g["requestAnimationFrame"];
    const origCancel = g["cancelAnimationFrame"];
    const origWin = g["window"];
    try {
      const events: string[] = [];
      const timers = new Map<number, () => void>();
      let nextTimerId = 1;
      g["requestAnimationFrame"] = (cb: (ts: number) => void) => {
        events.push("raf-scheduled");
        cb(16);
        return 1;
      };
      g["cancelAnimationFrame"] = () => {};
      g["window"] = {
        matchMedia: () => ({ matches: false }),
        setTimeout: (fn: () => void) => {
          const id = nextTimerId++;
          timers.set(id, fn);
          return id;
        },
        clearTimeout: (id: number) => {
          timers.delete(id);
        },
      };

      const surface = dom.el("test-surface");
      const backdrop = dom.el("test-backdrop");
      surface.hidden = true;
      backdrop.hidden = true;
      Object.defineProperty(surface, "offsetWidth", {
        configurable: true,
        get() {
          events.push(
            `surface-flush:hidden=${String(surface.hidden)},open=${String(surface.classList.contains("is-open"))}`,
          );
          return 520;
        },
      });
      Object.defineProperty(backdrop, "offsetWidth", {
        configurable: true,
        get() {
          events.push(`backdrop-flush:hidden=${String(backdrop.hidden)}`);
          return 1280;
        },
      });

      showOverlaySurface(surface as never, backdrop as never);
      assert.deepEqual(events, [
        "surface-flush:hidden=false,open=false",
        "backdrop-flush:hidden=false",
        "raf-scheduled",
      ]);
      assert.equal(surface.classList.contains("is-open"), true);

      // Closing schedules hide timer and defers onHidden until hidden; reopening cancels stale onHidden.
      let hiddenCalls = 0;
      hideOverlaySurface(surface as never, backdrop as never, {
        onHidden: () => {
          hiddenCalls++;
        },
      });
      assert.equal(surface.hidden, false);
      assert.equal(hiddenCalls, 0);
      assert.equal(timers.size, 1);

      showOverlaySurface(surface as never, backdrop as never);
      assert.equal(timers.size, 0, "reopening cancels pending close timer");
      assert.equal(hiddenCalls, 0);

      // Normal close runs onHidden once the transition delay finishes.
      hideOverlaySurface(surface as never, backdrop as never, {
        onHidden: () => {
          hiddenCalls++;
        },
      });
      assert.equal(timers.size, 1);
      for (const fn of [...timers.values()]) fn();
      assert.equal(surface.hidden, true);
      assert.equal(backdrop.hidden, true);
      assert.equal(hiddenCalls, 1);

      const css = readFileSync(new URL("app.css", PAGE), "utf8");
      assert.equal(
        css.includes("lnDropIn"),
        false,
        "no dead @keyframes reference on history popover",
      );
      assert.ok(css.includes("@keyframes stackCollapse"));
      assert.ok(css.includes(".proposal-sheet.is-open"));
      assert.ok(css.includes(".seat-form-sheet.is-closing"));
      assert.ok(css.includes("transform-origin: center center;"));
      assert.ok(css.includes("transform-origin: top center;"));
      assert.ok(css.includes("scaleX("));
    } finally {
      g["requestAnimationFrame"] = origRaf;
      g["cancelAnimationFrame"] = origCancel;
      g["window"] = origWin;
      dom.restore();
    }
  });

  it("explains all 7 spec reply_blocked reasons, run-log socket_failed causes, and unknown reasons (#704)", () => {
    assert.equal(describeReplyBlocked(null), null);
    assert.equal(describeReplyBlocked(""), null);

    const declared = describeReplyBlocked("declared", { cause: "stale EACCES" });
    assert.ok(declared !== null);
    assert.equal(declared.receives, true);
    assert.equal(declared.passesByItself, false);
    assert.equal(declared.badge, "Receives only");
    assert.ok(declared.fullText.includes('start.options.batolin_socket is set to "deny"'));
    assert.ok(declared.fullText.includes("Remove start.options.batolin_socket from config.json"));
    assert.equal(
      declared.fullText.includes("stale EACCES"),
      false,
      "run-log cause applies strictly to socket_failed",
    );

    const collabs = describeReplyBlocked("collaborators");
    assert.ok(collabs !== null);
    assert.equal(collabs.badge, "Receives only");
    assert.ok(collabs.fullText.includes("other people take part in its line"));
    assert.ok(collabs.fullText.includes("It can answer again by itself once they have all left."));
    assert.ok(collabs.fullText.includes('set start.options.batolin_socket to "allow"'));

    const pending = describeReplyBlocked("line_pending");
    assert.ok(pending !== null);
    assert.equal(pending.passesByItself, true);
    assert.equal(pending.badge, "Answer pending");
    assert.ok(pending.fullText.includes("cannot answer yet"));

    const platform = describeReplyBlocked("platform");
    assert.ok(platform !== null);
    assert.ok(platform.fullText.includes("macOS only so far"));
    assert.ok(platform.fullText.includes("danger-full-access"));

    const sockPath = describeReplyBlocked("socket_path");
    assert.ok(sockPath !== null);
    assert.ok(sockPath.fullText.includes("BATOLIN_HOME"));

    const sockFailed = describeReplyBlocked("socket_failed", { cause: "EPERM: chmod socket" });
    assert.ok(sockFailed !== null);
    assert.ok(sockFailed.fullText.includes("(EPERM: chmod socket)"));
    assert.ok(sockFailed.fullText.includes("next started"));

    const noTool = describeReplyBlocked("no_tool");
    assert.ok(noTool !== null);
    assert.equal(noTool.receives, false);
    assert.equal(noTool.badge, "Cannot answer");
    assert.ok(noTool.fullText.includes("Standard mode"));
    assert.ok(noTool.fullText.includes("3 minutes"));

    const unknown = describeReplyBlocked("future_sandbox_gate");
    assert.ok(unknown !== null);
    assert.equal(unknown.badge, "Cannot answer");
    assert.ok(unknown.fullText.includes("future_sandbox_gate"));
  });

  it("derives account env, host lists, sandbox modes, and seatRow fields strictly from declarations", () => {
    const adapters = [
      {
        host: "codex",
        accounts: "config_dir",
        account_env: ["CODEX_HOME"],
        permission_modes: ["read-only", "workspace-write", "danger-full-access"],
        sandbox_write_modes: ["workspace-write"],
        seat_socket_modes: ["read-only", "workspace-write"],
        default_permission_mode: "read-only",
        open_command: null,
        attach_command: null,
        transcript: true,
        start_options: ["model", "batolin_socket"],
      },
      {
        host: "acp-single",
        accounts: "single",
        account_env: [],
        permission_modes: ["read-only"],
        open_command: null,
        attach_command: null,
        transcript: false,
      },
      {
        host: "acp-dir",
        accounts: "config_dir",
        account_env: ["ACP_HOME"],
        permission_modes: ["read-only"],
        open_command: ["acp", "open", "{session_id}"],
        attach_command: null,
        transcript: false,
      },
    ];

    assert.equal(findAdapterDeclaration("acp-dir", adapters)?.transcript, false);
    assert.equal(isSingleAccountHost("acp-single", adapters), true);
    assert.equal(isSingleAccountHost("codex", adapters), false);
    assert.deepEqual(accountEnvPayload("codex", "/Users/a/.codex", adapters), {
      host: "codex",
      env: { CODEX_HOME: "/Users/a/.codex" },
    });
    assert.deepEqual(accountEnvPayload("codex", "/Users/a/.codex", []), {
      host: "codex",
      env: { CODEX_HOME: "/Users/a/.codex" },
    });
    assert.deepEqual(accountEnvPayload("acp-dir", "/Users/a/.acp", adapters), {
      host: "acp-dir",
      env: { ACP_HOME: "/Users/a/.acp" },
    });
    assert.deepEqual(accountEnvPayload("acp-single", "/ignored", adapters), {
      host: "acp-single",
      env: {},
    });

    const hostOpts = collectAccountHostOptions({ adapters }, [{ host: "mystery-host" }]);
    assert.ok(hostOpts.includes("codex"));
    assert.ok(hostOpts.includes("acp-single"));
    assert.ok(hostOpts.includes("acp-dir"));
    assert.ok(hostOpts.includes("mystery-host"));

    // Never guesses a sandbox mode when unreported
    assert.equal(
      resolveSeatSandbox(
        { seat: "cx", host: "codex", state: "idle" },
        { line: "default", adapters },
      ),
      null,
    );
    // Reads explicit permission_mode on state object
    for (const mode of ["read-only", "workspace-write", "danger-full-access"]) {
      assert.deepEqual(
        resolveSeatSandbox({ seat: "cx", host: "codex", permission_mode: mode }, { adapters }),
        { mode, isSandbox: true },
      );
    }
    // Wildcard matching uses `names` (registered under the wildcard) and requires `host === w.kind`,
    // never guessing by prefix: an independently declared `w-main` ("danger-full-access" in config,
    // whose SeatStatus carries no permission_mode) must NOT be misreported as wildcard `w-`'s "read-only".
    const codexWildcard = {
      line: "ops",
      prefix: "w-",
      kind: "codex",
      permission_mode: "read-only",
      names: ["w-1", "w-2"],
    };
    assert.deepEqual(
      resolveSeatSandbox(
        { seat: "w-1", host: "codex" },
        { line: "ops", adapters, wildcardSeats: [codexWildcard] },
      ),
      { mode: "read-only", isSandbox: true },
    );
    assert.equal(
      resolveSeatSandbox(
        { seat: "w-main", host: "codex" },
        { line: "ops", adapters, wildcardSeats: [codexWildcard] },
      ),
      null,
      "independently declared w-main must never inherit wildcard w-'s read-only mode by prefix",
    );
    assert.deepEqual(
      resolveSeatSandbox(
        { seat: "w-main", host: "codex", permission_mode: "danger-full-access" },
        { line: "ops", adapters, wildcardSeats: [codexWildcard] },
      ),
      { mode: "danger-full-access", isSandbox: true },
    );
    assert.equal(
      resolveSeatSandbox(
        { seat: "w-1", host: "claude-code" },
        { line: "ops", adapters, wildcardSeats: [codexWildcard] },
      ),
      null,
      "wildcard mode applies only when the seat's host matches the wildcard's kind",
    );
    assert.deepEqual(
      resolveSeatSandbox(
        { seat: "worker-3", host: "codex" },
        {
          line: "scale",
          adapters,
          wildcardSeats: [
            {
              line: "scale",
              prefix: "worker-",
              kind: "codex",
              permission_mode: null,
              names: ["worker-3"],
            },
          ],
        },
      ),
      { mode: "read-only", isSandbox: true },
    );

    const row = seatRow(
      {
        seat: "cx",
        state: "idle",
        host: "codex",
        permission_mode: "workspace-write",
        reply_blocked: "collaborators",
        instance: "1.1",
        undelivered: 0,
        unconfirmed: 0,
        usage: [],
        waiting_for: null,
        launcher: null,
        open: { argv: ["codex", "resume", "thr_1"], env: { CODEX_HOME: "/tmp/cx" } },
      } as never,
      { line: "team", adapters },
    );
    const cells = Object.fromEntries(row.cells);
    assert.equal(cells["sandbox"], "workspace-write");
    assert.ok(cells["reply"]?.includes("other people take part in its line"));
    assert.equal(cells["open"], "CODEX_HOME=/tmp/cx codex resume thr_1");
  });

  describe("0058 line name, description, and pending indicator (#736)", () => {
    it("validates line title/about identically to protocol describeProblem and keeps <line> paired across switcher, header, and islands", () => {
      const samples: Array<["title" | "about", string]> = [
        ["title", "Release Crew"],
        ["title", "🙂 فارسی\u200cمتن\ufe0f"],
        ["title", ""],
        ["title", "   \u2800 "],
        ["title", "a".repeat(65)],
        ["title", "bad\nnewline"],
        ["title", "bidi\u202eoverride"],
        ["about", "Coordinates release candidates, QA checks, and changelog drafts."],
        ["about", "x".repeat(501)],
      ];
      for (const [what, val] of samples) {
        const protoProb = describeProblem(what, val);
        const pageProb = validateLineDescriptionField(what, val);
        if (protoProb?.endsWith("is empty: null takes it away")) {
          assert.equal(pageProb, "Write something, or leave it empty to clear it.");
        } else {
          assert.equal(pageProb, protoProb, `mismatch on ${what}: ${JSON.stringify(val)}`);
        }
      }

      assert.equal(LINE_PENDING_NOTE, "Not on the hub yet: other computers do not see them.");
      assert.equal(classifyLineRole({ source: "view" }), "collaborator");
      assert.equal(classifyLineRole({ view: "collaborator" }), "collaborator");
      assert.equal(classifyLineRole({ source: "cloud" }), "owner");
      assert.equal(classifyLineRole({ source: "file" }), "owner");
      assert.equal(classifyLineRole({ source: "default" }), "owner");
      assert.equal(classifyLineRole({ source: "invalid" }), "unknown");
      assert.equal(classifyLineRole({ source: "stale" }), "unknown");
      assert.equal(classifyLineRole(null), "unknown");

      const meta = normalizeLineMeta({
        line: "team",
        title: "Core Platform",
        about: "Shared backend and schema line.",
        pending: true,
      });
      assert.equal(formatLineHeading("team", meta), '"Core Platform" (team)');
      assert.equal(
        formatLineHeading("team", { ...meta, title: "A".repeat(40) }, { maxTitleChars: 12 }),
        `"${"A".repeat(12)}…" (team)`,
      );
      // Anti-spoofing: quoted() escapes embedded quotes so a line title cannot pass for another line
      assert.equal(
        formatLineHeading("team", normalizeLineMeta({ line: "team", title: 'x" (prod)' })),
        '"x\\" (prod)" (team)',
      );
      assert.equal(formatLineHeading("team", normalizeLineMeta({ line: "team" })), "team");
    });

    it("handles partial line.describe writes, read-error Try again without Save, collaborator read-only bar/attribution, and refusal errors", async () => {
      const dom = installFakeDom([
        "line-about-bar",
        "line-describe-backdrop",
        "line-describe-sheet",
      ]);
      try {
        const asks: Array<{ op: string; line?: string | null; params?: Record<string, unknown> }> =
          [];
        let readFailure: { code: string; message: string } | null = null;
        let writeFailure: { code: string; message: string } | null = {
          code: "not_allowed",
          message: "only the line owner's devices can change its name and description",
        };
        let rulesSource: string | null = "invalid";
        const stored = {
          title: "Release Ops" as string | null,
          about: 'Release "train" coordination.' as string | null,
          pending: true,
        };
        const page: Record<string, unknown> = {
          line: "team-line",
          lineMeta: new Map(),
          lineRoles: new Map(),
        };

        // 1. Collaborator bar omits Edit and attributes words ("from the line's owner") with quoted()
        let editClickedFor: string | null = null;
        renderLineAboutBar(
          dom.el("line-about-bar") as never,
          "team-line",
          normalizeLineMeta({ line: "team-line", ...stored }),
          (ln) => {
            editClickedFor = ln;
          },
          { role: "collaborator" },
        );
        const collabBarText = dom
          .findAll(dom.el("line-about-bar"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(collabBarText.includes("from the line's owner"));
        assert.ok(collabBarText.includes('"Release \\"train\\" coordination."'));
        assert.equal(
          dom.findAll(dom.el("line-about-bar"), (n) => n.id === "line-about-edit-btn").length,
          0,
          "collaborator must not see Edit button in #line-about-bar",
        );

        // 2. Owner bar renders Edit button and pending note
        renderLineAboutBar(
          dom.el("line-about-bar") as never,
          "team-line",
          normalizeLineMeta({ line: "team-line", ...stored }),
          (ln) => {
            editClickedFor = ln;
          },
          { role: "owner" },
        );
        assert.equal(dom.el("line-about-bar").hidden, false);
        const barText = dom
          .findAll(dom.el("line-about-bar"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(barText.includes('"Release Ops" (team-line)'));
        assert.ok(barText.includes(LINE_PENDING_NOTE));
        const barEditBtn = dom.findAll(
          dom.el("line-about-bar"),
          (n) => n.id === "line-about-edit-btn",
        )[0];
        await barEditBtn?.dispatch("click");
        assert.equal(editClickedFor, "team-line");

        const receipts: string[] = [];
        const ctrl = createLineDescribeController({
          page,
          ask: (async (op: string, params?: Record<string, unknown>, line?: string | null) => {
            asks.push({
              op,
              ...(line !== undefined ? { line } : {}),
              ...(params ? { params } : {}),
            });
            if (op === "rules.show") {
              return rulesSource === null
                ? { ok: false as const, error: { code: "offline", message: "offline" } }
                : { ok: true as const, result: { line: line ?? "team-line", source: rulesSource } };
            }
            if (op === "line.describe") {
              if (params && ("title" in params || "about" in params)) {
                if (writeFailure !== null) {
                  return { ok: false as const, error: writeFailure };
                }
                if ("title" in params) {
                  stored.title = (params["title"] as string | null) ?? null;
                }
                if ("about" in params) {
                  stored.about = (params["about"] as string | null) ?? null;
                }
                stored.pending = false;
              } else if (readFailure !== null) {
                return { ok: false as const, error: readFailure };
              }
              return {
                ok: true as const,
                result: { ...stored, by: "alice", at: "2026-12-25T10:00:00Z" },
              };
            }
            return { ok: true as const, result: {} };
          }) as never,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          showReceipt: (msg) => {
            receipts.push(msg);
          },
        });

        // 3. Failed line.describe read shows error + "Try again", with NO "Save" button and NO inputs
        readFailure = { code: "offline", message: "not connected to the hub" };
        await ctrl.openLineDescribeSheet("team-line");
        await flush();
        assert.equal(
          dom.findAll(dom.el("line-describe-sheet"), (n) => n.id === "ld-save-btn").length,
          0,
          "must not show Save when reading line.describe failed",
        );
        assert.equal(
          dom.findAll(dom.el("line-describe-sheet"), (n) => n.id === "ld-title-input").length,
          0,
          "must not open empty saveable inputs when reading failed",
        );
        const retryBtn = dom.findAll(
          dom.el("line-describe-sheet"),
          (n) => n.id === "ld-retry-btn",
        )[0];
        assert.equal(retryBtn?.textContent, "Try again");

        // Recovering via "Try again" when ownership is unknown ("invalid") shows LINE_OWNER_ONLY_NOTICE in form
        readFailure = null;
        await retryBtn?.dispatch("click");
        await flush();
        const sheetText = dom
          .findAll(dom.el("line-describe-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(sheetText.includes(LINE_VISIBILITY_NOTICE));
        assert.ok(
          sheetText.includes(LINE_OWNER_ONLY_NOTICE),
          "when the page cannot tell ownership, the form must state 'Only the line's owner can change these.'",
        );
        assert.ok(sheetText.includes(LINE_PENDING_NOTE));

        const titleInp = dom.findAll(
          dom.el("line-describe-sheet"),
          (n) => n.id === "ld-title-input",
        )[0];
        const aboutInp = dom.findAll(
          dom.el("line-describe-sheet"),
          (n) => n.id === "ld-about-input",
        )[0];
        const form = dom.findAll(dom.el("line-describe-sheet"), (n) => n.id === "ld-form")[0];
        assert.ok(titleInp && aboutInp && form);

        // 4. Blank whitespace-only input uses plain page wording
        titleInp.value = "   ";
        await titleInp.dispatch("input");
        await form.dispatch("submit");
        await flush();
        const errEl = dom.findAll(dom.el("line-describe-sheet"), (n) => n.id === "ld-error")[0];
        assert.equal(errEl?.textContent, "Write something, or leave it empty to clear it.");

        // 5. Collaborator / non-owner refusal surfaces verbatim error without closing sheet
        titleInp.value = "Updated Team";
        await titleInp.dispatch("input");
        await form.dispatch("submit");
        await flush();
        assert.equal(ctrl.isLineDescribeOpen(), true);
        assert.equal(
          errEl?.textContent,
          "only the line owner's devices can change its name and description",
        );

        // 6. Offline refusal surfaces verbatim error
        writeFailure = { code: "offline", message: "not connected to the hub" };
        await form.dispatch("submit");
        await flush();
        assert.equal(errEl?.textContent, "not connected to the hub");

        // 7. Partial write: concurrent change to `about` on another computer while form is open is NOT overwritten when only `title` was edited
        writeFailure = null;
        stored.about = "Changed on another computer meanwhile.";
        await form.dispatch("submit");
        await flush();
        assert.equal(ctrl.isLineDescribeOpen(), false);
        const writeCalls = asks.filter(
          (a) =>
            a.op === "line.describe" && a.params && ("title" in a.params || "about" in a.params),
        );
        assert.deepEqual(writeCalls[writeCalls.length - 1]?.params, {
          line: "team-line",
          title: "Updated Team",
        });
        assert.equal(stored.about, "Changed on another computer meanwhile.");
        assert.ok(receipts.some((r) => r.includes("team-line")));

        // 8. Known collaborator (`rules.show` `source: "view"`) renders read-only sheet with no Save
        rulesSource = "view";
        await ctrl.openLineDescribeSheet("team-line");
        await flush();
        assert.equal(
          dom.findAll(dom.el("line-describe-sheet"), (n) => n.id === "ld-save-btn").length,
          0,
          "collaborator must never be offered Save",
        );
        const collabSheetText = dom
          .findAll(dom.el("line-describe-sheet"), () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.ok(collabSheetText.includes(LINE_OWNER_ONLY_NOTICE));
      } finally {
        dom.restore();
      }
    });
  });

  describe("#729 and #742 follow-ups: backfill race, app.js seat eviction, per-line thread cache, and cross-line New message outcome refresh", () => {
    it("reconciles status.get immediately without waiting for log.query and preserves seats added meanwhile by the live stream", async () => {
      const allLines = new Map<string, LineSnapshot>();
      const snap = ensureLineSnapshot(allLines, "my-fleet");
      snap.objects.set("orch", { seat: "orch", state: "idle", instance: { pid: 1 } });
      snap.objects.set("stale-seat", { seat: "stale-seat", state: "stopped", instance: null });

      const activeObjects = new Map<string, Record<string, unknown>>([
        ["orch", { seat: "orch", state: "idle", instance: { pid: 1 } }],
        ["stale-seat", { seat: "stale-seat", state: "stopped", instance: null }],
      ]);
      const pageState = {
        line: "my-fleet" as string | null,
        backfillDone: false,
        messages: snap.messages,
        status: { objects: activeObjects },
        threads: new Map(),
        closedThreads: new Set<string>(),
        allLines,
        activeThreadCacheKey: "",
      };

      let resolveStatus!: (val: unknown) => void;
      let resolveLog!: (val: unknown) => void;
      const statusPromise = new Promise((r) => {
        resolveStatus = r;
      });
      const logPromise = new Promise((r) => {
        resolveLog = r;
      });
      const ingested: Record<string, unknown>[] = [];
      let drawCalls = 0;

      const backfillTask = backfillLineState(
        {
          page: pageState,
          ask: (async (op: string) => {
            if (op === "status.get") return statusPromise;
            if (op === "log.query") return logPromise;
            return { ok: true, result: {} };
          }) as never,
          ingestLogRecord: (rec) => {
            ingested.push(rec);
          },
          draw: () => {
            drawCalls += 1;
          },
        },
        "my-fleet",
      );

      // Live stream (`board.follow`) adds `live-during-status` and updates an existing seat while `status.get` is in flight.
      applyLiveBoardStatus(pageState, "my-fleet", {
        seat: "live-during-status",
        state: "working",
        instance: { pid: 22 },
      });
      applyLiveBoardStatus(pageState, "my-fleet", {
        seat: "live-updated",
        state: "unknown",
        instance: "inst-live",
      });

      // `status.get` answers (omitting `stale-seat`, predating `live-during-status`, and carrying an older `live-updated` state), while `log.query` is still pending.
      resolveStatus({
        ok: true,
        result: [
          { seat: "orch", state: "working", instance: { pid: 1 } },
          { seat: "live-updated", state: "idle", instance: null },
        ],
      });
      await new Promise((r) => setTimeout(r, 0));

      assert.equal(pageState.backfillDone, false, "log.query is still in flight");
      assert.equal(drawCalls, 1, "reconciles and draws as soon as status.get answers");
      assert.equal(snap.objects.has("stale-seat"), false, "removes pre-existing absent seat");
      assert.equal(
        activeObjects.has("stale-seat"),
        false,
        "removes pre-existing absent seat on active line",
      );
      assert.equal(snap.objects.get("orch")?.["state"], "working");
      assert.equal(activeObjects.get("orch")?.["state"], "working");
      assert.equal(
        snap.objects.get("live-updated")?.["state"],
        "unknown",
        "does not clobber newer live status event with older in-flight status.get reply",
      );
      assert.equal(activeObjects.get("live-updated")?.["instance"], "inst-live");
      assert.equal(
        snap.objects.has("live-during-status"),
        true,
        "preserves seat added by live stream while status.get was in flight",
      );
      assert.equal(
        activeObjects.has("live-during-status"),
        true,
        "preserves live-stream seat in active status.objects while status.get was in flight",
      );

      // Another live-stream seat arrives while `log.query` is still pending.
      applyLiveBoardStatus(pageState, "my-fleet", {
        seat: "live-during-log",
        state: "idle",
        instance: { pid: 33 },
      });

      resolveLog({
        ok: true,
        result: { events: [{ type: "state", seat: "orch", reason: "working" }], next: null },
      });
      await backfillTask;

      assert.equal(pageState.backfillDone, true);
      assert.equal(ingested.length, 1);
      assert.equal(snap.objects.has("live-during-status"), true);
      assert.equal(snap.objects.has("live-during-log"), true);
      assert.equal(activeObjects.has("live-during-status"), true);
      assert.equal(activeObjects.has("live-during-log"), true);
    });

    it("exercises app.js createAppSeatFormOptions onSeatRemoved directly so removing evictRemovedSeat fails unit tests", async () => {
      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        const allLines = new Map<string, LineSnapshot>();
        const fleetSnap = ensureLineSnapshot(allLines, "my-fleet");
        fleetSnap.objects.set("orch", { seat: "orch", state: "idle", instance: { pid: 1 } });
        fleetSnap.objects.set("e2e-qa", { seat: "e2e-qa", state: "stopped", instance: null });
        const otherSnap = ensureLineSnapshot(allLines, "other-line");
        otherSnap.objects.set("helper", { seat: "helper", state: "stopped", instance: null });

        const activeObjects = new Map<string, Record<string, unknown>>([
          ["orch", { seat: "orch", state: "idle", instance: { pid: 1 } }],
          ["e2e-qa", { seat: "e2e-qa", state: "stopped", instance: null }],
        ]);
        const selectedNodes = new Set<string>(["e2e-qa", "orch"]);
        const pageState = {
          line: "my-fleet" as string | null,
          lineOrder: ["my-fleet", "other-line"],
          queueSeat: "e2e-qa" as string | null,
          queueLine: "my-fleet" as string | null,
          status: { objects: activeObjects },
          allLines,
          selectedNodes,
        };

        let staysReply = false;
        let drawerClosedCount = 0;
        const backfilledLines: string[] = [];
        let drawCount = 0;

        const ctrl = createSeatFormController(
          createAppSeatFormOptions({
            page: pageState,
            ask: (async (op: string) => {
              if (op === "seat.remove") {
                return {
                  ok: true,
                  result: {
                    changed: true,
                    running: staysReply ? "working" : null,
                    queued: 0,
                    stays: staysReply,
                    session: null,
                    drops_at: null,
                    sha256: "rm-app-direct",
                  },
                };
              }
              return { ok: true, result: {} };
            }) as never,
            captureFocusTarget: () => null,
            restoreFocusTarget: () => {},
            copyText: () => {},
            showReceipt: () => {},
            loadLines: async () => {},
            selectLine: () => {},
            backfillLine: (ln) => {
              backfilledLines.push(ln);
            },
            openSeatDrawer: () => {},
            closeDrawer: () => {
              drawerClosedCount += 1;
              pageState.queueSeat = null;
            },
            draw: () => {
              drawCount += 1;
            },
          }) as never,
        );

        // 1. stays === true keeps undeclared live seat in place while closing matching drawer
        staysReply = true;
        await ctrl.openRemoveSeatSheet("e2e-qa", "my-fleet");
        dom
          .findAll(dom.el("seat-form-sheet"), (n) => n.id === "sf-confirm-remove-btn")[0]
          ?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(drawerClosedCount, 1);
        assert.equal(fleetSnap.objects.has("e2e-qa"), true);
        assert.equal(activeObjects.has("e2e-qa"), true);

        // 2. stays === false evicts seat via app.js's real onSeatRemoved wiring
        staysReply = false;
        const prevRev = fleetSnap.objRev;
        await ctrl.openRemoveSeatSheet("e2e-qa", "my-fleet");
        dom
          .findAll(dom.el("seat-form-sheet"), (n) => n.id === "sf-confirm-remove-btn")[0]
          ?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(fleetSnap.objects.has("e2e-qa"), false);
        assert.equal(activeObjects.has("e2e-qa"), false);
        assert.equal(selectedNodes.has("e2e-qa"), false);
        assert.equal(selectedNodes.has("orch"), true);
        assert.ok(fleetSnap.objRev > prevRev, "bumps line object revision on eviction");
        assert.ok(drawCount >= 2);

        // 3. Removing a seat on a non-active line also evicts from allLines and schedules backfillLine(other-line)
        backfilledLines.length = 0;
        await ctrl.openRemoveSeatSheet("helper", "other-line");
        dom
          .findAll(dom.el("seat-form-sheet"), (n) => n.id === "sf-confirm-remove-btn")[0]
          ?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(otherSnap.objects.has("helper"), false);
        assert.deepEqual(backfilledLines, ["other-line", "my-fleet"]);
      } finally {
        dom.restore();
      }
    });

    it("ranks active-line and urgent seats first in #cmd-palette, matches lines too, and wraps keyboard selection cleanly", () => {
      assert.equal(nextPaletteIndex(0, 1, 0), -1);
      assert.equal(nextPaletteIndex(0, 1, 3), 1);
      assert.equal(nextPaletteIndex(2, 1, 3), 0);
      assert.equal(nextPaletteIndex(0, -1, 3), 2);
      assert.equal(nextPaletteIndex(-1, 1, 3), 1);

      const snaps = [
        {
          line: "other-line",
          objects: new Map<string, Record<string, unknown>>([
            [
              "zeta",
              {
                seat: "zeta",
                instance: "i0",
                state: "failed",
                host: "claude-code",
                attach: { argv: ["x"] },
              },
            ],
            ["github-src", { source: "github-src", state: "ok" }],
          ]),
        },
        {
          line: "agentx",
          objects: new Map<string, Record<string, unknown>>([
            [
              "idle-seat",
              { seat: "idle-seat", instance: "i1", state: "idle", host: "claude-code" },
            ],
            [
              "blocked-seat",
              {
                seat: "blocked-seat",
                instance: "i2",
                state: "blocked",
                host: "claude-code",
                attach: { argv: ["claude"] },
              },
            ],
            [
              "stopped-seat",
              { seat: "stopped-seat", instance: "i3", state: "stopped", host: "codex" },
            ],
          ]),
        },
      ];
      const lineMeta = new Map([
        ["agentx", { line: "agentx", title: "AgentX Core", about: "Main fleet" }],
        ["other-line", { line: "other-line", title: "QA Lab", about: "Benchmarks" }],
      ]);

      const initial = buildPaletteEntries({
        snaps,
        lineOrder: ["agentx", "other-line"],
        activeLine: "agentx",
        currentLine: "other-line",
        lineMeta: lineMeta as never,
        localDevice: "mac",
        adapters: [
          { host: "claude-code", attach_command: ["claude"] },
          { host: "codex", attach_command: null },
        ],
        query: "",
      });
      assert.deepEqual(
        initial.seats.map((s) => `${s.line}:${s.seat}`),
        ["agentx:blocked-seat", "agentx:idle-seat", "agentx:stopped-seat", "other-line:zeta"],
        "active line seats rank first, ordered by urgency before other lines",
      );
      assert.equal(initial.seats[0]?.canAttach, true);
      assert.equal(initial.seats[2]?.canAttach, false, "codex without attach stays non-attachable");
      assert.deepEqual(
        initial.lines.map((l) => ({
          line: l.line,
          isViewing: l.isViewing,
          isCurrent: l.isCurrent,
        })),
        [
          { line: "other-line", isViewing: false, isCurrent: true },
          { line: "agentx", isViewing: true, isCurrent: false },
        ],
        "when viewed line differs from default line, only page.current is marked current and page.line is marked viewing",
      );
      assert.equal(
        initial.lines.filter((l) => l.isCurrent).length,
        1,
        "never marks two lines as current",
      );

      // Default line button explicitly names the line (including when the line is named `default`)
      assert.deepEqual(formatPaletteDefaultLineButton("default", "other-line"), {
        text: "Make default the default line",
        disabled: false,
        title: "Commands without a line in your terminal act on this one",
      });
      assert.deepEqual(formatPaletteDefaultLineButton("default", "default"), {
        text: "default is the default line",
        disabled: true,
        title: "Commands without a line in your terminal act on this one",
      });
      assert.deepEqual(formatPaletteDefaultLineButton("agentx", "other-line"), {
        text: "Make agentx the default line",
        disabled: false,
        title: "Commands without a line in your terminal act on this one",
      });

      const lineMatch = buildPaletteEntries({
        snaps,
        lineOrder: ["agentx", "other-line"],
        activeLine: "agentx",
        currentLine: "other-line",
        lineMeta: lineMeta as never,
        localDevice: "mac",
        adapters: [],
        query: "qa lab",
      });
      assert.equal(lineMatch.lines.length, 1);
      assert.equal(lineMatch.lines[0]?.line, "other-line");
      assert.equal(lineMatch.lines[0]?.isCurrent, true);
      assert.equal(lineMatch.lines[0]?.isViewing, false);

      // Empty query lists EVERY seat of a large active line (15 seats) without truncation,
      // puts seats needing attention (`start_failed` / `signals.question` / `blocked`) first,
      // caps other-line seats with `moreSeatsCount`, and includes active-line threads first.
      const bigActive = new Map<string, Record<string, unknown>>();
      for (let i = 1; i <= 13; i += 1) {
        const name = `worker-${String(i).padStart(2, "0")}`;
        bigActive.set(name, { seat: name, instance: `w${i}`, state: "idle", host: "codex" });
      }
      bigActive.set("ask-seat", {
        seat: "ask-seat",
        instance: "wq",
        state: "idle",
        host: "claude-code",
        signals: { question: "Ship release now?" },
      });
      bigActive.set("crash-seat", {
        seat: "crash-seat",
        instance: null,
        state: "stopped",
        launcher: "start_failed",
        host: "claude-code",
      });
      const bigOther = new Map<string, Record<string, unknown>>();
      for (let i = 1; i <= 6; i += 1) {
        const name = `remote-${i}`;
        bigOther.set(name, { seat: name, instance: `r${i}`, state: "idle", host: "codex" });
      }
      const bigThreads = buildThreads(
        [
          {
            id: "01JPAL1",
            ts: "2026-12-28T09:00:00Z",
            subject: "seat.worker-01",
            from: { kind: "seat", name: "ask-seat" },
            origin: "session",
            reply_to: null,
            refs: [],
            body: "Run smoke suite",
          },
          {
            id: "01JPAL2",
            ts: "2026-12-28T09:05:00Z",
            subject: "person.alice",
            from: { kind: "seat", name: "ask-seat" },
            origin: "session",
            mark: "question",
            reply_to: null,
            refs: [],
            body: "Approve cutover?",
          },
        ] as never,
        bigActive,
      );
      const allActivePalette = buildPaletteEntries({
        snaps: [
          { line: "scale-fleet", objects: bigActive, threads: bigThreads },
          { line: "other-line", objects: bigOther },
        ],
        lineOrder: ["scale-fleet", "other-line"],
        activeLine: "scale-fleet",
        currentLine: "scale-fleet",
        lineMeta: new Map(),
        localDevice: "mac",
        adapters: [],
        query: "",
      });
      assert.equal(
        allActivePalette.seats.filter((s) => s.line === "scale-fleet").length,
        15,
        "all 15 seats of the active line must be reachable on empty input",
      );
      assert.deepEqual(
        allActivePalette.seats.slice(0, 2).map((s) => s.seat),
        ["crash-seat", "ask-seat"],
        "start_failed and signals.question seats sort ahead of idle active-line seats",
      );
      assert.equal(allActivePalette.seats[0]?.needsYou, true);
      assert.equal(allActivePalette.seats[1]?.needsYou, true);
      assert.equal(allActivePalette.moreSeatsCount, 2);
      assert.equal(allActivePalette.moreSeatsOtherLinesOnly, true);
      assert.deepEqual(
        allActivePalette.threads.map((th) => th.threadId),
        ["01JPAL2", "01JPAL1"],
        "needs_you threads rank ahead of active threads in #cmd-palette",
      );
    });

    it("skips buildThreads on untouched lines across repeated draws and invalidates only affected lines", () => {
      const allLines = new Map<string, LineSnapshot>();
      const fleet = ensureLineSnapshot(allLines, "my-fleet");
      const alpha = ensureLineSnapshot(allLines, "team-alpha");
      const beta = ensureLineSnapshot(allLines, "team-beta");

      const msg1 = {
        id: "01JT0000000000000000000001",
        line: "my-fleet",
        ts: "2026-12-26T10:00:00.000Z",
        from: { kind: "seat", name: "lead" },
        subject: "seat.worker",
        body: "Fleet root task",
        reply_to: null,
        refs: [],
      };
      const msg2 = {
        id: "01JT0000000000000000000002",
        line: "team-alpha",
        ts: "2026-12-26T10:01:00.000Z",
        from: { kind: "seat", name: "api" },
        subject: "person.operator",
        mark: "question",
        body: "Alpha question?",
        reply_to: null,
        refs: [],
      };
      const msg3 = {
        id: "01JT0000000000000000000003",
        line: "team-beta",
        ts: "2026-12-26T10:02:00.000Z",
        from: { kind: "seat", name: "qa" },
        subject: "seat.runner",
        body: "Beta check",
        reply_to: null,
        refs: [],
      };

      fleet.messages.set(msg1.id, msg1 as never);
      fleet.objects.set("worker", { seat: "worker", state: "idle", instance: { pid: 1 } });
      alpha.messages.set(msg2.id, msg2 as never);
      alpha.objects.set("api", { seat: "api", state: "idle", instance: { pid: 2 } });
      beta.messages.set(msg3.id, msg3 as never);
      beta.objects.set("runner", { seat: "runner", state: "idle", instance: { pid: 3 } });

      const pageState = {
        line: "my-fleet" as string | null,
        messages: fleet.messages,
        status: { objects: new Map(fleet.objects) },
        threads: new Map(),
        closedThreads: new Set<string>(),
        allLines,
        activeThreadCacheKey: "",
      };

      const builtCounts = new Map<string, number>();
      const countingBuild: typeof buildThreads = (messages, states, opts) => {
        const arr = [...messages];
        const ln = (arr[0] as { line?: string } | undefined)?.line ?? "empty";
        builtCounts.set(ln, (builtCounts.get(ln) ?? 0) + 1);
        return buildThreads(arr, states, opts);
      };

      const makeForYou = (alphaWaiting: boolean) => ({
        waitingIds: alphaWaiting ? new Set([msg2.id]) : new Set<string>(),
        resolvedIds: alphaWaiting ? new Set<string>() : new Set([msg2.id]),
        lineStamps: new Map<string, string>([
          ["team-alpha", alphaWaiting ? `w:${msg2.id}|r:` : `w:|r:${msg2.id}`],
        ]),
      });

      // Initial draw builds each line once.
      rebuildAllLineThreads(pageState, makeForYou(true), countingBuild);
      assert.deepEqual(Object.fromEntries(builtCounts), {
        "my-fleet": 1,
        "team-alpha": 1,
        "team-beta": 1,
      });
      assert.equal(alpha.threads.get(msg2.id)?.status, "needs_you");

      // Repeated draws with no changes perform zero buildThreads work across all lines.
      rebuildAllLineThreads(pageState, makeForYou(true), countingBuild);
      rebuildAllLineThreads(pageState, makeForYou(true), countingBuild);
      assert.deepEqual(Object.fromEntries(builtCounts), {
        "my-fleet": 1,
        "team-alpha": 1,
        "team-beta": 1,
      });

      // Seat state change on active line `my-fleet` rebuilds ONLY `my-fleet`.
      pageState.status.objects.set("worker", {
        seat: "worker",
        state: "working",
        instance: { pid: 1 },
      });
      bumpLineObjectsRev(allLines, "my-fleet");
      rebuildAllLineThreads(pageState, makeForYou(true), countingBuild);
      assert.deepEqual(Object.fromEntries(builtCounts), {
        "my-fleet": 2,
        "team-alpha": 1,
        "team-beta": 1,
      });
      assert.equal(pageState.threads.get(msg1.id)?.status, "active");

      // New message on `team-beta` rebuilds ONLY `team-beta`.
      beta.messages.set("01JT0000000000000000000004", {
        id: "01JT0000000000000000000004",
        line: "team-beta",
        ts: "2026-12-26T10:03:00.000Z",
        from: { kind: "seat", name: "runner" },
        subject: "seat.qa",
        mark: "done",
        body: "Beta done",
        reply_to: msg3.id,
        refs: [],
      } as never);
      bumpLineMessagesRev(allLines, "team-beta");
      rebuildAllLineThreads(pageState, makeForYou(true), countingBuild);
      assert.deepEqual(Object.fromEntries(builtCounts), {
        "my-fleet": 2,
        "team-alpha": 1,
        "team-beta": 2,
      });
      assert.equal(beta.threads.get(msg3.id)?.status, "done");

      // Answering/dismissing the `"For you"` question on `team-alpha` rebuilds ONLY `team-alpha`.
      rebuildAllLineThreads(pageState, makeForYou(false), countingBuild);
      assert.deepEqual(Object.fromEntries(builtCounts), {
        "my-fleet": 2,
        "team-alpha": 2,
        "team-beta": 2,
      });
      assert.equal(alpha.threads.get(msg2.id)?.status, "quiet");

      // Closing a thread invalidates and marks it done.
      pageState.closedThreads.add(msg1.id);
      rebuildAllLineThreads(pageState, makeForYou(false), countingBuild);
      assert.equal(pageState.threads.get(msg1.id)?.status, "done");
    });

    it("keeps refreshing cross-line and relayed New message outcomes in For you after the initial post-send check, including while typing", async () => {
      const dom = installFakeDom([
        "seat-drawer",
        "drawer-backdrop",
        "drawer-host-ic",
        "drawer-seat-name",
        "drawer-seat-state",
        "drawer-seat-sub",
        "drawer-actions",
        "drawer-close",
        "drawer-tabs",
        "drawer-tab-slider",
        "drawer-tab-overview",
        "drawer-tab-transcript",
        "drawer-tx-badge",
        "drawer-overview-pane",
        "drawer-describe-sec",
        "drawer-ephemeral-sec",
        "drawer-question-sec",
        "drawer-health-sec",
        "drawer-bg-sec",
        "drawer-steps-sec",
        "drawer-steps",
        "drawer-queue-cnt",
        "drawer-queue",
        "drawer-lost",
        "drawer-detail",
        "drawer-transcript-pane",
        "drawer-result-sec",
        "drawer-tx-filters",
        "drawer-tx-scope",
        "drawer-tx-broken",
        "drawer-tx-notice",
        "drawer-tx-list",
        "drawer-composer",
        "drawer-compose-warn",
        "drawer-compose-perm-note",
        "drawer-sent-list",
        "drawer-fanout-bar",
        "drawer-attach-tray",
        "drawer-ref-popover",
        "drawer-compose-file",
        "drawer-compose-input",
        "drawer-compose-now-note",
        "drawer-compose-attach",
        "drawer-compose-at",
        "drawer-compose-delivery",
        "drawer-compose-turn",
        "drawer-compose-now",
        "drawer-compose-hint",
        "drawer-compose-send",
        "link-confirm-sheet",
        "link-confirm-backdrop",
      ]);
      let forYouCtrl: ReturnType<typeof createForYouController> | null = null;
      try {
        const teamObjects = new Map<string, Record<string, unknown>>([
          [
            "local-helper",
            {
              seat: "local-helper",
              user: "operator",
              device_name: "mac-studio",
              host: "codex",
              state: "working",
              instance: { pid: 10 },
            },
          ],
          [
            "remote-helper",
            {
              seat: "remote-helper",
              user: "operator",
              device_name: "linux-box",
              host: "claude-code",
              state: "idle",
              instance: { pid: 11 },
            },
          ],
        ]);
        const pageState: Record<string, unknown> = {
          connected: true,
          line: "my-fleet",
          lineOrder: ["my-fleet", "team-line"],
          localDevice: "mac-studio",
          me: "operator",
          triageOpen: true,
          forYouSupported: true,
          forYouCounts: { unread: 0, questions: 0 },
          capabilities: { supportsApiV1: true },
          status: { objects: new Map() },
          messages: new Map(),
          allLines: new Map([["team-line", { objects: teamObjects, messages: new Map() }]]),
          cannotAnswerByLine: new Map(),
          replyBlockedCauses: new Map(),
          rejectedMessages: new Map(),
          handedMessages: new Map(),
          turnEndedMessages: new Map(),
          queueSeat: null,
          queueLine: null,
        };

        let nextMsgNum = 1;
        let teamLogEvents: Record<string, unknown>[] = [];
        let msgSentReply: NonNullable<ReturnType<typeof parseMsgSentResult>> = {
          state: "waiting",
          connected: true,
        };
        let logQueryCount = 0;
        let msgSentCount = 0;

        const ask = async (
          op: string,
          params: Record<string, unknown> = {},
          line?: string | null,
        ) => {
          if (op === "person.inbox") {
            return { ok: true, result: { messages: [], next: null } };
          }
          if (op === "rules.show") {
            return {
              ok: true,
              result: {
                line: line ?? "my-fleet",
                source: "default",
                rules: DEFAULT_RULES,
                defaulted: [],
              },
            };
          }
          if (op === "msg.publish") {
            const id = `01JFYNEW00000000000000000${nextMsgNum++}`;
            const relayed = params["subject"] === "seat.remote-helper";
            return {
              ok: true,
              result: {
                id,
                relayed,
                deliveries: [{ seat: String(params["subject"]).slice(5), outcome: "queued" }],
              },
            };
          }
          if (op === "log.query" && line === "team-line") {
            logQueryCount += 1;
            return { ok: true, result: { events: [...teamLogEvents], next: null } };
          }
          if (op === "msg.sent" && line === "team-line") {
            msgSentCount += 1;
            return { ok: true, result: msgSentReply };
          }
          return { ok: true, result: {} };
        };

        const drawerCtrl = createSeatDrawerController({
          page: pageState,
          el: (id: string) => dom.el(id) as never,
          ask: ask as never,
          sendWs: () => true,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          openRemoveSeatSheet: () => {},
          openRebindSeatSheet: () => {},
          sentPollMs: 25,
          sentPollMaxMs: 80,
          draw: () => {
            forYouCtrl?.render();
          },
        });

        forYouCtrl = createForYouController({
          doc: dom.doc as never,
          page: pageState,
          ask: ask as never,
          drawerCtrl: drawerCtrl as never,
          sentPollMs: 25,
          sentPollMaxMs: 80,
          draw: () => {},
        });

        await forYouCtrl.refreshInbox({ initial: true });

        // Part A: Cross-line local seat (`team-line` -> `local-helper`) starts "Queued" and later becomes "Delivered" via `log.query` polling.
        forYouCtrl.openNewMessage({ line: "team-line", seat: "local-helper" });
        const boxA = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.className === "fy-new-box",
        )[0];
        assert.ok(boxA);
        const taA = dom.findAll(boxA, (n) => n.tag === "textarea")[0];
        assert.ok(taA);
        taA.value = "Ping local helper on another line";
        taA.dispatch("input");
        dom.findAll(boxA, (n) => n.tag === "form")[0]?.dispatch("submit");
        const readSentNote = () =>
          dom.findAll(forYouCtrl?.element as never, (n) => n.className.includes("fy-sent-note"))[0];
        await waitUntil(
          () => readSentNote()?.textContent === "Queued",
          "initial cross-line New message outcome to render Queued",
        );

        const initialNoteA = readSentNote();
        assert.equal(initialNoteA?.textContent, "Queued");

        // Outcome arrives AFTER the initial post-send lookup, while the user is actively focused in `<textarea>`.
        const liveTaA = dom.findAll(forYouCtrl.element as never, (n) => n.tag === "textarea")[0];
        assert.ok(liveTaA);
        (dom.doc as unknown as { activeElement: unknown }).activeElement = liveTaA;
        try {
          teamLogEvents = [
            {
              type: "handed",
              line: "team-line",
              seat: "local-helper",
              message_id: "01JFYNEW000000000000000001",
              ts: "2026-12-26T12:00:02.000Z",
            },
          ];
          await waitUntil(
            () => readSentNote()?.textContent === "Delivered",
            "cross-line New message log.query poll to update outcome to Delivered",
          );
          const updatedNoteA = readSentNote();
          assert.equal(
            updatedNoteA?.textContent,
            "Delivered",
            "updates cross-line New message outcome after initial send even while textarea keeps focus",
          );
        } finally {
          (dom.doc as unknown as { activeElement: unknown }).activeElement = null;
        }
        assert.ok(logQueryCount >= 2, "queried team-line again after initial post-send check");

        // Once settled ("Delivered"), polling stops cleanly.
        const settledLogQueries = logQueryCount;
        await new Promise((r) => setTimeout(r, 70));
        assert.equal(logQueryCount, settledLogQueries, "stops polling once outcome is Delivered");

        // Part B: Cross-line relayed seat (`team-line` -> `remote-helper`) polls `msg.sent` while Seat Drawer remains closed!
        teamLogEvents = [];
        msgSentReply = { state: "waiting", connected: true };
        forYouCtrl.openNewMessage({ line: "team-line", seat: "remote-helper" });
        const boxB = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.className === "fy-new-box",
        )[0];
        assert.ok(boxB);
        const taB = dom.findAll(boxB, (n) => n.tag === "textarea")[0];
        assert.ok(taB);
        taB.value = "Ping remote helper on another computer";
        taB.dispatch("input");
        dom.findAll(boxB, (n) => n.tag === "form")[0]?.dispatch("submit");
        await waitUntil(
          () => readSentNote()?.textContent === RELAYED_WAITING_MESSAGE,
          "cross-line relayed New message to render waiting status",
        );

        assert.equal(pageState["queueSeat"], null, "Seat Drawer remains closed");
        const waitingNoteB = readSentNote();
        assert.equal(waitingNoteB?.textContent, RELAYED_WAITING_MESSAGE);

        // Hub later reports the other computer took the message (`state: "taken"`).
        msgSentReply = { state: "taken" };
        await waitUntil(
          () => readSentNote()?.textContent === RELAYED_TAKEN_MESSAGE,
          "cross-line msg.sent poll to advance relayed outcome to taken",
        );
        const takenNoteB = readSentNote();
        assert.equal(takenNoteB?.textContent, RELAYED_TAKEN_MESSAGE);
        assert.ok(msgSentCount >= 2, "polled msg.sent beyond initial post-send lookup");
      } finally {
        forYouCtrl?.stopOutcomePoll();
        dom.restore();
      }
    });

    it("invalidates cached getThreadDecisionState when answering or dismissing a question so rebuildAllLineThreads drops Needs you immediately", async () => {
      const dom = installFakeDom([]);
      let forYouCtrl: ReturnType<typeof createForYouController> | null = null;
      try {
        const q1 = {
          id: "01JFYREV000000000000000001",
          line: "my-fleet",
          ts: "2026-12-26T10:00:00.000Z",
          from: { kind: "seat", name: "ios" },
          subject: "person.operator",
          mark: "question",
          body: "First question?",
          reply_to: null,
          refs: [],
        };
        const q2 = {
          id: "01JFYREV000000000000000002",
          line: "my-fleet",
          ts: "2026-12-26T10:01:00.000Z",
          from: { kind: "seat", name: "api" },
          subject: "person.operator",
          mark: "question",
          body: "Second question?",
          reply_to: null,
          refs: [],
        };

        const allLines = new Map<string, LineSnapshot>();
        const fleet = ensureLineSnapshot(allLines, "my-fleet");
        fleet.messages.set(q1.id, q1 as never);
        fleet.messages.set(q2.id, q2 as never);
        fleet.objects.set("ios", { seat: "ios", state: "idle", instance: { pid: 1 } });
        fleet.objects.set("api", { seat: "api", state: "idle", instance: { pid: 2 } });

        const pageState = {
          connected: true,
          line: "my-fleet" as string | null,
          lineOrder: ["my-fleet"],
          localDevice: "mac-studio",
          me: "operator",
          triageOpen: true,
          forYouSupported: true,
          forYouCounts: { unread: 2, questions: 2 },
          capabilities: { supportsApiV1: true },
          messages: fleet.messages,
          status: { objects: new Map(fleet.objects) },
          threads: new Map(),
          closedThreads: new Set<string>(),
          allLines,
          activeThreadCacheKey: "",
          cannotAnswerByLine: new Map(),
          replyBlockedCauses: new Map(),
        };

        let q1Dismissed = false;
        let q2Answered = false;
        const inboxRows = () => [
          {
            message: q1,
            read: q1Dismissed,
            answered: false,
            dismissed: q1Dismissed,
          },
          {
            message: q2,
            read: q2Answered,
            answered: q2Answered,
            dismissed: false,
          },
        ];

        forYouCtrl = createForYouController({
          doc: dom.doc as never,
          page: pageState,
          ask: (async (op: string, params: Record<string, unknown> = {}) => {
            if (op === "person.inbox") {
              const rows = inboxRows();
              const filtered =
                params["waiting"] === true ? rows.filter((r) => !r.answered && !r.dismissed) : rows;
              return { ok: true, result: { messages: filtered, next: null } };
            }
            if (op === "person.mark") {
              if (params["as"] === "dismissed") q1Dismissed = true;
              return { ok: true, result: {} };
            }
            return { ok: true, result: {} };
          }) as never,
          drawerCtrl: {
            getSeatDraft: () => "",
            setSeatDraft: () => {},
            isSeatInFlight: () => false,
            syncComposerRules: () => {},
            getSentOutcome: () => ({ state: "handed", text: "Delivered" }),
            publishToSeat: async () => {
              q2Answered = true;
              return {
                ok: true,
                messageId: "01JFYANS000000000000000001",
                relayed: false,
                limitNotice: null,
                errorText: null,
              };
            },
            openLinkConfirm: () => {},
            openSeatDrawer: () => {},
            enterSeatAction: () => {},
          },
          draw: () => {},
        });

        await forYouCtrl.refreshInbox({ initial: true });
        rebuildAllLineThreads(pageState, forYouCtrl.getThreadDecisionState());
        assert.equal(pageState.threads.get(q1.id)?.status, "needs_you");
        assert.equal(pageState.threads.get(q2.id)?.status, "needs_you");

        // 1. Clicking "No answer needed" on q1 must invalidate getThreadDecisionState() and clear Needs you
        const q1Card = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === q1.id,
        )[0];
        assert.ok(q1Card);
        dom.findAll(q1Card, (n) => n.className.includes("fy-dismiss-btn"))[0]?.dispatch("click");
        await waitUntil(
          () => Boolean(forYouCtrl?.getThreadDecisionState()?.resolvedIds.has(q1.id)),
          "dismissing q1 to invalidate thread decision state",
        );
        rebuildAllLineThreads(pageState, forYouCtrl.getThreadDecisionState());
        assert.equal(
          pageState.threads.get(q1.id)?.status,
          "quiet",
          "dismissing a question must invalidate cached getThreadDecisionState() so thread leaves Needs you",
        );
        assert.equal(pageState.threads.get(q2.id)?.status, "needs_you");

        // 2. Answering q2 must also invalidate getThreadDecisionState() on refreshInbox() and clear Needs you
        const q2Card = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === q2.id,
        )[0];
        assert.ok(q2Card);
        dom.findAll(q2Card, (n) => n.className.includes("fy-reply-btn"))[0]?.dispatch("click");
        const q2CardOpen = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.dataset["forYouId"] === q2.id,
        )[0];
        assert.ok(q2CardOpen);
        const ta = dom.findAll(q2CardOpen, (n) => n.tag === "textarea")[0];
        assert.ok(ta);
        ta.value = "Proceed with option B";
        ta.dispatch("input");
        dom.findAll(q2CardOpen, (n) => n.tag === "form")[0]?.dispatch("submit");
        await waitUntil(
          () => Boolean(forYouCtrl?.getThreadDecisionState()?.resolvedIds.has(q2.id)),
          "answering q2 to invalidate thread decision state",
        );
        rebuildAllLineThreads(pageState, forYouCtrl.getThreadDecisionState());
        assert.equal(
          pageState.threads.get(q2.id)?.status,
          "quiet",
          "answering a question must invalidate cached getThreadDecisionState() so thread leaves Needs you",
        );
      } finally {
        forYouCtrl?.stopOutcomePoll();
        dom.restore();
      }
    });

    it("stops polling unsettled cross-line New message outcomes after MAX_OUTCOME_POLL_ATTEMPTS (8)", async () => {
      const dom = installFakeDom([]);
      let forYouCtrl: ReturnType<typeof createForYouController> | null = null;
      try {
        const teamObjects = new Map<string, Record<string, unknown>>([
          [
            "stopped-helper",
            {
              seat: "stopped-helper",
              user: "operator",
              device_name: "mac-studio",
              host: "codex",
              state: "stopped",
              instance: null,
            },
          ],
        ]);
        const pageState: Record<string, unknown> = {
          connected: true,
          line: "my-fleet",
          lineOrder: ["my-fleet", "team-line"],
          localDevice: "mac-studio",
          me: "operator",
          triageOpen: true,
          forYouSupported: true,
          forYouCounts: { unread: 0, questions: 0 },
          capabilities: { supportsApiV1: true },
          status: { objects: new Map() },
          messages: new Map(),
          allLines: new Map([["team-line", { objects: teamObjects, messages: new Map() }]]),
          cannotAnswerByLine: new Map(),
          replyBlockedCauses: new Map(),
        };

        let refreshCalls = 0;
        forYouCtrl = createForYouController({
          doc: dom.doc as never,
          page: pageState,
          ask: (async (op: string) => {
            if (op === "person.inbox") {
              return { ok: true, result: { messages: [], next: null } };
            }
            return { ok: true, result: {} };
          }) as never,
          drawerCtrl: {
            getSeatDraft: () => "Queued for a stopped seat",
            setSeatDraft: () => {},
            isSeatInFlight: () => false,
            syncComposerRules: () => {},
            // Never settles: stays `"sent"` ("Queued") across every lookup.
            getSentOutcome: () => ({ state: "sent", text: "Queued" }),
            refreshLineSentEvents: async () => {
              refreshCalls += 1;
              return false;
            },
            publishToSeat: async () => ({
              ok: true,
              messageId: "01JFYUNSETTLED000000000001",
              relayed: false,
              limitNotice: null,
              errorText: null,
            }),
            openLinkConfirm: () => {},
            openSeatDrawer: () => {},
            enterSeatAction: () => {},
          },
          sentPollMs: 10,
          sentPollMaxMs: 15,
          draw: () => {},
        });

        await forYouCtrl.refreshInbox({ initial: true });
        forYouCtrl.openNewMessage({ line: "team-line", seat: "stopped-helper" });
        const box = dom.findAll(
          forYouCtrl.element as never,
          (n) => n.className === "fy-new-box",
        )[0];
        assert.ok(box);
        dom.findAll(box, (n) => n.tag === "form")[0]?.dispatch("submit");
        await waitUntil(() => refreshCalls >= 1, "initial post-send refreshInbox lookup", 5_000, 1);
        const afterInitialLookup = refreshCalls;
        assert.equal(afterInitialLookup, 1, "initial post-send refreshInbox performs 1 lookup");

        // Wait for all 8 capped backoff lookups to complete (`10 + 15*7 = 115ms` nominal).
        await waitUntil(
          () => refreshCalls - afterInitialLookup >= 8,
          "8 capped outcome poll attempts",
        );
        assert.equal(
          refreshCalls - afterInitialLookup,
          8,
          "must cap automatic backoff lookups at exactly 8 attempts when outcome stays unsettled",
        );

        // Negative check: waiting well past several intervals must not trigger a 9th lookup.
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(refreshCalls - afterInitialLookup, 8);
      } finally {
        forYouCtrl?.stopOutcomePoll();
        dom.restore();
      }
    });
  });

  describe("idle CPU, GPU, and DOM churn guards", () => {
    it("replaces container :has() rules, releases resting will-change/breathing animations, and deduplicates minimap updates", () => {
      const css = readFileSync(new URL("app.css", PAGE), "utf8");
      assert.equal(css.includes(".top-notes:has("), false);
      assert.equal(css.includes(".canvas-stage:has("), false);
      assert.equal(css.includes(".board-stage-row:has("), false);
      assert.match(css, /\.territory-viewport\.is-interacting\s+\.territory-world/);
      assert.match(css, /html\[data-batolin-occluded="1"\]/);

      const restingWorld = /\.territory-world\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
      assert.ok(restingWorld.length > 0);
      assert.equal(restingWorld.includes("will-change"), false);

      const restingPulse = /\.c-sat-pulse\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
      assert.ok(restingPulse.length > 0);
      assert.equal(restingPulse.includes("animation:"), false);

      const dom = installFakeDom([
        "board-stage-row",
        "board-threads-drawer",
        "board-threads-expand",
        "canvas-minimap",
        "territory-viewport",
      ]);
      try {
        const row = dom.el("board-stage-row");
        const drawer = dom.el("board-threads-drawer");
        const expand = dom.el("board-threads-expand");
        row.append(drawer);
        drawer.hidden = false;
        syncBoardThreadsDrawerLayout(drawer as never, expand as never, 520, false);
        assert.equal(row.classList.contains("has-threads-drawer"), true);
        drawer.hidden = true;
        syncBoardThreadsDrawerLayout(drawer as never, expand as never, 520, false);
        assert.equal(row.classList.contains("has-threads-drawer"), false);

        const mm = dom.el("canvas-minimap");
        const vp = dom.el("territory-viewport") as unknown as Record<string, unknown>;
        vp["getBoundingClientRect"] = () => ({ left: 0, top: 0, width: 1200, height: 800 });
        const lay = {
          width: 1000,
          height: 700,
          mode: "star" as const,
          team: false,
          hub: "hub",
          enclosures: [],
          nodes: [],
          pools: [],
          sources: [],
          operator: { cx: 500, cy: 100, r: 24 },
          edges: [],
          flowPaths: [],
          airlocks: [],
        };
        renderCanvasMiniMap(
          dom.doc as never,
          mm as never,
          lay as never,
          vp as never,
          { tx: 0, ty: 0, scale: 1 },
          () => {},
        );
        const vpRect = dom.findAll(mm, (n) => n.attrs["class"] === "mm-vp")[0];
        assert.ok(vpRect !== undefined);
        let attrWrites = 0;
        const origSetAttr = vpRect.setAttribute.bind(vpRect);
        vpRect.setAttribute = (k: string, v: string) => {
          attrWrites += 1;
          origSetAttr(k, v);
        };
        renderCanvasMiniMap(
          dom.doc as never,
          mm as never,
          lay as never,
          vp as never,
          { tx: 0, ty: 0, scale: 1 },
          () => {},
        );
        assert.equal(attrWrites, 0, "unchanged camera signature must skip minimap DOM writes");

        renderCanvasMiniMap(
          dom.doc as never,
          mm as never,
          lay as never,
          vp as never,
          { tx: 140, ty: 0, scale: 1 },
          () => {},
        );
        assert.ok(attrWrites > 0, "changed camera position updates minimap viewport rect");
      } finally {
        dom.restore();
      }
    });
  });

  describe("desktop notification first-need hint and denied permission feedback (#1199)", () => {
    it("gates the one-time desktop notification hint on permission, preferences, overlay, and dismissal, and renders interactive DOM safely", async () => {
      const g = globalThis as Record<string, unknown>;
      const prevNotif = g["Notification"];
      const dom = installFakeDom(["desktop-notify-hint"]);
      try {
        delete g["Notification"];
        assert.equal(getDesktopNotificationPermission(), "unsupported");
        assert.equal(await requestDesktopNotificationPermission(), "unsupported");
        assert.equal(
          shouldShowDesktopNotifyHint({
            isOverlay: false,
            desktopEnabled: false,
            forYouDesktopEnabled: false,
            dismissed: false,
          }),
          false,
          "must not prompt when Notification API is absent",
        );

        let reqCalls = 0;
        g["Notification"] = {
          permission: "default",
          requestPermission: async () => {
            reqCalls++;
            (g["Notification"] as { permission: string }).permission = "granted";
            return "granted";
          },
        };
        assert.equal(getDesktopNotificationPermission(), "default");
        assert.equal(
          shouldShowDesktopNotifyHint({
            isOverlay: false,
            desktopEnabled: false,
            forYouDesktopEnabled: false,
            dismissed: false,
          }),
          true,
        );
        assert.equal(
          shouldShowDesktopNotifyHint({
            isOverlay: true,
            desktopEnabled: false,
            forYouDesktopEnabled: false,
            dismissed: false,
          }),
          false,
        );
        assert.equal(
          shouldShowDesktopNotifyHint({
            isOverlay: false,
            desktopEnabled: true,
            forYouDesktopEnabled: false,
            dismissed: false,
          }),
          false,
        );
        assert.equal(
          shouldShowDesktopNotifyHint({
            isOverlay: false,
            desktopEnabled: false,
            forYouDesktopEnabled: true,
            dismissed: false,
          }),
          false,
        );
        assert.equal(
          shouldShowDesktopNotifyHint({
            isOverlay: false,
            desktopEnabled: false,
            forYouDesktopEnabled: false,
            dismissed: true,
          }),
          false,
        );
        assert.equal(
          shouldShowDesktopNotifyHint({
            isOverlay: false,
            desktopEnabled: false,
            forYouDesktopEnabled: false,
            dismissed: false,
            permission: "denied",
          }),
          false,
        );

        const box = dom.el("desktop-notify-hint");
        let enableClicks = 0;
        let dismissClicks = 0;
        renderDesktopNotifyHintBar({
          el: box as never,
          visible: true,
          onEnable: () => {
            enableClicks++;
          },
          onDismiss: () => {
            dismissClicks++;
          },
        });
        assert.equal(box.hidden, false);
        const boxText = dom
          .findAll(box, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.match(boxText, /Desktop notifications are off/);
        const enableBtn = dom.findAll(box, (n) => n.className.includes("dnh-enable-btn"))[0];
        const dismissBtn = dom.findAll(box, (n) => n.className.includes("dnh-dismiss-btn"))[0];
        assert.ok(enableBtn !== undefined && dismissBtn !== undefined);
        assert.equal(enableBtn.disabled, false);
        assert.equal(dismissBtn.disabled, false);

        await enableBtn.dispatch("click");
        await dismissBtn.dispatch("click");
        assert.equal(enableClicks, 1);
        assert.equal(dismissClicks, 1);

        renderDesktopNotifyHintBar({
          el: box as never,
          visible: true,
          requesting: true,
          onEnable: () => {},
          onDismiss: () => {},
        });
        const busyBtn = dom.findAll(box, (n) => n.className.includes("dnh-enable-btn"))[0];
        assert.ok(busyBtn !== undefined);
        assert.equal(busyBtn.disabled, true);
        assert.match(busyBtn.textContent, /Waiting for browser/);

        renderDesktopNotifyHintBar({
          el: box as never,
          visible: false,
          onEnable: () => {},
          onDismiss: () => {},
        });
        assert.equal(box.hidden, true);
        assert.equal(box.children.length, 0);

        assert.equal(await requestDesktopNotificationPermission(), "granted");
        assert.equal(reqCalls, 1);
      } finally {
        if (prevNotif === undefined) delete g["Notification"];
        else g["Notification"] = prevNotif;
        dom.restore();
      }
    });

    it("shows browser-blocked guidance in #notify-popover when Notification.permission is denied and updates honestly after requestPermission", async () => {
      const g = globalThis as Record<string, unknown>;
      const prevNotif = g["Notification"];
      const dom = installFakeDom(["notify-popover", "notify-toggle-btn"]);
      try {
        const page = {
          line: "my-fleet",
          notifyPopoverOpen: true,
          notifyPrefs: { sound: true, desktop: true, forYouDesktop: true, sla: true },
          snoozedUntil: new Map<string, number>(),
          decisionHistory: [],
        };
        let desktopChanges = 0;
        const ctrl = createPopoversController({
          page,
          el: dom.el as never,
          isOverlaySurface: false,
          saveNotifyPrefs: (patch) => {
            page.notifyPrefs = { ...page.notifyPrefs, ...patch };
          },
          onDesktopNotifyChange: () => {
            desktopChanges++;
          },
          playNotificationChime: () => {},
          showLiveNudge: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
          renderOverlay: () => {},
          renderSeatDrawer: () => {},
          setQuietMode: () => {},
        });

        const pop = dom.el("notify-popover");
        const findChk = (key: string) =>
          dom.findAll(pop, (n) => n.tag === "input" && n.dataset["notifyPref"] === key)[0];

        // 1. Denied permission: clear notice + both desktop checkboxes unchecked & disabled
        g["Notification"] = { permission: "denied", requestPermission: async () => "denied" };
        ctrl.renderNotifyPopover();
        const deniedNote = dom.findAll(pop, (n) => n.dataset["permState"] === "denied")[0];
        assert.ok(deniedNote !== undefined, "denied permission banner must render");
        const deniedText = dom
          .findAll(deniedNote, () => true)
          .map((n) => n.textContent)
          .join(" ");
        assert.match(deniedText, /blocked notifications/i);
        assert.match(deniedText, /site settings/i);
        const deskDenied = findChk("desktop");
        const fyDenied = findChk("forYouDesktop");
        const soundDenied = findChk("sound");
        assert.ok(deskDenied !== undefined && fyDenied !== undefined && soundDenied !== undefined);
        assert.equal(deskDenied.disabled, true);
        assert.equal(deskDenied.checked, false);
        assert.equal(fyDenied.disabled, true);
        assert.equal(fyDenied.checked, false);
        assert.equal(soundDenied.disabled, false);

        // 2. Default permission -> user ticks desktop -> browser denies -> transitions to blocked notice
        page.notifyPrefs = { sound: true, desktop: false, forYouDesktop: false, sla: true };
        let reqCount = 0;
        const notifObj = {
          permission: "default",
          requestPermission: async () => {
            reqCount++;
            notifObj.permission = "denied";
            return "denied";
          },
        };
        g["Notification"] = notifObj;
        ctrl.renderNotifyPopover();
        assert.equal(dom.findAll(pop, (n) => n.dataset["permState"] === "denied").length, 0);
        const deskDefault = findChk("desktop");
        assert.ok(deskDefault !== undefined);
        assert.equal(deskDefault.disabled, false);
        assert.equal(deskDefault.checked, false);
        deskDefault.checked = true;
        await deskDefault.dispatch("change");
        await flush();
        assert.equal(reqCount, 1);
        assert.equal(page.notifyPrefs.desktop, false);
        assert.equal(page.notifyPrefs.forYouDesktop, false);
        assert.ok(desktopChanges >= 1);
        assert.equal(dom.findAll(pop, (n) => n.dataset["permState"] === "denied").length, 1);
        assert.equal(findChk("desktop")?.disabled, true);
        assert.equal(findChk("desktop")?.checked, false);

        // 3. Default permission -> user ticks forYouDesktop -> browser grants -> checked & saved
        const notifGrant = {
          permission: "default",
          requestPermission: async () => {
            notifGrant.permission = "granted";
            return "granted";
          },
        };
        g["Notification"] = notifGrant;
        ctrl.renderNotifyPopover();
        const fyDefault = findChk("forYouDesktop");
        assert.ok(fyDefault !== undefined);
        fyDefault.checked = true;
        await fyDefault.dispatch("change");
        await flush();
        assert.equal(page.notifyPrefs.forYouDesktop, true);
        assert.equal(findChk("forYouDesktop")?.checked, true);
        assert.equal(findChk("forYouDesktop")?.disabled, false);

        // 4. Unsupported browser (no Notification API): safe no-throw & disabled desktop toggles
        delete g["Notification"];
        ctrl.renderNotifyPopover();
        const unsupNote = dom.findAll(pop, (n) => n.dataset["permState"] === "unsupported")[0];
        assert.ok(unsupNote !== undefined);
        assert.equal(findChk("desktop")?.disabled, true);
        assert.equal(findChk("forYouDesktop")?.disabled, true);
      } finally {
        if (prevNotif === undefined) delete g["Notification"];
        else g["Notification"] = prevNotif;
        dom.restore();
      }
    });
  });

  describe("shouldHideUiTooltipOnScroll (#1182)", () => {
    it("hides only on document/root scrolling or an ancestor container holding activeTipTarget", () => {
      const dom = installFakeDom(["zoom-fit-btn", "timeline-track", "for-you-sec"]);
      try {
        const zoomBtn = dom.el("zoom-fit-btn");
        const timelineTrack = dom.el("timeline-track");
        const forYouSec = dom.el("for-you-sec");
        const replyBtn = dom.doc.createElement("button");
        forYouSec.append(replyBtn);

        assert.equal(shouldHideUiTooltipOnScroll(null, zoomBtn as never, dom.doc as never), false);
        assert.equal(
          shouldHideUiTooltipOnScroll(timelineTrack as never, null, dom.doc as never),
          false,
        );
        // Unrelated sibling scroll container (`#timeline-track` scrolling while hovering `#zoom-fit-btn`)
        assert.equal(
          shouldHideUiTooltipOnScroll(timelineTrack as never, zoomBtn as never, dom.doc as never),
          false,
        );
        // Ancestor scroll container (`#for-you-sec` scrolling while hovering a button inside it)
        assert.equal(
          shouldHideUiTooltipOnScroll(forYouSec as never, replyBtn as never, dom.doc as never),
          true,
        );
        // Document / root scrolling
        assert.equal(
          shouldHideUiTooltipOnScroll(dom.doc as never, zoomBtn as never, dom.doc as never),
          true,
        );
        assert.equal(
          shouldHideUiTooltipOnScroll(dom.doc.body as never, zoomBtn as never, dom.doc as never),
          true,
        );
      } finally {
        dom.restore();
      }
    });
  });

  describe("live-touch status.get reconciliation & external link arming window (#1207)", () => {
    it("handles two status.get answers in flight (newer state, removed seat, gone between requests) and gone during a single status.get without resurrecting seats", async () => {
      // Row 1: Two status.get calls in flight (first asked answers first); later answer has a newer state.
      {
        const tracker = createStatusLiveTracker();
        const objects = new Map<string, Record<string, unknown>>([
          ["alpha", { seat: "alpha", state: "idle" }],
        ]);
        const req1 = beginStatusFetch(tracker);
        const req2 = beginStatusFetch(tracker);

        reconcileStatusObjects(objects, [{ seat: "alpha", state: "working" }], req1);
        assert.equal(objects.get("alpha")?.["state"], "working");

        reconcileStatusObjects(objects, [{ seat: "alpha", state: "blocked" }], req2);
        assert.equal(
          objects.get("alpha")?.["state"],
          "blocked",
          "later status.get answer updates seat instead of mistaking req1 for a live event",
        );
      }

      // Row 2: Two status.get calls in flight (first asked answers first); later answer no longer has the seat.
      {
        const tracker = createStatusLiveTracker();
        const objects = new Map<string, Record<string, unknown>>([
          ["alpha", { seat: "alpha", state: "idle" }],
        ]);
        const req1 = beginStatusFetch(tracker);
        const req2 = beginStatusFetch(tracker);

        reconcileStatusObjects(objects, [{ seat: "alpha", state: "working" }], req1);
        assert.equal(objects.has("alpha"), true);

        reconcileStatusObjects(objects, [], req2);
        assert.equal(
          objects.has("alpha"),
          false,
          "later status.get answer removes seat absent from it",
        );
      }

      // Row 3: Two status.get calls in flight with a live `gone` received between the two requests.
      {
        const tracker = createStatusLiveTracker();
        const objects = new Map<string, Record<string, unknown>>([
          ["alpha", { seat: "alpha", state: "working" }],
        ]);
        const req1 = beginStatusFetch(tracker);

        // Live `gone` arrives before req2 is asked
        objects.delete("alpha");
        markSeatLiveTouched(tracker, "alpha");

        const req2 = beginStatusFetch(tracker);

        reconcileStatusObjects(objects, [{ seat: "alpha", state: "working" }], req1);
        assert.equal(objects.has("alpha"), false, "req1 predating gone does not put alpha back");

        reconcileStatusObjects(objects, [], req2);
        assert.equal(objects.has("alpha"), false, "alpha stays removed after req2 answers");
      }

      // Row 4 (pre-#1205 bug): Single status.get in flight, a live `gone` arrives, and the earlier answer arrives after.
      {
        const allLines = new Map<string, LineSnapshot>();
        const snap = ensureLineSnapshot(allLines, "my-fleet");
        snap.objects.set("alpha", { seat: "alpha", state: "working", instance: "1" });
        const activeObjects = new Map<string, Record<string, unknown>>([
          ["alpha", { seat: "alpha", state: "working", instance: "1" }],
        ]);
        const pageState = {
          line: "my-fleet" as string | null,
          backfillDone: false,
          messages: snap.messages,
          status: { objects: activeObjects },
          threads: new Map(),
          closedThreads: new Set<string>(),
          allLines,
          activeThreadCacheKey: "",
        };

        let resolveFirst!: (val: unknown) => void;
        let resolveSecond!: (val: unknown) => void;
        let callNum = 0;
        const makeCtx = () => ({
          page: pageState,
          ask: (async (op: string) => {
            if (op === "status.get") {
              callNum += 1;
              return callNum === 1
                ? new Promise((r) => {
                    resolveFirst = r;
                  })
                : new Promise((r) => {
                    resolveSecond = r;
                  });
            }
            return { ok: true, result: { events: [], next: null } };
          }) as never,
          ingestLogRecord: () => {},
          draw: () => {},
        });

        const backfill1 = backfillLineState(makeCtx(), "my-fleet");
        // Live `gone` arrives while the first `status.get` is in flight
        applyLiveBoardGone(pageState, "my-fleet", "alpha");
        assert.equal(snap.objects.has("alpha"), false);
        assert.equal(activeObjects.has("alpha"), false);

        // Second `status.get` starts while the first is still in flight
        const backfill2 = backfillLineState(makeCtx(), "my-fleet");

        // First (stale) `status.get` answers still listing `alpha` -> must NOT resurrect `alpha`
        resolveFirst({
          ok: true,
          result: [{ seat: "alpha", state: "working", instance: "1" }],
        });
        await backfill1;
        assert.equal(snap.objects.has("alpha"), false);
        assert.equal(activeObjects.has("alpha"), false);

        // Second `status.get` answers without `alpha` (and with `beta`)
        resolveSecond({
          ok: true,
          result: [{ seat: "beta", state: "idle", instance: "2" }],
        });
        await backfill2;
        assert.equal(snap.objects.has("alpha"), false);
        assert.equal(activeObjects.has("alpha"), false);
        assert.equal(snap.objects.get("beta")?.["state"], "idle");
        assert.equal(activeObjects.get("beta")?.["state"], "idle");
      }
    });

    it("arms external link Open in new tab after 400 ms (blocked at 399 ms, allowed at 400 ms)", async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const dom = installFakeDom(["link-confirm-sheet", "link-confirm-backdrop"]);
      try {
        const sheet = dom.el("link-confirm-sheet");
        const backdrop = dom.el("link-confirm-backdrop");
        sheet.hidden = true;
        backdrop.hidden = true;

        const drawerCtrl = createSeatDrawerController({
          page: {
            line: "my-fleet",
            status: { objects: new Map() },
            allLines: new Map(),
            threads: new Map(),
            messages: new Map(),
            handedMessages: new Map(),
            rejectedMessages: new Map(),
            cannotAnswerByLine: new Map(),
          } as never,
          el: (id: string) => dom.el(id) as never,
          ask: (async () => ({ ok: true as const, result: [] })) as never,
          sendWs: () => true,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          copyText: () => {},
          showReceipt: () => {},
          recordHistory: () => {},
          draw: () => {},
        });

        drawerCtrl.openLinkConfirm(
          {
            url: "https://docs.example.com/guide",
            host: "docs.example.com",
            label: "docs.example.com/guide",
          },
          { seat: "api", line: "my-fleet", title: null },
        );
        assert.equal(sheet.hidden, false);
        const openLink = dom.findAll(sheet, (n) => n.getAttribute("data-link-open") === "1")[0];
        assert.ok(openLink !== undefined, "expected [data-link-open='1'] anchor");
        assert.equal(openLink.getAttribute("aria-disabled"), "true");

        // At 399 ms: still inside LINK_CONFIRM_ARM_MS (400 ms) -> click is prevented and dialog stays open
        t.mock.timers.tick(399);
        assert.equal(openLink.getAttribute("aria-disabled"), "true");
        const at399 = await openLink.dispatchWithOutcome("click");
        assert.equal(at399.defaultPrevented, true, "click at 399 ms must not open the link");
        assert.equal(sheet.hidden, false, "confirmation dialog stays open at 399 ms");

        // At 400 ms: armed -> aria-disabled cleared, click opens the link and closes the dialog
        t.mock.timers.tick(1);
        assert.equal(openLink.getAttribute("aria-disabled"), null);
        const at400 = await openLink.dispatchWithOutcome("click");
        assert.equal(at400.defaultPrevented, false, "click at 400 ms opens the link");
        assert.equal(sheet.hidden, true, "confirmation dialog closes after armed click at 400 ms");
      } finally {
        dom.restore();
      }
    });

    it("ignores an older status.get answer that arrives after a newer one (#1212)", () => {
      const tracker = createStatusLiveTracker();
      const objects = new Map<string, Record<string, unknown>>([
        ["alpha", { seat: "alpha", state: "idle" }],
        ["retired", { seat: "retired", state: "stopped" }],
      ]);
      const older = beginStatusFetch(tracker);
      const newer = beginStatusFetch(tracker);

      reconcileStatusObjects(
        objects,
        [
          { seat: "alpha", state: "blocked" },
          { seat: "beta", state: "working" },
        ],
        newer,
      );
      assert.equal(objects.get("alpha")?.["state"], "blocked");
      assert.equal(objects.get("beta")?.["state"], "working");
      assert.equal(objects.has("retired"), false);

      // Late answer from the earlier request must not revert alpha, drop beta, or put retired back.
      reconcileStatusObjects(
        objects,
        [
          { seat: "alpha", state: "idle" },
          { seat: "retired", state: "stopped" },
        ],
        older,
      );
      assert.equal(objects.get("alpha")?.["state"], "blocked");
      assert.equal(objects.get("beta")?.["state"], "working");
      assert.equal(objects.has("retired"), false);
    });

    it("lets subsequent status.get calls update and remove a seat after an earlier live touch (#1212)", () => {
      const tracker = createStatusLiveTracker();
      const objects = new Map<string, Record<string, unknown>>([
        ["alpha", { seat: "alpha", state: "idle" }],
      ]);

      objects.set("alpha", { seat: "alpha", state: "working" });
      markSeatLiveTouched(tracker, "alpha");

      const afterUpdate = beginStatusFetch(tracker);
      reconcileStatusObjects(objects, [{ seat: "alpha", state: "blocked" }], afterUpdate);
      assert.equal(
        objects.get("alpha")?.["state"],
        "blocked",
        "a status.get asked after a live touch updates the seat",
      );

      const afterRemoval = beginStatusFetch(tracker);
      reconcileStatusObjects(objects, [], afterRemoval);
      assert.equal(
        objects.has("alpha"),
        false,
        "a status.get asked after a live touch removes the seat when absent",
      );
    });

    it("notes confirmed seat removal so an earlier in-flight status.get cannot put the seat back (#1212)", async () => {
      const dom = installFakeDom(["seat-form-sheet", "seat-form-backdrop"]);
      try {
        const allLines = new Map<string, LineSnapshot>();
        const snap = ensureLineSnapshot(allLines, "my-fleet");
        snap.objects.set("orch", { seat: "orch", state: "idle", instance: "1" });
        snap.objects.set("e2e-qa", { seat: "e2e-qa", state: "stopped", instance: null });
        const activeObjects = new Map<string, Record<string, unknown>>([
          ["orch", { seat: "orch", state: "idle", instance: "1" }],
          ["e2e-qa", { seat: "e2e-qa", state: "stopped", instance: null }],
        ]);
        const pageState = {
          line: "my-fleet" as string | null,
          lineOrder: ["my-fleet"],
          queueSeat: null as string | null,
          queueLine: null as string | null,
          backfillDone: false,
          messages: snap.messages,
          status: { objects: activeObjects },
          threads: new Map(),
          closedThreads: new Set<string>(),
          allLines,
          selectedNodes: new Set<string>(["e2e-qa"]),
          activeThreadCacheKey: "",
        };

        let resolveInFlightStatus!: (val: unknown) => void;
        const ask = async (op: string) => {
          if (op === "status.get") {
            return new Promise((r) => {
              resolveInFlightStatus = r;
            });
          }
          if (op === "seat.remove") {
            return {
              ok: true,
              result: {
                changed: true,
                running: null,
                queued: 0,
                stays: false,
                session: null,
                drops_at: null,
                sha256: "rm-1212",
              },
            };
          }
          return { ok: true, result: { events: [], next: null } };
        };

        const backfill = backfillLineState(
          {
            page: pageState,
            ask: ask as never,
            ingestLogRecord: () => {},
            draw: () => {},
          },
          "my-fleet",
        );

        const ctrl = createSeatFormController(
          createAppSeatFormOptions({
            page: pageState,
            ask: ask as never,
            captureFocusTarget: () => null,
            restoreFocusTarget: () => {},
            copyText: () => {},
            showReceipt: () => {},
            loadLines: async () => {},
            selectLine: () => {},
            backfillLine: async () => {},
            openSeatDrawer: () => {},
            closeDrawer: () => {},
            draw: () => {},
          }) as never,
        );

        await ctrl.openRemoveSeatSheet("e2e-qa", "my-fleet");
        dom
          .findAll(dom.el("seat-form-sheet"), (n) => n.id === "sf-confirm-remove-btn")[0]
          ?.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(snap.objects.has("e2e-qa"), false);
        assert.equal(activeObjects.has("e2e-qa"), false);

        resolveInFlightStatus({
          ok: true,
          result: [
            { seat: "orch", state: "working", instance: "1" },
            { seat: "e2e-qa", state: "stopped", instance: null },
          ],
        });
        await backfill;
        assert.equal(
          snap.objects.has("e2e-qa"),
          false,
          "confirmed seat removal stays removed in allLines when an earlier status.get answers",
        );
        assert.equal(
          activeObjects.has("e2e-qa"),
          false,
          "confirmed seat removal stays removed on active line when an earlier status.get answers",
        );
        assert.equal(activeObjects.get("orch")?.["state"], "working");
      } finally {
        dom.restore();
      }
    });

    it("notes status.follow gone and lost-to-synced removals so an earlier in-flight status.get cannot put the seat back (#1212)", () => {
      {
        const tracker = createStatusLiveTracker();
        const view = statusView();
        applyStatus(view, { event: "state", status: { seat: "alpha", state: "working" } }, tracker);
        applyStatus(view, { event: "state", status: { seat: "beta", state: "idle" } }, tracker);

        const inFlight = beginStatusFetch(tracker);
        assert.equal(applyStatus(view, { event: "gone", seat: "alpha" }, tracker), true);
        assert.equal(view.objects.has("alpha"), false);

        reconcileStatusObjects(
          view.objects,
          [
            { seat: "alpha", state: "working" },
            { seat: "beta", state: "blocked" },
          ],
          inFlight,
        );
        assert.equal(
          view.objects.has("alpha"),
          false,
          "status.follow gone prevents an earlier status.get from putting alpha back",
        );
        assert.equal(view.objects.get("beta")?.["state"], "blocked");
      }

      {
        const tracker = createStatusLiveTracker();
        const view = statusView();
        applyStatus(view, { event: "state", status: { seat: "alpha", state: "working" } }, tracker);
        applyStatus(view, { event: "state", status: { seat: "beta", state: "idle" } }, tracker);

        const inFlight = beginStatusFetch(tracker);
        applyStatus(view, { event: "lost" }, tracker);
        applyStatus(view, { event: "state", status: { seat: "beta", state: "idle" } }, tracker);
        assert.equal(applyStatus(view, { event: "synced" }, tracker), true);
        assert.equal(view.objects.has("alpha"), false);

        reconcileStatusObjects(
          view.objects,
          [
            { seat: "alpha", state: "working" },
            { seat: "beta", state: "idle" },
          ],
          inFlight,
        );
        assert.equal(
          view.objects.has("alpha"),
          false,
          "status.follow lost->synced removal prevents an earlier status.get from putting alpha back",
        );
      }
    });
  });
});
