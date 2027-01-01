// The words of `batolin line remove` (4.13, decision 0047). What goes cannot be brought back, and who
// sent what waited is not told: both languages are reviewed, as a page to confirm is. First what is
// lost, then what is not touched, then the question.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_line: "takes one line",
  bad_line: "{given} is not a line name",
  another: "--use names another line than the one removed",
  no_use: "--on-hub leaves this computer: no --use",
  default_stays:
    "the line default cannot be removed: every computer has it; to empty it, use batolin seat unregister",
  no_such: "there is no line {line} on this computer",
  no_such_use: "there is no line {line} on this computer to use after it",
  needs_yes: "not in a terminal: give --yes once you have read what goes",

  on_hub:
    "line {line} is removed from the hub, for good: its rules and its names go, and the name can be used again",
  lost_on_hub: {
    one: "  {n} message on the hub, not delivered yet: it is lost",
    other: "  {n} messages on the hub, not delivered yet: they are lost",
  },
  other_computer:
    "  your other computer, clearing its own in 7 days unless you keep the line there (batolin line keep {line}):",
  other_computers:
    "  your other computers, each clearing its own in 7 days unless you keep the line there (batolin line keep {line}):",
  computer: "    {name}: {what}",
  computer_off: "    {name} (off now): {what}",
  collaborators: "  collaborators, who only leave it; nothing is cleared on their computers:",
  collaborator: {
    one: "    {name}: {n} computer, {what}",
    other: "    {name}: {n} computers, {what}",
  },
  a_seat: "seat {names}",
  some_seats: "seats {names}",
  a_source: "source {names}",
  some_sources: "sources {names}",
  both: "{seats}; {sources}",
  none: "no seats",

  here: "line {line} is removed from this computer, for good:",
  lost: {
    one: "  {n} message not delivered yet: it is lost, and whoever sent it is not told",
    other: "  {n} messages not delivered yet: they are lost, and whoever sent them is not told",
  },
  none_waits: "  no message waits",
  seats: { one: "  {n} seat: {seats}", other: "  {n} seats: {seats}" },
  no_seats: "  no seats",
  seat: "{seat} ({state})",
  seat_started: "{seat} ({state}, batolin started it, and stops it now)",
  sources: { one: "  {n} source: {names}", other: "  {n} sources: {names}" },
  declared: {
    one: "  {n} declaration in config.json (a backup is made)",
    other: "  {n} declarations in config.json (a backup is made)",
  },
  rules_file: "  its rules file, moved aside, not deleted: {path}",
  sessions: "  sessions you opened go on, without a seat",
  leaves:
    "  this computer leaves the line; it goes on on the hub for the others. To leave it with all your computers: batolin line leave {line}",

  which_next: "{line} is the current line. Which one do commands act on after it?",
  name_next: "{line} is the current line: name the one commands act on after it with --use <line>",
  use_idle: "batolin: {line} is not the current line: --use changes nothing",
  remove: "Remove line {line}?",
  nothing_changed: "batolin: nothing changed",

  confirm_at: "To remove {line} from the hub, confirm at:",
  removing: "removing {line}",
  stays: "{line} stays as it is",
  by_itself: "Once it is confirmed, {line} goes from this computer too, by itself",

  gone_both: "line {line} is removed from the hub and this computer: {what}",
  gone_here: "line {line} is removed from this computer: {what}",
  gone_hub: "line {line} is removed from the hub",
  n_seats: { one: "{n} seat", other: "{n} seats" },
  n_sources: { one: "{n} source", other: "{n} sources" },
  n_lost: { one: "{n} message not delivered", other: "{n} messages not delivered" },
  rules_kept: "its rules file is kept in {path}",
  now_current: "the current line is {line} now",
  another_on_hub:
    "a line {line} of yours is on the hub, which this computer took no part in: batolin line remove {line} --on-hub removes it there",

  old_hub: "the hub runs a batolin that cannot remove a line: nothing changed",
  old_hub_then:
    "Upgrade batolin on the hub's computer first (batolin start there), then this again",
  no_hub: "the hub cannot be reached, and the line {line} is removed there first: nothing changed",
  no_hub_then: "Run this again once this computer is connected (batolin status)",
  no_hub_or:
    "Or remove it here alone: batolin device lines remove {line}, then this again; later batolin line remove {line} --on-hub removes it from the hub",
  not_cleared:
    "batolin: {line} is removed from the hub; what is left of it here is not cleared yet: batolin status and batolin doctor say how it stands",
  yours_on_hub: "One of yours is on the hub: batolin line remove {line} --on-hub removes it there",
  none_of_yours: "there is no line {line} of yours on the hub",
  takes_part: "this computer takes part in {line}: leave out --on-hub, and it goes from both",
} as const;

export const zh: Chinese<typeof en> = {
  one_line: ["a06b9ef4", "只写一条 line"],
  bad_line: ["48fd3361", "{given} 不能当 line 的名字"],
  another: ["da1321a6", "--use 要写另一条 line，不能是要删的这条"],
  no_use: ["8be4e9c3", "--on-hub 不动这台电脑，不能和 --use 一起写"],
  default_stays: [
    "338c2315",
    "default 这条 line 删不掉，每台电脑都有它；要清空，用 batolin seat unregister 去掉上面的席位",
  ],
  no_such: ["5f4bf4e4", "这台电脑上没有 line {line}"],
  no_such_use: ["2ce1d199", "这台电脑上没有 line {line}，删掉以后用不了它"],
  needs_yes: ["5d331d37", "不是在终端里执行的：看过会没有什么以后，加 --yes"],

  on_hub: [
    "1ff22c15",
    "从中枢上删掉 line {line}，找不回来：它的规则和上面的名字都没有了，这个名字以后可以再用",
  ],
  lost_on_hub: ["610e7979", "  中枢上还有 {n} 条没送到的消息，会丢"],
  other_computer: [
    "32f27d2a",
    "  你的另一台电脑，7 天以后清掉自己那份；想留的，在那台上执行 batolin line keep {line}：",
  ],
  other_computers: [
    "229c0298",
    "  你别的电脑，7 天以后各自清掉自己那份；想留的，在那台上执行 batolin line keep {line}：",
  ],
  computer: ["3a5c5ae7", "    {name}：{what}"],
  computer_off: ["61f822a1", "    {name}（现在没连着）：{what}"],
  collaborators: ["c7d6401b", "  协作者只是退出，他们电脑上的什么都不清："],
  collaborator: ["6f9fa562", "    {name}：{n} 台电脑，{what}"],
  a_seat: ["4b64a7e7", "席位 {names}"],
  some_seats: ["db3ce189", "席位 {names}"],
  a_source: ["c3d8d8a7", "来源 {names}"],
  some_sources: ["4378d2f3", "来源 {names}"],
  both: ["e7ea5a73", "{seats}；{sources}"],
  none: ["76a5d3bb", "没有席位"],

  here: ["d6eb87f0", "从这台电脑上删掉 line {line}，找不回来："],
  lost: ["30287558", "  {n} 条还没送到的消息会丢，发的那边不会知道"],
  none_waits: ["79de8672", "  没有在等的消息"],
  seats: ["472817b9", "  {n} 个席位：{seats}"],
  no_seats: ["da731fb3", "  没有席位"],
  seat: ["c637b1da", "{seat}（{state}）"],
  seat_started: ["cfa5d102", "{seat}（{state}，是 batolin 启动的，现在就停掉）"],
  sources: ["03a68d21", "  {n} 个来源：{names}"],
  declared: ["91bb9b42", "  config.json 里的 {n} 处声明（先留一份备份）"],
  rules_file: ["2bb622d1", "  规则文件只挪开，不删：{path}"],
  sessions: ["7486b80f", "  你自己开的会话照常，只是不再是席位"],
  leaves: [
    "40528f92",
    "  只有这台电脑退出，别人在中枢上照常用。想让你所有的电脑都退出：batolin line leave {line}",
  ],

  which_next: ["d2c455e1", "{line} 是当前 line。删掉以后，命令用哪条？"],
  name_next: ["89ad00bc", "{line} 是当前 line：用 --use <line> 写明之后用哪条"],
  use_idle: ["0eb9a617", "batolin: {line} 不是当前 line，--use 没有作用"],
  remove: ["99e8cbb9", "删掉 line {line} 吗？"],
  nothing_changed: ["88522ab2", "batolin: 什么都没有变"],

  confirm_at: ["7fccbf75", "要从中枢上删掉 {line}，在这里确认："],
  removing: ["52fefe99", "删掉 {line}"],
  stays: ["c498ddbf", "{line} 照旧"],
  by_itself: ["a58d60bb", "确认以后，这台电脑上的 {line} 也会自己删掉"],

  gone_both: ["0a870cfc", "已经从中枢和这台电脑上删掉 line {line}：{what}"],
  gone_here: ["1943c602", "已经从这台电脑上删掉 line {line}：{what}"],
  gone_hub: ["88b1d864", "已经从中枢上删掉 line {line}"],
  n_seats: ["c49f4b19", "{n} 个席位"],
  n_sources: ["d8cecd1e", "{n} 个来源"],
  n_lost: ["9247b0b3", "{n} 条消息没送到"],
  rules_kept: ["df7fe272", "规则文件留在 {path}"],
  now_current: ["175e612f", "当前 line 现在是 {line}"],
  another_on_hub: [
    "592e0040",
    "中枢上还有你的一条 line {line}，这台电脑没有参加：要删，执行 batolin line remove {line} --on-hub",
  ],

  old_hub: ["ef696958", "中枢上的 batolin 太旧，不会删 line：什么都没有变"],
  old_hub_then: ["10d3e6d2", "先在中枢那台电脑上升级（在那里执行 batolin start），再执行这条"],
  no_hub: ["32ba2585", "连不上中枢，而 line {line} 要先在那里删：什么都没有变"],
  no_hub_then: ["a7337db8", "等这台电脑连上了再执行一次（batolin status 看连没连上）"],
  no_hub_or: [
    "21f63100",
    "也可以先只删这台的：batolin device lines remove {line}，再执行这条；以后用 batolin line remove {line} --on-hub 从中枢上删",
  ],
  not_cleared: [
    "201b938a",
    "batolin: {line} 已经从中枢上删掉，这台电脑上的还没清完：用 batolin status 和 batolin doctor 看现在怎样",
  ],
  yours_on_hub: ["c8546bc1", "中枢上有你的一条：要删，执行 batolin line remove {line} --on-hub"],
  none_of_yours: ["7be119cf", "中枢上没有你的 line {line}"],
  takes_part: ["913f3842", "这台电脑参加着 {line}：去掉 --on-hub，两边一起删"],
};

export const lineRemoveWords = (language: Language) => speaker(en, zh, language);
export type LineRemoveWords = ReturnType<typeof lineRemoveWords>;
