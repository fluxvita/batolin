// A local preview of batolin ui with synthetic data: no local process, no host CLI, no real
// accounts. It serves the real page through the real UiServer (same token, CSP, forwarded list),
// with a stand-in backend implementing the shipped 0034 UI page API across several lines:
//
//   starter      one person, one device, one seat (minimal entry state)
//   default      one person, one device, mesh grants without a hub
//   solo-desk    one person, one device, several seats with a star hub
//   my-fleet     one person, three devices, seats on each, a hub on one of them
//   scale-fleet  one person, multi-device wildcard pools and abnormal seats
//   team-line    three people, four devices, cross-user open gates
//
// Run (repo root):  pnpm install   then   node packages/local/demo/ui-demo.ts
// Open http://127.0.0.1:4700/ . Every visit starts a fresh UiServer and redirects to its
// one-time link, so the page can be opened any number of times.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  alsoTo as checkAlsoTo,
  askedParts as checkAskedParts,
  checkSizes,
  type Part,
  quoteText,
} from "@fluxvita/batolin-protocol/parts.ts";
import { EMPTY_DIRECTORY, validateRules } from "@fluxvita/batolin-protocol/rules.ts";
import { canonicalize } from "../src/hub/proposals/jcs.ts";
import { rulesChanges } from "../src/hub/proposals/rules-diff.ts";
import {
  BRIEF_QUEUE_DEFAULT,
  BRIEF_RECENT_DEFAULT,
  formatSeatBrief,
  omittedPreview,
  type SeatBrief,
  type SeatHandoffResult,
  sanitizePreview,
} from "../src/local/seat-handoff.ts";
import type { Party, SeatStats, Stats } from "../src/local/stats.ts";
import { describeProblem } from "../src/protocol/description.ts";
import { uiAssets } from "../src/ui/assets.ts";
import { enrichNotice, noticeDismissParams, noticeListParams } from "../src/ui/notices.ts";
import { handoffParams, queueDropParams, rebindParams } from "../src/ui/seats.ts";
import { LISTED, type UiBackend, UiServer } from "../src/ui/server.ts";

type Obj = Record<string, unknown>;
type Listener = { kind: "status" | "log"; params: Obj; onEvent: (e: Obj) => void };
type From = { kind: "seat" | "source" | "person"; name: string };
type MsgKind = "progress" | "question" | "review" | "done";

interface Msg {
  id: string;
  line: string;
  ts: string;
  subject: string;
  from: From;
  origin: string;
  kind?: MsgKind;
  stage?: "handed";
  reply_to: string | null;
  refs: string[];
  body: string;
  parts?: Part[];
  also_to?: string[];
}

interface DemoProposal {
  proposal_id: string;
  kind: string;
  created: string;
  expires_at: string;
  may_confirm: boolean;
  handover_to_me?: boolean;
  rejoin?: boolean;
  page: {
    title: string;
    widens: string[];
    lines: string[];
  };
}

interface DemoJoin {
  index: number;
  device_name: string;
  address: string;
  created: string;
  rejoin: boolean;
  verification_code: string;
}

interface DemoAccount {
  host: string;
  config_dir: string;
  default: boolean;
  hook: string;
  sessions: string;
}

const ME = "alice";
const LOCAL = "alice-laptop";
const PORT = Number(process.env["PORT"] ?? 4700);
const DEMO_AUTOPLAY = process.env["UI_DEMO_NO_AUTOPLAY"] !== "1";
let rebindSeq = 0;

function sha256Base64Url(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input), "utf8").digest("base64url");
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function makeProposalId(seed: string): string {
  return createHash("sha256").update(seed, "utf8").digest("base64url").slice(0, 22);
}

function reqErr(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function knownCtx(usedPercent: number, windowTokens = 200_000, usedTokens?: number): Obj {
  return {
    state: "known",
    used_percent: usedPercent,
    window_tokens: windowTokens,
    ...(usedTokens !== undefined ? { used_tokens: usedTokens } : {}),
    source: "statusline",
    observed_at: new Date(Date.now() - 45_000).toISOString(),
  };
}

function tokensOnlyCtx(usedTokens: number, source = "transcript"): Obj {
  return {
    state: "unknown",
    reason: "no_window_size",
    used_tokens: usedTokens,
    source,
    observed_at: new Date(Date.now() - 45_000).toISOString(),
  };
}

function seat(name: string, o: Obj = {}): Obj {
  return {
    seat: name,
    user: ME,
    state: "idle",
    host: "claude-code",
    account: "~/.claude",
    session_id: `sess-${name}`,
    session_name: name,
    instance: `inst-${name}`,
    title: null,
    about: null,
    title_by: null,
    about_by: null,
    waiting_for: null,
    attention: null,
    usage: [{ limit: "seat_hour", left: 40 }],
    undelivered: 0,
    unconfirmed: 0,
    launcher: null,
    signals: {
      context: knownCtx(Math.round(10 + Math.random() * 40)),
      quota_level: "ok",
    },
    ...o,
  };
}

function source(name: string, state = "connected"): Obj {
  return { seat: name, state, usage: [] };
}

interface Line {
  name: string;
  title: string | null;
  about: string | null;
  pending: boolean;
  rules: Obj;
  rulesText: string;
  objects: Map<string, Obj>;
  log: Obj[];
  queues: Map<string, Obj[]>;
  messages: Map<string, Msg>;
}

const lines: Line[] = [];
function line(name: string, rules: Obj, objs: Obj[]): Line {
  const fullRules = { limits: { seat_hour: 60 }, ...rules };
  const l: Line = {
    name,
    title: null,
    about: null,
    pending: false,
    rules,
    rulesText: `${JSON.stringify(fullRules, null, 2)}\n`,
    objects: new Map(objs.map((o) => [String(o["seat"]), o])),
    log: [],
    queues: new Map(),
    messages: new Map(),
  };
  lines.push(l);
  return l;
}

const starter = line("starter", { version: 1 }, [
  seat("claude", {
    account: "~/.claude",
    signals: { context: knownCtx(4), quota_level: "ok" },
  }),
]);
const fresh = line("fresh", { version: 1 }, []);
void starter;
void fresh;

const def = line(
  "default",
  {
    version: 1,
    sources: { github: { publish: ["t.github.>"] } },
    seats: [
      {
        match: ["alpha"],
        publish: { allow: ["seat.beta", "seat.gamma"] },
        subscribe: { allow: ["t.github.>"] },
      },
      {
        match: ["beta"],
        publish: { allow: ["seat.alpha", "seat.gamma"], deny: ["seat.gamma"] },
      },
    ],
    subscriptions: [{ seat: "alpha", subject: "t.github.>" }],
  },
  [
    seat("alpha", {
      account: "~/.claude",
      signals: { context: knownCtx(34), quota_level: "ok" },
    }),
    seat("beta", {
      host: "antigravity",
      account: "antigravity",
      signals: { context: knownCtx(22), quota_level: "near" },
    }),
    seat("gamma", {
      host: "codex",
      account: "~/.codex",
      state: "stopped",
      instance: null,
      permission_mode: "read-only",
      reply_blocked: "declared",
      signals: {},
    }),
    source("github"),
  ],
);

const solo = line("solo-desk", { version: 1, star: { hub: "lead" } }, [
  seat("lead", {
    account: "~/.claude-work",
    signals: { context: knownCtx(62, 200_000, 124_000), quota_level: "at" },
  }),
  seat("frontend", {
    host: "antigravity",
    account: "antigravity",
    signals: { context: tokensOnlyCtx(128_400), quota_level: "ok" },
  }),
  seat("backend", { account: "~/.claude" }),
  seat("tests", {
    host: "codex",
    account: "~/.codex",
    permission_mode: "workspace-write",
    failed_deliveries: 2,
    signals: {
      context: { ...knownCtx(38, 258_400, 98_200), source: "rollout" },
      quota_level: "ok",
    },
  }),
  seat("docs", { account: "~/.claude", state: "stopped", instance: null, signals: {} }),
  // The line's wake-ups of the day are used up: said at its top (#702).
  seat("review", {
    account: "~/.claude",
    undelivered: 1,
    usage: [
      { limit: "seat_hour", left: 12, max: 30, resets_at: null },
      {
        limit: "line_day",
        left: 0,
        max: 1000,
        resets_at: new Date(Date.now() + 3 * 3_600_000).toISOString(),
      },
    ],
  }),
  // This computer's @helper was refused: the name is this one's (below).
  seat("helper", { device_name: "alice-desktop", user: ME }),
  source("github"),
]);

const fleet = line(
  "my-fleet",
  {
    version: 2,
    star: { hub: "orch" },
  },
  [
    seat("ui", {
      host: "antigravity",
      account: "antigravity",
      signals: {
        context: knownCtx(86),
        quota_level: "near",
        activity: { last_tool: "edit_file", steps_this_turn: 4 },
        steps: {
          done: 3,
          total: 4,
          current: "验证 Safari 17 兼容写法",
          items: [
            { text: "复现 Safari 17 白屏报错", done: true },
            { text: "定位 structuredClone 选项不兼容", done: true },
            { text: "替换为安全深拷贝回退", done: true },
            { text: "验证登录页并截图归档", active: true },
          ],
        },
        transcript: [
          {
            at: new Date(Date.now() - 4 * 60_000).toISOString(),
            kind: "batolin",
            text: "[batch 01JF · from orch] 修复登录页 Safari 17 白屏回归，并跑完冒烟截图。",
          },
          {
            at: new Date(Date.now() - 3 * 60_000 - 40_000).toISOString(),
            kind: "tool_call",
            tool: "read_file",
            text: "src/auth/session-clone.ts (L1-L48)",
          },
          {
            at: new Date(Date.now() - 3 * 60_000 - 30_000).toISOString(),
            kind: "tool_result",
            tool: "read_file",
            text: "Found structuredClone(payload, { transfer }) unsupported on Safari 17.0 WebKit.",
          },
          {
            at: new Date(Date.now() - 2 * 60_000 - 15_000).toISOString(),
            kind: "unknown",
            text: "已跳过 1 条宿主内部系统帧（unknown marker）",
          },
          {
            at: new Date(Date.now() - 95_000).toISOString(),
            kind: "tool_call",
            tool: "edit_file",
            text: "src/auth/session-clone.ts — 替换为安全深拷贝回退函数",
          },
          {
            at: new Date(Date.now() - 60_000).toISOString(),
            kind: "assistant",
            text: "Replaced structuredClone transfer fallback; running final Safari 17 verification.",
          },
          {
            at: new Date(Date.now() - 42_000).toISOString(),
            kind: "assistant",
            text: "已替换 structuredClone transfer 选项并补齐 Safari 17 兼容单元测试，正在做登录页最终截图校验。",
          },
        ],
      },
    }),
    seat("dsh-qa", {
      host: "dsh",
      account: "~/.dsh",
      state: "working",
      closed: { until: new Date(Date.now() + 3 * 3600_000).toISOString(), others_only: true },
      signals: {
        context: knownCtx(47, 131_072),
        quota_level: "unknown",
        activity: { last_tool: "shell_exec", steps_this_turn: 3 },
        steps: {
          done: 2,
          total: 3,
          current: "核验 0036 zstd v4 会话帧流式解析",
          items: [
            { text: "载入 batolin-dsh 专用 profile", done: true },
            { text: "校验 plugin:batolin 来源护栏", done: true },
            { text: "核验 0036 zstd v4 会话帧流式解析", active: true },
          ],
        },
        transcript: [
          {
            at: new Date(Date.now() - 5 * 60_000).toISOString(),
            kind: "batolin",
            text: "[plugin:batolin · turn] 回归检查 dsh 适配器 zstd 逐帧读取与 question 信号上报。",
          },
          {
            at: new Date(Date.now() - 3 * 60_000).toISOString(),
            kind: "tool_call",
            tool: "shell_exec",
            text: "pnpm --filter @fluxvita/batolin test packages/local/test/dsh-transcript.test.ts",
          },
          {
            at: new Date(Date.now() - 2 * 60_000).toISOString(),
            kind: "tool_result",
            tool: "shell_exec",
            text: "pass 14 / fail 0 (duration 412ms) — zstd frame tail + unknown entry marker verified",
          },
          {
            at: new Date(Date.now() - 45_000).toISOString(),
            kind: "assistant",
            text: "zstd v4 帧解析与 context_window 百分比计算全部通过，正在校验 approval_timeout_seconds 默认边界。",
          },
        ],
      },
    }),
    seat("copy", {
      account: "~/.claude",
      signals: {
        context: knownCtx(28),
        quota_level: "ok",
        question: {
          kind: "question",
          priority: "P2",
          tool: null,
          title: "落地页首屏标语定稿",
          text: "初稿：「你的 Agent，不止在一台电脑上。」确认保留主标语还是换极简两行版？",
          detail: "两版均已通过桌面与 390px 移动端首屏折行检查，仅影响视觉节奏与字数密度。",
          options: [
            {
              id: "keep_main",
              label: "保留主标语「你的 Agent，不止在一台电脑上。」",
              desc: "跨设备心智最直接，首屏转化信息完整，推荐用于 0.2.0 首发页。",
              recommended: true,
            },
            {
              id: "minimal_two_line",
              label: "切换极简两行版（短标题 + 副标题）",
              desc: "留白更大，但需要副标题补足多机协同说明。",
            },
          ],
        },
        transcript: [
          {
            at: new Date(Date.now() - 6 * 60_000).toISOString(),
            kind: "batolin",
            text: "[batch 01JF · from alice] Refine the landing-page hero copy to highlight multi-device collaboration.",
          },
          {
            at: new Date(Date.now() - 5 * 60_000).toISOString(),
            kind: "assistant",
            text: "Checking the current hero layout and headline variants.",
          },
          {
            at: new Date(Date.now() - 4 * 60_000).toISOString(),
            kind: "tool_call",
            tool: "read_file",
            text: "docs/landing/hero.md",
          },
          {
            at: new Date(Date.now() - 3.5 * 60_000).toISOString(),
            kind: "tool_result",
            tool: "read_file",
            text: "Loaded 2 hero headline variants (42 lines).",
          },
          {
            at: new Date(Date.now() - 3 * 60_000).toISOString(),
            kind: "assistant",
            text: "Drafted two headline candidates and verified responsive line breaks across desktop and 390px mobile viewports.",
          },
          {
            at: new Date(Date.now() - 2.5 * 60_000).toISOString(),
            kind: "tool_call",
            tool: "run_command",
            text: "pnpm check:copy",
          },
          {
            at: new Date(Date.now() - 2.2 * 60_000).toISOString(),
            kind: "tool_result",
            tool: "run_command",
            text: "ok",
          },
          {
            at: new Date(Date.now() - 2 * 60_000).toISOString(),
            kind: "assistant",
            text: "Done.",
          },
        ],
      },
    }),
    seat("orch", {
      device_name: "alice-desktop",
      account: "~/.claude-work",
      signals: {
        context: knownCtx(41),
        quota_level: "near",
        background: {
          state: "known",
          count: 1,
          by_type: { shell: 0, subagent: 0, other: 1 },
          observed_at: new Date(Date.now() - 12_000).toISOString(),
          items: [
            {
              id: "cron-inbox-poll",
              kind: "cron",
              label: "队列巡检（每 60s）",
              detail: "监控未决提案与空闲席位状态",
              since: new Date(Date.now() - 42 * 60_000).toISOString(),
            },
          ],
        },
      },
    }),
    seat("ios", {
      device_name: "alice-desktop",
      account: "~/.claude-work",
      signals: {
        context: knownCtx(71),
        quota_level: "near",
        question: {
          kind: "question",
          priority: "P1",
          tool: null,
          ref: "example/mobile!100",
          url: "https://github.com/example/mobile/pull/100",
          title: "TestFlight 打包与 Bundle ID 决策",
          text: "TestFlight 用哪个 bundle id？（检测到 2 个可用签名配置）",
          detail:
            "Release 0.2.0 (build 214) 与旧版 TestFlight 通道存在 Bundle ID 分叉，零源码冲突，仅决定内测灰度组归属与通知证书。",
          options: [
            {
              id: "use_beta_bundle",
              label: "使用 com.example.app.beta 并自动推送内测组（推荐）",
              desc: "与线上生产 App 隔离安装，保留历史 213 灰度用户并自动触发回归校验。",
              recommended: true,
            },
            {
              id: "use_prod_bundle",
              label: "使用正式 com.example.app 打包但暂不发外部测试",
              desc: "仅上传 App Store Connect 内部测试，避免正式通道误触推送。",
            },
            {
              id: "manual_sign",
              label: "暂缓上传，由我本机手动核对证书后处理",
              desc: "保留当前构建产物在 alice-desktop，不触碰 TestFlight 状态。",
            },
          ],
        },
      },
    }),
    seat("api", {
      device_name: "alice-desktop",
      host: "codex",
      account: "~/.codex",
      state: "blocked",
      attention: { kind: "question", since: new Date(Date.now() - 11 * 60_000).toISOString() },
      waiting_for:
        "问你：网关限流缓存策略 3 选 1 — https://github.com/example/batolin/pull/380?tab=files https://münchen.de/docs http://insecure.example.com/a https://127.0.0.1/admin https://printer.local/status https://user:pass@github.com/secret",
      signals: {
        context: knownCtx(44),
        quota_level: "ok",
        question: {
          kind: "question",
          priority: "P1",
          tool: null,
          ref: "example/batolin#380",
          url: "https://github.com/example/batolin/pull/380",
          title: "网关限流缓存策略（需拍板）",
          text: "多线 board.follow 并发拉流时，限流窗口采用哪种缓存降级方案？",
          detail:
            "压测 40 个并发席位时，滑动窗口令牌桶在突发重连下会触发 429；需要在本地内存 LRU 与分段令牌桶之间确认默认策略。",
          options: [
            {
              id: "sliding_burst_lru",
              label: "启用分段令牌桶 + 30s 突发宽限窗口（推荐）",
              desc: "兼顾防刷与断线重连突发流量，p99 延迟增加 <2ms，无需额外依赖。",
              recommended: true,
            },
            {
              id: "strict_fixed_window",
              label: "维持严格固定窗口，仅把上限翻倍",
              desc: "改动最小，但在极端重连风暴下仍可能出现短时限流抖动。",
            },
            {
              id: "defer_api_cache",
              label: "暂缓改造，先只加监控告警指标",
              desc: "先观察线上真实流量分布，不改现有限流器。",
            },
          ],
        },
      },
    }),
    seat("build", {
      device_name: "linux-box",
      host: "codex",
      account: "~/.codex",
      permission_mode: "workspace-write",
      signals: {
        context: knownCtx(83),
        quota_level: "ok",
        activity: { last_tool: "bash", steps_this_turn: 7 },
        steps: {
          done: 4,
          total: 6,
          current: "构建 packages/cloud 产物",
          items: [
            { text: "拉取 tag v0.2.0 代码", done: true },
            { text: "安装冻结依赖 pnpm install", done: true },
            { text: "通过协议与单测检查", done: true },
            { text: "构建 packages/local 产物", done: true },
            { text: "构建 packages/cloud 产物", active: true },
            { text: "生成 dist/SHA256SUMS 校验", done: false },
          ],
        },
        transcript: [
          {
            at: new Date(Date.now() - 4 * 60_000).toISOString(),
            kind: "batolin",
            text: "[batch 01JG · from orch] Build 0.2.0 release tarballs from main and record SHA256SUMS.",
          },
          {
            at: new Date(Date.now() - 3 * 60_000).toISOString(),
            kind: "tool_call",
            tool: "bash",
            text: "pnpm --filter @fluxvita/batolin-cloud build",
          },
          {
            at: new Date(Date.now() - 50_000).toISOString(),
            kind: "assistant",
            text: "Built packages/local cleanly; compiling packages/cloud artifacts next.",
          },
        ],
      },
    }),
    seat("bench", {
      device_name: "linux-box",
      account: "~/.claude",
      signals: {
        context: knownCtx(22),
        quota_level: "ok",
        background: {
          state: "known",
          count: 2,
          by_type: { shell: 1, subagent: 1, other: 0 },
          observed_at: new Date(Date.now() - 8_000).toISOString(),
          items: [
            {
              id: "bg-bench-watch",
              kind: "shell",
              label: "pnpm test:bench --watch",
              detail: "持续采集 100 并发连接 p95 延迟基线",
              since: new Date(Date.now() - 14 * 60_000).toISOString(),
            },
            {
              id: "sub-flamegraph",
              kind: "subagent",
              label: "火焰图热点归因（research）",
              detail: "对比 v0.2.0 与 v0.2.1 帧分配差异",
              since: new Date(Date.now() - 5 * 60_000).toISOString(),
            },
          ],
        },
      },
    }),
    seat("crawler", {
      device_name: "linux-box",
      account: "~/.claude",
      state: "unknown",
      remote_reason: "设备休眠中",
      signals: {},
    }),
    source("feishu"),
    source("cron", "disconnected"),
  ],
);

const scale = line(
  "scale-fleet",
  {
    version: 2,
    star: { hub: "dispatch" },
  },
  [
    seat("dispatch", {
      account: "~/.claude-work",
      signals: { context: knownCtx(48), quota_level: "at" },
    }),
    seat("ops", {
      account: "~/.claude-work",
      state: "blocked",
      attention: { kind: "permission", since: new Date(Date.now() - 8 * 60_000).toISOString() },
      waiting_for: "批准命令：kubectl rollout restart deploy/relay",
      signals: {
        context: knownCtx(52),
        quota_level: "at",
        question: {
          kind: "permission",
          tool: "Bash",
          tool_use_id: "toolu_01ops_restart",
          text: "批准命令：kubectl rollout restart deploy/relay",
          options: null,
        },
      },
    }),
    seat("indexer", {
      device_name: "linux-box",
      account: "~/.claude-work",
      state: "failed",
      waiting_for: "OOM 连续重启 3 次，已停止自动拉起",
      signals: { context: { state: "unknown", reason: "not_read" }, quota_level: "at" },
    }),
    ...Array.from({ length: 8 }, (_, i) =>
      seat(`worker-${i + 1}`, {
        device_name: "linux-box",
        host: i % 2 === 0 ? "codex" : "claude-code",
        account: i % 2 === 0 ? "~/.codex" : "~/.claude",
        state: i < 5 ? "working" : i < 7 ? "idle" : "stopped",
        instance: i < 7 ? { pid: 4100 + i } : null,
        signals:
          i < 5
            ? {
                context: knownCtx(25 + i * 10),
                quota_level: "ok",
                activity: { last_tool: "bash", steps_this_turn: i + 2 },
                ...(i === 0
                  ? {
                      steps: {
                        done: 2,
                        total: 4,
                        current: "运行协议回归批次 #1",
                        items: [
                          { text: "同步最新协议包", done: true },
                          { text: "编译 TypeScript 产物", done: true },
                          { text: "运行协议回归批次 #1", active: true },
                          { text: "上报测试摘要给 dispatch", done: false },
                        ],
                      },
                    }
                  : {}),
              }
            : i < 7
              ? { context: knownCtx(18), quota_level: "ok" }
              : {},
      }),
    ),
    ...Array.from({ length: 7 }, (_, i) =>
      seat(`qa-${i + 1}`, {
        device_name: "alice-desktop",
        host: "antigravity",
        account: "antigravity",
        state: i < 3 ? "working" : "idle",
        signals: {
          context: knownCtx(20 + i * 8),
          quota_level: "near",
        },
      }),
    ),
    source("github"),
    source("sentry"),
  ],
);

const team = line(
  "team-line",
  {
    version: 3,
    star: { hub: "pm" },
    open: [
      {
        from: { match: ["pm"] },
        to: { user: "lan:sam", match: [{ prefix: "sam-" }] },
        deliver: "passive",
      },
      {
        from: { user: "lan:sam", match: [{ prefix: "sam-" }] },
        to: { match: ["pm"] },
        deliver: "passive",
      },
      {
        from: { match: ["pm"] },
        to: { user: "lan:mia", match: [{ prefix: "mia-" }] },
        deliver: "turn",
      },
      {
        from: { user: "lan:mia", match: [{ prefix: "mia-" }] },
        to: { match: ["pm"] },
        deliver: "turn",
      },
    ],
  },
  [
    seat("design", {
      user: ME,
      host: "antigravity",
      account: "antigravity",
      asks: null,
      mode: null,
      opened_to: [{ user: "lan:sam", name: "Sam", deliver: "passive" }],
    }),
    seat("spec", {
      user: ME,
      account: "~/.claude",
      asks: "never",
      mode: "bypassPermissions",
      opened_to: [
        { user: "lan:sam", name: "Sam", deliver: "passive" },
        { user: "lan:mia", name: "Mia", deliver: "turn" },
      ],
    }),
    seat("pm", {
      user: ME,
      device_name: "alice-desktop",
      account: "~/.claude-work",
      signals: { context: knownCtx(78), quota_level: "at" },
    }),
    seat("api", {
      user: ME,
      device_name: "alice-desktop",
      host: "codex",
      account: "~/.codex",
      permission_mode: "read-only",
      reply_blocked: "collaborators",
    }),
    // §6.2 Privacy boundary: foreign collaborators expose NO device_name or account by default.
    // `transparent_preview` simulates opt-in visibility when toggled in the UI.
    seat("sam-core", {
      user: "lan:sam",
      device_name: null,
      account: null,
      host: "claude-code",
      waiting_for: "Check https://github.com/example/batolin/pull/999",
      remote_reason: null,
      transparent_preview: {
        device_name: "sam-laptop",
        host: "claude-code",
        steps: {
          done: 3,
          total: 5,
          current: "补全中继层 from.kind 校验",
          items: [
            { text: "扩展信封 schema 支持 person", done: true },
            { text: "更新本机校验逻辑", done: true },
            { text: "补充单测覆盖率", done: true },
            { text: "补全中继层 from.kind 校验", active: true },
            { text: "更新 spec.md 协议章节", done: false },
          ],
        },
      },
    }),
    seat("sam-review", {
      user: "lan:sam",
      device_name: null,
      account: null,
      host: "claude-code",
      remote_reason: null,
      closed: { until: null, others_only: true },
      transparent_preview: { device_name: "sam-laptop", host: "claude-code" },
    }),
    seat("mia-web", {
      user: "lan:mia",
      device_name: null,
      account: null,
      host: "antigravity",
      remote_reason: null,
      transparent_preview: {
        device_name: "mia-desktop",
        host: "antigravity",
        steps: {
          done: 2,
          total: 3,
          current: "联调关系图谱画布",
          items: [
            { text: "实现四态线程列表", done: true },
            { text: "实现席位列表视图", done: true },
            { text: "联调关系图谱画布", active: true },
          ],
        },
      },
    }),
    seat("mia-qa", {
      user: "lan:mia",
      device_name: null,
      account: null,
      host: "codex",
      remote_reason: null,
      transparent_preview: { device_name: "mia-desktop", host: "codex" },
    }),
    seat("mia-docs", {
      user: "lan:mia",
      device_name: null,
      account: null,
      state: "starting",
      instance: null,
      signals: {},
      remote_reason: null,
      transparent_preview: { device_name: "mia-desktop", host: "claude-code" },
    }),
    source("github"),
    source("feishu"),
  ],
);

let current = "starter";

// --- 0034 Decision Inbox state (LAN hub simulation) -----------------------------------------

let inboxRev = 3;

const demoProposals: DemoProposal[] = [
  {
    proposal_id: makeProposalId("demo-proposal-rules-team-line"),
    kind: "line.rules",
    created: new Date(Date.now() - 11 * 60_000).toISOString(),
    expires_at: new Date(Date.now() + 19 * 60_000).toISOString(),
    may_confirm: true,
    page: {
      title: "更新 team-line 跨人规则：允许 sam-* 升级为 turn 投递",
      widens: [
        "放宽 open 规则：from sam-* -> to pm 从 passive 提升为 turn",
        "允许通配席位声明：qa-*（限 alice-desktop）",
      ],
      lines: [
        "line: team-line (rules version 3 -> 4)",
        "提交设备: alice-desktop (alice)",
        "未改变 deny 规则与跨用户默认黑盒隔离 (§6.2)",
      ],
    },
  },
  {
    proposal_id: makeProposalId("demo-proposal-hub-handover"),
    kind: "hub.handover",
    created: new Date(Date.now() - 4 * 60_000).toISOString(),
    expires_at: new Date(Date.now() + 26 * 60_000).toISOString(),
    may_confirm: true,
    handover_to_me: true,
    page: {
      title: `将局域网中枢移交至当前设备 (${LOCAL})`,
      widens: [`中枢数据目录将迁移到 ${LOCAL} 并从此设备接管控制面`],
      lines: [
        `目标设备: ${LOCAL}`,
        "原中枢设备: alice-desktop",
        "需通过 hub.accept 选择监听地址并二次确认",
      ],
    },
  },
];

const demoJoins: DemoJoin[] = [
  {
    index: 1,
    device_name: "alice-air",
    address: "192.168.1.48",
    created: new Date(Date.now() - 6 * 60_000).toISOString(),
    rejoin: false,
    verification_code: "A7F2-91C4",
  },
];

interface DemoForYouRow {
  message: Obj;
  read: boolean;
  answered: boolean;
  dismissed: boolean;
}

const demoForYou: DemoForYouRow[] = [
  {
    message: {
      id: "01JF0000000000000000000001",
      line: "my-fleet",
      ts: new Date(Date.now() - 25 * 60_000).toISOString(),
      subject: "person.local",
      from: { kind: "seat", name: "ios", instance: "1.1" },
      origin: "session",
      mark: "question",
      reply_to: null,
      refs: [],
      body: "Which bundle identifier should we sign for TestFlight: com.example.app or com.example.app.beta?",
    },
    read: false,
    answered: false,
    dismissed: false,
  },
  {
    message: {
      id: "01JF0000000000000000000002",
      line: "solo-desk",
      ts: new Date(Date.now() - 12 * 60_000).toISOString(),
      subject: "person.local",
      from: { kind: "seat", name: "lead", instance: "1.0" },
      origin: "session",
      mark: "question",
      reply_to: null,
      refs: [],
      body: "Should batolin seat enter open Terminal.app or iTerm2 by default on macOS?",
    },
    read: false,
    answered: false,
    dismissed: false,
  },
  {
    message: {
      id: "01JF0000000000000000000003",
      line: "my-fleet",
      ts: new Date(Date.now() - 8 * 60_000).toISOString(),
      subject: "person.local",
      from: { kind: "seat", name: "orch", instance: "1.0" },
      origin: "session",
      mark: "done",
      reply_to: null,
      refs: [],
      body: "Benchmark suite finished (+18% throughput across 30 seats).",
    },
    read: false,
    answered: false,
    dismissed: false,
  },
  {
    message: {
      id: "01JF0000000000000000000004",
      line: "my-fleet",
      ts: new Date(Date.now() - 3 * 60_000).toISOString(),
      subject: "person.local",
      from: { kind: "seat", name: "orch", instance: "1.0" },
      origin: "session",
      mark: "done",
      reply_to: null,
      refs: [],
      body: "Release notes draft ready for review at https://github.com/example/batolin/releases/tag/v0.3.0",
    },
    read: false,
    answered: false,
    dismissed: false,
  },
];

function demoForYouCounts(): { unread: number; questions: number } {
  return {
    unread: demoForYou.filter((x) => !x.read).length,
    questions: demoForYou.filter(
      (x) => x.message["mark"] === "question" && !x.answered && !x.dismissed,
    ).length,
  };
}

function emitDemoForYou(): void {
  const counts = demoForYouCounts();
  for (const onBoard of boardListeners) {
    onBoard({ type: "for_you", ...counts });
  }
}

interface DemoHubNotice {
  id: string;
  seq: number;
  at: number;
  action: string;
  said_at: number | null;
  put_away_at: number | null;
  device?: string;
  reason?: string;
  account?: string;
  line?: string;
}

const demoNoticeNowSec = Math.floor(Date.now() / 1000);
let demoNoticesRev = 1;
const demoHubNotices: DemoHubNotice[] = [
  {
    id: "hn-demo-1",
    seq: 15,
    at: demoNoticeNowSec - 1800,
    action: "device.added",
    device: "alice-studio",
    reason: "device_code",
    said_at: null,
    put_away_at: null,
  },
  {
    id: "hn-demo-2",
    seq: 14,
    at: demoNoticeNowSec - 5400,
    action: "collaborator.left",
    account: "lan:bob",
    line: "team-line",
    said_at: null,
    put_away_at: null,
  },
  {
    id: "hn-demo-3",
    seq: 13,
    at: demoNoticeNowSec - 86_400 * 2,
    action: "confirm_key.added",
    device: "alice-laptop",
    reason: "alice-desktop",
    said_at: demoNoticeNowSec - 86_400 * 2 + 120,
    put_away_at: demoNoticeNowSec - 86_400 * 2 + 120,
  },
  {
    id: "hn-demo-4",
    seq: 12,
    at: demoNoticeNowSec - 86_400 * 6,
    action: "invite.accepted",
    account: "lan:carol",
    line: "team-line",
    said_at: demoNoticeNowSec - 86_400 * 6 + 45,
    put_away_at: null,
  },
  {
    id: "hn-demo-5",
    seq: 11,
    at: demoNoticeNowSec - 86_400 * 14,
    action: "line.removed",
    line: "old-sprint",
    device: "alice-desktop",
    said_at: demoNoticeNowSec - 86_400 * 14 + 300,
    put_away_at: demoNoticeNowSec - 86_400 * 14 + 300,
  },
];

function demoNoticesSummary(): { waiting: number; rev: number } {
  return {
    waiting: demoHubNotices.filter((n) => n.said_at === null).length,
    rev: demoNoticesRev,
  };
}

const localListeners = new Set<(event: Obj) => void>();

function emitDemoNotices(): void {
  const counts = demoNoticesSummary();
  for (const onBoard of boardListeners) {
    onBoard({ type: "notices", ...counts });
  }
  for (const onLocal of localListeners) {
    onLocal({ status: { notices: counts } });
  }
}

// --- 0061 Hours without work (#1151 / #1195) simulation -------------------------------------

type DemoHoursDay = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
interface DemoHoursSpan {
  days: DemoHoursDay[];
  from: string;
  to: string;
}

const DEMO_HOURS_DAYS: readonly DemoHoursDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DEMO_HHMM_RE = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const DEMO_NAME_RE = /^[a-z0-9_-]{1,64}$/;
const DEMO_NOW_MAX_MS = 30 * 24 * 60 * 60_000;

let demoHoursRev = 1;
const demoHoursIgnoredEnv = (process.env["BATOLIN_DEMO_HOURS_IGNORED"] ?? "")
  .split("\n")
  .map((s) => s.trim())
  .filter((s) => s !== "");
const demoHoursState: {
  spans: DemoHoursSpan[];
  own_seats: boolean;
  tell_others: boolean;
  nowOverride: { state: "closed" | "open"; until: string | null } | null;
  seats: { line: string; seat: string; spans: DemoHoursSpan[] }[];
  ignored: string[];
} = {
  spans: [{ days: [...DEMO_HOURS_DAYS], from: "22:00", to: "08:00" }],
  own_seats: false,
  tell_others: false,
  nowOverride: {
    state: "closed",
    until: new Date(Date.now() + 4 * 3600_000).toISOString(),
  },
  seats: [
    {
      line: "my-fleet",
      seat: "dsh-qa",
      spans: [{ days: [...DEMO_HOURS_DAYS], from: "00:00", to: "23:59" }],
    },
  ],
  ignored: [...demoHoursIgnoredEnv],
};

function demoClosedWaitingCount(): number {
  let n = 0;
  for (const ln of lines) {
    for (const q of ln.queues.values()) {
      for (const item of q) {
        if (item["stage"] === "closed") n += 1;
      }
    }
  }
  return n;
}

function demoComputerHoursNow(): {
  closed: boolean;
  until: string | null;
  why: "spans" | "now" | null;
} {
  const ov = demoHoursState.nowOverride;
  if (ov !== null) {
    if (ov.until === null || Date.parse(ov.until) > Date.now()) {
      return { closed: ov.state === "closed", until: ov.until, why: "now" };
    }
    demoHoursState.nowOverride = null;
  }
  return { closed: false, until: null, why: null };
}

function demoSeatHoursStatus(entry: { line: string; seat: string; spans: DemoHoursSpan[] }): {
  closed: boolean;
  until: string | null;
} {
  if (entry.spans.length === 0) return { closed: false, until: null };
  return {
    closed: true,
    until: new Date(Date.now() + 3 * 3600_000).toISOString(),
  };
}

function demoHoursSummary(): {
  closed: boolean;
  until: string | null;
  why: "spans" | "now" | null;
  rev: number;
} {
  return { ...demoComputerHoursNow(), rev: demoHoursRev };
}

function demoHoursView(): Obj {
  const comp = demoComputerHoursNow();
  return {
    closed: comp.closed,
    until: comp.until,
    why: comp.why,
    own_seats: demoHoursState.own_seats,
    tell_others: demoHoursState.tell_others,
    spans: demoHoursState.spans.map((s) => ({ days: [...s.days], from: s.from, to: s.to })),
    seats: demoHoursState.seats.map((s) => {
      const st = demoSeatHoursStatus(s);
      const closed = comp.closed || st.closed;
      return {
        line: s.line,
        seat: s.seat,
        closed,
        until: closed ? (st.closed ? st.until : comp.until) : null,
        spans: s.spans.map((x) => ({ days: [...x.days], from: x.from, to: x.to })),
      };
    }),
    waiting: demoClosedWaitingCount(),
    waiting_long: [],
    ignored: [...demoHoursState.ignored],
  };
}

function validateDemoSpans(raw: unknown): DemoHoursSpan[] {
  if (!Array.isArray(raw)) throw reqErr("bad_request", "spans must be an array");
  if (raw.length > 32) throw reqErr("bad_request", "at most 32 spans");
  const out: DemoHoursSpan[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw reqErr("bad_request", "invalid span");
    }
    const rec = item as Obj;
    const daysRaw = Array.isArray(rec["days"]) ? rec["days"] : [];
    const days = DEMO_HOURS_DAYS.filter((d) => daysRaw.includes(d));
    const from = typeof rec["from"] === "string" ? rec["from"] : "";
    const to = typeof rec["to"] === "string" ? rec["to"] : "";
    if (days.length === 0 || days.length !== daysRaw.length) {
      throw reqErr("bad_request", "invalid days");
    }
    if (!DEMO_HHMM_RE.test(from) || !DEMO_HHMM_RE.test(to) || from === to) {
      throw reqErr("bad_request", "invalid from/to time");
    }
    out.push({ days, from, to });
  }
  return out;
}

function syncDemoSeatClosedStates(): void {
  const comp = demoComputerHoursNow();
  const othersOnly = !demoHoursState.own_seats;
  for (const ln of lines) {
    for (const [seatName, obj] of ln.objects) {
      if (!("instance" in obj)) continue;
      if (obj["user"] !== ME) continue;
      const dev = typeof obj["device_name"] === "string" ? obj["device_name"] : LOCAL;
      if (dev !== LOCAL) continue;
      const seatOverride = demoHoursState.seats.find(
        (s) => s.line === ln.name && s.seat === seatName,
      );
      const seatSt =
        seatOverride !== undefined
          ? demoSeatHoursStatus(seatOverride)
          : { closed: false, until: null };
      const closed = comp.closed || seatSt.closed;
      const nextClosed = closed
        ? { until: seatSt.closed ? seatSt.until : comp.until, others_only: othersOnly }
        : null;
      if (JSON.stringify(obj["closed"] ?? null) !== JSON.stringify(nextClosed)) {
        setState(ln, seatName, { closed: nextClosed });
      }
    }
  }
}

function emitDemoHours(): void {
  demoHoursRev += 1;
  syncDemoSeatClosedStates();
  const summary = demoHoursSummary();
  for (const onLocal of localListeners) {
    onLocal({ status: { hours: summary } });
  }
}

interface DemoNotDelivered {
  message_id: string;
  line: string;
  seat: string;
  written: string;
  at: string;
  why: string;
  body: string;
}

const demoNotDelivered: DemoNotDelivered[] = [
  {
    message_id: "01JFND00000000000000000004",
    line: "my-fleet",
    seat: "canary-runner",
    written: new Date(Date.now() - 14 * 60_000).toISOString(),
    at: new Date(Date.now() - 11 * 60_000).toISOString(),
    why: "seat_gone",
    body: "Verify canary rollout metrics before promoting build 42\nInclude p99 latency check.",
  },
  {
    message_id: "01JFND00000000000000000003",
    line: "team-line",
    seat: "deploy-bot",
    written: new Date(Date.now() - 48 * 60_000).toISOString(),
    at: new Date(Date.now() - 45 * 60_000).toISOString(),
    why: "not_allowed",
    body: "Trigger staging smoke suite on release-candidate branch",
  },
  {
    message_id: "01JFND00000000000000000002",
    line: "my-fleet",
    seat: "bench-2",
    written: new Date(Date.now() - 3 * 3600_000).toISOString(),
    at: new Date(Date.now() - 2 * 3600_000).toISOString(),
    why: "too_long",
    body: "Re-run cold-start memory benchmark with 64 concurrent workers and export flamegraph summary",
  },
  {
    message_id: "01JFND00000000000000000001",
    line: "solo-desk",
    seat: "sync-worker",
    written: new Date(Date.now() - 6 * 3600_000).toISOString(),
    at: new Date(Date.now() - 5 * 3600_000).toISOString(),
    why: "refused",
    body: "Push weekly changelog snapshot",
  },
];

const demoHubAddresses = [
  { address: "192.168.1.20:7420", interface: "en0" },
  { address: "10.0.0.15:7420", interface: "utun0" },
];

const demoAccounts: DemoAccount[] = [
  {
    host: "claude-code",
    config_dir: "~/.claude",
    default: true,
    hook: "installed",
    sessions: "3 open",
  },
  {
    host: "claude-code",
    config_dir: "~/.claude-work",
    default: false,
    hook: "installed",
    sessions: "1 open",
  },
  {
    host: "antigravity",
    config_dir: "~/.gemini/antigravity",
    default: true,
    hook: "installed",
    sessions: "2 open",
  },
  {
    host: "dsh",
    config_dir: "~/.dsh",
    default: false,
    hook: "plugin installed (explicit)",
    sessions: "1 open",
  },
  {
    host: "codex",
    config_dir: "~/.codex",
    default: true,
    hook: "not installed",
    sessions: "none",
  },
];

function proposalListRows(): Obj[] {
  return demoProposals.map((p) => ({
    proposal_id: p.proposal_id,
    kind: p.kind,
    created: p.created,
    expires_at: p.expires_at,
    may_confirm: p.may_confirm,
  }));
}

function joinListRows(): Obj[] {
  return demoJoins.map((j) => ({
    index: j.index,
    device_name: j.device_name,
    address: j.address,
    created: j.created,
    rejoin: j.rejoin,
  }));
}

function proposalContentHash(p: DemoProposal): string {
  return sha256Base64Url({
    proposal_id: p.proposal_id,
    kind: p.kind,
    page: p.page,
  });
}

function validateDemoPassphrase(proof: unknown): void {
  if (proof === null || typeof proof !== "object") {
    throw reqErr("bad_proof", "proof must be { kind: 'passphrase', passphrase }");
  }
  const p = proof as { kind?: unknown; passphrase?: unknown };
  if (p.kind !== "passphrase" || typeof p.passphrase !== "string" || p.passphrase.length === 0) {
    throw reqErr("bad_proof", "passphrase proof is required");
  }
  if (p.passphrase === "wrong" || p.passphrase.length < 4) {
    throw reqErr("bad_passphrase", "passphrase does not unlock the confirm key");
  }
}

// --- the stand-in backend -------------------------------------------------------------------

const listeners = new Map<string, Set<Listener>>();
for (const l of lines) listeners.set(l.name, new Set());
const boardListeners = new Set<(event: Obj) => void>();

function broadcastInbox(): void {
  inboxRev++;
  const payload = {
    type: "inbox",
    rev: inboxRev,
    proposals: proposalListRows(),
    joins: joinListRows(),
  };
  for (const onBoard of boardListeners) onBoard(payload);
}

function lineOf(name: string | null): Line {
  return lines.find((l) => l.name === (name ?? current)) ?? (lines[0] as Line);
}

function matches(params: Obj, record: Obj): boolean {
  if (typeof params["seat"] === "string" && params["seat"] !== "") {
    const from = record["from"] as { name?: string } | undefined;
    if (record["seat"] !== params["seat"] && from?.name !== params["seat"]) return false;
  }
  if (typeof params["subject"] === "string" && params["subject"] !== "") {
    if (!String(record["subject"] ?? "").includes(params["subject"])) return false;
  }
  return true;
}

function setState(l: Line, name: string, patch: Obj) {
  const o = l.objects.get(name);
  if (o === undefined) return;
  Object.assign(o, patch);
  for (const li of listeners.get(l.name) ?? []) {
    if (li.kind === "status") li.onEvent({ event: "state", status: { ...o } });
  }
  for (const onBoard of boardListeners) {
    onBoard({ type: "status", line: l.name, status: { ...o } });
  }
  record(l, { type: "state", seat: name, action: String(o["state"]) });
}

function record(l: Line, r: Obj, ts = new Date().toISOString()) {
  const full = { ts, line: l.name, ...r };
  l.log.push(full);
  if (l.log.length > 600) l.log.shift();
  for (const li of listeners.get(l.name) ?? []) {
    if (li.kind === "log" && matches(li.params, full)) li.onEvent({ event: "log", record: full });
  }
}

let seq = 0;
const mid = () =>
  `01JF${String(Date.now() % 100_000_000_000_000).padStart(14, "0")}${String(seq++).padStart(8, "0")}`;

function send(
  l: Line,
  from: From,
  to: string,
  body: string,
  o: {
    reply_to?: string | null;
    refs?: string[];
    ago?: number;
    kind?: MsgKind;
    mode?: string;
    stage?: "closed" | "queued" | "hold" | "handed" | "unconfirmed" | "failed";
    until?: string | null;
    urgent?: boolean;
    /** Handed over only after so many ms, as to a session in a turn. */
    wait?: number;
    parts?: Part[] | null;
    also_to?: string[] | null;
  } = {},
): Msg {
  const ts = new Date(Date.now() - (o.ago ?? 0) * 60_000).toISOString();
  const stage = o.stage ?? "handed";
  const m: Msg = {
    id: mid(),
    line: l.name,
    ts,
    subject: to,
    from,
    origin: from.kind === "source" ? "external" : from.kind === "person" ? "person" : "session",
    ...(o.kind !== undefined ? { kind: o.kind } : {}),
    ...(stage === "handed" ? { stage } : {}),
    reply_to: o.reply_to ?? null,
    refs: o.refs ?? [],
    body,
    ...(o.parts !== undefined && o.parts !== null ? { parts: o.parts } : {}),
    ...(o.also_to !== undefined && o.also_to !== null ? { also_to: o.also_to } : {}),
  };
  l.messages.set(m.id, m);
  const seatName = to.startsWith("seat.") ? to.slice(5) : undefined;
  if (seatName !== undefined) {
    const q = l.queues.get(seatName) ?? [];
    q.push({
      message: { id: m.id, ts, subject: to, from, body },
      stage,
      mode: o.mode ?? "turn",
      ...(stage === "closed" ? { until: o.until ?? null } : {}),
    });
    l.queues.set(seatName, q.slice(-8));
  }
  const said = { subject: to, from, message_id: m.id, ...(o.urgent ? { urgent: true } : {}) };
  record(l, { type: "accepted", ...said }, ts);
  if (stage === "handed") {
    const handed = () =>
      record(l, { type: "handed", seat: seatName, ...said, mode: o.mode ?? "turn" }, ts);
    if (o.wait === undefined) handed();
    else later(o.wait, handed);
  }
  return m;
}

const S = (name: string): From => ({ kind: "seat", name });
const P: From = { kind: "person", name: ME };
const later = (ms: number, fn: () => void) => setTimeout(fn, ms);
const laterAutoplay = (ms: number, fn: () => void) => (DEMO_AUTOPLAY ? later(ms, fn) : undefined);

function work(
  l: Line,
  name: string,
  task: Msg,
  report: string,
  o: { ms?: number; progress?: string } = {},
) {
  const ms = o.ms ?? 9000 + Math.random() * 7000;
  setState(l, name, { state: "working" });
  if (o.progress !== undefined) {
    later(ms * 0.45, () =>
      send(
        l,
        S(name),
        task.from.kind === "person" ? `person.${task.from.name}` : `seat.${task.from.name}`,
        o.progress as string,
        { reply_to: task.id, kind: "progress" },
      ),
    );
  }
  later(ms, () => {
    const back =
      task.from.kind === "person" ? `person.${task.from.name}` : `seat.${task.from.name}`;
    send(l, S(name), back, report, { reply_to: task.id, kind: "done" });
    setState(l, name, { state: "idle" });
  });
}

function askPerson(l: Line, name: string, task: Msg, question: string) {
  const q = send(l, S(name), `person.${ME}`, question, { reply_to: task.id, kind: "question" });
  setState(l, name, {
    state: "blocked",
    attention: { kind: "question", since: q.ts },
    waiting_for: `问你：${question.split("\n")[0]}`,
  });
}

function needPermission(l: Line, name: string, what: string) {
  setState(l, name, {
    state: "blocked",
    attention: { kind: "permission", since: new Date().toISOString() },
    waiting_for: what,
  });
}

// --- seed synthetic history -----------------------------------------------------------------

function seedFleet() {
  const l = fleet;
  // Historical records present only in log.query (never pushed by live log.follow):
  // an old "current line became my-fleet" event must not override current="starter".
  record(
    l,
    { type: "line", line: "my-fleet", action: "current" },
    new Date(Date.now() - 90 * 60_000).toISOString(),
  );
  record(
    l,
    { type: "notice", seat: "orch", reason: "history-only-backfill" },
    new Date(Date.now() - 85 * 60_000).toISOString(),
  );
  const t1 = send(
    l,
    P,
    "seat.orch",
    "发布 0.2.0：打 release 包、跑一轮基准、出 iOS beta\n今晚之前给我一个能发的版本。",
    { ago: 38 },
  );
  send(
    l,
    S("orch"),
    `person.${ME}`,
    "收到，拆成四件：build 打包，bench 跑基准，ios 出 TestFlight，ui 顺手把发布说明页对齐新样式。做完我汇总给你。",
    { reply_to: t1.id, ago: 37, kind: "progress" },
  );
  const b = send(
    l,
    S("orch"),
    "seat.build",
    "打 0.2.0 release 包\n从 main 打，产物放 dist/，顺便算校验和。",
    { refs: [t1.id], ago: 37 },
  );
  // Not delivered: to @ui, and from @orch (its details say so, #731).
  record(l, { type: "expired", seat: "ui", message_id: b.id, reason: "expired" });
  const be = send(
    l,
    S("orch"),
    "seat.bench",
    "跑基准，对比 0.1.0\n重点看 wait 的延迟和 30 个席位时的吞吐。",
    { refs: [t1.id], ago: 36 },
  );
  send(
    l,
    S("bench"),
    "seat.orch",
    "做完了：wait 的 p50 从 41ms 降到 28ms，p99 持平；30 个席位吞吐 +18%。报告在 bench/0.2.0.md。",
    { reply_to: be.id, ago: 12, kind: "done" },
  );
  const io = send(
    l,
    S("orch"),
    "seat.ios",
    "出 iOS TestFlight beta\n用 0.2.0 的 tag，build 号接着上次的 213。",
    { refs: [t1.id], ago: 36 },
  );
  const notes = send(
    l,
    S("orch"),
    "seat.ui",
    "发布说明页对齐新样式\n纸色底、琥珀强调、工程线。等你手上的事做完再弄。",
    { refs: [t1.id], ago: 35, stage: "queued" },
  );
  send(
    l,
    S("build"),
    "seat.orch",
    "进展：依赖装完了，正在编译 local 和 cloud 两个包，大约还要 6 分钟。",
    { reply_to: b.id, ago: 4, kind: "progress" },
  );
  setState(l, "build", { state: "working" });

  const t2 = send(
    l,
    { kind: "source", name: "feishu" },
    "seat.orch",
    "飞书反馈：登录页在 Safari 上白屏\n3 位用户反馈，都是 macOS Safari 17。",
    { ago: 20 },
  );
  const fix = send(
    l,
    S("orch"),
    "seat.ui",
    "排查登录页 Safari 白屏\n飞书来的反馈，优先级高于发布说明页。",
    { refs: [t2.id], ago: 19 },
  );
  send(
    l,
    S("ui"),
    "seat.orch",
    "定位到了：用了 Safari 17 还不支持的 structuredClone 选项，正在改成兼容写法。",
    { reply_to: fix.id, ago: 3 },
  );
  setState(l, "ui", { state: "working" });

  const t3 = send(l, P, "seat.copy", "改落地页首屏文案，突出「多台设备上的 Agent 互相派活」", {
    ago: 30,
  });
  send(
    l,
    S("copy"),
    `person.${ME}`,
    "初稿：\n「你的 Agent，不止在一台电脑上。」\n副标题：让不同设备、不同账号的 Agent 按名字互相派活、互相等结果。\n已放进 site/hero.md。",
    { reply_to: t3.id, ago: 26, kind: "review" },
  );

  // Older quiet thread (>24h ago) to exercise folding into "较早静默".
  const old = send(l, P, "seat.api", "核对 0.1.9 迁移脚本的旧字段兼容性", { ago: 1620 });
  send(l, S("api"), "seat.orch", "已看了一遍脚本，等发布窗口确认后再决定是否清理旧列。", {
    reply_to: old.id,
    ago: 1580,
  });

  setState(l, "ios", { state: "working" });
  const acct = send(
    l,
    S("ios"),
    "seat.api",
    "给 TestFlight 审核准备一个测试账号\n审核要能登录，账号放进审核备注。",
    { refs: [io.id], ago: 30 },
  );
  send(
    l,
    S("api"),
    "seat.ios",
    "建好了：review@example.com，密码在 1Password 的「App Review」里。",
    { reply_to: acct.id, ago: 22, kind: "done" },
  );

  const lan = send(
    l,
    P,
    "seat.orch",
    "把局域网中枢从 alice-desktop 移到 linux-box\n不停机，各设备不用重新配对。",
    { ago: 95 },
  );
  send(
    l,
    S("orch"),
    `person.${ME}`,
    "收到，分三步：api 先导出规则和账号，bench 在 linux-box 上起新中枢并压测，最后我来发起移交。",
    { reply_to: lan.id, ago: 94, kind: "progress" },
  );
  const ex = send(l, S("orch"), "seat.api", "导出局域网中枢的规则和账号\n按 #244 的格式。", {
    refs: [lan.id],
    ago: 93,
  });
  send(l, S("api"), "seat.orch", "导出好了：4 条 line 的规则、3 个账号，文件在 hub-export.json。", {
    reply_to: ex.id,
    ago: 70,
    kind: "done",
  });
  const up = send(l, S("orch"), "seat.bench", "在 linux-box 上起新中枢并压测 30 个席位", {
    refs: [lan.id],
    ago: 68,
  });
  send(
    l,
    S("bench"),
    "seat.orch",
    "新中枢起来了，压测跑了一半：目前没有丢消息，等基准任务占用的机器空出来再跑另一半。",
    { reply_to: up.id, ago: 41 },
  );
  send(l, S("orch"), "seat.crawler", "移交前通知 linux-box 上的常驻任务暂停", {
    refs: [lan.id],
    ago: 40,
  });
  askPerson(
    l,
    "ios",
    io,
    "TestFlight 用哪个 bundle id？\n现在有 com.example.app 和 com.example.app.beta 两个。",
  );
  send(l, S("orch"), "seat.dsh-qa", "回归完桌面端构建后，再补跑一遍多端消息队列边界用例。", {
    ago: 1,
    stage: "closed",
    until: new Date(Date.now() + 3 * 3600_000).toISOString(),
  });

  laterAutoplay(14000, () => {
    send(
      l,
      S("build"),
      "seat.orch",
      "打好了：dist/batolin-0.2.0.tgz（2.1 MB），校验和写进 dist/SHA256SUMS。",
      { reply_to: b.id, kind: "done" },
    );
    setState(l, "build", { state: "idle" });
  });
  laterAutoplay(22000, () => {
    send(l, S("ui"), "seat.orch", "修好了：换成了 JSON 往返，Safari 17 / 16 都验证过，登录正常。", {
      reply_to: fix.id,
      kind: "done",
    });
    later(1500, () =>
      send(
        l,
        S("orch"),
        `person.${ME}`,
        "飞书那个 Safari 白屏修好了，ui 已验证。我回复了反馈群。",
        { reply_to: t2.id, kind: "done" },
      ),
    );
    later(4000, () =>
      work(l, "ui", notes, "发布说明页换好了：纸色底、琥珀强调、工程线，截图在 site/notes.png。", {
        progress: "开始改发布说明页的样式。",
        ms: 16000,
      }),
    );
  });
}

let reviewMsg: Msg | null = null;
function seedSolo() {
  const l = solo;
  const t = send(
    l,
    P,
    "seat.lead",
    "给席位接入能力（#288）做完并补测试\n我想今天能在本机直接进入一个席位的会话。",
    { ago: 25 },
  );
  send(
    l,
    S("lead"),
    `person.${ME}`,
    "收到，拆成三件：backend 实现接入，tests 补测试，review 最后过一遍再发预发布包。",
    { reply_to: t.id, ago: 24, kind: "progress" },
  );
  const a = send(
    l,
    S("lead"),
    "seat.backend",
    "实现本机席位接入命令\n按 #288：本机席位直接打开终端接入。",
    { refs: [t.id], ago: 24 },
  );
  const b = send(
    l,
    S("lead"),
    "seat.tests",
    "给席位接入补测试\n覆盖本机、别的设备、席位不在三种。",
    { refs: [t.id], ago: 23 },
  );
  const c = send(l, S("lead"), "seat.review", "review 改动，没问题就发 next 预发布包", {
    refs: [t.id],
    ago: 23,
    stage: "queued",
  });
  send(
    l,
    S("backend"),
    "seat.lead",
    "进展：本机这条路通了，正在处理别的设备上的席位（返回接入命令）。",
    { reply_to: a.id, ago: 2 },
  );
  setState(l, "backend", { state: "working" });
  send(l, S("tests"), "seat.lead", "测试写完了：12 个，全部通过。", {
    reply_to: b.id,
    ago: 6,
    kind: "done",
  });
  needPermission(l, "review", "批准命令：pnpm publish --tag next");
  laterAutoplay(18000, () => {
    send(l, S("backend"), "seat.lead", "做完了：别的设备上的席位会返回在哪台、用什么命令进入。", {
      reply_to: a.id,
    });
    setState(l, "backend", { state: "idle" });
  });
  reviewMsg = c;
}

function seedTeam() {
  const l = team;
  const t = send(
    l,
    P,
    "seat.pm",
    "第 12 周冲刺：控制台 0.2.1 的协作视图\nsam 负责核心，mia 负责前端和测试，我来定交互。",
    { ago: 50 },
  );
  send(
    l,
    S("pm"),
    `person.${ME}`,
    "好，排成三件：sam-core 梳理人发件协议草案，mia-web 做协作视图，sam-review 审改动。",
    { reply_to: t.id, ago: 49, kind: "progress" },
  );
  const a = send(
    l,
    S("pm"),
    "seat.sam-core",
    "整理操作者发件协议草案\n定义信封 from.kind = person 时的规则校验。",
    { refs: [t.id], ago: 48 },
  );
  const b = send(l, S("pm"), "seat.mia-web", "做协作视图：任务线程 + 关联图", {
    refs: [t.id],
    ago: 48,
  });
  const c = send(l, S("pm"), "seat.sam-review", "审 sam-core 的协议改动", {
    refs: [t.id],
    ago: 47,
  });
  send(l, S("sam-core"), "seat.pm", "进展：信封和校验改完了，在补中继那边的核对。", {
    reply_to: a.id,
    ago: 5,
  });
  setState(l, "sam-core", { state: "working" });
  send(l, S("mia-web"), "seat.pm", "任务列表和线程视图做完了，关联图在等协议定下来再接。", {
    reply_to: b.id,
    ago: 9,
  });
  setState(l, "sam-review", { state: "working" });
  askPerson(l, "sam-review", c, "规则格式要不要升到 v4？\n还是先在 v3 里加一个可选键？");
  const gh = send(
    l,
    { kind: "source", name: "github" },
    "seat.pm",
    "GitHub：PR #307 有新评论（席位信号规格）",
    { ago: 7 },
  );
  send(l, S("pm"), "seat.sam-core", "看一下 #307 的新评论，跟你手上的协议改动有关", {
    refs: [gh.id],
    ago: 6,
  });
  laterAutoplay(20000, () => {
    send(l, S("sam-core"), "seat.pm", "做完了：中继和收件设备校验用例全部通过。", {
      reply_to: a.id,
    });
    setState(l, "sam-core", { state: "idle" });
  });
}

function seedDefault() {
  const l = def;
  const t = send(l, P, "seat.alpha", "把 README 里的安装步骤改成先 batolin start 再开会话", {
    ago: 15,
  });
  send(l, S("alpha"), `person.${ME}`, "改好了，顺便补了平台支持说明。", {
    reply_to: t.id,
    ago: 11,
    kind: "done",
  });
  const t2 = send(l, S("alpha"), "seat.beta", "帮我看一下这段 README 的英文是否通顺", { ago: 10 });
  send(l, S("beta"), "seat.alpha", "通顺，两处小改动已标出。", {
    reply_to: t2.id,
    ago: 9,
    kind: "done",
  });
}

function seedScale() {
  const l = scale;
  const r = send(l, P, "seat.dispatch", "晚间回归与中继灰度发布（18 席位并行）", { ago: 35 });
  send(
    l,
    S("dispatch"),
    `person.${ME}`,
    "已分配给 worker-1..5 跑构建回归，qa-1..3 跑端到端验证，ops 准备灰度滚动。",
    { reply_to: r.id, ago: 34, kind: "progress" },
  );
  send(l, S("dispatch"), "seat.worker-1", "编译并运行协议单测批次 #1", { refs: [r.id], ago: 33 });
  send(l, S("dispatch"), "seat.qa-1", "执行多机断网重连验证套件", { refs: [r.id], ago: 32 });
  send(l, S("dispatch"), "seat.ops", "灰度滚动 relay 节点并观察 5 分钟错误率", {
    refs: [r.id],
    ago: 12,
  });
}

seedFleet();
// A seat the hub refused as the line was shared (#731).
record(lineOf("solo-desk"), {
  type: "registration",
  seat: "helper",
  action: "register",
  reason: "name_taken",
  device: "alice-desktop",
});
seedSolo();
seedTeam();
seedDefault();
seedScale();

interface DemoWildcard {
  line: string;
  prefix: string;
  kind: string;
  argv: string[];
  cwd: string;
  permission_mode: string | null;
  max_running: number;
  max_names: number;
  running: number;
  names: string[];
  hold: "local" | "pending" | "held" | "refused";
  hold_problem: string | null;
}

interface DemoRemoteWildcard {
  line: string;
  prefix: string;
  kind: string;
  device_name: string;
  max_running: number;
  max_names: number;
  running: number;
  names: string[];
}

const demoWildcards: DemoWildcard[] = [
  {
    line: "starter",
    prefix: "agent-",
    kind: "claude-code",
    argv: ["claude", "--background"],
    cwd: "~/workspace/app",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
    hold: "local",
    hold_problem: null,
  },
  {
    line: "my-fleet",
    prefix: "agent-",
    kind: "claude-code",
    argv: ["claude", "--background"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 6,
    max_names: 16,
    running: 0,
    names: [],
    hold: "held",
    hold_problem: null,
  },
  {
    line: "my-fleet",
    prefix: "dsh-",
    kind: "dsh",
    argv: ["dsh", "run"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 1,
    names: ["dsh-qa"],
    hold: "held",
    hold_problem: null,
  },
  {
    line: "scale-fleet",
    prefix: "worker-",
    kind: "claude-code",
    argv: ["claude", "--background"],
    cwd: "~/workspace/fleet",
    permission_mode: null,
    max_running: 12,
    max_names: 32,
    running: 2,
    names: [],
    hold: "held",
    hold_problem: null,
  },
];

const demoRemoteWildcards: DemoRemoteWildcard[] = [
  {
    line: "my-fleet",
    prefix: "gpu-",
    kind: "dsh",
    device_name: "linux-box",
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
  },
];

function localStatusSnapshot(): Obj {
  const now = Date.now();
  return {
    current_line: current,
    device_name: LOCAL,
    user: ME,
    version: "0.2.1-demo",
    configured_accounts: demoAccounts.map((a) => ({ host: a.host, config_dir: a.config_dir })),
    adapters: [
      {
        host: "claude-code",
        version: "0.2.1-demo",
        builtin: true,
        online_since: new Date(now - 3600_000).toISOString(),
        default_capabilities: { push: ["now", "turn", "passive"], take: [], confirms: true },
        account_env: ["CLAUDE_CONFIG_DIR"],
        accounts: "config_dir",
        instances: "resident",
        permission_modes: ["manual", "acceptEdits", "bypassPermissions"],
        skip_permission_modes: ["bypassPermissions"],
        session_permission_modes: ["manual"],
        open_command: ["claude", "--resume", "{host_id}"],
        attach_command: ["claude", "--resume", "{host_id}"],
        transcript: true,
      },
      {
        host: "antigravity",
        version: "0.2.1-demo",
        builtin: true,
        online_since: new Date(now - 3600_000).toISOString(),
        default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
        account_env: [],
        accounts: "single",
        instances: "resident",
        permission_modes: [],
        skip_permission_modes: [],
        session_permission_modes: [],
        open_command: ["agy", "--conversation={session_id}"],
        attach_command: ["agy", "--conversation={host_id}"],
        transcript: true,
      },
      {
        host: "dsh",
        version: "0.2.1-demo",
        builtin: true,
        online_since: new Date(now - 3600_000).toISOString(),
        default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
        account_env: ["DSH_HOME"],
        accounts: "config_dir",
        instances: "per_batch",
        permission_modes: ["read-only", "workspace-write", "danger-full-access"],
        skip_permission_modes: ["danger-full-access"],
        session_permission_modes: ["read-only"],
        default_permission_mode: "workspace-write",
        default_account: "explicit",
        open_command: null,
        attach_command: null,
        transcript: true,
        start_options: ["provider", "model", "approvals", "approval_timeout_seconds"],
      },
      {
        host: "codex",
        version: "0.2.1-demo",
        builtin: true,
        online_since: new Date(now - 3600_000).toISOString(),
        default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
        account_env: ["CODEX_HOME"],
        accounts: "config_dir",
        instances: "per_batch",
        permission_modes: ["read-only", "workspace-write", "danger-full-access"],
        skip_permission_modes: ["danger-full-access"],
        session_permission_modes: ["read-only"],
        sandbox_write_modes: ["workspace-write"],
        seat_socket_modes: ["read-only", "workspace-write"],
        default_permission_mode: "read-only",
        default_account: "explicit",
        open_command: null,
        attach_command: null,
        transcript: true,
        start_options: ["model", "batolin_socket"],
      },
      {
        host: "opencode",
        version: "0.2.1-demo",
        builtin: true,
        online_since: new Date(now - 3600_000).toISOString(),
        default_capabilities: { push: ["turn", "passive"], take: [], confirms: false },
        account_env: [],
        accounts: "single",
        instances: "per_batch",
        permission_modes: ["read-only", "edit", "full"],
        default_permission_mode: "read-only",
        read_only_permission_modes: ["read-only"],
        session_permission_modes: ["read-only"],
        guarded_write_modes: ["edit"],
        skip_permission_modes: ["full"],
        seat_socket_modes: ["read-only", "edit", "full"],
        seat_socket_for: "tool",
        open_command: null,
        attach_command: null,
        transcript: false,
        start_options: ["model"],
      },
    ],
    accounts: [
      {
        account_ref: "acct_claude_default",
        host: "claude-code",
        account_label: "~/.claude",
        config_dir: "~/.claude",
        quota: {
          state: "known",
          level: "ok",
          source: "statusline",
          observed_at: new Date(now - 3 * 60_000).toISOString(),
          windows: [
            {
              group: null,
              name: "five_hour",
              used_percent: 38,
              resets_at: new Date(now + 2 * 3600_000).toISOString(),
            },
          ],
        },
      },
      {
        account_ref: "acct_claude_work",
        host: "claude-code",
        account_label: "work",
        config_dir: "~/.claude-work",
        quota: {
          state: "known",
          level: "at",
          source: "statusline",
          observed_at: new Date(now - 2 * 60_000).toISOString(),
          windows: [
            {
              group: null,
              name: "five_hour",
              used_percent: 100,
              resets_at: new Date(now + 45 * 60_000).toISOString(),
            },
          ],
        },
      },
      {
        account_ref: "acct_antigravity",
        host: "antigravity",
        account_label: "antigravity",
        config_dir: "~/.gemini/antigravity",
        quota: {
          state: "known",
          level: "near",
          source: "adapter",
          observed_at: new Date(now - 5 * 60_000).toISOString(),
          windows: [
            {
              group: "Gemini Pro",
              name: "five_hour",
              used_percent: 82,
              resets_at: new Date(now + 90 * 60_000).toISOString(),
            },
          ],
        },
      },
      {
        account_ref: "acct_codex",
        host: "codex",
        account_label: "~/.codex",
        config_dir: "~/.codex",
        quota: {
          state: "known",
          level: "ok",
          source: "statusline",
          observed_at: new Date(now - 4 * 60_000).toISOString(),
          windows: [
            {
              group: null,
              name: "five_hour",
              used_percent: 46,
              resets_at: new Date(now + 3 * 3600_000).toISOString(),
            },
            {
              group: null,
              name: "weekly",
              used_percent: 21,
              resets_at: new Date(now + 4 * 24 * 3600_000).toISOString(),
            },
          ],
        },
      },
      {
        account_ref: "acct_dsh",
        host: "dsh",
        account_label: "~/.dsh",
        config_dir: "~/.dsh",
        quota: { state: "unknown", reason: "unsupported_host" },
      },
    ],
    cloud: {
      status: "connected",
      mode: "lan",
      confirmable: demoProposals.filter((p) => p.may_confirm).length,
      joins_waiting: demoJoins.length,
      inbox_rev: inboxRev,
    },
    for_you: demoForYouCounts(),
    notices: demoNoticesSummary(),
    ...(LISTED.has("hours.get") ? { hours: demoHoursSummary() } : {}),
    not_delivered: {
      count: demoNotDelivered.length,
      messages: demoNotDelivered.slice(0, 20).map((m) => ({ ...m })),
    },
    wildcard_seats: demoWildcards.map((w) => ({ ...w, names: [...w.names] })),
    remote_wildcard_seats: demoRemoteWildcards.map((w) => ({ ...w, names: [...w.names] })),
  };
}

const backend: UiBackend = {
  async request(op, params, lineName) {
    const l = lineOf(lineName);
    switch (op) {
      case "ui.info":
        return {
          api: 1,
          version: "0.2.1-demo",
          presence: ["passphrase"],
        };
      case "primary.list":
        return [
          { line: "my-fleet", seat: "orch", why: "star" },
          { line: "my-fleet", seat: "dsh-qa", why: "config" },
          { line: "starter", seat: "claude", why: "star" },
          { line: "solo-desk", seat: "lead", why: "star" },
          { line: "team-line", seat: "pm", why: "star" },
        ];
      case "line.use": {
        const nextLine = String(params["line"] ?? "");
        const target = lines.find((x) => x.name === nextLine);
        if (target === undefined) throw reqErr("not_found", `no line ${nextLine}`);
        current = target.name;
        return { line: current };
      }
      case "seat.enter": {
        const seatName = String(params["seat"] ?? "");
        const target = lineOf(typeof params["line"] === "string" ? params["line"] : lineName);
        const o = target.objects.get(seatName);
        if (o === undefined) throw reqErr("not_found", `no seat ${seatName}`);
        const host = String(o["host"] ?? "claude-code");
        if (host === "dsh" || host === "codex" || o["instance"] === null) {
          throw reqErr("no_attach", `seat ${seatName} has no attachable terminal session`);
        }
        const dev = typeof o["device_name"] === "string" ? o["device_name"] : LOCAL;
        const sessionToken = `sess_${target.name}_${seatName}`.replace(/[^a-zA-Z0-9_-]/g, "_");
        const argv =
          host === "codex"
            ? ["codex", "resume", sessionToken]
            : ["claude", "--resume", sessionToken];
        const env: Record<string, string> =
          typeof o["account"] === "string" && host === "claude-code"
            ? { CLAUDE_CONFIG_DIR: String(o["account"]) }
            : {};
        const shell =
          Object.keys(env).length > 0
            ? `${Object.entries(env)
                .map(([k, v]) => `${k}=${v}`)
                .join(" ")} ${argv.join(" ")}`
            : argv.join(" ");
        return {
          where: dev === LOCAL ? "local" : "remote",
          opened: false,
          command: {
            argv,
            env,
            shell,
            device_name: dev,
          },
        };
      }
      case "local.status":
        return localStatusSnapshot();
      case "hours.get":
        return demoHoursView();
      case "hours.set": {
        const known = ["spans", "line", "seat", "own_seats", "tell_others"];
        const unknown = Object.keys(params).find((k) => !known.includes(k));
        if (unknown !== undefined) throw reqErr("bad_request", `hours.set takes no ${unknown}`);
        const { spans, line: targetLine, seat: targetSeat } = params;
        const ofSeat = targetLine !== undefined || targetSeat !== undefined;
        if (
          ofSeat &&
          !(
            typeof targetLine === "string" &&
            DEMO_NAME_RE.test(targetLine) &&
            typeof targetSeat === "string" &&
            DEMO_NAME_RE.test(targetSeat)
          )
        ) {
          throw reqErr("bad_request", "line and seat go together, as names");
        }
        const flags = (["own_seats", "tell_others"] as const).filter(
          (k) => params[k] !== undefined,
        );
        if (flags.some((k) => typeof params[k] !== "boolean")) {
          throw reqErr("bad_request", "own_seats and tell_others must be true or false");
        }
        if (ofSeat && spans === undefined) {
          throw reqErr("bad_request", "a seat's hours need spans");
        }
        if (spans === undefined && flags.length === 0) {
          throw reqErr(
            "bad_request",
            "give spans, own_seats or tell_others: what is left out stays as it is",
          );
        }
        if (ofSeat && flags.length > 0) {
          throw reqErr("bad_request", `${flags[0]} is the whole computer's, not a seat's`);
        }
        if (ofSeat) {
          const valid = validateDemoSpans(spans);
          demoHoursState.seats = demoHoursState.seats.filter(
            (s) => s.line !== targetLine || s.seat !== targetSeat,
          );
          if (valid.length > 0) {
            demoHoursState.seats.push({
              line: targetLine as string,
              seat: targetSeat as string,
              spans: valid,
            });
          }
        } else {
          if (spans !== undefined) {
            demoHoursState.spans = validateDemoSpans(spans);
            demoHoursState.ignored = [];
          }
          for (const k of flags) demoHoursState[k] = params[k] as boolean;
        }
        emitDemoHours();
        return demoHoursView();
      }
      case "hours.now": {
        const unknown = Object.keys(params).find((k) => k !== "state" && k !== "until");
        if (unknown !== undefined) throw reqErr("bad_request", `hours.now takes no ${unknown}`);
        const state = params["state"];
        const until = params["until"];
        if (state !== "closed" && state !== "open" && state !== "normal") {
          throw reqErr("bad_request", "state must be closed, open or normal");
        }
        if (state === "normal") {
          if (until !== undefined) throw reqErr("bad_request", "normal takes no until");
          demoHoursState.nowOverride = null;
        } else if (until === undefined) {
          demoHoursState.nowOverride = {
            state,
            until:
              demoHoursState.spans.length > 0
                ? new Date(Date.now() + 4 * 3600_000).toISOString()
                : null,
          };
        } else {
          if (typeof until !== "string" || !Number.isFinite(Date.parse(until))) {
            throw reqErr("bad_request", "until must be a time");
          }
          const at = Date.parse(until);
          const now = Date.now();
          if (at <= now || at > now + DEMO_NOW_MAX_MS) {
            throw reqErr("bad_request", "until must be a time from now on, within 30 days");
          }
          demoHoursState.nowOverride = { state, until };
        }
        emitDemoHours();
        return demoHoursView();
      }
      case "line.list":
        return lines.map((x) => {
          const all = [...x.objects.values()];
          const seats = all.filter((o) => "instance" in o).length;
          return {
            line: x.name,
            seats,
            sources: all.length - seats,
            rules: { state: "ok" },
            title: x.title,
            about: x.about,
            pending: x.pending,
          };
        });
      case "line.describe": {
        const targetName = typeof params["line"] === "string" ? params["line"] : l.name;
        const target = lines.find((x) => x.name === targetName);
        if (target === undefined) throw reqErr("not_found", `no line ${targetName} here`);
        const hasWrite = "title" in params || "about" in params;
        if (hasWrite) {
          for (const what of ["title", "about"] as const) {
            if (!(what in params) || params[what] === undefined) continue;
            const val = params[what];
            if (val !== null && typeof val !== "string") {
              throw reqErr("bad_request", `${what} must be a string or null`);
            }
            if (typeof val === "string") {
              const prob = describeProblem(what, val);
              if (prob !== null) throw reqErr("bad_request", prob);
            }
            target[what] = val;
          }
          record(target, {
            type: "described",
            line: target.name,
            from: { kind: "person", user: null },
            action: "title about",
          });
        }
        return {
          title: target.title,
          about: target.about,
          by: target.title !== null || target.about !== null ? ME : null,
          at: target.title !== null || target.about !== null ? new Date().toISOString() : null,
          pending: target.pending,
        };
      }
      case "rules.show": {
        const target = lineOf(typeof params["line"] === "string" ? params["line"] : lineName);
        return {
          line: target.name,
          source: `~/.batolin/lines/${target.name}/rules.json`,
          rules: { limits: { seat_hour: 60 }, ...target.rules },
          defaulted: [{ path: "/limits/seat_hour", written: false }],
          cannot_answer: target.name === "my-fleet" ? ["copy"] : [],
        };
      }
      case "rules.read": {
        const target = lineOf(typeof params["line"] === "string" ? params["line"] : lineName);
        return {
          path: `~/.batolin/lines/${target.name}/rules.json`,
          text: target.rulesText,
          hash: sha256Hex(target.rulesText),
          state: "ok",
        };
      }
      case "rules.write": {
        const target = lineOf(typeof params["line"] === "string" ? params["line"] : lineName);
        const text = typeof params["text"] === "string" ? params["text"] : "";
        const baseHash = params["base_hash"];
        const currentHash = sha256Hex(target.rulesText);
        if (baseHash !== null && baseHash !== currentHash) {
          throw reqErr("file_changed", "rules file changed since rules.read");
        }
        const checked = validateRules(
          text,
          target.name,
          `lines/${target.name}/rules.json`,
          EMPTY_DIRECTORY,
          {
            localOnly: true,
          },
        );
        if (checked.problems.some((p) => p.severity === "error")) {
          throw reqErr("bad_request", "rules text is not valid");
        }
        const diff = rulesChanges(target.rulesText, text);
        const widens = diff.raising.map((c) => `${c.key}: ${c.what}`);
        if (widens.length > 0) {
          const textSha = sha256Hex(text);
          const expected = createHash("sha256")
            .update(
              canonicalize({
                line: target.name,
                base_hash: baseHash,
                text_sha256: textSha,
                widens,
              }),
            )
            .digest("base64url");
          if (params["widens_sha256"] !== expected) {
            throw Object.assign(
              reqErr("widens_unseen", "these rules may give more than before, at once"),
              { details: { widens, widens_sha256: expected } },
            );
          }
        }
        const parsed = JSON.parse(text) as Obj;
        target.rules = parsed;
        target.rulesText = text.endsWith("\n") ? text : `${text}\n`;
        return { hash: sha256Hex(target.rulesText), problems: [] };
      }
      case "rules.check": {
        const hasAny = ["line", "text", "base_hash"].some((k) => params[k] !== undefined);
        if (!hasAny) return { ok: true, problems: [] };
        if (
          typeof params["line"] !== "string" ||
          typeof params["text"] !== "string" ||
          (params["base_hash"] !== null && typeof params["base_hash"] !== "string")
        ) {
          throw reqErr("bad_request", "rules.check takes line, text and base_hash together");
        }
        const target = lineOf(params["line"]);
        const baseHash = params["base_hash"];
        if (baseHash !== sha256Hex(target.rulesText)) {
          throw reqErr("file_changed", "rules file changed since rules.read");
        }
        const text = params["text"];
        const checked = validateRules(
          text,
          target.name,
          `lines/${target.name}/rules.json`,
          EMPTY_DIRECTORY,
          {
            localOnly: true,
          },
        );
        const hasErr = checked.problems.some((p) => p.severity === "error");
        if (hasErr) {
          return {
            ok: false,
            problems: checked.problems,
            widens: null,
            lines: null,
            takes_effect: null,
            widens_sha256: null,
          };
        }
        const diff = rulesChanges(target.rulesText, text);
        const widens = diff.raising.map((c) => `${c.key}: ${c.what}`);
        const linesOut = diff.other.map((c) => `${c.key}: ${c.what}`);
        const textSha = sha256Hex(text);
        const widensSha =
          widens.length === 0
            ? null
            : createHash("sha256")
                .update(
                  canonicalize({
                    line: target.name,
                    base_hash: baseHash,
                    text_sha256: textSha,
                    widens,
                  }),
                )
                .digest("base64url");
        return {
          ok: true,
          problems: checked.problems,
          widens,
          lines: linesOut,
          takes_effect: true,
          widens_sha256: widensSha,
        };
      }
      case "status.get":
        return [...l.objects.values()];
      case "queue.list":
        return l.queues.get(String(params["seat"])) ?? [];
      case "queue.drop": {
        const { seat, message_ids } = queueDropParams(params);
        const target = l.objects.get(seat);
        if (target === undefined || !("instance" in target)) {
          throw reqErr("not_found", `no seat ${seat} on line ${l.name}`);
        }
        const dev = typeof target["device_name"] === "string" ? target["device_name"] : LOCAL;
        if (dev !== LOCAL) {
          throw reqErr("not_local", `seat ${seat} is on another computer`);
        }
        const q = l.queues.get(seat) ?? [];
        const dropped: { id: string; sender: string | null; told: boolean }[] = [];
        const kept: { id: string; stage: "handed" | "unconfirmed" | "gone" }[] = [];
        for (const id of message_ids) {
          const idx = q.findIndex((x) => x.message["id"] === id);
          if (idx < 0) {
            kept.push({ id, stage: "gone" });
            continue;
          }
          const entry = q[idx] as Obj;
          const st = String(entry["stage"] ?? "");
          if (st === "queued" || st === "hold" || st === "closed" || st === "failed") {
            q.splice(idx, 1);
            const m = l.messages.get(id);
            const from = m?.from;
            const senderName =
              from?.kind === "seat" && from.name !== seat && l.objects.has(from.name)
                ? from.name
                : null;
            const senderObj = senderName !== null ? l.objects.get(senderName) : undefined;
            const senderDev =
              senderObj !== undefined && typeof senderObj["device_name"] === "string"
                ? senderObj["device_name"]
                : LOCAL;
            const told = senderName !== null && senderDev === LOCAL;
            dropped.push({ id, sender: senderName, told });
            record(l, {
              type: "expired",
              seat,
              message_id: id,
              reason: "dropped",
              ...(m !== undefined ? { subject: m.subject, from: m.from } : {}),
            });
          } else {
            kept.push({
              id,
              stage: st === "unconfirmed" ? "unconfirmed" : "handed",
            });
          }
        }
        l.queues.set(seat, q);
        return { dropped, kept };
      }
      case "msg.get": {
        const m = l.messages.get(String(params["message_id"]));
        if (m === undefined) throw reqErr("not_found", "no such message");
        return m;
      }
      case "person.inbox": {
        const waiting = params["waiting"] === true;
        const before = typeof params["before"] === "string" ? params["before"] : undefined;
        const limit =
          typeof params["limit"] === "number" ? Math.max(1, Math.min(200, params["limit"])) : 50;
        const sorted = [...demoForYou]
          .filter(
            (x) =>
              (!waiting || (x.message["mark"] === "question" && !x.answered && !x.dismissed)) &&
              (before === undefined || String(x.message["id"]) < before),
          )
          .sort((a, b) => (String(a.message["id"]) < String(b.message["id"]) ? 1 : -1));
        const slice = sorted.slice(0, limit);
        const next = sorted.length > limit ? String(slice[slice.length - 1]?.message["id"]) : null;
        return {
          messages: slice.map((x) => ({
            message: { ...x.message },
            read: x.read,
            answered: x.answered,
            dismissed: x.dismissed,
          })),
          next,
        };
      }
      case "person.mark": {
        const ids = Array.isArray(params["message_ids"]) ? params["message_ids"] : [];
        const as = params["as"];
        if (ids.length < 1 || ids.length > 100 || (as !== "read" && as !== "dismissed")) {
          throw reqErr("bad_request", "invalid person.mark parameters");
        }
        for (const id of ids) {
          const item = demoForYou.find((x) => x.message["id"] === id);
          if (item === undefined)
            throw reqErr("not_found", "one of them is no message to you here");
        }
        for (const id of ids) {
          const item = demoForYou.find((x) => x.message["id"] === id);
          if (item !== undefined) {
            item.read = true;
            if (as === "dismissed") item.dismissed = true;
          }
        }
        emitDemoForYou();
        return {};
      }
      case "notice.list": {
        const asked = noticeListParams(params);
        const includeSaid = asked.said === true;
        const limit = asked.limit ?? 50;
        let list = [...demoHubNotices];
        if (asked.before !== undefined) {
          const at = list.findIndex((x) => x.id === asked.before);
          if (at === -1) throw reqErr("bad_request", "before must be a next from notice.list");
          list = list.slice(at + 1);
        }
        if (!includeSaid) list = list.filter((x) => x.said_at === null);
        const slice = list.slice(0, limit);
        const next = list.length > limit ? (slice[slice.length - 1]?.id ?? null) : null;
        return {
          notices: slice.map((x) => enrichNotice({ ...x }, "the hub")),
          next,
        };
      }
      case "notice.dismiss": {
        const { ids } = noticeDismissParams(params);
        const nowSec = Math.floor(Date.now() / 1000);
        let changed = false;
        for (const id of new Set(ids)) {
          const item = demoHubNotices.find((x) => x.id === id && x.said_at === null);
          if (item === undefined) continue;
          item.said_at = nowSec;
          item.put_away_at = nowSec;
          changed = true;
        }
        if (changed) {
          demoNoticesRev += 1;
          emitDemoNotices();
        }
        return {};
      }
      case "msg.sent": {
        const id = String(params["message_id"] ?? "");
        const m = l.messages.get(id);
        if (m === undefined) throw reqErr("not_found", `no message ${id}`);
        const rej = l.log.find((r) => r["type"] === "rejected" && r["message_id"] === id);
        if (rej !== undefined) {
          return { state: "refused", reason: String(rej["reason"] ?? "refused") };
        }
        return { state: "taken" };
      }
      case "log.query": {
        const limit = typeof params["limit"] === "number" ? Math.min(params["limit"], 500) : 200;
        const types = params["types"];
        const events = l.log
          .filter((r) => matches(params, r))
          .filter((r) => !Array.isArray(types) || types.includes(r["type"]))
          .slice(-limit)
          .reverse();
        return { events, next: null };
      }
      case "log.stats": {
        const given = params["from"];
        const askedFrom = typeof given === "string" ? Date.parse(given) : Number.NaN;
        if (Number.isNaN(askedFrom)) throw reqErr("bad_request", "from must be a time");
        const nowMs = Date.now();
        // Demo run log retention goes back 3 days so choosing 7d exercises the clamped horizon banner.
        const oldestMs = nowMs - 3 * 24 * 3_600_000;
        const fromMs = Math.max(askedFrom, oldestMs);
        const isForeignName = (name: string): boolean => {
          const obj = l.objects.get(name);
          const owner = typeof obj?.["user"] === "string" ? obj["user"] : ME;
          return owner !== ME;
        };
        const isLocalOwnSeat = (name: string): boolean => {
          const obj = l.objects.get(name);
          if (obj === undefined || !("instance" in obj)) return false;
          const owner = typeof obj["user"] === "string" ? obj["user"] : ME;
          const dev = typeof obj["device_name"] === "string" ? obj["device_name"] : LOCAL;
          return owner === ME && dev === LOCAL;
        };
        const localSeatNames = [...l.objects.keys()].filter(isLocalOwnSeat);
        const receivedBySeat = new Map<string, number>();
        const sentBySeat = new Map<string, number>();
        for (const sName of localSeatNames) {
          receivedBySeat.set(sName, 0);
          sentBySeat.set(sName, 0);
        }
        const pairsMap = new Map<string, { from: Party; to: Party; n: number }>();
        const partyForSeat = (name: string): Party =>
          isForeignName(name) ? { kind: "others", name: null } : { kind: "seat", name };

        for (const m of l.messages.values()) {
          const mTs = Date.parse(m.ts);
          if (Number.isFinite(mTs) && mTs < fromMs) continue;
          if (m.from.kind === "seat" && sentBySeat.has(m.from.name)) {
            sentBySeat.set(m.from.name, (sentBySeat.get(m.from.name) ?? 0) + 1);
          }
          const toSeat = m.subject.startsWith("seat.") ? m.subject.slice(5) : null;
          if (toSeat !== null && receivedBySeat.has(toSeat)) {
            receivedBySeat.set(toSeat, (receivedBySeat.get(toSeat) ?? 0) + 1);
          }
          const by: Party =
            m.from.kind === "seat"
              ? partyForSeat(m.from.name)
              : m.from.kind === "person"
                ? { kind: "person", name: null }
                : { kind: "source", name: m.from.name };
          const whom: Party =
            toSeat !== null
              ? partyForSeat(toSeat)
              : m.subject.startsWith("person.")
                ? { kind: "person", name: null }
                : { kind: "subject", name: m.subject };
          const key = JSON.stringify([by, whom]);
          const cur = pairsMap.get(key) ?? { from: by, to: whom, n: 0 };
          cur.n += 1;
          pairsMap.set(key, cur);
        }

        const scale = nowMs - fromMs >= 12 * 3_600_000 ? 6 : 2;
        const seats: SeatStats[] = localSeatNames
          .map((sName, idx): SeatStats => {
            const baseRecv = (receivedBySeat.get(sName) ?? 0) * scale;
            const baseSent = (sentBySeat.get(sName) ?? 0) * scale;
            const freeN = Math.max(0, baseRecv - Math.floor(baseRecv / 3));
            const turnN = Math.max(0, baseRecv - freeN);
            const ansN = Math.min(baseRecv, baseSent);
            return {
              seat: sName,
              received: baseRecv,
              sent: baseSent,
              free: {
                n: freeN,
                half: freeN > 0 ? 1_520 + idx * 70 : null,
                most: freeN >= 10 ? 2_080 + idx * 140 : null,
              },
              turn: {
                n: turnN,
                half: turnN > 0 ? 44_000 + idx * 8_000 : null,
                most: turnN >= 10 ? 108_000 : null,
              },
              otherwise: {
                not_open: l.objects.get(sName)?.["state"] === "stopped" && baseRecv > 0 ? 1 : 0,
                failed: 0,
                limited: 0,
              },
              urgent: 0,
              along: baseRecv >= 10 ? 1 : 0,
              unclear: 0,
              answered: {
                n: ansN,
                half: ansN > 0 ? 240_000 + idx * 60_000 : null,
                most: ansN >= 10 ? 540_000 + idx * 90_000 : null,
              },
            };
          })
          .sort(
            (a, b) => b.received + b.sent - (a.received + a.sent) || (a.seat < b.seat ? -1 : 1),
          );

        const sortedPairs = [...pairsMap.values()]
          .map((p) => ({ ...p, n: p.n * scale }))
          .sort((a, b) => b.n - a.n);
        const notDelivered = { rejected: 0, expired: 0, dropped: 0, not_sent: 0, failed: 0 };
        for (const ev of l.log) {
          const evTs = typeof ev["ts"] === "string" ? Date.parse(ev["ts"]) : Number.NaN;
          if (Number.isFinite(evTs) && evTs < fromMs) continue;
          const tp = ev["type"];
          if (tp === "rejected") notDelivered.rejected += 1;
          else if (tp === "expired") {
            if (ev["reason"] === "dropped") notDelivered.dropped += 1;
            else notDelivered.expired += 1;
          } else if (tp === "not_sent") notDelivered.not_sent += 1;
          else if (tp === "failed") notDelivered.failed += 1;
        }
        const rawStepMs = params["step_ms"];
        const stepMs =
          typeof rawStepMs === "number" &&
          Number.isFinite(rawStepMs) &&
          rawStepMs >= 60_000 &&
          rawStepMs <= 3_600_000
            ? Math.round(rawStepMs)
            : null;
        const requestedSpanMs = Math.max(60_000, nowMs - askedFrom);
        const out: Record<string, unknown> = {
          line: l.name,
          from: new Date(fromMs).toISOString(),
          to: new Date(nowMs).toISOString(),
          gather_ms: 1_500,
          seats,
          pairs: sortedPairs.slice(0, 5),
          pairs_more: sortedPairs.slice(5).reduce((sum, p) => sum + p.n, 0),
          not_delivered: notDelivered,
          ...(requestedSpanMs >= 2 * 24 * 3_600_000 ? { answered_partial: true } : {}),
        };

        // 0.7.0 v2 bucketed telemetry (only emitted when `step_ms` is requested; exact shape from #897).
        if (stepMs !== null) {
          const firstStart = Math.floor(fromMs / stepMs) * stepMs;
          const rawCount = Math.max(1, Math.floor((nowMs - firstStart) / stepMs) + 1);
          const count = Math.min(200, rawCount);
          const startAt = nowMs - (count - 1) * stepMs;
          const alignedStart = Math.floor(startAt / stepMs) * stepMs;
          const totalSeatRecv = seats.reduce((sum, s) => sum + s.received, 0);
          const totalSeatSent = seats.reduce((sum, s) => sum + s.sent, 0);
          const offIdx = count >= 8 ? Math.floor(count * 0.35) : -1;
          const offIdx2 = count >= 18 ? offIdx + 1 : -1;
          const partialOffIdx = count >= 10 ? Math.floor(count * 0.62) : -1;
          const zeroIdx = count >= 6 ? Math.floor(count * 0.18) : -1;
          const lostIdx = count >= 6 ? Math.floor(count * 0.78) : -1;

          const buckets: Record<string, unknown>[] = [];
          const perSeatRecv = new Map<string, (number | null)[]>(seats.map((s) => [s.seat, []]));
          const perSeatSent = new Map<string, (number | null)[]>(seats.map((s) => [s.seat, []]));

          for (let i = 0; i < count; i++) {
            const atMs = alignedStart + i * stepMs;
            const at = new Date(atMs).toISOString();
            const isFullOff = i === offIdx || i === offIdx2;
            const isZero = !isFullOff && (i === zeroIdx || (count >= 20 && i % 7 === 0));
            const isPartialOff = !isFullOff && i === partialOffIdx;

            if (isFullOff) {
              buckets.push({
                at,
                received: null,
                sent: null,
                not_delivered: null,
                free: { n: 0, half: null, most: null },
                turn: { n: 0, half: null, most: null },
                off_ms: stepMs,
              });
              for (const s of seats) {
                perSeatRecv.get(s.seat)?.push(null);
                perSeatSent.get(s.seat)?.push(null);
              }
              continue;
            }

            if (isZero || totalSeatRecv + totalSeatSent === 0) {
              buckets.push({
                at,
                received: 0,
                sent: 0,
                not_delivered: 0,
                free: { n: 0, half: null, most: null },
                turn: { n: 0, half: null, most: null },
                off_ms: isPartialOff ? Math.round(stepMs * 0.35) : 0,
              });
              for (const s of seats) {
                perSeatRecv.get(s.seat)?.push(0);
                perSeatSent.get(s.seat)?.push(0);
              }
              continue;
            }

            const wave = Math.max(1, Math.round(2 + 3.2 * (0.5 + 0.5 * Math.sin(i * 0.75))));
            let bRecv = 0;
            let bSent = 0;
            seats.forEach((s, idx) => {
              const weight =
                s.received + s.sent > 0 ? Math.max(1, Math.round((wave + idx) / 2)) : 0;
              const sr = s.received > 0 ? weight : 0;
              const ss = s.sent > 0 ? Math.max(0, weight - (i % 2)) : 0;
              bRecv += sr;
              bSent += ss;
              perSeatRecv.get(s.seat)?.push(sr);
              perSeatSent.get(s.seat)?.push(ss);
            });
            const freeN = Math.max(1, bRecv - Math.floor(bRecv / 4));
            const turnN = i % 3 === 0 ? Math.max(1, Math.floor(bRecv / 3)) : 0;
            const ndHere =
              i === lostIdx ? Math.max(1, notDelivered.rejected + notDelivered.expired) : 0;
            buckets.push({
              at,
              received: bRecv,
              sent: bSent,
              not_delivered: ndHere,
              free: {
                n: freeN,
                half: 1_520 + ((i * 110) % 420),
                most: freeN >= 10 ? 2_180 + ((i * 140) % 520) : null,
              },
              turn:
                turnN > 0
                  ? {
                      n: turnN,
                      half: 36_000 + ((i * 6_500) % 24_000),
                      most: turnN >= 10 ? 96_000 : null,
                    }
                  : { n: 0, half: null, most: null },
              off_ms: isPartialOff ? Math.round(stepMs * 0.38) : 0,
            });
          }

          const spanTotal = Math.max(stepMs, nowMs - fromMs);
          const offTotal =
            (offIdx >= 0 ? stepMs : 0) +
            (offIdx2 >= 0 ? stepMs : 0) +
            (partialOffIdx >= 0 ? Math.round(stepMs * 0.38) : 0);

          out["step_ms"] = stepMs;
          out["buckets"] = buckets;
          out["seats"] = seats.map((s, idx) => {
            const obj = l.objects.get(s.seat);
            const isStopped = obj?.["state"] === "stopped";
            const rem = Math.max(0, spanTotal - offTotal);
            const spent = isStopped
              ? {
                  turn_ms: 0,
                  blocked_ms: 0,
                  idle_ms: 0,
                  closed_ms: Math.round(rem * 0.85),
                  off_ms: offTotal,
                  unknown_ms: Math.max(0, rem - Math.round(rem * 0.85)),
                }
              : (() => {
                  const turnMs = Math.round(rem * Math.max(0.18, 0.42 - idx * 0.06));
                  const blockedMs = Math.round(rem * (idx % 2 === 0 ? 0.09 : 0.04));
                  const closedMs = Math.round(rem * 0.08);
                  const unknownMs = Math.round(rem * 0.03);
                  const idleMs = Math.max(0, rem - turnMs - blockedMs - closedMs - unknownMs);
                  return {
                    turn_ms: turnMs,
                    blocked_ms: blockedMs,
                    idle_ms: idleMs,
                    closed_ms: closedMs,
                    off_ms: offTotal,
                    unknown_ms: unknownMs,
                  };
                })();
            return {
              ...s,
              received_by: perSeatRecv.get(s.seat) ?? [],
              sent_by: perSeatSent.get(s.seat) ?? [],
              spent,
            };
          });
        }

        return out as unknown as Stats;
      }
      case "seat.start": {
        const name = String(params["seat"] ?? "");
        const o = l.objects.get(name);
        if (o === undefined) throw reqErr("not_found", `no seat ${name}`);
        setState(l, name, {
          state: "idle",
          instance: { pid: 2000 + Math.floor(Math.random() * 5000) },
          attention: null,
          waiting_for: null,
        });
        return { started: true };
      }
      case "seat.stop": {
        const name = String(params["seat"] ?? "");
        const o = l.objects.get(name);
        if (o === undefined) throw reqErr("not_found", `no seat ${name}`);
        setState(l, name, {
          state: "stopped",
          instance: null,
          attention: null,
          waiting_for: null,
        });
        return { stopped: true };
      }
      case "seat.clear": {
        const name = String(params["seat"] ?? "");
        const o = l.objects.get(name);
        if (o === undefined) throw reqErr("not_found", `no seat ${name}`);
        setState(l, name, { state: "working", attention: null, waiting_for: null });
        if (l === solo && name === "review" && reviewMsg !== null) {
          const c = reviewMsg;
          reviewMsg = null;
          work(
            l,
            "review",
            c,
            "review 通过，next 预发布包已发布：@fluxvita/batolin@0.2.1-next.3。",
            { ms: 6000 },
          );
        } else later(5000, () => setState(l, name, { state: "idle" }));
        return { cleared: true };
      }
      case "msg.publish": {
        const subject = String(params["subject"] ?? "");
        const body = typeof params["body"] === "string" ? params["body"] : "";
        let asked: ReturnType<typeof checkAskedParts> = null;
        let others: string[] | null = null;
        try {
          asked = checkAskedParts(params["parts"]);
          others = subject.startsWith("seat.")
            ? checkAlsoTo(params["also_to"], subject.slice("seat.".length))
            : null;
        } catch (err) {
          const e = err as { code?: string; message?: string };
          throw reqErr(e.code ?? "bad_request", e.message ?? "invalid parts or also_to");
        }
        if (!subject.startsWith("seat.") || (body.trim() === "" && asked === null)) {
          throw reqErr(
            "bad_request",
            "subject must be seat.<name> and body or parts must be non-empty",
          );
        }
        if (others !== null && (params["deliver"] === "now" || params["urgent"] === true)) {
          throw reqErr("bad_request", "also_to cannot be combined with deliver: now");
        }
        const name = subject.slice("seat.".length);
        const o = l.objects.get(name);
        if (o === undefined) throw reqErr("unknown_name", `no seat ${name}`);
        if (typeof o["user"] === "string" && o["user"] !== "" && o["user"] !== ME) {
          throw reqErr("not_allowed", `${name} is another user's seat`);
        }
        let resolvedParts: Part[] | null = null;
        if (asked !== null) {
          resolvedParts = asked.map((p): Part => {
            if (p.kind === "file") return p;
            if ("seat" in p) {
              const sObj = l.objects.get(p.seat);
              const dev = typeof sObj?.["device_name"] === "string" ? sObj["device_name"] : LOCAL;
              if (sObj === undefined || dev !== LOCAL) {
                throw reqErr("unknown_name", `there is no seat ${p.seat} on this computer`);
              }
              return {
                kind: "quote",
                from: { kind: "seat", name: p.seat },
                ...quoteText(p.text.trimStart()),
              };
            }
            const found =
              l.messages.get(p.message_id) ??
              [...l.messages.values()].find((cand) => cand.id.endsWith(p.message_id));
            if (found === undefined) throw reqErr("not_found", `no message ${p.message_id}`);
            if (found.subject.startsWith("$sys.")) {
              throw reqErr("bad_request", "a notice of batolin's cannot be quoted");
            }
            const qFrom =
              found.from.kind === "person"
                ? ({ kind: "person" } as const)
                : found.from.kind === "source"
                  ? ({ kind: "source", name: found.from.name } as const)
                  : ({ kind: "seat", name: found.from.name } as const);
            return {
              kind: "quote",
              from: qFrom,
              message_id: found.id,
              ...quoteText(found.body.trimStart()),
            };
          });
          try {
            checkSizes(resolvedParts, body);
          } catch (err) {
            const e = err as { code?: string; message?: string };
            throw reqErr(e.code ?? "body_too_large", e.message ?? "message too large");
          }
        }
        const deliver = params["deliver"] === "now" ? "now" : "turn";
        const mode = deliver;
        const replyTo = typeof params["reply_to"] === "string" ? params["reply_to"] : undefined;
        const msg = send(l, { kind: "person", name: ME }, subject, body, {
          mode,
          ...(replyTo !== undefined ? { reply_to: replyTo } : {}),
          parts: resolvedParts,
          also_to: others,
        });
        if (replyTo !== undefined) {
          const fyItem = demoForYou.find((item) => item.message["id"] === replyTo);
          if (fyItem !== undefined) {
            fyItem.read = true;
            fyItem.answered = true;
            emitDemoForYou();
          }
        }
        const relayed = typeof o["device_name"] === "string" && o["device_name"] !== LOCAL;
        if (relayed && name === "api") {
          later(120, () => {
            record(l, {
              type: "rejected",
              subject,
              seat: name,
              message_id: msg.id,
              from: { kind: "person", user: null },
              reason: "the relay refused it: unsupported_target",
            });
            if (replyTo !== undefined) {
              const fyItem = demoForYou.find((item) => item.message["id"] === replyTo);
              if (fyItem !== undefined) {
                fyItem.answered = false;
                emitDemoForYou();
              }
            }
          });
        } else if (!relayed && name === "ui") {
          later(140, () => {
            send(
              l,
              { kind: "seat", name: "ui", instance: "1.1" },
              "person.local",
              "Received and looking at it now.",
              {
                reply_to: msg.id,
              },
            );
          });
        }
        const demoAdapters = (localStatusSnapshot()["adapters"] as Record<string, unknown>[]) ?? [];
        for (const targetName of [name, ...(others ?? [])]) {
          if (targetName === "ui") continue;
          const tObj = l.objects.get(targetName);
          if (tObj === undefined || !("instance" in tObj) || tObj["instance"] === null) continue;
          const tRelayed = typeof tObj["device_name"] === "string" && tObj["device_name"] !== LOCAL;
          if (tRelayed) continue;
          const tState = tObj["state"];
          if (tState === "blocked" || tState === "failed" || tState === "stopped") continue;
          const tHost = typeof tObj["host"] === "string" ? tObj["host"] : "";
          const tAd = demoAdapters.find((a) => a["host"] === tHost);
          if (tAd !== undefined && tAd["transcript"] === false) continue;
          later(160, () => {
            record(l, {
              type: "turn_ended",
              line: l.name,
              seat: targetName,
              subject: `seat.${targetName}`,
              message_id: msg.id,
              instance: "1.1",
            });
          });
        }
        return {
          id: msg.id,
          duplicate: false,
          deliveries: relayed ? [] : [{ seat: name, mode }],
          relayed,
        };
      }
      case "seat.choices":
        return {
          hosts: [
            {
              host: "claude-code",
              accounts: [
                {
                  config_dir: "~/.claude-work",
                  label: "work",
                  allows_batolin: false,
                  profiles: null,
                },
                {
                  config_dir: "~/.claude",
                  label: "~/.claude",
                  allows_batolin: true,
                  profiles: null,
                },
              ],
              permission_modes: ["manual"],
              mode_required: true,
              mode_default: "manual",
              options: {},
            },
            {
              host: "codex",
              accounts: [
                {
                  config_dir: "~/.codex",
                  label: "~/.codex",
                  allows_batolin: null,
                  profiles: null,
                },
              ],
              permission_modes: ["read-only"],
              mode_required: false,
              mode_default: null,
              options: { model: ["gpt-5-codex"] },
            },
            {
              host: "dsh",
              accounts: [
                {
                  config_dir: "~/.dsh",
                  label: "dsh-main",
                  allows_batolin: null,
                  profiles: ["batolin", "web"],
                },
              ],
              permission_modes: ["read-only"],
              mode_required: false,
              mode_default: null,
              options: { provider: ["deepseek"], model: ["deepseek-chat"] },
            },
            {
              host: "antigravity",
              accounts: [
                {
                  config_dir: null,
                  label: null,
                  allows_batolin: null,
                  profiles: null,
                },
              ],
              permission_modes: [],
              mode_required: false,
              mode_default: null,
              options: {},
            },
            {
              host: "opencode",
              accounts: [
                {
                  config_dir: null,
                  label: null,
                  allows_batolin: null,
                  profiles: null,
                },
              ],
              permission_modes: ["read-only"],
              mode_required: false,
              mode_default: null,
              options: { model: ["opencode-go/claude-sonnet-4-6"] },
            },
          ],
          directories: ["/srv/batolin", "/srv/docs"],
        };
      case "seat.add": {
        const line = String(params["line"] ?? l.name);
        const name = String(params["name"] ?? "").trim();
        const host = String(params["host"] ?? "").trim();
        const cwd = String(params["cwd"] ?? "").trim();
        const run = String(params["run"] ?? "on_message");
        if (name === "") throw reqErr("bad_request", "name must be a seat name");
        if (cwd === "" || !cwd.startsWith("/")) {
          throw reqErr("bad_request", "cwd must be a directory that is there");
        }
        if (run === "always") {
          throw reqErr("not_allowed", "the page may not give run always");
        }
        if (host === "claude-code" && !params["permission_mode"]) {
          throw reqErr("bad_request", "permission_mode must be given for claude-code");
        }
        const target = lineOf(line);
        if (target.objects.has(name)) {
          throw reqErr("bad_request", `${line}:${name} is declared already`);
        }
        const argv = Array.isArray(params["argv"])
          ? params["argv"]
          : host === "dsh"
            ? ["dsh", "--profile", "batolin"]
            : host === "codex"
              ? ["codex"]
              : host === "opencode"
                ? ["opencode", "acp"]
                : host === "antigravity"
                  ? ["agy"]
                  : ["claude"];
        const acctDir =
          typeof params["account"] === "string" && params["account"].trim() !== ""
            ? params["account"].trim()
            : null;
        const declaration = {
          line,
          name,
          kind: host,
          run,
          ...(acctDir !== null ? { account: acctDir } : {}),
          start: {
            argv,
            cwd,
            ...(params["permission_mode"] ? { permission_mode: params["permission_mode"] } : {}),
            ...(params["options"] ? { options: params["options"] } : {}),
            prompt:
              typeof params["prompt"] === "string" && params["prompt"] !== ""
                ? params["prompt"]
                : `You are the ${name} seat. Run batolin guide, then do what the messages ask.`,
          },
        };
        const hash = sha256Hex(JSON.stringify(declaration));
        if (params["check"] === true) {
          return { changed: false, backup: null, declaration, sha256: hash };
        }
        if (params["sha256"] !== hash) {
          throw reqErr("file_changed", "config.json changed since check");
        }
        const acctLabel =
          acctDir === "~/.claude-work" ? "work" : acctDir === "~/.dsh" ? "dsh-main" : acctDir;
        const created = seat(name, {
          host,
          state: "stopped",
          account: acctDir,
          account_label: acctLabel,
          ...(params["permission_mode"]
            ? { permission_mode: params["permission_mode"] }
            : host === "codex" || host === "opencode"
              ? { permission_mode: "read-only" }
              : {}),
          session_name: null,
          session_id: null,
          instance: null,
          undelivered: 0,
          unconfirmed: 0,
          launcher: { code: run === "manual" ? "paused" : "waiting_for_message" },
          signals: {},
          device_name: LOCAL,
        });
        target.objects.set(name, created);
        for (const li of listeners.get(target.name) ?? []) {
          if (li.kind === "status") li.onEvent({ event: "state", status: { ...created } });
        }
        for (const onBoard of boardListeners) {
          onBoard({ type: "status", line: target.name, status: { ...created } });
        }
        return { changed: true, backup: null, declaration, sha256: hash };
      }
      case "seat.describe": {
        const seatName = String(params["seat"] ?? "");
        const existing = l.objects.get(seatName);
        if (existing === undefined || !("instance" in existing)) {
          throw reqErr("not_found", `no seat ${seatName} on line ${l.name}`);
        }
        const dev = typeof existing["device_name"] === "string" ? existing["device_name"] : LOCAL;
        if (dev !== LOCAL) {
          throw reqErr(
            "not_local",
            `${seatName} is on another device: its name and description are changed there`,
          );
        }
        for (const what of ["title", "about"] as const) {
          if (!(what in params) || params[what] === undefined) continue;
          const val = params[what];
          if (val !== null && typeof val !== "string") {
            throw reqErr("bad_request", `${what} must be a string or null`);
          }
          if (typeof val === "string") {
            const prob = describeProblem(what, val);
            if (prob !== null) throw reqErr("bad_request", prob);
          }
          if (val !== existing[what]) {
            existing[what] = val;
            existing[`${what}_by`] = val === null ? null : "person";
          }
        }
        for (const li of listeners.get(l.name) ?? []) {
          if (li.kind === "status") li.onEvent({ event: "state", status: { ...existing } });
        }
        for (const onBoard of boardListeners) {
          onBoard({ type: "status", line: l.name, status: { ...existing } });
        }
        return {
          title: (existing["title"] as string | null | undefined) ?? null,
          about: (existing["about"] as string | null | undefined) ?? null,
        };
      }
      case "session.list": {
        const claimedBySession = new Map<string, { line: string; seat: string }>();
        const liveSeats = new Set<string>();
        for (const ln of lines) {
          for (const [sName, obj] of ln.objects.entries()) {
            if (!("instance" in obj) || obj["instance"] === null) continue;
            const dev = typeof obj["device_name"] === "string" ? obj["device_name"] : LOCAL;
            if (dev !== LOCAL) continue;
            liveSeats.add(`${ln.name}:${sName}`);
            const sid = typeof obj["session_id"] === "string" ? obj["session_id"] : "";
            if (sid !== "") claimedBySession.set(sid, { line: ln.name, seat: sName });
          }
        }
        const pool: Array<{
          host: string;
          session_id: string;
          session_name: string | null;
          account_label: string | null;
          cwd: string | null;
          busy: boolean | null;
          why: "started_by_batolin" | "host_off" | null;
          was?: {
            line: string;
            seat: string;
            reason: "left" | "unregistered" | "rebound" | "superseded";
            at: string | null;
          };
        }> = [
          {
            host: "claude-code",
            session_id: "sess-open-cc-1",
            session_name: "Refactor auth handler",
            account_label: "work",
            cwd: "/srv/batolin",
            busy: false,
            why: null,
          },
          {
            host: "claude-code",
            session_id: "sess-open-cc-plain",
            session_name: "Draft release checklist",
            account_label: "work",
            cwd: "/srv/batolin",
            busy: false,
            why: null,
          },
          {
            host: "claude-code",
            session_id: "sess-left-docs",
            session_name: "solo-desk:docs",
            account_label: "work",
            cwd: "/srv/docs",
            busy: false,
            why: null,
            was: {
              line: "solo-desk",
              seat: "docs",
              reason: "left",
              at: new Date(Date.now() - 40 * 60_000).toISOString(),
            },
          },
          {
            host: "antigravity",
            session_id: "sess-open-agy-2",
            session_name: "solo-desk:scratch",
            account_label: null,
            cwd: "/srv/docs",
            busy: true,
            why: null,
            was: {
              line: "solo-desk",
              seat: "scratch",
              reason: "unregistered",
              at: new Date(Date.now() - 18 * 60_000).toISOString(),
            },
          },
          {
            host: "claude-code",
            session_id: "sess-rebound-backend",
            session_name: "solo-desk:backend",
            account_label: "work",
            cwd: "/srv/batolin",
            busy: false,
            why: null,
            was: {
              line: "solo-desk",
              seat: "backend",
              reason: "rebound",
              at: new Date(Date.now() - 12 * 60_000).toISOString(),
            },
          },
          {
            host: "claude-code",
            session_id: "sess-frontend",
            session_name: "frontend",
            account_label: "work",
            cwd: "/srv/batolin",
            busy: false,
            why: null,
          },
          {
            host: "claude-code",
            session_id: "sess-batolin-launched",
            session_name: "auto-worker",
            account_label: "work",
            cwd: "/srv/batolin",
            busy: false,
            why: "started_by_batolin",
          },
          {
            host: "codex",
            session_id: "sess-codex-off",
            session_name: "local-audit",
            account_label: null,
            cwd: "/srv/batolin",
            busy: null,
            why: "host_off",
          },
        ];
        const sessions = pool
          .map((item) => {
            const held = claimedBySession.get(item.session_id) ?? null;
            const seatExists =
              item.was !== undefined &&
              lines.some((ln) => ln.name === item.was?.line && ln.objects.has(item.was.seat));
            const wasSeat =
              held === null && item.was !== undefined
                ? {
                    line: item.was.line,
                    seat: item.was.seat,
                    reason:
                      !seatExists && item.was.reason !== "unregistered"
                        ? ("unregistered" as const)
                        : item.was.reason,
                    at: item.was.at,
                    held: liveSeats.has(`${item.was.line}:${item.was.seat}`),
                    waiting: seatExists ? 0 : null,
                  }
                : undefined;
            return {
              host: item.host,
              session_id: item.session_id,
              session_name: item.session_name,
              account_label: item.account_label,
              cwd: item.cwd,
              busy: item.busy,
              seat: held,
              why_not: held !== null ? ("is_seat" as const) : item.why,
              ...(wasSeat !== undefined ? { was_seat: wasSeat } : {}),
            };
          })
          .sort((a, b) => Number(a.why_not !== null) - Number(b.why_not !== null));
        return { sessions, more: 0 };
      }
      case "seat.rebind": {
        const checked = rebindParams(params);
        const target = lineOf(checked.line);
        const starHub = (target.rules["star"] as { hub?: unknown } | undefined)?.hub;
        const isManager =
          Array.isArray(target.rules["manage"]) &&
          target.rules["manage"].some(
            (m) => (m as { seat?: unknown } | null)?.seat === checked.seat,
          );
        if (starHub === checked.seat || isManager) {
          throw reqErr(
            "not_allowed",
            `${checked.seat} manages other seats, or is the hub of line ${checked.line}: hand it off in a terminal: batolin seat rebind ${checked.seat} <session> --line ${checked.line}`,
          );
        }
        const existing = target.objects.get(checked.seat);
        if (existing === undefined || !("instance" in existing)) {
          throw reqErr("not_found", `no seat ${checked.seat} on line ${checked.line}`);
        }
        const currentInst = typeof existing["instance"] === "string" ? existing["instance"] : null;
        if (currentInst !== checked.expect_instance) {
          throw reqErr(
            "instance_changed",
            `seat ${checked.seat} has another session than the one looked at: nothing was changed, look again`,
          );
        }
        const listRes = (await backend.request("session.list", {}, checked.line, "")) as {
          sessions: Array<{
            host: string;
            session_id: string;
            session_name: string | null;
            busy: boolean | null;
            seat: { line: string; seat: string } | null;
            why_not: string | null;
          }>;
        };
        const chosen = listRes.sessions.find((s) => s.session_id === checked.session_id);
        if (chosen === undefined) {
          throw reqErr(
            "not_found",
            `no host session ${checked.session_id} is listed by an adapter`,
          );
        }
        if (chosen.why_not === "is_seat" && chosen.seat !== null) {
          throw reqErr("taken", `session ${checked.session_id} is ${chosen.seat.seat}'s instance`);
        }
        if (chosen.why_not !== null) {
          throw reqErr(
            "not_allowed",
            `session ${checked.session_id} cannot take a seat (${chosen.why_not})`,
          );
        }
        rebindSeq += 1;
        existing["host"] = chosen.host;
        existing["session_id"] = chosen.session_id;
        existing["session_name"] = chosen.session_name;
        existing["instance"] = `inst-${checked.seat}-r${rebindSeq}`;
        existing["state"] = chosen.busy === true ? "working" : "idle";
        for (const li of listeners.get(target.name) ?? []) {
          if (li.kind === "status") li.onEvent({ event: "state", status: { ...existing } });
        }
        for (const onBoard of boardListeners) {
          onBoard({ type: "status", line: target.name, status: { ...existing } });
        }
        return { seat: checked.seat, session_id: checked.session_id };
      }
      case "seat.brief": {
        const seatName = typeof params["seat"] === "string" ? params["seat"] : "";
        const existing = l.objects.get(seatName);
        if (existing === undefined || !("instance" in existing)) {
          throw reqErr("not_found", `no seat ${seatName} on line ${l.name}`);
        }
        const dev = typeof existing["device_name"] === "string" ? existing["device_name"] : LOCAL;
        if (dev !== LOCAL) {
          throw reqErr("not_local", `${seatName} is on ${dev}, not this computer`);
        }
        const starHub = (l.rules["star"] as { hub?: unknown } | undefined)?.hub;
        const isManager =
          Array.isArray(l.rules["manage"]) &&
          l.rules["manage"].some((m) => (m as { seat?: unknown } | null)?.seat === seatName);
        const isProtected = starHub === seatName || isManager;
        const currentInst = typeof existing["instance"] === "string" ? existing["instance"] : null;
        const lnch = existing["launcher"] as { code?: unknown } | null | undefined;
        const isDeclared =
          existing["reply_blocked"] === "declared" ||
          existing["open"] != null ||
          (lnch != null && lnch.code !== "not_declared" && lnch.code !== "not_ours");
        const recentLimit =
          typeof params["recent_limit"] === "number"
            ? Math.max(0, Math.min(20, Math.floor(params["recent_limit"])))
            : BRIEF_RECENT_DEFAULT;
        const queueLimit =
          typeof params["queue_limit"] === "number"
            ? Math.max(0, Math.min(20, Math.floor(params["queue_limit"])))
            : BRIEF_QUEUE_DEFAULT;
        const qItems = (l.queues.get(seatName) ?? []).slice(0, queueLimit).map((q, idx) => {
          const qMsg = (q["message"] as Record<string, unknown> | undefined) ?? {};
          const qId = typeof qMsg["id"] === "string" ? qMsg["id"] : `01DEMOQ${idx}`;
          const shortId = qId.slice(-6);
          const qFromObj = qMsg["from"] as { kind?: unknown; name?: unknown } | undefined;
          const qFrom = qFromObj?.name;
          const bodyOmitted = qFromObj?.kind === "source";
          const clean = bodyOmitted
            ? { preview: omittedPreview(shortId), truncated: false }
            : sanitizePreview(String(qMsg["body"] ?? ""), []);
          return {
            id: qId,
            short_id: shortId,
            ts: typeof qMsg["ts"] === "string" ? qMsg["ts"] : new Date().toISOString(),
            stage: "queued" as const,
            subject: typeof qMsg["subject"] === "string" ? qMsg["subject"] : `seat.${seatName}`,
            from: typeof qFrom === "string" ? qFrom : "person",
            preview: clean.preview,
            truncated: clean.truncated,
            body_omitted: bodyOmitted,
          };
        });
        const recentMsgs = [...l.messages.values()]
          .filter(
            (m) =>
              m.subject === `seat.${seatName}` ||
              (m.from.kind === "seat" && m.from.name === seatName),
          )
          .slice(-recentLimit)
          .map((m) => {
            const shortId = m.id.slice(-6);
            const bodyOmitted = m.from.kind === "source";
            const clean = bodyOmitted
              ? { preview: omittedPreview(shortId), truncated: false }
              : sanitizePreview(m.body, []);
            return {
              id: m.id,
              short_id: shortId,
              ts: m.ts,
              direction:
                m.from.kind === "seat" && m.from.name === seatName
                  ? ("out" as const)
                  : ("in" as const),
              subject: m.subject,
              from: m.from.name,
              reply_to: m.reply_to,
              mark: null,
              preview: clean.preview,
              truncated: clean.truncated,
              body_omitted: bodyOmitted,
            };
          });
        const undelivered = Number(existing["undelivered"] ?? qItems.length);
        const unconfirmed = Number(existing["unconfirmed"] ?? 0);
        const failed = Number(existing["failed_deliveries"] ?? 0);
        const byOf = (v: unknown): "person" | "session" | null =>
          v === "person" || v === "session" ? v : null;
        const base: Omit<SeatBrief, "brief" | "brief_truncated"> = {
          generated_at: new Date().toISOString(),
          line: l.name,
          seat: seatName,
          expect_instance: currentInst,
          identity: {
            title: typeof existing["title"] === "string" ? existing["title"] : null,
            title_by: byOf(existing["title_by"]),
            about: typeof existing["about"] === "string" ? existing["about"] : null,
            about_by: byOf(existing["about_by"]),
            declared: isDeclared,
            state: (typeof existing["state"] === "string" ? existing["state"] : "idle") as never,
          },
          previous_session: {
            instance: currentInst,
            live: currentInst !== null,
            host: typeof existing["host"] === "string" ? existing["host"] : null,
            session_id: typeof existing["session_id"] === "string" ? existing["session_id"] : null,
            session_name:
              typeof existing["session_name"] === "string" ? existing["session_name"] : null,
            cwd: "/srv/batolin",
            started_at: null,
            ended_at: null,
          },
          routing: {
            star_hub: starHub === seatName,
            subscriptions: [],
            caps: [],
            opened_to: [],
          },
          queue: {
            undelivered,
            unconfirmed,
            failed,
            total_unfinished: undelivered + unconfirmed + failed,
            items: qItems,
          },
          recent: recentMsgs,
          actions: {
            protected_on_page: isProtected,
            can_rebind: !isProtected,
            can_fresh_start: !isProtected && isDeclared && currentInst === null,
            fresh_start_needs_stop: !isProtected && isDeclared && currentInst !== null,
            rebind_command: `batolin seat rebind ${seatName} <session> --line ${l.name}`,
            fresh_start_command: isDeclared
              ? `batolin seat start ${seatName} --line ${l.name} --new-session`
              : null,
          },
        };
        const formatted = formatSeatBrief(base, []);
        return { ...base, ...formatted } satisfies SeatBrief;
      }
      case "seat.handoff": {
        const checked = handoffParams(params);
        const target = lineOf(checked.line);
        const starHub = (target.rules["star"] as { hub?: unknown } | undefined)?.hub;
        const isManager =
          Array.isArray(target.rules["manage"]) &&
          target.rules["manage"].some(
            (m) => (m as { seat?: unknown } | null)?.seat === checked.seat,
          );
        if (starHub === checked.seat || isManager) {
          throw reqErr(
            "not_allowed",
            `${checked.seat} manages other seats, or is the hub of line ${checked.line}: hand it off in a terminal: batolin seat rebind ${checked.seat} <session> --line ${checked.line}`,
          );
        }
        const existing = target.objects.get(checked.seat);
        if (existing === undefined || !("instance" in existing)) {
          throw reqErr("not_found", `no seat ${checked.seat} on line ${checked.line}`);
        }
        const currentInst = typeof existing["instance"] === "string" ? existing["instance"] : null;
        if (currentInst !== checked.expect_instance) {
          throw reqErr(
            "instance_changed",
            `seat ${checked.seat} has another session than the one looked at: nothing was changed, look again`,
          );
        }
        const sendBrief = checked.send_brief !== false;
        let briefText: string | null = null;
        if (sendBrief) {
          if (typeof checked.brief === "string") {
            briefText = checked.brief;
          } else {
            const generated = (await backend.request(
              "seat.brief",
              { seat: checked.seat },
              checked.line,
              "",
            )) as SeatBrief;
            briefText = generated.brief;
          }
        }
        if (checked.mode === "rebind") {
          await backend.request(
            "seat.rebind",
            {
              line: checked.line,
              seat: checked.seat,
              session_id: checked.session_id,
              expect_instance: checked.expect_instance,
            },
            checked.line,
            "",
          );
        } else {
          const lnch = existing["launcher"] as { code?: unknown } | null | undefined;
          const isDeclared =
            existing["reply_blocked"] === "declared" ||
            existing["open"] != null ||
            (lnch != null && lnch.code !== "not_declared" && lnch.code !== "not_ours");
          if (!isDeclared) {
            throw reqErr("not_allowed", `${checked.seat} is not declared for launcher rollover`);
          }
          if (currentInst !== null) {
            throw reqErr(
              "taken",
              `${checked.seat} has an instance: stop it first (batolin seat stop ${checked.seat} --line ${checked.line})`,
            );
          }
          rebindSeq += 1;
          existing["instance"] = `inst-${checked.seat}-fresh${rebindSeq}`;
          existing["session_id"] = `sess-${checked.seat}-fresh${rebindSeq}`;
          existing["state"] = "idle";
          existing["reply_blocked"] = null;
          for (const li of listeners.get(target.name) ?? []) {
            if (li.kind === "status") li.onEvent({ event: "state", status: { ...existing } });
          }
          for (const onBoard of boardListeners) {
            onBoard({ type: "status", line: target.name, status: { ...existing } });
          }
        }
        let briefMessageId: string | null = null;
        if (briefText !== null) {
          const sentMsg = send(
            target,
            { kind: "person", name: ME },
            `seat.${checked.seat}`,
            briefText,
            { mode: "turn" },
          );
          briefMessageId = sentMsg.id;
        }
        const nextInst = typeof existing["instance"] === "string" ? existing["instance"] : null;
        const nextSess =
          checked.mode === "rebind"
            ? typeof existing["session_id"] === "string"
              ? existing["session_id"]
              : null
            : null;
        return {
          line: checked.line,
          seat: checked.seat,
          mode: checked.mode,
          previous_instance: currentInst,
          instance: checked.mode === "rebind" ? nextInst : null,
          session_id: nextSess,
          brief_sent: briefText !== null,
          brief_message_id: briefMessageId,
          brief_error: null,
        } satisfies SeatHandoffResult;
      }
      case "seat.remove": {
        const line = String(params["line"] ?? l.name);
        const name = String(params["name"] ?? "");
        const target = lineOf(line);
        const existing = target.objects.get(name);
        if (existing === undefined) {
          throw reqErr("not_found", `${line}:${name} is not declared in config.json`);
        }
        const isStopped = existing["state"] === "stopped" || existing["instance"] === null;
        const qLen =
          target.queues.get(name)?.length ??
          (typeof existing["undelivered"] === "number" ? existing["undelivered"] : 0);
        const sessName =
          !isStopped &&
          typeof existing["session_name"] === "string" &&
          existing["session_name"] !== ""
            ? existing["session_name"]
            : null;
        const now = {
          running: isStopped ? null : String(existing["state"] ?? "working"),
          queued: qLen,
          stays: false,
          session: isStopped ? null : { name: sessName, comes_back: false },
          drops_at: null,
        };
        const hash = sha256Hex(`rm:${line}:${name}`);
        if (params["check"] === true) {
          return { changed: false, backup: null, ...now, sha256: hash };
        }
        if (params["sha256"] !== hash) {
          throw reqErr("file_changed", "config.json changed since check");
        }
        if (isStopped) {
          const atIso = new Date().toISOString();
          const personMsgs = [...target.messages.values()]
            .filter((m) => m.from.kind === "person" && m.subject === `seat.${name}`)
            .reverse();
          for (const m of personMsgs) {
            if (!demoNotDelivered.some((nd) => nd.message_id === m.id)) {
              demoNotDelivered.unshift({
                message_id: m.id,
                line: target.name,
                seat: name,
                written: m.ts,
                at: atIso,
                why: "seat_gone",
                body: m.body,
              });
            }
          }
        }
        target.objects.delete(name);
        target.queues.delete(name);
        for (const li of listeners.get(target.name) ?? []) {
          if (li.kind === "status") li.onEvent({ event: "gone", seat: name });
        }
        for (const onBoard of boardListeners) {
          onBoard({ type: "gone", line: target.name, seat: name });
        }
        return { changed: true, backup: null, ...now, sha256: hash };
      }
      case "proposals.list":
        return proposalListRows();
      case "proposal.show": {
        const id = String(params["proposal_id"] ?? "");
        const p = demoProposals.find((x) => x.proposal_id === id);
        if (p === undefined) throw reqErr("not_found", `no pending proposal ${id}`);
        return {
          proposal_id: p.proposal_id,
          kind: p.kind,
          may_confirm: p.may_confirm,
          target_here: p.kind === "hub.handover" ? Boolean(p.handover_to_me) : null,
          rejoin: p.kind === "device.approve" ? Boolean(p.rejoin) : null,
          expires_at: p.expires_at,
          content_sha256: proposalContentHash(p),
          page: {
            title: p.page.title,
            widens: [...p.page.widens],
            lines: [...p.page.lines],
          },
        };
      }
      case "proposal.confirm":
      case "proposal.reject": {
        const id = String(params["proposal_id"] ?? "");
        const givenHash = String(params["content_sha256"] ?? "");
        const idx = demoProposals.findIndex((x) => x.proposal_id === id);
        if (idx < 0) throw reqErr("not_found", `no pending proposal ${id}`);
        const p = demoProposals[idx] as DemoProposal;
        if (op === "proposal.confirm" && p.kind === "hub.handover" && p.handover_to_me) {
          throw reqErr(
            "not_allowed",
            "handover to this device must be confirmed through hub.accept",
          );
        }
        if (proposalContentHash(p) !== givenHash) {
          throw reqErr(
            "content_changed",
            "proposal content changed since proposal.show; fetch again before confirming",
          );
        }
        validateDemoPassphrase(params["proof"]);
        demoProposals.splice(idx, 1);
        broadcastInbox();
        return { state: op === "proposal.confirm" ? "confirmed" : "rejected" };
      }
      case "joins.list":
        return joinListRows();
      case "join.claim": {
        const index = Number(params["index"]);
        const jIdx = demoJoins.findIndex((x) => x.index === index);
        if (jIdx < 0) throw reqErr("not_found", `no pending join at index ${index}`);
        const j = demoJoins.splice(jIdx, 1)[0] as DemoJoin;
        const pid = makeProposalId(`join-${j.index}-${j.device_name}-${Date.now()}`);
        demoProposals.unshift({
          proposal_id: pid,
          kind: "device.approve",
          created: new Date().toISOString(),
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
          may_confirm: true,
          rejoin: j.rejoin,
          page: j.rejoin
            ? {
                title: `Let the computer "${j.device_name}" of lan:${ME} join the hub again`,
                widens: [],
                lines: [
                  `  a device asks to join lan:${ME} again; compare the check code`,
                  `  a device of lan:${ME} joins again: the same device, its name, lines and confirm key kept`,
                  "  the name it goes by:",
                  `    "${j.device_name}"`,
                  `  check code: ${j.verification_code} (refuse if the device is not at hand)`,
                  `  address: ${j.address}`,
                ],
              }
            : {
                title: `Make the computer "${j.device_name}" one of yours`,
                widens: [],
                lines: [
                  `  a new device asks to join lan:${ME}; compare the check code`,
                  "  Once approved, it is a computer of yours: it can take part in every line of yours, give your sessions work and, with a passphrase of its own, change rules, invite people, and approve or revoke computers of yours. Approve only computers of your own.",
                  "  the name it gives itself:",
                  `    "${j.device_name}"`,
                  `  check code: ${j.verification_code} (refuse if the device is not at hand)`,
                  `  address: ${j.address}`,
                ],
              },
        });
        broadcastInbox();
        return { proposal_id: pid };
      }
      case "join.reject": {
        const index = Number(params["index"]);
        const jIdx = demoJoins.findIndex((x) => x.index === index);
        if (jIdx < 0) throw reqErr("not_found", `no pending join at index ${index}`);
        demoJoins.splice(jIdx, 1);
        broadcastInbox();
        return {};
      }
      case "hub.addresses":
        return demoHubAddresses.map((a) => ({ ...a }));
      case "hub.accept": {
        const id = String(params["proposal_id"] ?? "");
        const givenHash = String(params["content_sha256"] ?? "");
        const listen = typeof params["listen"] === "string" ? params["listen"] : undefined;
        const sameUser = params["same_user"] === true;
        const idx = demoProposals.findIndex((x) => x.proposal_id === id);
        if (idx < 0) throw reqErr("not_found", `no pending proposal ${id}`);
        const p = demoProposals[idx] as DemoProposal;
        if (p.kind !== "hub.handover" || !p.handover_to_me) {
          throw reqErr("not_allowed", "not a hub.handover proposal targeting this device");
        }
        const pick =
          listen === undefined
            ? demoHubAddresses.length === 1
              ? demoHubAddresses[0]
              : undefined
            : demoHubAddresses.find((c) => c.address === listen);
        if (pick === undefined) {
          throw reqErr("bad_request", "listen must be one of hub.addresses");
        }
        if (!sameUser && demoAccounts.length > 0) {
          throw reqErr(
            "not_allowed",
            "host accounts are configured under this user; pass same_user: true after reviewing §8.1",
          );
        }
        if (proposalContentHash(p) !== givenHash) {
          throw reqErr("content_changed", "proposal content changed since proposal.show");
        }
        validateDemoPassphrase(params["proof"]);
        demoProposals.splice(idx, 1);
        broadcastInbox();
        return {
          address: pick.address,
          fingerprint: "sha256:4f8c9a12b7e30519d8f0c2e4a6b81357",
          epoch: 2,
        };
      }
      case "account.list":
        return demoAccounts.map((a) => ({ ...a }));
      case "account.add": {
        const host = String(params["host"] ?? "");
        const env = (params["env"] as Record<string, unknown> | undefined) ?? {};
        const firstEnvVal = Object.values(env).find((v) => typeof v === "string" && v !== "");
        const dir =
          host === "antigravity"
            ? "~/.gemini/antigravity"
            : typeof firstEnvVal === "string"
              ? firstEnvVal
              : "";
        if (!host || (host !== "antigravity" && !dir)) {
          throw reqErr("bad_request", "missing host or account path");
        }
        if (!demoAccounts.some((a) => a.host === host && a.config_dir === dir)) {
          demoAccounts.push({
            host,
            config_dir: dir,
            default: false,
            hook: "installed",
            sessions: "0 open",
          });
        }
        return { added: true };
      }
      case "account.remove": {
        const host = String(params["host"] ?? "");
        const env = (params["env"] as Record<string, unknown> | undefined) ?? {};
        const firstEnvVal = Object.values(env).find((v) => typeof v === "string" && v !== "");
        const dir =
          host === "antigravity"
            ? "~/.gemini/antigravity"
            : typeof firstEnvVal === "string"
              ? firstEnvVal
              : "";
        const idx = demoAccounts.findIndex((a) => a.host === host && a.config_dir === dir);
        if (idx >= 0) demoAccounts.splice(idx, 1);
        return { removed: idx >= 0 };
      }
      case "doctor":
        return [
          {
            level: "warning",
            code: "codex_hook_missing",
            message: "the codex account ~/.codex has no batolin hook (batolin start)",
          },
          {
            level: "info",
            code: "demo",
            message: "this page runs on synthetic data (packages/local/demo/ui-demo.ts)",
          },
          {
            level: "info",
            code: "local_ok",
            message: `the local process answers; ${lines.length} lines`,
          },
        ];
      default:
        throw reqErr("not_listed", `${op} is not listed in the 0034 UI page API`);
    }
  },
  async follow(op, params, lineName, onEvent) {
    let endIt: (v: { reason: string }) => void = () => {};
    const ended = new Promise<{ reason: string }>((resolve) => {
      endIt = resolve;
    });
    if (op === "board.follow") {
      boardListeners.add(onEvent);
      const inbox = {
        rev: inboxRev,
        proposals: proposalListRows(),
        joins: joinListRows(),
      };
      setTimeout(() => {
        for (const line of lines) {
          for (const o of line.objects.values()) {
            onEvent({ type: "status", line: line.name, status: { ...o } });
          }
          onEvent({ type: "synced", line: line.name });
        }
      }, 10);
      return {
        result: {
          lines: lines.map((x) => x.name),
          inbox,
          for_you: demoForYouCounts(),
          notices: demoNoticesSummary(),
        },
        ended,
        close() {
          boardListeners.delete(onEvent);
          endIt({ reason: "closed" });
        },
        async update() {},
      };
    }
    if (op === "local.follow") {
      localListeners.add(onEvent);
      return {
        result: localStatusSnapshot(),
        ended,
        close() {
          localListeners.delete(onEvent);
          endIt({ reason: "closed" });
        },
      };
    }
    if (op === "seat.transcript.follow") {
      const l = lineOf(lineName);
      const seatName = String(params["seat"] ?? "");
      const o = l.objects.get(seatName);
      const sig = o?.["signals"] as { transcript?: unknown } | undefined;
      const tx = Array.isArray(sig?.transcript) ? (sig.transcript as Obj[]) : [];
      setTimeout(() => {
        for (const entry of tx) onEvent({ event: "entry", entry });
        onEvent({ event: "synced" });
      }, 10);
      return {
        result: params["line_breaks"] === true ? { line_breaks: true } : null,
        ended,
        close() {
          endIt({ reason: "closed" });
        },
      };
    }
    const l = lineOf(lineName);
    const li: Listener = { kind: op === "status.follow" ? "status" : "log", params, onEvent };
    listeners.get(l.name)?.add(li);
    setTimeout(() => {
      if (li.kind === "status") {
        for (const o of l.objects.values()) onEvent({ event: "state", status: { ...o } });
      }
    }, 10);
    return {
      result: {},
      ended,
      close() {
        listeners.get(l.name)?.delete(li);
        endIt({ reason: "closed" });
      },
    };
  },
  state: () => "connected",
  onState: () => () => {},
};

// --- chatter ----------------------------------------------------------------------------------
// With UI_DEMO_CHATTER=1: messages between the seats of my-fleet, one after the other, for as long as
// the demo runs, to look at how they are seen going (#624). And every half minute one from copy to
// crawler that is nearly ten minutes old: the line between them is there for some seconds and fades.

if (process.env["UI_DEMO_CHATTER"] === "1") {
  const l = lineOf("my-fleet");
  const quiet = ["copy", "crawler"];
  const names = [...l.objects]
    .filter(([name, o]) => typeof o["host"] === "string" && !quiet.includes(name))
    .map(([name]) => name);
  const at = (n: number) => names[n % names.length] as string;
  let n = 0;
  setInterval(() => {
    n += 1;
    const [a, b] = [at(n), at(n * 3 + 1)];
    if (a === b) return;
    if (n % 7 === 5) send(l, P, `seat.${b}`, `from you ${n}`);
    else if (n % 6 === 0) for (let i = 0; i < 4; i++) send(l, S(a), `seat.${b}`, `note ${i}`);
    else if (n % 6 === 3) send(l, S(a), `seat.${b}`, "stop: wrong branch", { urgent: true });
    else send(l, S(a), `seat.${b}`, `note ${n}`, n % 2 === 0 ? { wait: 2500 } : {});
  }, 1800);
  const old = () => send(l, S("copy"), "seat.crawler", "long ago", { ago: 9.8 });
  later(4000, old);
  setInterval(old, 30_000);
}

// --- the launcher ---------------------------------------------------------------------------
// Demo-only launcher: each visit to `/`, `/overlay`, or `/direct-url` starts a new UiServer
// that lives for the lifetime of this demo process (cleaned up on SIGINT) so every reload gets
// a fresh one-time token. `/direct-url` omits a Host-header check strictly because this script
// binds to 127.0.0.1 and serves only synthetic mock data; production `batolin ui` never exposes
// this launcher.

const servers: UiServer[] = [];
const assets = uiAssets();

const launcher = createServer(async (req, res) => {
  if (req.url === "/direct-url") {
    const ui = new UiServer({
      port: 0,
      backend,
      assets,
      say: (s) => console.log(s),
      limits: { tokenTtlMs: 10 * 60_000 },
    });
    await ui.listen();
    servers.push(ui);
    res
      .writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
      .end(ui.url);
    return;
  }
  if (req.url === "/signal-lab") {
    const labHtml = readFileSync(new URL("./signal-bead-lab.html", import.meta.url));
    res
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      })
      .end(labHtml);
    return;
  }
  if (req.url === "/overlay") {
    const ui = new UiServer({
      port: 0,
      backend,
      assets,
      say: (s) => console.log(s),
      limits: { tokenTtlMs: 10 * 60_000 },
    });
    await ui.listen();
    servers.push(ui);
    const body = `<!doctype html><meta charset="utf-8"><script>window.name="batolin-overlay";location.replace(${JSON.stringify(ui.url)});</script>`;
    res
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
      .end(body);
    return;
  }
  if (req.url !== "/" && req.url !== "") {
    res.writeHead(404).end("not found\n");
    return;
  }
  const ui = new UiServer({
    port: 0,
    backend,
    assets,
    say: (s) => console.log(s),
    limits: { tokenTtlMs: 10 * 60_000 },
  });
  await ui.listen();
  servers.push(ui);
  res.writeHead(302, { Location: ui.url, "Cache-Control": "no-store" }).end();
});

launcher.listen(PORT, "127.0.0.1", async () => {
  const first = new UiServer({
    port: 0,
    backend,
    assets,
    say: (s) => console.log(s),
    limits: { tokenTtlMs: 10 * 60_000 },
  });
  await first.listen();
  servers.push(first);
  console.log(
    `batolin ui demo: open http://127.0.0.1:${PORT}/  (lines: ${lines.map((l) => l.name).join(", ")})`,
  );
  console.log(`direct: ${first.url}`);
});

process.on("SIGINT", async () => {
  for (const s of servers) await s.stop();
  process.exit(0);
});
