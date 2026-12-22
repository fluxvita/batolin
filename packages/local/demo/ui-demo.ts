// A local preview of batolin ui with made-up data: no local process, no Claude Code, no
// accounts. It serves the real page through the real UiServer (same token, CSP, forwarded list),
// with a stand-in backend that plays four lines, people and agents working together:
//
//   default      one person, one device, no orchestrator (the missing layer, shown empty)
//   solo-desk    one person, one device, several agents, with an orchestrator
//   my-fleet     one person, three devices, agents on each, an orchestrator on one of them
//   team-line    three people, four devices, one orchestrator for the team
//
// What the person writes in the page goes in as a message (`msg.publish` from a person, draft
// decision 0034): the orchestrator answers, splits it, hands the parts out with `refs`, the agents
// work, ask, report back, and the orchestrator sums up. Answering a question unblocks the agent.
//
// Run (repo root):  pnpm install   then   node packages/local/demo/ui-demo.ts
// Open http://127.0.0.1:4700/ . Every visit there starts a fresh UiServer and redirects to its
// one-time link, so the page can be opened any number of times.

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { uiAssets } from "../src/ui/assets.ts";
import { type UiBackend, UiServer } from "../src/ui/server.ts";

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
  stage?: "conditional" | "handed" | "cancelled";
  wait_for?: string[];
  reply_to: string | null;
  refs: string[];
  body: string;
}

const ME = "zyr";
const LOCAL = "zyr-thinkpad";
const PORT = Number(process.env["PORT"] ?? 4700);

function seat(name: string, o: Obj = {}): Obj {
  return {
    seat: name,
    state: "idle",
    host: "claude-code",
    account: "~/.claude",
    session_name: name,
    instance: { pid: 1000 + Math.floor(Math.random() * 8000) },
    waiting_for: null,
    attention: null,
    usage: [{ limit: "seat_hour", left: 40 }],
    undelivered: 0,
    unconfirmed: 0,
    launcher: null,
    signals: { context: { used: Math.round(10 + Math.random() * 40) / 100 } },
    ...o,
  };
}

function source(name: string, state = "connected"): Obj {
  return { seat: name, state, usage: [] };
}

interface Line {
  name: string;
  rules: Obj;
  objects: Map<string, Obj>;
  log: Obj[];
  queues: Map<string, Obj[]>;
  messages: Map<string, Msg>;
}

const lines: Line[] = [];
function line(name: string, rules: Obj, objs: Obj[]): Line {
  const l: Line = {
    name,
    rules,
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
    signals: { context: { used: 0.04 }, quota: { level: "ok", used: 0.38 } },
  }),
]);
const fresh = line("fresh", { version: 1 }, []);
void starter;
void fresh;

const def = line(
  "default",
  {
    version: 1,
    grants: [
      { seat: "alpha", publish: ["seat.beta", "seat.gamma"], subscribe: ["t.github"] },
      { seat: "beta", publish: ["seat.alpha"], deny: ["seat.gamma"] },
    ],
  },
  [
    seat("alpha", {
      account: "~/.claude",
      signals: { context: { used: 0.34 }, quota: { level: "ok", used: 0.38 } },
    }),
    seat("beta", {
      host: "antigravity",
      account: "antigravity",
      signals: { context: { used: 0.22 }, quota: { level: "ok", used: 0.38 } },
    }),
    seat("gamma", {
      host: "codex",
      account: "~/.codex",
      state: "stopped",
      instance: null,
      signals: {},
    }),
    source("github"),
  ],
);
const solo = line(
  "solo-desk",
  { version: 1, star: { hub: "lead" }, manage: [{ seat: "lead", start_stop: ["tests", "docs"] }] },
  [
    seat("lead", { account: "~/.claude-work", signals: { context: { used: 0.62 } } }),
    seat("frontend", { host: "antigravity", account: "antigravity" }),
    seat("backend", { account: "~/.claude" }),
    seat("tests", { host: "codex", account: "~/.codex" }),
    seat("docs", { account: "~/.claude", state: "stopped", instance: null, signals: {} }),
    seat("review", { account: "~/.claude" }),
    source("github"),
  ],
);
const fleet = line(
  "my-fleet",
  {
    version: 2,
    star: { hub: "orch" },
    squads: [
      {
        id: "sq-launch",
        name: "增长与发布",
        color: "coral",
        context: {
          rev: 2,
          brief:
            "本周主推 0.6.0 开源发布；对外文案严禁承诺未上线特性；发外链或公开帖前需人类确认。",
          pointers: [
            { access: "RO", label: "运营 MOC", ref: "/Vault/Ops/发布与增长-MOC.md" },
            { access: "RW", label: "内容排期台账", ref: "slot=ops-content-calendar" },
            { access: "OUT", label: "临时产物目录", ref: "./artifacts/launch-tmp/" },
          ],
        },
      },
    ],
  },
  [
    seat("ui", {
      host: "antigravity",
      account: "antigravity",
      signals: {
        group: { id: "sq-launch", name: "增长与发布", color: "coral" },
        context: { used: 0.86 },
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
            text: "已跳过 1 条宿主内部系统帧（#388 unknown marker）",
          },
          {
            at: new Date(Date.now() - 95_000).toISOString(),
            kind: "tool_call",
            tool: "edit_file",
            text: "src/auth/session-clone.ts — 替换为安全深拷贝回退函数",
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
      signals: {
        group: { id: "sq-launch", name: "增长与发布", color: "coral" },
        context_window: { used_percentage: 47, context_window_size: 131072 },
        quota: { level: "ok", used: 0.29 },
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
        context: { used: 0.28 },
        quota: { level: "ok", used: 0.34 },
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
            text: "[batch 01JF · from zyr] 改落地页首屏文案，突出「多台设备上一起干活」。",
          },
          {
            at: new Date(Date.now() - 2 * 60_000).toISOString(),
            kind: "assistant",
            text: "已产出两版首屏文案初稿，等待你拍板方向。",
          },
        ],
      },
    }),
    seat("orch", {
      device_name: "mac-studio",
      account: "~/.claude-work",
      signals: {
        context: { used: 0.41 },
        quota: { level: "near", used: 0.84 },
        background: {
          state: "known",
          count: 1,
          by_type: { shell: 0, subagent: 0, other: 1 },
          observed_at: new Date(Date.now() - 12_000).toISOString(),
          items: [
            {
              id: "cron-inbox-poll",
              kind: "cron",
              label: "Autopilot 队列巡检（每 60s）",
              detail: "监控未决提案与空闲席位自动调度",
              since: new Date(Date.now() - 42 * 60_000).toISOString(),
              pausable: true,
              paused: false,
              pause_cmd: "/autopilot off",
              resume_cmd: "/autopilot on",
            },
          ],
        },
      },
    }),
    seat("tmp-ph-launch", {
      host: "antigravity",
      account: "antigravity",
      state: "idle",
      session_name: "PH 预热救火",
      signals: {
        group: { id: "sq-launch", name: "增长与发布", color: "coral" },
        ephemeral: {
          squad_id: "sq-launch",
          task_title: "PH 预热推文 3 版",
          notify_peers: ["dsh-qa", "ui"],
          injected_rev: 2,
        },
        context: { used: 0.24 },
        activity: { last_tool: "write_file", steps_this_turn: 3 },
        steps: {
          done: 3,
          total: 3,
          current: "已产出 3 版推文草稿并写入台账待审",
          items: [
            { text: "按需读取发布 MOC 与口吻规范", done: true },
            { text: "生成 X / Product Hunt 三版预热草稿", done: true },
            { text: "写入 SaveSlot 排期台账等待同步封存", done: true },
          ],
        },
        last_completion: {
          id: "comp_tmp_ph_launch",
          at: new Date(Date.now() - 2 * 60_000).toISOString(),
          kind: "delivered",
          title: "PH 预热推文 3 版已完成",
          summary: "已产出 3 版草稿并登记 SaveSlot 排期表，可同步同伴并封存。",
          body: "已完成 3 版 Product Hunt 预热推文草稿。\n\n### SYNC\n- 产出 3 版草稿：`./artifacts/launch-tmp/ph-teaser.md`\n- 已在 SaveSlot `ops-content-calendar` 新增待审行 `rec_9081`\n- 未外发，待你拍板 B / C 版本后发布",
          duration_ms: 48_000,
          tool_steps: 3,
          substantive: true,
        },
      },
    }),
    seat("ios", {
      device_name: "mac-studio",
      account: "~/.claude-work",
      signals: {
        context: { used: 0.71 },
        quota: { level: "near", used: 0.84 },
        question: {
          kind: "question",
          priority: "P1",
          tool: null,
          ref: "fluxvita/batolin-ios!100",
          url: "https://github.com/fluxvita/batolin/pull/100",
          title: "TestFlight 打包与 Bundle ID 决策",
          text: "TestFlight 用哪个 bundle id？（检测到 2 个可用签名配置）",
          detail:
            "Release 0.2.0 (build 214) 与旧版 TestFlight 通道存在 Bundle ID 分叉，零源码冲突，仅决定内测灰度组归属与通知证书。",
          options: [
            {
              id: "use_beta_bundle",
              label: "使用 ai.fluxvita.batolin.beta 并自动推送内测组（推荐）",
              desc: "与线上生产 App 隔离安装，保留历史 213 灰度用户并自动触发回归校验。",
              recommended: true,
            },
            {
              id: "use_prod_bundle",
              label: "使用正式 ai.fluxvita.batolin 打包但暂不发外部测试",
              desc: "仅上传 App Store Connect 内部测试，避免正式通道误触推送。",
            },
            {
              id: "manual_sign",
              label: "暂缓上传，由我本机手动核对证书后处理",
              desc: "保留当前构建产物在 mac-studio，不触碰 TestFlight 状态。",
            },
          ],
        },
      },
    }),
    seat("api", {
      device_name: "mac-studio",
      host: "codex",
      account: "~/.codex",
      state: "blocked",
      attention: { kind: "question", since: new Date(Date.now() - 11 * 60_000).toISOString() },
      waiting_for: "问你：Relay 网关限流缓存策略 3 选 1",
      signals: {
        context: { used: 0.44 },
        quota: { level: "ok", used: 0.46 },
        worktree: { branch: "feat/relay-rate-limit", dirty_count: 2 },
        question: {
          kind: "question",
          priority: "P1",
          tool: null,
          ref: "fluxvita/batolin#380",
          url: "https://github.com/fluxvita/batolin/pull/380",
          title: "Relay 网关限流缓存策略（需拍板）",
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
      signals: {
        context: { used: 0.83 },
        quota: { level: "ok", used: 0.46 },
        worktree: { branch: "release/0.2.0", dirty_count: 3 },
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
      },
    }),
    seat("bench", {
      device_name: "linux-box",
      account: "~/.claude",
      signals: {
        context: { used: 0.22 },
        quota: { level: "ok", used: 0.34 },
        worktree: { branch: "perf/wait-latency", dirty_count: 0 },
        checks: { label: "24/24 pass", ok: true },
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
        badges: [
          { label: "p50 28ms", tone: "ok" },
          { label: "0 regressions", tone: "info" },
        ],
        links: [
          {
            provider: "GitHub",
            label: "fluxvita/batolin #380",
            url: "https://github.com/fluxvita/batolin/pull/380",
          },
        ],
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
    templates: { worker: {}, qa: {} },
    manage: [{ seat: "dispatch", start_stop: ["worker-*", "qa-*"] }],
  },
  [
    seat("dispatch", {
      account: "~/.claude-work",
      signals: { context: { used: 0.48 }, quota: { level: "ok", used: 0.42 } },
    }),
    seat("ops", {
      account: "~/.claude-work",
      state: "blocked",
      attention: { kind: "permission", since: new Date(Date.now() - 8 * 60_000).toISOString() },
      waiting_for: "批准命令：kubectl rollout restart deploy/relay",
      signals: {
        context: { used: 0.52 },
        quota: { level: "ok", used: 0.42 },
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
      signals: { quota: { level: "at", used: 1.0 } },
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
                context: { used: 0.25 + i * 0.1 },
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
              ? { context: { used: 0.18 } }
              : {},
      }),
    ),
    ...Array.from({ length: 7 }, (_, i) =>
      seat(`qa-${i + 1}`, {
        device_name: "mac-studio",
        host: "antigravity",
        account: "antigravity",
        state: i < 3 ? "working" : "idle",
        signals: {
          context: { used: 0.2 + i * 0.08 },
          ...(i === 0 ? { quota: { level: "near", used: 0.82 } } : {}),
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
    manage: [{ seat: "pm", start_stop: [] }],
    open: [
      {
        from: { user: ME, match: "pm" },
        to: { user: "julian", match: "julian-*" },
        deliver: "passive",
      },
      { from: { user: ME, match: "pm" }, to: { user: "mia", match: "mia-*" }, deliver: "turn" },
    ],
  },
  [
    seat("design", { user: ME, host: "antigravity", account: "antigravity" }),
    seat("spec", { user: ME, account: "~/.claude" }),
    seat("pm", {
      user: ME,
      device_name: "mac-studio",
      account: "~/.claude-work",
      signals: { context: { used: 0.78 }, quota: { level: "near", used: 0.81 } },
    }),
    seat("api", { user: ME, device_name: "mac-studio", host: "codex", account: "~/.codex" }),
    // §6.2 Privacy boundary: foreign collaborators expose NO device_name or account by default.
    // `transparent_preview` simulates opt-in Team Transparent visibility when toggled in the UI.
    seat("julian-core", {
      user: "julian",
      device_name: null,
      account: null,
      host: "claude-code",
      transparent_preview: {
        device_name: "julian-mbp",
        host: "claude-code",
        steps: {
          done: 3,
          total: 5,
          current: "补全中继层 from.kind 校验",
          items: [
            { text: "扩展信封 schema 支持 person", done: true },
            { text: "更新本机 msg.publish 校验", done: true },
            { text: "补充单测覆盖率", done: true },
            { text: "补全中继层 from.kind 校验", active: true },
            { text: "更新 spec.md 协议章节", done: false },
          ],
        },
      },
    }),
    seat("julian-review", {
      user: "julian",
      device_name: null,
      account: null,
      host: "claude-code",
      transparent_preview: { device_name: "julian-mbp", host: "claude-code" },
    }),
    seat("mia-web", {
      user: "mia",
      device_name: null,
      account: null,
      host: "antigravity",
      transparent_preview: {
        device_name: "mia-desktop",
        host: "antigravity",
        steps: {
          done: 2,
          total: 3,
          current: "联调因果关系画布",
          items: [
            { text: "实现四态线程列表", done: true },
            { text: "实现左侧席位花名册", done: true },
            { text: "联调因果关系画布", active: true },
          ],
        },
      },
    }),
    seat("mia-qa", {
      user: "mia",
      device_name: null,
      account: null,
      host: "codex",
      transparent_preview: { device_name: "mia-desktop", host: "codex" },
    }),
    seat("mia-docs", {
      user: "mia",
      device_name: null,
      account: null,
      state: "starting",
      instance: null,
      signals: {},
      transparent_preview: { device_name: "mia-desktop", host: "claude-code" },
    }),
    source("github"),
    source("feishu"),
  ],
);
const current = "starter";

// --- the stand-in backend ------------------------------------------------------------------

const listeners = new Map<string, Set<Listener>>();
for (const l of lines) listeners.set(l.name, new Set());
const boardListeners = new Set<(event: Obj) => void>();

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

// ULID-ish ids that sort by time.
let seq = 0;
const mid = () => `01JF${Date.now().toString(36).toUpperCase()}${String(seq++).padStart(4, "0")}`;

/** Sends a message; `ago` (minutes) back-dates it for the history. */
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
    stage?: "conditional" | "handed" | "cancelled";
    wait_for?: string[];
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
    stage,
    ...(o.wait_for !== undefined && o.wait_for.length > 0 ? { wait_for: o.wait_for } : {}),
    reply_to: o.reply_to ?? null,
    refs: o.refs ?? [],
    body,
  };
  l.messages.set(m.id, m);
  const seatName = to.startsWith("seat.") ? to.slice(5) : undefined;
  if (seatName !== undefined) {
    const q = l.queues.get(seatName) ?? [];
    q.push({ message: { id: m.id, subject: to }, stage, mode: o.mode ?? "turn" });
    l.queues.set(seatName, q.slice(-8));
  }
  record(
    l,
    { type: stage, seat: seatName, subject: to, from, message_id: m.id, mode: o.mode ?? "turn" },
    ts,
  );
  if (o.kind === "done") later(250, () => checkConditionals(l));
  return m;
}

/** Releases a held conditional dispatch (`wait_for` gate) and wakes its target seat. */
function releaseConditionalMsg(l: Line, condId: string): Msg | null {
  const m = l.messages.get(condId);
  if (m === undefined || m.stage !== "conditional") return null;
  m.stage = "handed";
  const seatName = m.subject.startsWith("seat.") ? m.subject.slice(5) : "";
  if (seatName !== "") {
    const q = l.queues.get(seatName) ?? [];
    for (const item of q) {
      const msgObj = item["message"] as { id?: string } | undefined;
      if (msgObj?.id === condId) item["stage"] = "handed";
    }
    record(l, {
      type: "handed",
      seat: seatName,
      subject: m.subject,
      from: m.from,
      message_id: m.id,
      mode: "turn",
    });
    work(l, seatName, m, `条件已满足，执行完成：${m.body.split("\n")[0].slice(0, 36)}。`, {
      progress: "前置已放行，开始执行。",
      ms: 8500,
    });
  }
  return m;
}

/** Auto-releases any conditional messages whose `wait_for` dependencies have all reached `done`. */
function checkConditionals(l: Line) {
  const doneIds = new Set<string>();
  for (const m of l.messages.values()) {
    if (m.kind === "done") {
      doneIds.add(m.id);
      if (m.reply_to !== null) doneIds.add(m.reply_to);
    }
  }
  for (const m of l.messages.values()) {
    if (m.stage !== "conditional" || !Array.isArray(m.wait_for) || m.wait_for.length === 0)
      continue;
    if (m.wait_for.every((dep) => doneIds.has(dep))) {
      releaseConditionalMsg(l, m.id);
    }
  }
}

/** Cascade-cancels a root thread and its entire `refs` subtree cleanly. */
function cascadeCancelTree(l: Line, rootId: string) {
  const treeIds = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const m of l.messages.values()) {
      if (treeIds.has(m.id)) continue;
      if ((m.reply_to !== null && treeIds.has(m.reply_to)) || m.refs.some((r) => treeIds.has(r))) {
        treeIds.add(m.id);
        grew = true;
      }
    }
  }
  const seatsAffected = new Set<string>();
  for (const id of treeIds) {
    const m = l.messages.get(id);
    if (m === undefined) continue;
    if (m.subject.startsWith("seat.")) seatsAffected.add(m.subject.slice(5));
    if (m.stage === "conditional") {
      m.stage = "cancelled";
      const sn = m.subject.startsWith("seat.") ? m.subject.slice(5) : undefined;
      if (sn !== undefined) {
        const q = l.queues.get(sn) ?? [];
        l.queues.set(
          sn,
          q.filter((item) => (item["message"] as { id?: string } | undefined)?.id !== m.id),
        );
      }
      record(l, { type: "cancelled", seat: sn, subject: m.subject, from: P, message_id: m.id });
    }
  }
  for (const name of seatsAffected) {
    const o = l.objects.get(name);
    if (o === undefined) continue;
    const owner = typeof o["user"] === "string" ? o["user"] : ME;
    if (owner !== ME) continue; // Respect cross-user authority boundary!
    waiting.delete(`${l.name}/${name}`);
    if (o["state"] === "working" || o["state"] === "blocked") {
      setState(l, name, { state: "idle", attention: null, waiting_for: null });
    }
  }
}

const S = (name: string): From => ({ kind: "seat", name });
const P: From = { kind: "person", name: ME };
const later = (ms: number, fn: () => void) => setTimeout(fn, ms);
const DEMO_AUTOPLAY = process.env["UI_DEMO_NO_AUTOPLAY"] !== "1";
const laterAutoplay = (ms: number, fn: () => void) => (DEMO_AUTOPLAY ? later(ms, fn) : undefined);

// --- the play ------------------------------------------------------------------------------

function hubOf(l: Line): string | null {
  return (l.rules["star"] as { hub?: string } | undefined)?.hub ?? null;
}

/** A seat works on `task` (a message to it) for a while, posts progress, then reports back. */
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
    const hub = hubOf(l);
    if (hub !== null && task.from.name === hub) checkDone(l, task);
  });
}

/** Parent tasks the orchestrator split: when every part is reported, it sums up to the person. */
const splits = new Map<
  string,
  { line: Line; root: Msg; parts: string[]; done: Set<string>; summary: string }
>();
function checkDone(l: Line, part: Msg) {
  for (const s of splits.values()) {
    if (s.line !== l || !s.parts.includes(part.id)) continue;
    s.done.add(part.id);
    if (s.done.size === s.parts.length) {
      const hub = hubOf(l) as string;
      later(2500, () => {
        setState(l, hub, { state: "working" });
        later(2000, () => {
          send(l, S(hub), `person.${ME}`, s.summary, { reply_to: s.root.id });
          setState(l, hub, { state: "idle" });
        });
      });
    }
  }
}

/** The orchestrator splits a task into parts and hands them out. */
function split(
  l: Line,
  root: Msg,
  ack: string,
  parts: {
    seat: string;
    body: string;
    report: string;
    progress?: string;
    ask?: string;
    ms?: number;
  }[],
  summary: string,
) {
  const hub = hubOf(l) as string;
  setState(l, hub, { state: "working" });
  later(1800, () => {
    send(
      l,
      S(hub),
      root.from.kind === "person" ? `person.${root.from.name}` : `seat.${root.from.name}`,
      ack,
      { reply_to: root.id },
    );
    const ids: string[] = [];
    parts.forEach((p, i) => {
      later(700 + i * 600, () => {
        const m = send(l, S(hub), `seat.${p.seat}`, p.body, { refs: [root.id] });
        ids.push(m.id);
        if (p.ask !== undefined) {
          later(3000, () => {
            setState(l, p.seat, { state: "working" });
            later(3500, () => askPerson(l, p.seat, m, p.ask as string, p.report));
          });
        } else work(l, p.seat, m, p.report, { progress: p.progress, ms: p.ms });
        if (ids.length === parts.length) {
          splits.set(root.id, { line: l, root, parts: ids, done: new Set(), summary });
          setState(l, hub, { state: "idle" });
        }
      });
    });
  });
}

/** A seat stops to ask the person; the answer (a reply in the page) unblocks it. */
const waiting = new Map<
  string,
  { line: Line; seat: string; task: Msg; report: string; question: Msg }
>();
function askPerson(l: Line, name: string, task: Msg, question: string, report: string) {
  const q = send(l, S(name), `person.${ME}`, question, { reply_to: task.id, kind: "question" });
  setState(l, name, {
    state: "blocked",
    attention: { kind: "question", since: q.ts },
    waiting_for: `问你：${question.split("\n")[0]}`,
  });
  waiting.set(`${l.name}/${name}`, { line: l, seat: name, task, report, question: q });
}

/** A seat needs a command approved in its host. */
function needPermission(l: Line, name: string, what: string) {
  setState(l, name, {
    state: "blocked",
    attention: { kind: "permission", since: new Date().toISOString() },
    waiting_for: what,
  });
}

// --- the history: what each line was doing before the page opened -----------------------------

function seedFleet() {
  const l = fleet;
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
    "发布说明页对齐 SaveSlot 的新样式\n纸色底、琥珀强调、工程线。等你手上的事做完再弄。",
    { refs: [t1.id], ago: 35 },
  );
  void notes;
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

  // An older quiet thread (>24h ago) to exercise automatic folding into "较早静默".
  const old = send(l, P, "seat.api", "核对 0.1.9 迁移脚本的旧字段兼容性", { ago: 1620 });
  send(l, S("api"), "seat.orch", "已看了一遍脚本，等发布窗口确认后再决定是否清理旧列。", {
    reply_to: old.id,
    ago: 1580,
  });

  // ios needs an answer; the rest of the release moves on its own.
  setState(l, "ios", { state: "working" });
  // ios split off a part of its own: a test account from api (a grandchild of the release).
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
    "建好了：review@fluxvita.ai，密码在 1Password 的「App Review」里。",
    { reply_to: acct.id, ago: 22, kind: "done" },
  );
  // A long-running effort with parts waiting on each other.
  const lan = send(
    l,
    P,
    "seat.orch",
    "把局域网中枢从 mac-studio 移到 linux-box\n不停机，各设备不用重新配对。",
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
    "TestFlight 用哪个 bundle id？\n现在有 ai.fluxvita.batolin 和 ai.fluxvita.batolin.beta 两个。",
    "已用你说的 bundle id 上传 TestFlight，build 214 正在处理，大约 15 分钟后可以装。",
  );
  // Seed a live conditional dispatch waiting on build + ios before final release verification!
  send(
    l,
    S("orch"),
    "seat.bench",
    "0.2.0 最终端到端冒烟与发布校验（前置：build 打包 + ios 上传完成）",
    {
      refs: [t1.id],
      ago: 18,
      stage: "conditional",
      wait_for: [b.id, io.id],
    },
  );
  splits.set(t1.id, {
    line: l,
    root: t1,
    parts: [b.id, be.id, io.id, notes.id],
    done: new Set([be.id]),
    summary:
      "0.2.0 可以发了：\n· release 包：dist/batolin-0.2.0.tgz\n· 基准：wait p50 41ms → 28ms\n· iOS：TestFlight build 214\n· 发布说明页已换新样式\n要我现在打 tag 吗？",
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
    checkDone(l, b);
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
    // Then ui takes the release-notes page it was holding.
    later(4000, () =>
      work(l, "ui", notes, "发布说明页换好了：纸色底、琥珀强调、工程线，截图在 site/notes.png。", {
        progress: "开始改发布说明页的样式。",
        ms: 16000,
      }),
    );
  });
}

function seedSolo() {
  const l = solo;
  const t = send(
    l,
    P,
    "seat.lead",
    "给 attach 命令（#288）做完并补测试\n我想今天能在本机直接进入一个席位的会话。",
    { ago: 25 },
  );
  send(
    l,
    S("lead"),
    `person.${ME}`,
    "收到，拆成三件：backend 实现 attach，tests 补测试，review 最后过一遍再发预发布包。",
    { reply_to: t.id, ago: 24, kind: "progress" },
  );
  const a = send(
    l,
    S("lead"),
    "seat.backend",
    "实现 batolin attach <席位>\n按 #288：本机席位直接打开终端接入。",
    { refs: [t.id], ago: 24 },
  );
  const b = send(
    l,
    S("lead"),
    "seat.tests",
    "给 attach 补测试\n覆盖本机、别的设备、席位不在三种。",
    { refs: [t.id], ago: 23 },
  );
  const c = send(l, S("lead"), "seat.review", "review attach 的改动，没问题就发 next 预发布包", {
    refs: [t.id],
    ago: 23,
  });
  send(
    l,
    S("backend"),
    "seat.lead",
    "进展：本机这条路通了，正在处理别的设备上的席位（打印接入命令）。",
    { reply_to: a.id, ago: 2 },
  );
  setState(l, "backend", { state: "working" });
  send(l, S("tests"), "seat.lead", "测试写完了：12 个，全部通过。", {
    reply_to: b.id,
    ago: 6,
    kind: "done",
  });
  needPermission(l, "review", "批准命令：pnpm publish --tag next");
  splits.set(t.id, {
    line: l,
    root: t,
    parts: [a.id, b.id, c.id],
    done: new Set([b.id]),
    summary: "attach 做完了：实现、12 个测试、review 都过了，next 预发布包已发布。",
  });
  laterAutoplay(18000, () => {
    send(l, S("backend"), "seat.lead", "做完了：别的设备上的席位会打印在哪台、用什么命令进入。", {
      reply_to: a.id,
    });
    setState(l, "backend", { state: "idle" });
    checkDone(l, a);
  });
  reviewMsg = c;
}
let reviewMsg: Msg | null = null;

function seedTeam() {
  const l = team;
  const t = send(
    l,
    P,
    "seat.pm",
    "第 12 周冲刺：控制台 0.2.1 的协作视图\njulian 负责核心，mia 负责前端和测试，我来定交互。",
    { ago: 50 },
  );
  send(
    l,
    S("pm"),
    `person.${ME}`,
    "好，排成三件：julian-core 加「人」发件方的协议，mia-web 做协作视图，julian-review 审协议改动。",
    { reply_to: t.id, ago: 49, kind: "progress" },
  );
  const a = send(
    l,
    S("pm"),
    "seat.julian-core",
    "协议加「人」这种发件方\nmsg.publish 允许操作者以人的身份发，信封 from.kind = person。",
    { refs: [t.id], ago: 48 },
  );
  const b = send(l, S("pm"), "seat.mia-web", "做协作视图：任务线程 + 关联图", {
    refs: [t.id],
    ago: 48,
  });
  const c = send(l, S("pm"), "seat.julian-review", "审 julian-core 的协议改动", {
    refs: [t.id],
    ago: 47,
  });
  send(l, S("julian-core"), "seat.pm", "进展：信封和校验改完了，在补中继那边的核对。", {
    reply_to: a.id,
    ago: 5,
  });
  setState(l, "julian-core", { state: "working" });
  send(l, S("mia-web"), "seat.pm", "任务列表和线程视图做完了，关联图在等协议定下来再接。", {
    reply_to: b.id,
    ago: 9,
  });
  setState(l, "julian-review", { state: "working" });
  askPerson(
    l,
    "julian-review",
    c,
    "规则格式要不要因为「人」升到 v4？\n还是先在 v3 里加一个可选键？",
    "按你说的定了，review 通过。",
  );
  // Seed a cross-user conditional QA gate waiting on julian-core's protocol completion!
  send(l, S("pm"), "seat.mia-qa", "跑跨人协作视图端到端回归（等待 julian-core 完成协议校验）", {
    refs: [t.id],
    ago: 14,
    stage: "conditional",
    wait_for: [a.id],
  });
  splits.set(t.id, {
    line: l,
    root: t,
    parts: [a.id, b.id, c.id],
    done: new Set([b.id]),
    summary: "第 12 周的协作视图三件都完成了：协议、界面、review。",
  });
  const gh = send(
    l,
    { kind: "source", name: "github" },
    "seat.pm",
    "GitHub：PR #307 有新评论（席位信号规格）",
    { ago: 7 },
  );
  const g2 = send(l, S("pm"), "seat.julian-core", "看一下 #307 的新评论，跟你手上的协议改动有关", {
    refs: [gh.id],
    ago: 6,
  });
  void g2;
  laterAutoplay(20000, () => {
    send(
      l,
      S("julian-core"),
      "seat.pm",
      "做完了：msg.publish 支持人发件，中继和收件设备都核对 from.kind。",
      { reply_to: a.id },
    );
    setState(l, "julian-core", { state: "idle" });
    checkDone(l, a);
  });
}

function seedDefault() {
  const l = def;
  const t = send(l, P, "seat.alpha", "把 README 里的安装步骤改成先 btl start 再开会话", {
    ago: 15,
  });
  send(l, S("alpha"), `person.${ME}`, "改好了，顺便补了 Windows 不支持的说明。", {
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
    {
      reply_to: r.id,
      ago: 34,
      kind: "progress",
    },
  );
  send(l, S("dispatch"), "seat.worker-1", "编译并运行协议单测批次 #1", { refs: [r.id], ago: 33 });
  send(l, S("dispatch"), "seat.qa-1", "执行多机断网重连验证套件", { refs: [r.id], ago: 32 });
  send(l, S("dispatch"), "seat.ops", "灰度滚动 relay 节点并观察 5 分钟错误率", {
    refs: [r.id],
    ago: 12,
  });
}

seedFleet();
seedSolo();
seedTeam();
seedDefault();
seedScale();

// --- what the person sends ------------------------------------------------------------------

function onPersonMessage(l: Line, m: Msg) {
  const to = m.subject.slice(5);
  const key = `${l.name}/${to}`;
  const w = waiting.get(key);
  // An answer to a question: the seat goes on.
  if (
    w !== undefined &&
    (m.reply_to === w.question.id || m.reply_to === w.task.id || m.reply_to !== null)
  ) {
    waiting.delete(key);
    setState(l, to, { state: "working", attention: null, waiting_for: null });
    later(1500, () =>
      send(l, S(to), `person.${ME}`, `好，按「${m.body.split("\n")[0].slice(0, 40)}」来。`, {
        reply_to: m.id,
      }),
    );
    work(l, to, w.task, w.report, { ms: 9000 });
    return;
  }
  const hub = hubOf(l);
  // A new task to the orchestrator: it splits it.
  if (to === hub && m.reply_to === null) {
    const free = [...l.objects.values()]
      .filter(
        (o) =>
          "instance" in o && o["instance"] !== null && o["state"] === "idle" && o["seat"] !== hub,
      )
      .map((o) => String(o["seat"]));
    const pick = free.slice(0, 2);
    const title = m.body.split("\n")[0].slice(0, 24);
    if (pick.length === 0) {
      later(1500, () =>
        send(l, S(hub), `person.${ME}`, "现在所有 Agent 都在忙，我先排着，有人空出来就派。", {
          reply_to: m.id,
        }),
      );
      return;
    }
    split(
      l,
      m,
      `收到，拆成 ${pick.length} 件：${pick.map((p, i) => `${p} ${i === 0 ? "实现" : "自测和补文档"}`).join("，")}。`,
      pick.map((p, i) => ({
        seat: p,
        body: `${title} · ${i === 0 ? "实现" : "自测和补文档"}`,
        progress: i === 0 ? "进展：看完相关代码了，开始改。" : undefined,
        report:
          i === 0
            ? `「${title}」实现完了，改动在一个提交里。`
            : `「${title}」自测通过，文档补好了。`,
        ms: 12000 + i * 5000,
      })),
      `「${title}」做完了：实现和自测都过了。要合进 main 吗？`,
    );
    return;
  }
  // Anything else: the seat it went to takes it and answers.
  const task = m;
  work(l, to, task, `做完了：${m.body.split("\n")[0].slice(0, 30)}。`, {
    progress: "收到，在弄。",
    ms: 10000,
  });
}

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

const DEMO_SEAT_NAME_RE = /^[a-z0-9_-]+$/;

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
    line: "starter",
    prefix: "dsh-",
    kind: "dsh",
    argv: ["dsh", "run"],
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
    line: "fresh",
    prefix: "agent-",
    kind: "claude-code",
    argv: ["claude", "--background"],
    cwd: "~/workspace",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
    hold: "local",
    hold_problem: null,
  },
  {
    line: "fresh",
    prefix: "ag-",
    kind: "antigravity",
    argv: ["antigravity", "session"],
    cwd: "~/workspace",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
    hold: "local",
    hold_problem: null,
  },
  {
    line: "default",
    prefix: "agent-",
    kind: "claude-code",
    argv: ["claude", "--background"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
    hold: "local",
    hold_problem: null,
  },
  {
    line: "default",
    prefix: "codex-",
    kind: "codex",
    argv: ["codex", "exec"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
    hold: "local",
    hold_problem: null,
  },
  {
    line: "solo-desk",
    prefix: "agent-",
    kind: "claude-code",
    argv: ["claude", "--background"],
    cwd: "~/workspace/product",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
    hold: "local",
    hold_problem: null,
  },
  {
    line: "solo-desk",
    prefix: "qa-",
    kind: "dsh",
    argv: ["dsh", "run"],
    cwd: "~/workspace/product",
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
    prefix: "tmp-",
    kind: "antigravity",
    argv: ["antigravity", "session"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: ["tmp-ph-launch"],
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
    prefix: "tmp-",
    kind: "antigravity",
    argv: ["antigravity", "session"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: ["tmp-ph-launch"],
    hold: "local",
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
    line: "my-fleet",
    prefix: "tmp-",
    kind: "antigravity",
    argv: ["antigravity", "session"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: ["tmp-ph-launch"],
    hold: "local",
    hold_problem: null,
  },
  {
    line: "my-fleet",
    prefix: "ag-",
    kind: "antigravity",
    argv: ["antigravity", "session"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: [],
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
  {
    line: "team-line",
    prefix: "agent-",
    kind: "claude-code",
    argv: ["claude", "--background"],
    cwd: "~/workspace/team",
    permission_mode: null,
    max_running: 6,
    max_names: 16,
    running: 0,
    names: [],
    hold: "held",
    hold_problem: null,
  },
];

const demoRemoteWildcards: DemoRemoteWildcard[] = [
  {
    line: "my-fleet",
    prefix: "tmp-",
    kind: "antigravity",
    argv: ["antigravity", "session"],
    cwd: "~/workspace/batolin",
    permission_mode: null,
    max_running: 4,
    max_names: 16,
    running: 0,
    names: ["tmp-ph-launch"],
    hold: "local",
    hold_problem: null,
  },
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

function accountForHost(host: string): string {
  if (host === "dsh") return "~/.dsh";
  if (host === "antigravity") return "antigravity";
  if (host === "codex") return "~/.codex";
  return "~/.claude";
}

/** 0031 Wildcard Seat materialization: derives & broadcasts a brand-new Agent seat on first message. */
function materializeWildcardSeat(l: Line, seatName: string, standby: boolean): Obj | null {
  if (
    !DEMO_SEAT_NAME_RE.test(seatName) ||
    seatName.length > 64 ||
    seatName === "system" ||
    l.objects.has(seatName)
  ) {
    return null;
  }
  const localPool = demoWildcards.find(
    (w) =>
      w.line === l.name &&
      w.hold !== "refused" &&
      seatName.length > w.prefix.length &&
      seatName.startsWith(w.prefix),
  );
  const remotePool =
    localPool === undefined
      ? demoRemoteWildcards.find(
          (w) =>
            w.line === l.name && seatName.length > w.prefix.length && seatName.startsWith(w.prefix),
        )
      : undefined;
  const pool = localPool ?? remotePool;
  if (pool === undefined) return null;
  if (pool.names.length >= pool.max_names) {
    throw Object.assign(new Error(`wildcard ${pool.prefix}* limit_reached (${pool.max_names})`), {
      code: "limit_reached",
    });
  }
  const newObj = seat(seatName, {
    host: pool.kind,
    account: accountForHost(pool.kind),
    state: standby ? "idle" : "working",
    ...(remotePool !== undefined ? { device_name: remotePool.device_name } : {}),
    launcher: {
      declared: true,
      wildcard: pool.prefix,
      transient: true,
      ...(localPool !== undefined ? { cwd: localPool.cwd } : {}),
    },
    signals: {
      context: { used: standby ? 0.02 : 0.04 },
      quota: { level: "ok", used: 0.22 },
      activity: { last_tool: standby ? "ready" : "boot", steps_this_turn: 1 },
      transcript: [
        {
          at: new Date().toISOString(),
          kind: "batolin",
          text: `[0031 wildcard ${pool.prefix}*] 已按通配声明自动派生新席位 @${seatName}（${pool.kind}${remotePool ? ` · ${remotePool.device_name}` : ""}）。`,
        },
      ],
    },
  });
  l.objects.set(seatName, newObj);
  if (!pool.names.includes(seatName)) pool.names.push(seatName);
  pool.running = Math.min(pool.max_running, pool.running + 1);
  for (const li of listeners.get(l.name) ?? []) {
    if (li.kind === "status") li.onEvent({ event: "state", status: { ...newObj } });
  }
  record(l, { type: "state", seat: seatName, action: standby ? "idle" : "working" });
  return newObj;
}

const backend: UiBackend = {
  async request(op, params, lineName) {
    const l = lineOf(lineName);
    switch (op) {
      case "ui.info":
        return {
          api: 1,
          version: "0.2.1-demo",
          presence: [],
          link_rules: [
            { host: "git.acme.internal", provider: "Acme Git", kind: "gitlab" },
            { host: "issues.acme.internal", provider: "Acme Issue", kind: "issue" },
          ],
        };
      case "primary.list":
        return [
          { line: "my-fleet", seat: "orch", why: "star" },
          { line: "my-fleet", seat: "dsh-qa", why: "config" },
          { line: "starter", seat: "claude", why: "star" },
          { line: "solo-desk", seat: "lead", why: "star" },
          { line: "team-line", seat: "pm", why: "star" },
        ];
      case "seat.enter": {
        const seatName = String(params["seat"] ?? "");
        const target = lineOf(typeof params["line"] === "string" ? params["line"] : lineName);
        const o = target.objects.get(seatName);
        const dev = typeof o?.["device_name"] === "string" ? o["device_name"] : LOCAL;
        return {
          where: dev === LOCAL ? "local" : "remote",
          opened: false,
          command: {
            argv: ["batolin", "attach", seatName],
            env: {},
            shell: `batolin attach ${seatName}`,
            device_name: dev,
          },
        };
      }
      case "local.status":
        return {
          current_line: current,
          device_name: LOCAL,
          user: ME,
          version: "0.2.1-demo",
          cloud: {
            status: "connected",
            mode: "lan",
            confirmable: 1,
            joins_waiting: 1,
            inbox_rev: 3,
          },
          inbox: {
            rev: 3,
            proposals: [
              {
                proposal_id: "prop_01JF9RUL3S2026",
                kind: "line.rules",
                created: new Date(Date.now() - 11 * 60_000).toISOString(),
                expires_at: new Date(Date.now() + 19 * 60_000).toISOString(),
                may_confirm: true,
                content_sha256: "9b4f1c8e2a7d6033e9a54f7b12c08f41d2e3a5b6c7d8",
                page: {
                  title: "更新 team-line 跨人规则：允许 julian-* 升级为 turn 投递",
                  widens: [
                    "放宽 open 规则：from julian-* -> to pm 从 passive 提升为 turn",
                    "允许通配席位声明：qa-*（限 mac-studio）",
                  ],
                  lines: [
                    "line: team-line (rules version 3 -> 4)",
                    "提交设备: mac-studio (zyr)",
                    "未改变 deny 规则与跨用户默认黑盒隔离 (§6.2)",
                  ],
                },
              },
            ],
            joins: [
              {
                index: 1,
                device_name: "zyr-macbook-air",
                address: "192.168.1.48",
                created: new Date(Date.now() - 6 * 60_000).toISOString(),
                rejoin: false,
                verification_code: "A7F2-91C4",
              },
            ],
          },
          primary_seats: [
            { line: "my-fleet", seat: "orch" },
            { line: "my-fleet", seat: "dsh-qa" },
            { line: "starter", seat: "claude" },
            { line: "solo-desk", seat: "lead" },
            { line: "team-line", seat: "pm" },
          ],
          wildcard_seats: demoWildcards.map((w) => ({ ...w, names: [...w.names] })),
          remote_wildcard_seats: demoRemoteWildcards.map((w) => ({ ...w, names: [...w.names] })),
        };
      case "line.list":
        return lines.map((x) => {
          const all = [...x.objects.values()];
          const seats = all.filter((o) => "instance" in o).length;
          return { line: x.name, seats, sources: all.length - seats, rules: { state: "ok" } };
        });
      case "rules.show": {
        const target = lineOf(typeof params["line"] === "string" ? params["line"] : lineName);
        return {
          line: target.name,
          source: `~/.batolin/lines/${target.name}/rules.json`,
          rules: { limits: { seat_hour: 60 }, ...target.rules },
          defaulted: [{ path: "/limits/seat_hour", written: false }],
        };
      }
      case "rules.check":
        return { ok: true };
      case "status.get":
        return [...l.objects.values()];
      case "queue.list":
        return l.queues.get(String(params["seat"])) ?? [];
      case "msg.get": {
        const m = l.messages.get(String(params["message_id"]));
        if (m === undefined)
          throw Object.assign(new Error("no such message"), { code: "not_found" });
        return m;
      }
      case "log.query": {
        const limit = typeof params["limit"] === "number" ? Math.min(params["limit"], 500) : 200;
        return l.log.filter((r) => matches(params, r)).slice(-limit);
      }
      case "msg.publish": {
        const subject = String(params["subject"] ?? "");
        const targetSeat = subject.startsWith("seat.") ? subject.slice(5) : "";
        const rawBody = String(params["body"] ?? "");
        const isStandbyBoot = rawBody.trim() === "初始化待命";
        if (!subject.startsWith("seat.")) {
          throw Object.assign(new Error(`invalid subject ${subject}`), { code: "bad_request" });
        }
        let spawned = false;
        if (!l.objects.has(targetSeat)) {
          const created = materializeWildcardSeat(l, targetSeat, isStandbyBoot);
          if (created === null) {
            throw Object.assign(new Error(`no seat ${subject}`), { code: "bad_request" });
          }
          spawned = true;
        }
        // Prototype demo action: immediate manual release of a held conditional dispatch
        if (typeof params["release_id"] === "string" && params["release_id"] !== "") {
          const released = releaseConditionalMsg(l, params["release_id"]);
          return {
            id: released?.id ?? params["release_id"],
            duplicate: false,
            deliveries: [{ seat: targetSeat, mode: "turn", limited_by: null }],
          };
        }
        // Prototype demo action: cascade cancel a root task's `refs` subtree
        if (typeof params["cancel_tree"] === "string" && params["cancel_tree"] !== "") {
          cascadeCancelTree(l, params["cancel_tree"]);
          return {
            id: params["cancel_tree"],
            duplicate: false,
            deliveries: [{ seat: targetSeat, mode: "passive", limited_by: null }],
          };
        }
        const mode = typeof params["mode"] === "string" ? params["mode"] : "turn";
        const waitFor = Array.isArray(params["wait_for"])
          ? (params["wait_for"] as unknown[]).filter((x): x is string => typeof x === "string")
          : [];
        const isConditional = waitFor.length > 0;
        const m = send(l, P, subject, rawBody, {
          reply_to: typeof params["reply_to"] === "string" ? params["reply_to"] : null,
          refs: Array.isArray(params["refs"]) ? (params["refs"] as string[]) : [],
          mode,
          stage: isConditional ? "conditional" : "handed",
          ...(isConditional ? { wait_for: waitFor } : {}),
        });
        if (!isConditional && mode !== "passive" && !isStandbyBoot) {
          later(300, () => onPersonMessage(l, m));
        }
        return {
          id: m.id,
          duplicate: false,
          spawned,
          seat: targetSeat,
          deliveries: [{ seat: targetSeat, mode, limited_by: null }],
        };
      }
      case "seat.clear": {
        const name = String(params["seat"]);
        const o = l.objects.get(name);
        if (o === undefined)
          throw Object.assign(new Error(`no seat ${name}`), { code: "not_found" });
        waiting.delete(`${l.name}/${name}`);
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
      case "account.list":
        return [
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
            message: "this page runs on made-up data (packages/local/demo/ui-demo.ts)",
          },
          {
            level: "info",
            code: "local_ok",
            message: `the local process answers; ${lines.length} lines`,
          },
        ];
      default:
        throw Object.assign(new Error(`${op} is not in the demo`), { code: "not_supported" });
    }
  },
  async follow(op, params, lineName, onEvent) {
    let endIt: (v: { reason: string }) => void = () => {};
    const ended = new Promise<{ reason: string }>((resolve) => {
      endIt = resolve;
    });
    if (op === "board.follow") {
      boardListeners.add(onEvent);
      const localSt = (await backend.request("local.status", {}, null)) as Obj;
      const inbox = (localSt["inbox"] as Obj | undefined) ?? { rev: 0, proposals: [], joins: [] };
      setTimeout(() => {
        for (const line of lines) {
          for (const o of line.objects.values()) {
            onEvent({ type: "status", line: line.name, status: { ...o } });
          }
          onEvent({ type: "synced", line: line.name });
        }
      }, 10);
      return {
        result: { lines: lines.map((x) => x.name), inbox },
        ended,
        close() {
          boardListeners.delete(onEvent);
          endIt({ reason: "closed" });
        },
        async update() {},
      };
    }
    if (op === "local.follow") {
      const localSt = (await backend.request("local.status", {}, null)) as Obj;
      return {
        result: localSt,
        ended,
        close() {
          endIt({ reason: "closed" });
        },
      };
    }
    if (op === "seat.transcript.follow") {
      const l = lineOf(lineName);
      const seatName = String(params["seat"] ?? "");
      const o = l.objects.get(seatName);
      const tx = Array.isArray(o?.["transcript"]) ? (o["transcript"] as Obj[]) : [];
      setTimeout(() => {
        for (const entry of tx) onEvent({ event: "entry", entry });
        onEvent({ event: "synced" });
      }, 10);
      return {
        result: null,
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
      } else {
        const backlog = l.log
          .filter((x) => matches(params, x))
          .sort((a, b) => String(a["ts"]).localeCompare(String(b["ts"])));
        for (const r of backlog.slice(-200)) onEvent({ event: "log", record: r });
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

// --- the launcher: a fresh UiServer (and one-time link) per visit ---------------------------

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
