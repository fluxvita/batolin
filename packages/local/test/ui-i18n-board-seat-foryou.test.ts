import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rebuildAllLineThreads } from "../src/ui/page/app.js";
import { getSeatAvatar } from "../src/ui/page/avatars.js";
import {
  buildBoardPairEdges,
  describeDirectionPermission,
  describePairTraffic,
} from "../src/ui/page/board-edges.js";
import { seatStateLabel, visualCols } from "../src/ui/page/canvas-shared.js";
import {
  describeQueueDropReply,
  describeReplyBlocked,
  describeSeatOpenExposure,
  formatForeignSeatNote,
  formatPersonPublishError,
  formatQueueAge,
  formatQueueSender,
} from "../src/ui/page/capabilities.js";
import {
  buildDrawerReferenceItems,
  formatQuoteAttribution,
  formatSendButtonLabel,
  summarizeMessageContent,
  validatePartsAndBody,
} from "../src/ui/page/drawer-compose.js";
import {
  describeForYouSeatCaveats,
  formatForYouQuestionNotification,
  formatNotDeliveredAge,
  normalizeLocalNotDelivered,
} from "../src/ui/page/for-you.js";
import { contextReading, formatSeatHeading } from "../src/ui/page/graph.js";
import { getLanguage, setLanguage } from "../src/ui/page/i18n.js";
import { seatRow } from "../src/ui/page/model.js";
import { watchSeat } from "../src/ui/page/same-seat.js";
import { describeSeatRemovalImpact, mapSeatAddErrorField } from "../src/ui/page/seat-form.js";
import {
  describeDisabledSessionReason,
  describeSeatRebindConsequences,
  describeWasSeat,
} from "../src/ui/page/seat-rebind.js";
import {
  accountQuotaPools,
  agoText,
  dispatchGuard,
  dryRunDispatch,
  formatWildcardTagTitle,
  KIND_TEXT,
  normalizeAccountQuota,
  STATUS_TEXT,
} from "../src/ui/page/threads.js";
import { t as sayBoard } from "../src/ui/page/words-board.js";
import { t as sayForyou } from "../src/ui/page/words-foryou.js";
import { t as saySeat } from "../src/ui/page/words-seat.js";

describe("batolin ui: Slice 2 bilingual localization (Board, Seat Drawer, For You, Threads)", () => {
  it("localizes Overview / Board / Graph / Edges / Avatars / Canvas Shared in both EN and ZH", () => {
    const prev = getLanguage();
    try {
      setLanguage("en");
      assert.equal(seatStateLabel(null, "start_failed"), "start fail");
      assert.equal(seatStateLabel({ remote_reason: "holder_offline" }, "unknown"), "offline");
      assert.equal(seatStateLabel({ instance: "1" }, "unknown"), "joined");
      assert.equal(seatStateLabel(null, "working"), "working");
      assert.equal(
        formatSeatHeading({ seat: "dev", title: "Builder", title_by: "person" }, "dev"),
        '"Builder" (@dev)',
      );
      const dirAb = {
        from: "a",
        to: "b",
        effect: "allow",
        allowed: true,
        denied: false,
        maxDeliver: "turn",
        writtenCount: 2,
        refusedCount: 0,
        activeNow: true,
      };
      const dirBa = {
        from: "b",
        to: "a",
        effect: "allow",
        allowed: true,
        denied: false,
        maxDeliver: "turn",
        writtenCount: 0,
        refusedCount: 0,
        activeNow: false,
      };
      assert.equal(describeDirectionPermission(dirAb as never), "allowed, wakes (turn)");
      assert.match(describePairTraffic(dirAb as never, dirBa as never), /2 messages.*@a → @b/);
      assert.equal(
        sayBoard("ov.gateTipSub", { from: "alice", to: "sam", count: 1 }),
        "alice → sam (1 seat) · click for permission lens",
      );
      assert.equal(
        sayBoard("ov.gateTipSub", { from: "alice", to: "sam", count: 3 }),
        "alice → sam (3 seats) · click for permission lens",
      );
      assert.equal(sayBoard("ov.foldAllBtn", { count: 2 }), "Fold all (2)");
      assert.equal(sayBoard("interior.needsYou", { count: 2 }), "2 need you");
      const enAvatar = getSeatAvatar("pm", { isHub: true });
      assert.ok(enAvatar.roleZh.length > 0 && !/\p{Script=Han}/u.test(enAvatar.roleZh));

      setLanguage("zh");
      assert.equal(seatStateLabel(null, "start_failed"), "启动失败");
      assert.equal(seatStateLabel({ remote_reason: "holder_offline" }, "unknown"), "离线");
      assert.equal(seatStateLabel({ instance: "1" }, "unknown"), "已加入");
      assert.equal(seatStateLabel(null, "working"), "working");
      assert.equal(describeDirectionPermission(dirAb as never), "允许，按轮叫醒（turn）");
      assert.match(describePairTraffic(dirAb as never, dirBa as never), /2 条消息.*@a → @b/);
      assert.equal(sayBoard("ov.foldAllBtn", { count: 2 }), "全部折叠（2）");
      assert.equal(sayBoard("interior.needsYou", { count: 2 }), "2 个等你");
      assert.match(sayBoard("constel.islandTipSub", { status: "3 席位" }), /点击打开/);

      const ctx = contextReading({
        seat: "dev",
        instance: "1",
        signals: {
          context: {
            state: "known",
            used_tokens: 42_000,
            window_tokens: 200_000,
            used_percent: 21,
          },
        },
      });
      assert.ok(ctx !== null);
      assert.match(ctx.detailLabel, /21%/);

      const pairs = buildBoardPairEdges({
        objects: [
          { seat: "a", instance: "1", user: "alice" },
          { seat: "b", instance: "2", user: "alice" },
        ],
        rules: { version: 4, star: { hub: "a" } },
        me: "alice",
        localDevice: "mac",
        flowEdges: [],
      });
      assert.match(pairs.restSummary, /@a/);
      assert.match(pairs.restSummary, /\p{Script=Han}/u);

      const zhAvatar = getSeatAvatar("pm", { isHub: true });
      assert.match(zhAvatar.roleZh, /\p{Script=Han}/u);
    } finally {
      setLanguage(prev);
    }
  });

  it("enforces all 4 mandatory Slice 2 security & confirmation surfaces in EN and ZH (Decision 0054 §3)", () => {
    const prev = getLanguage();
    try {
      // Surface 1: External Link Confirmation (#link-confirm-sheet)
      setLanguage("en");
      assert.match(
        saySeat("drawer.linkSecurityNote"),
        /signed-in browser.*Verify the host and full address/,
      );
      setLanguage("zh");
      assert.equal(saySeat("drawer.linkTitle"), "打开外部链接吗？");
      assert.match(
        saySeat("drawer.linkSecurityNote"),
        /由会话写下.*已登录的浏览器.*夹带.*核对主机名和完整地址/,
      );

      // Surface 2: Queue Drop Confirmation
      setLanguage("en");
      assert.equal(
        saySeat("drawer.queueDropQuestion", { seat: "dev" }),
        "Take this message out of @dev's queue? It will not go to the session.",
      );
      assert.equal(
        describeQueueDropReply(
          { dropped: [{ id: "m1", sender: "alice", told: true }], kept: [] },
          { seat: "dev" },
        ).text,
        "Taken out by you. @alice is told.",
      );
      assert.equal(formatQueueSender({ kind: "person", name: "alice" }, "alice"), "you");
      const qNow = Date.parse("2027-01-02T12:00:00Z");
      assert.equal(formatQueueAge("2027-01-02T11:55:00Z", qNow), "5 min ago");

      setLanguage("zh");
      assert.equal(
        saySeat("drawer.queueDropQuestion", { seat: "dev" }),
        "要从 @dev 的队列里去掉这条消息吗？去掉后，它不会送给会话。",
      );
      assert.match(
        describeQueueDropReply(
          { dropped: [{ id: "m1", sender: "alice", told: true }], kept: [] },
          { seat: "dev" },
        ).text,
        /去掉.*@alice/,
      );
      assert.equal(formatQueueSender({ kind: "person", name: "alice" }, "alice"), "你");
      assert.equal(formatQueueAge("2027-01-02T11:55:00Z", qNow), "5 分钟前");

      // Surface 3: Host Permission-Mode Warnings & Seat Removal Confirmation (#seat-form-sheet)
      setLanguage("en");
      assert.match(saySeat("form.modeNoAskEachTimeHint"), /asks you each time/);
      assert.match(saySeat("form.confirmConfigChanged"), /config\.json changed/);
      const enRm = describeSeatRemovalImpact("team", "dev", {
        stays: false,
        running: "working",
        session: null,
        queued: 2,
        drops_at: null,
      });
      assert.ok(enRm.some((l) => l.text.includes("2 undelivered messages are dropped")));
      assert.equal(mapSeatAddErrorField({ code: "name_taken" }).field, "name");

      setLanguage("zh");
      assert.match(saySeat("form.modeNoAskEachTimeHint"), /逐次询问/);
      assert.match(saySeat("form.confirmModeNoAskDefault"), /逐次询问.*不会写入权限模式/);
      assert.match(saySeat("form.confirmConfigChanged"), /config\.json/);
      const zhRm = describeSeatRemovalImpact("team", "dev", {
        stays: false,
        running: "working",
        session: null,
        queued: 2,
        drops_at: null,
      });
      assert.ok(zhRm.some((l) => /2 条没送到的消息会被丢弃/.test(l.text)));
      assert.ok(zhRm.some((l) => /再发给它的新消息会立即拒收/.test(l.text)));
      assert.match(
        mapSeatAddErrorField({ message: "unknown dsh profile" }).message,
        /\p{Script=Han}/u,
      );

      // Surface 4: Change Session (#seat-rebind-sheet), Swapped-Seat Draft Guard, Secret-File Guard
      setLanguage("en");
      const enRebind = describeSeatRebindConsequences("team", "dev", {
        seat: "dev",
        instance: "inst-1",
        launcher: { code: "running" },
        unconfirmed: 2,
      });
      assert.ok(enRebind.some((l) => l.text.includes("2 currently unconfirmed")));
      assert.ok(enRebind.some((l) => l.text.includes("they are not sent again")));

      setLanguage("zh");
      const zhRebind = describeSeatRebindConsequences("team", "dev", {
        seat: "dev",
        instance: "inst-1",
        launcher: { code: "running" },
        unconfirmed: 2,
      });
      assert.ok(zhRebind.some((l) => /2 条未确认.*unconfirmed.*不会再次发送/.test(l.text)));
      assert.match(
        describeDisabledSessionReason(
          {
            session_id: "s1",
            seat: { line: "team", seat: "dev" },
            why_not: "is_seat",
            host: "claude-code",
          },
          "team",
          "dev",
        ),
        /\p{Script=Han}/u,
      );
      const wasDesc = describeWasSeat(
        {
          line: "team",
          seat: "dev",
          reason: "left",
          at: "2027-01-02T11:55:00Z",
          held: false,
          waiting: 0,
        },
        { canSelect: true },
      );
      assert.ok(wasDesc !== null && /\p{Script=Han}/u.test(wasDesc.summary));

      // Swapped-seat draft guard (same-seat.js)
      const watcher = watchSeat();
      watcher.see({ device_name: "mac", session_id: "s1" }, "mac");
      watcher.see(undefined, "mac");
      watcher.see({ device_name: "mac", session_id: "s2" }, "mac");
      assert.equal(
        watcher.note(),
        "现在已经是新会话在使用这个席位名了：发送前，请先重新看一遍你写的内容。",
      );
      setLanguage("en");
      assert.equal(
        watcher.note(),
        "A new session has this name now: read what you wrote before you send it.",
      );

      // Secret-file attach guard & compose helpers (drawer-compose.js)
      setLanguage("zh");
      assert.match(
        saySeat("compose.secretFileConfirm", { name: ".env" }),
        /要附加 \.env 吗？.*密钥或敏感文件.*14 天/,
      );
      assert.equal(formatSendButtonLabel(["dev", "qa"], "dev"), "发送给 @dev, @qa");
      assert.match(
        validatePartsAndBody(
          Array.from({ length: 12 }, (_, i) => ({
            id: `p${i}`,
            kind: "file" as const,
            name: `f${i}.txt`,
            text: "hi",
            sizeBytes: 10,
            overInlineLimit: false,
          })),
          "hi",
        ) ?? "",
        /\p{Script=Han}/u,
      );
      assert.match(
        formatQuoteAttribution({ fromKind: "person", fromName: "", messageId: null } as never, []),
        /引自你之前的消息/,
      );
      assert.match(
        summarizeMessageContent(
          { body: "", parts: [{ kind: "file", name: "notes.txt", text: "hi" }] },
          [],
        ),
        /文件.*notes\.txt/,
      );

      // Capabilities runtime helpers
      assert.match(formatForeignSeatNote("bob"), /"bob" 的席位/);
      assert.match(formatPersonPublishError({ code: "queue_full" }), /\p{Script=Han}/u);
      const rb = describeReplyBlocked("no_tool");
      assert.ok(rb !== null && /\p{Script=Han}/u.test(rb.fullText));
      const openExp = describeSeatOpenExposure({
        seat: "dev",
        instance: "1",
        opened_to: [{ user: "lan:bob", name: "bob", deliver: "turn" }],
        asks: "never",
      });
      assert.ok(openExp !== null && /\p{Script=Han}/u.test(openExp.summary));
    } finally {
      setLanguage(prev);
    }
  });

  it("keeps Seat Drawer state-object field labels aligned without mixed EN/ZH left columns", () => {
    const prev = getLanguage();
    try {
      const sampleSeat = {
        seat: "dev",
        instance: "inst-1",
        state: "working",
        host: "claude-code",
        session_name: "s-1",
        account: "default",
        waiting_for: null,
        undelivered: 1,
        unconfirmed: 0,
        usage: [],
        title: "Dev Seat",
        about: "Builds things",
        launcher: { code: "running" },
      };

      setLanguage("en");
      const enKeys = seatRow(sampleSeat).cells.map(([k]) => k);
      assert.ok(enKeys.includes("state"));
      assert.ok(enKeys.includes("host"));
      assert.ok(enKeys.includes("running"));
      assert.equal(saySeat("drawer.fieldState"), "state");
      assert.equal(saySeat("drawer.fieldYes"), "yes");
      assert.equal(saySeat("drawer.fieldNo"), "no");

      setLanguage("zh");
      const fieldKeys = [
        "drawer.fieldState",
        "drawer.fieldHours",
        "drawer.fieldTitle",
        "drawer.fieldAbout",
        "drawer.fieldHost",
        "drawer.fieldSession",
        "drawer.fieldAccount",
        "drawer.fieldRunning",
        "drawer.fieldContext",
        "drawer.fieldExposure",
        "drawer.fieldReply",
        "drawer.fieldUsage",
        "drawer.fieldQueued",
        "drawer.fieldName",
        "drawer.fieldLauncher",
        "drawer.fieldOpen",
        "drawer.fieldYes",
        "drawer.fieldNo",
      ] as const;
      for (const k of fieldKeys) {
        assert.match(saySeat(k), /\p{Script=Han}/u, `${k} must render Chinese in zh mode`);
      }
    } finally {
      setLanguage(prev);
    }
  });

  it("localizes For You, Threads, and Collab in both EN and ZH (including cross-slice constants)", () => {
    const prev = getLanguage();
    try {
      const now = Date.parse("2027-01-02T12:00:00Z");

      setLanguage("en");
      assert.equal(STATUS_TEXT.needs_you, "Needs you");
      assert.equal(KIND_TEXT.progress, "Progress");
      const enNd = normalizeLocalNotDelivered(
        {
          count: 1,
          messages: [
            {
              message_id: "m1",
              line: "team",
              seat: "qa",
              why: "seat_gone",
              written: "2027-01-02T11:55:00Z",
              at: "2027-01-02T11:55:00Z",
              body: "hello",
            },
          ],
        },
        now,
      );
      assert.equal(enNd.messages[0]?.whyText, "the seat is no more");
      assert.equal(formatNotDeliveredAge("2027-01-02T11:55:00Z", now), "5 min");
      assert.equal(formatForYouQuestionNotification("qa", "team").title, "@qa is asking you");
      assert.equal(agoText("2027-01-02T11:55:00Z", now), "5m ago");
      assert.equal(
        formatWildcardTagTitle(["worker-"]),
        "Seats named worker-… are started here when a message comes for them.",
      );
      assert.equal(saySeat("cap.writeFromDetails"), "Write to a seat from its details.");
      const enCaveats = describeForYouSeatCaveats({
        line: "team",
        seat: "qa",
        seatObj: { seat: "qa", instance: "1", state: "blocked", attention: { kind: "permission" } },
        lineKnown: true,
        cannotAnswer: true,
      });
      assert.match(enCaveats.cannotAnswer ?? "", /cannot reply to you/);
      assert.match(enCaveats.permissionWait ?? "", /does not answer the question/);

      setLanguage("zh");
      assert.equal(STATUS_TEXT.needs_you, "等你");
      assert.equal(STATUS_TEXT.active, "活跃");
      assert.equal(STATUS_TEXT.quiet, "静默");
      assert.equal(STATUS_TEXT.done, "已结束");
      assert.equal(KIND_TEXT.progress, "进展");
      assert.equal(KIND_TEXT.question, "提问");
      const zhNd = normalizeLocalNotDelivered(
        {
          count: 2,
          messages: [
            {
              message_id: "m1",
              line: "team",
              seat: "qa",
              why: "seat_gone",
              written: "2027-01-02T11:55:00Z",
              at: "2027-01-02T11:55:00Z",
              body: "hello",
            },
            {
              message_id: "m2",
              line: "team",
              seat: "qa",
              why: "too_long",
              written: "2027-01-02T11:50:00Z",
              at: "2027-01-02T11:50:00Z",
              body: "hello",
            },
          ],
        },
        now,
      );
      assert.equal(zhNd.messages[0]?.whyText, "那个席位没有了");
      assert.equal(zhNd.messages[1]?.whyText, "等得太久，过期了");
      assert.equal(formatNotDeliveredAge("2027-01-02T11:55:00Z", now), "5 分钟");
      assert.equal(formatForYouQuestionNotification("qa", "team").title, "@qa 在向你提问");
      assert.equal(agoText("2027-01-02T11:55:00Z", now), "5 分钟前");
      assert.match(formatWildcardTagTitle(["a-", "b-"]), /a-….*b-…/);
      assert.match(formatWildcardTagTitle(["a-", "b-"]), /\p{Script=Han}/u);
      assert.equal(saySeat("cap.writeFromDetails"), "请在席位详情里给它发消息。");
      assert.equal(sayForyou("collabView.filterNeedsYou"), "等你");

      const zhCaveats = describeForYouSeatCaveats({
        line: "team",
        seat: "qa",
        seatObj: { seat: "qa", instance: "1", state: "blocked", attention: { kind: "permission" } },
        lineKnown: true,
        cannotAnswer: true,
      });
      assert.match(zhCaveats.cannotAnswer ?? "", /这个席位不能回复你/);
      assert.match(zhCaveats.permissionWait ?? "", /不会回答/);

      const quota = normalizeAccountQuota(
        { state: "known", level: "at", observed_at: "2027-01-02T11:58:00Z" },
        now,
      );
      assert.ok(quota !== null && /\p{Script=Han}/u.test(quota.summary));

      const guard = dispatchGuard(
        { seat: "qa", instance: "1", state: "failed" },
        "qa",
        "pm",
        "mac",
      );
      assert.ok(guard !== null && /\p{Script=Han}/u.test(guard.reason));

      const dry = dryRunDispatch(
        { version: 4, seats: { dev: { publish: { allow: ["seat.qa"] } } } },
        new Map([
          ["dev", { seat: "dev", instance: "1", user: "alice" }],
          ["qa", { seat: "qa", instance: "2", user: "alice" }],
        ]),
        "alice",
        "dev",
        "qa",
        "turn",
      );
      assert.match(dry.headline, /\p{Script=Han}/u);
      assert.match(dry.detail, /\p{Script=Han}/u);

      // P1-2: ov.noAsk and cap.openUnaskedBadge stay unified in Chinese.
      assert.equal(sayBoard("ov.noAsk"), "不询问");
      assert.equal(saySeat("cap.openUnaskedBadge"), "不询问");

      // P1-3: rate-limited quota summary localizes cleanly and ranks in accountQuotaPools.
      const limZh = normalizeAccountQuota({ state: "limited", since: "2027-01-02T11:58:00Z" }, now);
      assert.equal(limZh?.summary, "已限流");
      const poolsZh = accountQuotaPools(
        [
          {
            seat: "qa",
            instance: "1",
            host: "claude-code",
            account_ref: "ref-a1",
            user: "alice",
          },
          {
            seat: "dev",
            instance: "2",
            host: "claude-code",
            account_ref: "ref-a1",
            user: "alice",
          },
        ],
        "alice",
        [
          {
            host: "claude-code",
            account_ref: "ref-a1",
            account_label: "work",
            quota: { state: "limited", since: "2027-01-02T11:58:00Z" },
          },
        ],
        now,
      );
      assert.equal(poolsZh[0]?.sub, "已限流");

      // P2-1 / P2-3: visualCols widens CJK capsules and seatStateLabel localizes unknown/offline/start_failed.
      assert.ok(visualCols("1 侧叫醒") > "1 侧叫醒".length);
      assert.equal(seatStateLabel(null, "offline"), "离线");
      const refItemsZh = buildDrawerReferenceItems({
        kind: "at",
        query: "",
        pickerOnly: false,
        currentSeat: "pm",
        seatLine: "line-a",
        me: "alice",
        localDevice: "mac",
        objects: new Map([
          ["pm", { seat: "pm", instance: "1", state: "idle", user: "alice" }],
          ["qa", { seat: "qa", instance: "2", state: "start_failed", user: "alice" }],
          [
            "ops",
            {
              seat: "ops",
              instance: null,
              state: "unknown",
              remote_reason: "holder_offline",
              user: "alice",
            },
          ],
        ]),
        cannotAnswer: null,
        messages: new Map(),
        extraTargets: new Set(),
      });
      assert.ok(refItemsZh.some((it) => it.seat === "qa" && it.sub.includes("启动失败")));
      assert.ok(refItemsZh.some((it) => it.seat === "ops" && it.sub.includes("离线")));

      const fanoutItemsZh = buildDrawerReferenceItems({
        kind: "at",
        query: "",
        pickerOnly: true,
        currentSeat: "pm",
        seatLine: "line-a",
        me: "alice",
        localDevice: "mac",
        objects: new Map([
          ["pm", { seat: "pm", instance: "1", state: "idle", user: "alice" }],
          ["qa", { seat: "qa", instance: "2", state: "start_failed", user: "alice" }],
          [
            "ops",
            {
              seat: "ops",
              instance: null,
              state: "unknown",
              remote_reason: "holder_offline",
              user: "alice",
            },
          ],
        ]),
        cannotAnswer: null,
        extraTargets: new Set(),
      });
      assert.ok(fanoutItemsZh.some((it) => it.seat === "qa" && it.sub === "启动失败"));
      assert.ok(fanoutItemsZh.some((it) => it.seat === "ops" && it.sub === "离线"));
    } finally {
      setLanguage(prev);
    }
  });

  it("invalidates rebuildAllLineThreads cache keys when the UI language changes (P1-1)", () => {
    const prev = getLanguage();
    try {
      const activeObj = new Map<string, Record<string, unknown>>([
        ["pm", { seat: "pm", instance: "1", state: "idle", user: "alice" }],
      ]);
      const otherObj = new Map<string, Record<string, unknown>>([
        ["qa", { seat: "qa", instance: "2", state: "idle", user: "alice" }],
      ]);
      const targetPage = {
        line: "line-a",
        me: "alice",
        localDevice: "mac",
        messages: new Map(),
        status: { objects: activeObj },
        threads: new Map(),
        closedThreads: new Set<string>(),
        allLines: new Map([
          [
            "line-a",
            {
              line: "line-a",
              messages: new Map(),
              objects: activeObj,
              threads: new Map(),
              msgRev: 1,
              objRev: 1,
              threadCacheKey: "",
            },
          ],
          [
            "line-b",
            {
              line: "line-b",
              messages: new Map(),
              objects: otherObj,
              threads: new Map(),
              msgRev: 1,
              objRev: 1,
              threadCacheKey: "",
            },
          ],
        ]),
        activeThreadCacheKey: "",
      };

      let calls = 0;
      const stubBuild = () => {
        calls += 1;
        return new Map();
      };

      setLanguage("en");
      rebuildAllLineThreads(targetPage as never, null, stubBuild as never);
      assert.equal(calls, 2);
      assert.ok(targetPage.activeThreadCacheKey.startsWith("en§"));
      assert.ok(targetPage.allLines.get("line-b")?.threadCacheKey.startsWith("en§"));

      // Same language + unchanged state hits cache.
      rebuildAllLineThreads(targetPage as never, null, stubBuild as never);
      assert.equal(calls, 2);

      // Switching to Chinese invalidates both active and inactive line caches.
      setLanguage("zh");
      rebuildAllLineThreads(targetPage as never, null, stubBuild as never);
      assert.equal(calls, 4);
      assert.ok(targetPage.activeThreadCacheKey.startsWith("zh§"));
      assert.ok(targetPage.allLines.get("line-b")?.threadCacheKey.startsWith("zh§"));
    } finally {
      setLanguage(prev);
    }
  });
});
