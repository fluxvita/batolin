// The words of what `batolin start` says as it goes, its questions apart (start-questions.ts).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  needs_ps:
    "batolin needs ps, which is not on this computer: install it (on Debian and Ubuntu the package procps), then run batolin start again; nothing was changed",
  no_account:
    "--account: this directory does not exist: {dir}: open Claude Code once with this account first",
  no_directory: "{dir} does not exist: open Claude Code once with this account first",
  not_profile: "--dsh-profile takes a dsh profile's name: {given}",
  no_profile: "{dir} has no profile {name}: start dsh with it once first",
  not_line: "--line takes a line name: [a-z0-9_-]+, at most 64 bytes",
  exe_host: "--exe: no host {host} ({hosts})",
  exe_absolute: "--exe {host}: give an absolute path, not {path}",
  exe_twice: "--exe {host} is given twice",
  exe_form: "--exe is <host>=<path>, or <host>=auto",

  this_computer: "This computer",
  setting_up: "Setting up",
  check: "Check",
  starting: "Starting batolin",
  running: "batolin {version} is running",
  process: "local process: pid {pid}, version {version}",
  process_replaced: "local process: pid {pid}, version {version} (replaced)",
  replacing: "the local process runs version {was}; replacing it with {version}",
  entry_unsafe:
    "the hook entry was not pointed at this batolin ({why}): a hook may start the old version again; batolin doctor says more",
  not_stopped: "the old local process did not stop",
  other_version: "the local process started runs version {was}, not {version}",
  other_version_entry:
    "the local process started runs version {was}, not {version} (the hook entry was not pointed at this batolin: see above)",
  enabled_again: "batolin was disabled: enabled again",
  after_hub: "Looking after this computer's hub",
  to_hub: "Connecting to this computer's hub again",
  looking: "Looking for your agents' programs",
  gave_up: "nothing done: you gave up",

  version_is: "version {version}",
  version_older: "an older version",
  hub_restarted:
    "hub: from {was} to {version} (pid {pid}); the devices were cut for a few seconds and connect again by themselves",
  hub_ended:
    "hub: the old one (pid {pid}) did not stop by itself and was ended. Nothing stored is lost, and messages on their way are sent again",
  hub_stopping:
    "this computer's hub was told to stop and has not yet: waiting {n} more seconds at most",
  hub_started: "hub: was not running, started (pid {pid})",
  hub_newer:
    "this computer's hub runs {was} and its data is newer than this batolin ({version}) knows: left as it is; update batolin here",
  hub_newer_opens:
    "this computer's hub still runs the newer {was}: it was left as it is, and goes on working. To have this version ({version}) run it: batolin hub stop, then {start}; the other computers are cut off for that while",
  hub_busy:
    "this computer's hub runs {was} and is left as it is: {why}. Run batolin start again once that is done (batolin hub status)",
  busy_moving: "it is being handed over",
  busy_accepting: "a hub is being taken over here",
  busy_unread: "its storage is locked, so whether it is being handed over is not known",
  // The last line of all, where the hub is not there in the end (#1249).
  hub_gone:
    "This computer's hub is not running now, so the other computers cannot connect. Run: {start}",
  hub_not_stopped:
    "This computer's hub (pid {pid}) has not stopped and takes no connections, so the other computers cannot connect. Run: batolin hub stop, then {start}",
  hub_not_told:
    "it is not certain that process {pid} is this computer's hub ({was}), so it was left as it is. If the other computers cannot connect, run: batolin hub stop, then {start}",
  hub_not_started:
    "this computer's hub is stopped now: it did not start with {version}: {why}; try batolin hub start",
  hub_not_answering:
    "this computer's hub was started with {version} (pid {pid}) and has not answered yet: see batolin hub status",
  hub_unanswered:
    "this computer's hub (pid {pid}) did not say which version it runs: left as it is; see batolin hub status, and if it still does not answer, batolin hub stop, then batolin hub start",

  exe: "{command}: {path} ({version}, {how}){why}",
  how_given: "the one you chose",
  how_given_again: "the one you chose; --exe {host}=auto looks for one again",
  passed: "; passed over: {list}",
  passed_wants: "; passed over: {list} (batolin needs {range})",
  tried: "{path} ({version})",
  no_version: "no version",
  between: ", ",
  exe_none: "{command}: none usable: tried {list}",
  exe_none_wants: "{command}: none usable (batolin needs {range}): tried {list}",
  install_dsh: "; install it: npm install --global @deepseek-ai/dsh",
  exe_not_there: "{command}: {path} is not there",
  exe_gone: "{command}: {path}, used until now, is not there any more: looked for again",

  setting: "Setting up {dir}",
  // What came of putting an account's hook and skill there.
  did_added: "added",
  did_replaced: "replaced",
  did_removed: "removed",
  did_unchanged: "unchanged",
  did_skipped: "skipped",
  did_failed: "failed",
  did_declined: "declined",
  did_occupied: "occupied",
  account_in: "{dir}: in; hook {hook}; skill {skill}{more}",
  account_taken: "{dir}: taken in; hook {hook}; skill {skill}{more}",
  allowed: "; batolin's commands allowed",
  not_allowed: "; batolin's commands not allowed",
  odd: "{more} (does not look like an account directory)",
  default_left: "{dir} was left as it is. To take it in: batolin account add {dir}",
  none_taken:
    "None of the accounts named with --account was taken in, so batolin is not set up in any. Run batolin start again with one that can be",
  not_used:
    "{dir} is not used yet: open Claude Code once with this account, then run batolin start again",
  not_taken: "{what}: not taken in: {why}",
  no_hook: "{dir}: hook not installed: {why}",
  host_in: "{host}: in",
  host_taken: "{host}: taken in",
  codex_taken:
    "{host}: taken in; for the seats batolin starts; the sessions you open are not seen yet",
  dsh_taken:
    "{host}: taken in; for the sessions you open, put batolin's plugin into a profile: batolin account add --host dsh --profile <name>",
  seats_turned_on:
    "{host}: turned on; for the seats batolin starts; the sessions you open are not seen yet",
  host_on: "{host}: on; plugin {result}",
  host_turned_on: "{host}: turned on; plugin {result}",
  host_on_why: "{host}: on; plugin {result}: {why}",
  host_turned_on_why: "{host}: turned on; plugin {result}: {why}",
  host_not_on: "{host}: not turned on: {why}",
  no_directory_antigravity:
    "cannot be taken in: {path} is not a directory (a file, or a link that leads nowhere): put that right, then run batolin start again",
  no_config_antigravity:
    "cannot be taken in yet, as it has no ~/.gemini/config: open Antigravity (the app or agy) once, then run batolin start again",
  plugin_antigravity: "Putting batolin's plugin into Antigravity",
  host_alone_on: "{host}: on",
  plugin_dsh: "Putting batolin's plugin into dsh",

  dsh_put:
    "dsh: batolin's plugin is in {name}: a dsh that is open with it loads it once you restart it",
  dsh_back: "dsh: batolin's plugin is in {name}",
  dsh_updated: "dsh: batolin's plugin in {name} is updated from {was} to {version}",
  dsh_not_in: "dsh: batolin's plugin is not in {name}: {why}",
  dsh_no_longer: "dsh: batolin's plugin is no longer in {name}: {why}{back}",
  dsh_unread: "dsh: batolin's plugin in {name} cannot be read after its update: {why}{back}",
  dsh_put_back: "; to put it back: batolin account add --host dsh {dir} --profile {name}",
  dsh_but_failed: "dsh: batolin's plugin in {name} is that of {version} now, but dsh failed: {why}",
  dsh_still: "dsh: batolin's plugin in {name} is still that of {was}: {why}",
  dsh_no_error: "dsh reported no error",
  dsh_none_put:
    "dsh: no usable dsh found, so batolin's plugin is in no profile; install it: npm install --global @deepseek-ai/dsh",
  dsh_none_listed:
    "dsh: no usable dsh found; its profiles are not listed (npm install --global @deepseek-ai/dsh)",
  dsh_none_made: "dsh: no usable dsh found, so profile {name} is not made",
  dsh_made:
    "dsh: profile {name} is made, for the seats batolin starts (batolin seat add --host dsh)",
  dsh_not_made: "dsh: profile {name} is not made: {why}",
  waiting_dsh: {
    one: "Waiting for dsh to load the new plugin, {n} s at most",
    other: "Waiting for dsh to load the new plugin, {n} s at most",
  },

  line_rules: "default line: {line} (rules: {path})",
  line_set: "default line: {line}",
  line_is: "default line: {line} (batolin line use <line> changes it)",
  rules_gone:
    "the rules file of {line} was adopted and is gone: nothing written (batolin rules forget {line} goes back to the default)",
  rules_not_written: "the rules file of {line} could not be written: {why}",

  checking: "Checking the setup",
  no_problems: "no problems",
  check_says: "check: {finding}",
  check_none: "check: no problems",
  notes: {
    one: "{n} more note: batolin doctor shows it",
    other: "{n} more notes: batolin doctor shows them",
  },
  ready: "batolin is ready.",
  next: "Next, in each session that is to work with the others, say:",
  join: "take part in batolin",
  more: "More: batolin guide",
  next_plain:
    "Next, in each session that is to work with the others (other accounts' too), say: take part in batolin. It chooses a name and tells you. In a session, batolin guide shows how to use batolin.",
  unasked: {
    one: "batolin's commands: sessions of {n} account run them without asking (take it back: batolin account allow-batolin --undo)",
    other:
      "batolin's commands: sessions of {n} accounts run them without asking (take it back: batolin account allow-batolin --undo)",
  },
  several: "Several computers used together: batolin start --several",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "后面不能再写别的"],
  needs_ps: [
    "880fc16f",
    "batolin 要用到 ps，这台电脑上没有。装上它（Debian 和 Ubuntu 上是 procps 这个包），再执行 batolin start。什么都没有变",
  ],
  no_account: ["c0df4864", "--account：{dir} 不存在。先用这个账号打开一次 Claude Code"],
  no_directory: ["edac6fb0", "{dir} 不存在：先用这个账号打开一次 Claude Code"],
  not_profile: ["f3db3dfa", "--dsh-profile 后面写 dsh 的 profile 名：{given}"],
  no_profile: ["7a6a81d7", "{dir} 里没有 profile {name}：先用它启动一次 dsh"],
  not_line: ["013dd701", "--line 后面写 line 的名字：只用 a-z、0-9、_ 和 -，最多 64 字节"],
  exe_host: ["bf1f6dc0", "--exe：没有 {host} 这个宿主（可以写 {hosts}）"],
  exe_absolute: ["6e47117e", "--exe {host}：要写绝对路径，不能写 {path}"],
  exe_twice: ["c21734d7", "--exe {host} 写了两次"],
  exe_form: ["faba5c3c", "--exe 写成 <host>=<path>，或者 <host>=auto"],

  this_computer: ["26f9f95a", "这台电脑"],
  setting_up: ["dbdf27e5", "设置"],
  check: ["9d60841e", "检查"],
  starting: ["c9864ed2", "启动 batolin"],
  running: ["11ac06bc", "batolin {version} 正在运行"],
  process: ["5bec6cad", "后台进程：pid {pid}，{version} 版"],
  process_replaced: ["1a95daad", "后台进程：pid {pid}，{version} 版（刚换成这一版）"],
  replacing: ["94952724", "后台运行的是 {was} 版，换成 {version}"],
  entry_unsafe: [
    "30327225",
    "hook 的入口没能指向这个 batolin（{why}）：hook 可能又把旧版启动起来。详情看 batolin doctor",
  ],
  not_stopped: ["57c2b04c", "旧的后台进程没有停下来"],
  other_version: ["be7b8181", "启动起来的后台进程是 {was} 版，不是 {version}"],
  other_version_entry: [
    "d67fe6c5",
    "启动起来的后台进程是 {was} 版，不是 {version}（hook 的入口没能指向这个 batolin：见上面）",
  ],
  enabled_again: ["f158393f", "batolin 之前停用了，现在重新启用"],
  after_hub: ["6dc9911c", "检查这台电脑上的中枢"],
  to_hub: ["1e48be39", "重新连上这台电脑的中枢"],
  looking: ["cfc229b9", "查找你的 Agent 程序"],
  gave_up: ["bc1d9e99", "什么都没有做：你放弃了"],

  version_is: ["5366cab4", "{version} 版"],
  version_older: ["12fb96bc", "旧版本"],
  hub_restarted: [
    "ca7a5948",
    "中枢：从 {was} 换成 {version}（pid {pid}）。各台电脑断开了几秒，会自己再连上",
  ],
  hub_ended: [
    "a913f63b",
    "中枢：旧的那个（pid {pid}）自己没有停下来，已经把它结束了。存着的数据没有丢，路上的消息会重发",
  ],
  hub_stopping: ["bc9561e5", "已经让这台电脑的中枢停下，它还没停。最多再等 {n} 秒"],
  hub_started: ["0588f319", "中枢：原来没有在运行，已经启动（pid {pid}）"],
  hub_newer: [
    "f518172a",
    "这台电脑的中枢是 {was}，它的数据比这个 batolin（{version}）认得的新，所以没有动它。把这里的 batolin 更新一下",
  ],
  hub_newer_opens: [
    "4e0619e4",
    "这台电脑的中枢还在用较新的 {was} 运行，没有动它，照常能用。想换成这个版本（{version}）来运行：先 batolin hub stop，再 {start}；停的那一会儿，别的电脑连不上",
  ],
  hub_busy: [
    "e72b8f6c",
    "这台电脑的中枢是 {was}，没有动它：{why}。等那件事完了再执行 batolin start（进展看 batolin hub status）",
  ],
  busy_moving: ["c411fa03", "它正在移交"],
  busy_accepting: ["5d7bc0ec", "这里正在接手一个中枢"],
  busy_unread: ["f6d1a68d", "它的数据锁着，不清楚是不是正在移交"],
  hub_gone: ["c2449c01", "这台电脑的中枢现在没在运行，别的电脑都连不上。请执行：{start}"],
  hub_not_stopped: [
    "44f2b1cd",
    "这台电脑的中枢（pid {pid}）还没停下来，也不接受连接，别的电脑都连不上。请先执行 batolin hub stop，再执行 {start}",
  ],
  hub_not_told: [
    "b0e33045",
    "确认不了进程 {pid} 就是这台电脑的中枢（{was}），所以没有动它。要是别的电脑连不上，请先执行 batolin hub stop，再执行 {start}",
  ],
  hub_not_started: [
    "7dba2011",
    "这台电脑的中枢现在停着：用 {version} 没有启动起来（{why}）。试试 batolin hub start",
  ],
  hub_not_answering: [
    "cc37a6f0",
    "这台电脑的中枢已经用 {version} 启动（pid {pid}），还没有回应。看 batolin hub status",
  ],
  hub_unanswered: [
    "1c4e789d",
    "这台电脑的中枢（pid {pid}）没有说自己是哪个版本，没有动它。看 batolin hub status；还是没有回应的话，先 batolin hub stop，再 batolin hub start",
  ],

  exe: ["eebf18ee", "{command}：{path}（{version}，{how}）{why}"],
  how_given: ["3feb4d07", "你指定的"],
  how_given_again: ["f615c422", "你指定的；要重新找：--exe {host}=auto"],
  passed: ["e5554453", "。没有用这些：{list}"],
  passed_wants: ["781f4bfd", "。没有用这些：{list}（batolin 需要 {range}）"],
  tried: ["aba2ae35", "{path}（{version}）"],
  no_version: ["095e3003", "看不出版本"],
  between: ["0a07f659", "、"],
  exe_none: ["cf7ebb8a", "{command}：没有能用的，试过 {list}"],
  exe_none_wants: ["deb860d8", "{command}：没有能用的（batolin 需要 {range}），试过 {list}"],
  install_dsh: ["538df871", "。安装它：npm install --global @deepseek-ai/dsh"],
  exe_not_there: ["d739c5c8", "{command}：{path} 不存在"],
  exe_gone: ["e1cd123a", "{command}：一直在用的 {path} 不见了，重新找过"],

  setting: ["5a690156", "设置 {dir}"],
  did_added: ["279b8a60", "已加上"],
  did_replaced: ["6c1aa504", "已换成新的"],
  did_removed: ["e1f79758", "已去掉"],
  did_unchanged: ["aaa8d3c8", "没有变"],
  did_skipped: ["389595a4", "跳过了"],
  did_failed: ["5d28a90f", "没装上"],
  did_declined: ["a8bfacf3", "没有加，照你选的"],
  did_occupied: ["20323a24", "没有动，那里已经有别的东西"],
  account_in: ["cfd51650", "{dir}：在用；hook {hook}；skill {skill}{more}"],
  account_taken: ["bc0b8207", "{dir}：开始用；hook {hook}；skill {skill}{more}"],
  allowed: ["36f72b31", "；batolin 的命令已允许"],
  not_allowed: ["7cdce574", "；batolin 的命令没能允许"],
  odd: ["29416444", "{more}（不像账号目录）"],
  default_left: ["9a8babe7", "没有动 {dir}。要接入它：batolin account add {dir}"],
  none_taken: [
    "1baa4d8c",
    "--account 写明的账号一个都没有接成，所以 batolin 哪个账号都没有装。换一个能接的，再执行一次 batolin start",
  ],
  not_used: ["c865396a", "{dir} 还没用过：先用这个账号打开一次 Claude Code，再执行 batolin start"],
  not_taken: ["c8f53fd4", "{what}：没能用上：{why}"],
  no_hook: ["9a3096e8", "{dir}：hook 没有装上：{why}"],
  host_in: ["1e1784a1", "{host}：在用"],
  host_taken: ["ab2b7277", "{host}：开始用"],
  codex_taken: [
    "b7a2f0bb",
    "{host}：开始用。只用在 batolin 启动的席位上，你自己打开的会话现在还看不到",
  ],
  dsh_taken: [
    "6b405ed9",
    "{host}：开始用。要让你自己打开的会话也能加入，把 batolin 的插件装进一个 profile：batolin account add --host dsh --profile <name>",
  ],
  seats_turned_on: [
    "08c760f0",
    "{host}：已打开。只用在 batolin 启动的席位上，你自己打开的会话现在还看不到",
  ],
  host_on: ["9c619568", "{host}：开着；插件 {result}"],
  host_turned_on: ["61a8bdc0", "{host}：已打开；插件 {result}"],
  host_on_why: ["ce7cbe71", "{host}：开着；插件 {result}：{why}"],
  host_turned_on_why: ["4a42b53f", "{host}：已打开；插件 {result}：{why}"],
  host_not_on: ["8839e9b4", "{host}：没能打开：{why}"],
  no_directory_antigravity: [
    "88c34f76",
    "现在用不了：{path} 不是目录（是文件，或者是指向不存在的地方的链接）。改好之后再执行 batolin start",
  ],
  no_config_antigravity: [
    "ae23d611",
    "还用不了：没有 ~/.gemini/config。打开一次 Antigravity（应用或 agy 都行），再执行 batolin start",
  ],
  plugin_antigravity: ["2e4e8b5a", "把 batolin 的插件装进 Antigravity"],
  host_alone_on: ["1f5e4a98", "{host}：开着"],
  plugin_dsh: ["50082e2a", "把 batolin 的插件装进 dsh"],

  dsh_put: ["e6cfb6c4", "dsh：batolin 的插件已经装进 {name}。正开着的 dsh 要重启才会用上它"],
  dsh_back: ["ffe2e330", "dsh：batolin 的插件已经装进 {name}"],
  dsh_updated: ["5329728a", "dsh：{name} 里 batolin 的插件从 {was} 更新到 {version}"],
  dsh_not_in: ["051b2f6c", "dsh：batolin 的插件没有装进 {name}：{why}"],
  dsh_no_longer: ["a5619975", "dsh：{name} 里已经没有 batolin 的插件了：{why}{back}"],
  dsh_unread: ["c348a4a2", "dsh：更新之后读不出 {name} 里 batolin 的插件：{why}{back}"],
  dsh_put_back: ["13d69df6", "。装回去：batolin account add --host dsh {dir} --profile {name}"],
  dsh_but_failed: [
    "e332d826",
    "dsh：{name} 里 batolin 的插件现在是 {version}，但 dsh 报了错：{why}",
  ],
  dsh_still: ["c5ed5033", "dsh：{name} 里 batolin 的插件还是 {was}：{why}"],
  dsh_no_error: ["aef7f27b", "dsh 没有报错"],
  dsh_none_put: [
    "43033342",
    "dsh：没有找到能用的 dsh，所以插件一个 profile 都没有装。安装 dsh：npm install --global @deepseek-ai/dsh",
  ],
  dsh_none_listed: [
    "7359a721",
    "dsh：没有找到能用的 dsh，列不出它的 profile（npm install --global @deepseek-ai/dsh）",
  ],
  dsh_none_made: ["7bc38ce8", "dsh：没有找到能用的 dsh，所以没有建 profile {name}"],
  dsh_made: [
    "772ba1ef",
    "dsh：建好了 profile {name}，给 batolin 启动的席位用（batolin seat add --host dsh）",
  ],
  dsh_not_made: ["02012158", "dsh：profile {name} 没有建成：{why}"],
  waiting_dsh: ["599d519d", "等 dsh 用上新插件，最多 {n} 秒"],

  line_rules: ["102a0554", "默认的 line：{line}（规则：{path}）"],
  line_set: ["d0b1a7e5", "默认的 line：{line}"],
  line_is: ["f21dbb45", "默认的 line：{line}（要换：batolin line use <line>）"],
  rules_gone: [
    "8c0025db",
    "{line} 采用过的规则文件不见了，没有写新的（回到默认规则：batolin rules forget {line}）",
  ],
  rules_not_written: ["99b1eaa8", "{line} 的规则文件没能写下：{why}"],

  checking: ["d07af2cd", "检查设置"],
  no_problems: ["38ab3065", "没有问题"],
  check_says: ["9d079d2c", "检查：{finding}"],
  check_none: ["50185a6f", "检查：没有问题"],
  notes: ["24f8b1e0", "另有 {n} 条说明：看 batolin doctor"],
  ready: ["168da231", "batolin 可以用了。"],
  next: ["4cf987ee", "接下来，在要一起干活的每个会话里说："],
  join: ["76a49802", "参加 batolin"],
  more: ["24fd1c50", "更多：batolin guide"],
  next_plain: [
    "36848369",
    "接下来，在要一起干活的每个会话里（别的账号的也一样）说：参加 batolin。它自己起名字，起完告诉你。在会话里执行 batolin guide，可以看怎么用 batolin。",
  ],
  unasked: [
    "57f77ba4",
    "不会再问你：{n} 个账号的会话会直接执行 batolin 的命令（收回：batolin account allow-batolin --undo）",
  ],
  several: ["5de98d7f", "几台电脑一起用：batolin start --several"],
};

export const startWords = (language: Language) => speaker(en, zh, language);
export type StartWords = ReturnType<typeof startWords>;
