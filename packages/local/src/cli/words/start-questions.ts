// The words of what `batolin start` asks (start-questions.ts, allow-question.ts). What a session may
// do once a person is no longer asked is told as fully in both languages (decision 0054, 3).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  none: "none",
  default: "default",
  not_now: "No, not now",
  yes: "Yes",
  later: "Later: {command}",

  accounts: "Which Claude Code accounts should batolin work with?",
  accounts_why:
    "batolin lets sessions message each other. In each account you mark, it adds a hook and a skill, so that its sessions know how. Enter alone takes those marked.",
  accounts_later:
    "Later: batolin account add <directory>, or batolin account rm <directory> to take one out.",
  add_path: "Add a path…",
  by_default: "the default, always in",
  by_default_short: "the default",
  by_scan: "taken in",
  by_resident: "a running session uses it",
  by_env: "set in this environment",
  by_home: "found in your home directory",
  by_given: "added by you",
  not_used: "{how}, not used yet",
  in_all: {
    one: "{n} account taken in; {command} adds another",
    other: "{n} accounts taken in; {command} adds another",
  },
  in_some: {
    one: "{n} account taken in, {others} found and not taken in; {command} adds one",
    other: "{n} accounts taken in, {others} found and not taken in; {command} adds one",
  },
  in_none: "not used yet; {command} adds one",
  in_none_found: "{others} found and not taken in; {command} adds one",
  take_in: "Take in {what}?",
  what_how: "{what} ({how})",
  directory: "The account's configuration directory",
  back: "Ctrl-C goes back to the list.",
  anyway: "Take it in anyway?",
  not_like:
    "{dir} does not look like a Claude Code account directory (no projects/ or .claude.json).",

  allow: "Let sessions run batolin's commands without asking you?",
  allow_why:
    "Your sessions use batolin by running its commands (batolin send, batolin reply …). Claude Code asks you before each of them.",
  allow_means:
    "Yes helps when sessions work while you are away: with No, they stop at each command until you answer. With Yes, a session can also message other sessions and set them to work before you see it. Either is fine.",
  allow_change: "Change it at any time: batolin account allow-batolin",
  allow_no: "No, keep asking",
  allow_in: "Yes, in {dir}",
  allow_all: "Yes, in all {count} accounts",
  allow_unasked: "Yes, in the {count} accounts not asked about yet",
  allow_rest: "Yes, in the {count} accounts not allowed yet",
  allow_choose: "Choose accounts…",
  allow_which: "In which accounts?",
  allowed: "allowed already",
  typed_in: "Let sessions run batolin's commands without asking you? Yes, in {dir}? [y/N] ",
  typed_all:
    "Let sessions run batolin's commands without asking you? Yes, in all {count} accounts? [y/N] ",
  typed_unasked:
    "Let sessions run batolin's commands without asking you? Yes, in the {count} accounts not asked about yet? [y/N] ",
  typed_rest:
    "Let sessions run batolin's commands without asking you? Yes, in the {count} accounts not allowed yet? [y/N] ",

  host: "Should batolin work with {host} too?",
  host_accounts: "Which {host} accounts should batolin work with?",
  antigravity_here:
    "Antigravity is on this computer (one login: the app and agy). With No, its conversations cannot take part.",
  dsh_here:
    "dsh is on this computer ({dir}). With No, the sessions you open in dsh cannot take part.",
  codex_here: "Codex is on this computer ({dir}). With No, batolin cannot start Codex sessions.",
  antigravity_unmarked: "In those not marked, its conversations cannot take part.",
  dsh_unmarked: "In those not marked, the sessions you open in dsh cannot take part.",
  codex_unmarked: "In those not marked, batolin cannot start Codex sessions.",
  host_found: "found and not taken in; {command} takes it in",
  host_account: "{host}, {dir}",
  take_in_host: "Take in {host}, {dir}?",

  yes_plugin: "Yes, with batolin's plugin in the profile {name}",
  put_plugin: "Put batolin's plugin into the dsh profile {name}?",
  which_profiles: "Which dsh profiles get batolin's plugin?",
  a_profile:
    "A profile is a set of dsh settings. The sessions you open with one can take part once it has batolin's plugin.",
  profiles_later: "Later: batolin account add --host dsh --profile <name>",

  line: "Pick a default line",
  a_line: "A line is a group of sessions that message each other, for example one per project.",
  line_why:
    "A line is a group of sessions that message each other, for example one per project. Commands you type use this one when you don't name another.",
  line_later:
    'Enter keeps "default". It applies to this whole computer, whatever directory you are in. Change it later: batolin line use <line>',
  line_form: "a line name is [a-z0-9_-]+, at most 64 bytes",
} as const;

export const zh: Chinese<typeof en> = {
  none: ["140bedbf", "一个都不选"],
  default: ["37a8eec1", "默认"],
  not_now: ["16230918", "不，以后再说"],
  yes: ["85a39ab3", "是"],
  later: ["1a32a9b7", "以后再加：{command}"],

  accounts: ["f435358c", "哪些 Claude Code 账号要用 batolin？"],
  accounts_why: [
    "60c9ab4f",
    "batolin 让会话之间能互相发消息。你勾上的每个账号里，它会加一个 hook 和一个 skill，那里的会话才知道怎么用。直接回车就用已经勾上的。",
  ],
  accounts_later: [
    "c48642d2",
    "以后再加：batolin account add <directory>；要去掉：batolin account rm <directory>",
  ],
  add_path: ["a7907107", "添加一个路径…"],
  by_default: ["3ed059ac", "默认，总是包括在内"],
  by_default_short: ["6d244abe", "默认"],
  by_scan: ["780068f2", "已经在用"],
  by_resident: ["74d1641c", "有正在运行的会话在用"],
  by_env: ["077e8204", "当前环境里设的"],
  by_home: ["ec3a1838", "在你的主目录里找到的"],
  by_given: ["d61d8560", "你添加的"],
  not_used: ["4a7c50aa", "{how}，还没用过"],
  in_all: ["ff23344b", "已经在用 {n} 个账号；再加一个：{command}"],
  in_some: ["fa7f834e", "已经在用 {n} 个账号，另外找到 {others} 个，还没在用；加一个：{command}"],
  in_none: ["254a7c3f", "还没用过；加一个：{command}"],
  in_none_found: ["f43217ba", "找到 {others} 个，还没在用；加一个：{command}"],
  take_in: ["48cf120d", "要用 {what} 吗？"],
  what_how: ["758e5d28", "{what}（{how}）"],
  directory: ["811212d7", "这个账号的配置目录"],
  back: ["06d37ddc", "按 Ctrl-C 回到列表。"],
  anyway: ["92e3761b", "还是要用它吗？"],
  not_like: [
    "494866cf",
    "{dir} 不像 Claude Code 的账号目录（里面没有 projects/，也没有 .claude.json）。",
  ],

  allow: ["7c5ba199", "让会话执行 batolin 的命令时不再问你？"],
  allow_why: [
    "0828f217",
    "会话靠执行 batolin 的命令来用它（batolin send、batolin reply……）。每执行一条，Claude Code 都会先问你。",
  ],
  allow_means: [
    "d14fb7e5",
    "选「是」，你不在的时候会话也能接着干；选「不」，它们每条 batolin 命令都会停下来等你。选了「是」，会话在你看到之前就能给别的会话发消息、让它们动手。两样都可以。",
  ],
  allow_change: ["674b43b3", "随时可以改：batolin account allow-batolin"],
  allow_no: ["73b26e67", "不，照旧问我"],
  allow_in: ["10fab0ed", "是，用在 {dir} 上"],
  allow_all: ["05755b92", "是，{count} 个账号都用"],
  allow_unasked: ["fc0dde0b", "是，用在还没问过的 {count} 个账号上"],
  allow_rest: ["e96e9ee0", "是，用在还没允许的 {count} 个账号上"],
  allow_choose: ["edec8a36", "自己选账号…"],
  allow_which: ["8bd47b54", "用在哪些账号上？"],
  allowed: ["2b5510e9", "已经允许"],
  typed_in: ["38f00764", "让 {dir} 里的会话执行 batolin 的命令时不再问你？ [y/N] "],
  typed_all: ["6d9809a7", "让这 {count} 个账号里的会话执行 batolin 的命令时不再问你？ [y/N] "],
  typed_unasked: [
    "450a22a5",
    "让还没问过的这 {count} 个账号里的会话执行 batolin 的命令时不再问你？ [y/N] ",
  ],
  typed_rest: [
    "f55e53ec",
    "让还没允许的这 {count} 个账号里的会话执行 batolin 的命令时不再问你？ [y/N] ",
  ],

  host: ["07933901", "{host} 也要用 batolin 吗？"],
  host_accounts: ["47be2bfe", "哪些 {host} 账号要用 batolin？"],
  antigravity_here: [
    "c7b7b2ff",
    "这台电脑上有 Antigravity（应用和 agy 共用一个登录）。选「不」，它的对话不能加入。",
  ],
  dsh_here: ["604bd55e", "这台电脑上有 dsh（{dir}）。选「不」，你在 dsh 里打开的会话不能加入。"],
  codex_here: [
    "9bf314db",
    "这台电脑上有 Codex（{dir}）。选「不」，batolin 就不能启动 Codex 会话。",
  ],
  antigravity_unmarked: ["e0d6086c", "没有勾上的，它的对话不能加入。"],
  dsh_unmarked: ["d117d8d9", "没有勾上的，你在 dsh 里打开的会话不能加入。"],
  codex_unmarked: ["eeacac72", "没有勾上的，batolin 就不能启动 Codex 会话。"],
  host_found: ["1efb4a1a", "找到了，还没在用。要用它：{command}"],
  take_in_host: ["2ef859c6", "{host} 账号 {dir} 要用 batolin 吗？"],
  host_account: ["f96b4375", "{host}，{dir}"],

  yes_plugin: ["4206021d", "是，把 batolin 的插件装进 profile {name}"],
  put_plugin: ["07879add", "把 batolin 的插件装进 dsh 的 profile {name} 吗？"],
  which_profiles: ["fa8bb603", "把 batolin 的插件装进 dsh 的哪些 profile？"],
  a_profile: [
    "6ba7def0",
    "profile 是 dsh 的一套设置。装了 batolin 的插件，用它打开的会话才能加入。",
  ],
  profiles_later: ["deab0b39", "以后再装：batolin account add --host dsh --profile <name>"],

  line: ["28de23c4", "选一条默认的 line"],
  a_line: ["fc6173cb", "line 是一组互相发消息的会话，比如一个项目一条。"],
  line_why: [
    "84573944",
    "line 是一组互相发消息的会话，比如一个项目一条。你输入的命令没有写明哪条 line 时，就用这一条。",
  ],
  line_later: [
    "6e51f73c",
    '直接回车就用 "default"。它对整台电脑都有效，和你在哪个目录无关。以后要换：batolin line use <line>',
  ],
  line_form: ["6c30cfbf", "line 的名字只用 a-z、0-9、_ 和 -，最多 64 字节"],
};

export const questionWords = (language: Language) => speaker(en, zh, language);
export type QuestionWords = ReturnType<typeof questionWords>;
