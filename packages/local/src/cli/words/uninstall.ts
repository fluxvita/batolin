// The words of `batolin uninstall` (4.13; decision records 0021, 0035): what is taken out, and with
// --purge what is deleted and cannot be brought back. That comes first, and both languages are
// reviewed, as a page to confirm is.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  hub_with_purge: "--purge-hub goes with --purge",
  needs_yes: "batolin uninstall needs --yes when not run in a terminal",
  for_operators: "batolin uninstall is for operators",
  warning: "batolin: warning: {what}",

  purge:
    "With --purge, batolin's data on this computer is deleted, for good: every line on it, its seats, messages and rules, and this computer's key.",
  purge_joined:
    "Lines that are on a hub go on there, for your other computers and the others on them, but the names of this computer's seats there are released, and what waits for them is dropped.",
  purge_joined_forced:
    "Lines that are on a hub go on there, for your other computers and the others on them. Once the revocation of this computer is confirmed, the names of its seats there are released, and what waits for them is dropped.",
  over_to: "the LAN hub of this computer was handed over to {to}: the network goes on there.",
  another: "another computer",
  is_hub:
    "this computer is the LAN hub: uninstalling it leaves every other computer without its hub.",
  hand_over: "hand it over first: batolin hub handover <device> (then batolin hub accept there)",
  will: "batolin uninstall will:",
  hooks: "take this data directory's hooks out of the settings files of these accounts:",
  and_agy: "and take batolin's Antigravity plugin out: {dir}",
  and_dsh: "and take batolin's dsh plugin out of profile {profile} of {dir}",
  revoke_hub: "revoke this computer on its hub (you confirm it with batolin confirm)",
  revoke_cloud: "revoke this computer on its cloud (you confirm it in the browser)",
  stop: "stop the local process and the instances batolin started; sessions you opened go on",
  stop_hub: "stop the LAN hub's process (its data in hub/ stays as it is)",
  stop_hub_goes: "stop the LAN hub's process",
  keep: "keep the data directory {dir} (batolin start carries on from it)",
  keep_hub:
    "keep the data directory {dir}: it holds the LAN hub's data (hub/); --purge-hub deletes it too, which ends the network",
  keep_hub_left:
    "keep the data directory {dir}: it holds what is left of the hub handed over (hub/); --purge-hub deletes it too",
  delete: "delete the data directory {dir}",
  delete_hub_left:
    "delete the data directory {dir}, what is left of the hub handed over (hub/) with it. The network goes on with the hub on {to}",
  delete_hub_points:
    "delete the data directory {dir}, what is left of the hub handed over (hub/) with it. The network goes on with the hub on {to}. A computer that has not gone over yet no longer learns here where it went, and has to join again",
  delete_hub_no_backup:
    "delete the data directory {dir}, the LAN hub's data (hub/) with it: the network ends for good, as there is no backup of it. Every computer would have to join a new one. To back it up first: batolin hub backup <file>",
  delete_hub_old_backup:
    "delete the data directory {dir}, the LAN hub's data (hub/) with it: the network ends here. The last backup of it, made at {time}, is from before its certificate changed. If you still have that file and its passphrase, it brings back accounts, lines and rules as they were then, and every computer has to join again. To back it up now: batolin hub backup <file>",
  delete_hub_old_backup_at:
    "delete the data directory {dir}, the LAN hub's data (hub/) with it: the network ends here. The last backup of it, made at {time}, is from before its certificate changed. If you still have that file ({path}) and its passphrase, it brings back accounts, lines and rules as they were then, and every computer has to join again. To back it up now: batolin hub backup <file>",
  delete_hub_old_backup_gone:
    "delete the data directory {dir}, the LAN hub's data (hub/) with it: the network ends here. The last backup of it, made at {time}, is from before its certificate changed, and that file is not at {path} now: unless you have it elsewhere, nothing brings the network back. To back it up now: batolin hub backup <file>",
  delete_hub_backup:
    "delete the data directory {dir}, the LAN hub's data (hub/) with it: the network ends here. It can be brought back from the backup made at {time}, as it was then, if you still have that file and its passphrase: batolin hub restore <file>",
  delete_hub_backup_at:
    "delete the data directory {dir}, the LAN hub's data (hub/) with it: the network ends here. It can be brought back from the backup made at {time}, as it was then, if you still have that file ({path}) and its passphrase: batolin hub restore <file>",
  backup_inside: "the backup at {path} is in it, and goes too: copy it elsewhere first",
  go_on: "Go on?",
  nothing_done: "nothing done",

  hook_removed: "{file}: batolin's hooks taken out (the file as it was: {backup})",
  hook_none: "{file}: no hooks of this data directory",
  hook_failed: "{file}: {result}: {why}",
  backup_at: "  the file as it was: {backup}",
  skill_removed: "  batolin's skill taken out",
  skill_other: "  batolin's skill: {result}",
  allowed_removed: "  batolin's commands are no longer allowed without asking",
  allowed_kept: "  batolin's commands stay allowed: not known to be put there by batolin",
  allowed_failed: "  batolin's commands stay allowed: that could not be changed",
  agy_removed: "{dir}: batolin's Antigravity plugin taken out",
  dsh_removed: "batolin's dsh plugin taken out of {profile} ({dir})",
  dsh_still: "batolin's dsh plugin is still in {profile} ({dir}): {why}",
  dsh_by_hand: "{why}: run {command}, or uninstall again with --dsh <path>",
  agy_not_looked: "batolin's Antigravity plugin is not looked at: {why}",
  dsh_not_looked: "batolin's dsh plugin is not looked for: {why}",
  dsh_not_json: "{file} is not JSON: batolin's dsh plugin is not looked for",
  accounts_unknown: "the resident processes' accounts are not known: {why}",
  sessions_unknown: "the sessions you opened are not known: {why}",
  sessions_full: "the sessions you opened are not known: your connections are full",

  no_answer: "it does not answer",
  not_asked: "the local process could not be asked to stop: {why}",
  stopping: "stopping {seat} ({instance})",
  still_seat: "{seat} is still a session you opened ({id}): close it or rename it",
  not_stopped: "not stopped: {seat}: close it yourself",
  local_not_stopped: "the local process has not stopped",
  hub_stopped: "the LAN hub is stopped (its data kept)",
  hub_stopped_goes: "the LAN hub is stopped",
  hub_not_stopped: "the LAN hub's process ({pid}) has not stopped: batolin hub stop",
  disabled: "batolin is stopped and disabled: batolin start enables it again",
  still_running:
    "batolin is disabled, but its local process is still running: batolin local stop, then this again",
  holder:
    "batolin is disabled, but process {pid} still holds the data directory (its lock, {lock}, names it) and does not answer. Once it has exited, run this again. If it is not this data directory's batolin (ps -p {pid} -o command= shows what it is), delete that lock file, then run this again",
  kept_not_revoked: "the data directory is kept: this computer is not revoked",
  kept_not_stopped: "the data directory is kept: the local process has not stopped",
  kept_hub: "the data directory is kept: it holds the LAN hub's data (--purge-hub deletes it too)",
  kept_hub_runs: "the data directory is kept: the LAN hub's process has not stopped",
  deleted: "deleted {dir}",
  npm: "to remove the command itself: npm uninstall --global @fluxvita/batolin",
  not_revoked_yet:
    "this computer is not revoked yet: run on another computer of yours: batolin device revoke {name}",
  deleted_not_revoked:
    "the data directory is deleted; this computer is not revoked yet: run on another computer of yours: batolin device revoke {name}",

  unrevoked_hub:
    "batolin: WARNING: this computer is not revoked. The hub keeps it, its names stay taken, and whoever has its private key can still connect as it, until the revocation is confirmed.",
  unrevoked_cloud:
    "batolin: WARNING: this computer is not revoked. The cloud keeps it, its names stay taken, and whoever has its private key can still connect as it, until the revocation is confirmed.",
  stays_registered:
    "batolin: {why}: this computer is not revoked. It stays registered on {origin}, its names still taken, until it is revoked from another computer: batolin device revoke {name}",
  offline: "{at} cannot be reached now (offline)",
  slow: "{at} did not connect within {seconds} s",
  unreached: "{at} could not be reached: {why}",
  not_submitted: "the revocation of {id} could not be submitted: {why}",
  maybe_hub:
    "the revocation of {id} may have been submitted already, but no answer came: {why}; batolin confirm lists it if it is waiting to be confirmed",
  maybe_cloud:
    "the revocation of {id} may have been submitted already, but no answer came: {why}; look on the cloud's pages",
  not_shown: "the local process's answer to cloud.propose cannot be shown",
  confirm_at: "To revoke this computer ({id}) on {origin}, confirm at:",
  revocation: "the revocation",
  kept: "the data directory is kept",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "不带参数"],
  hub_with_purge: ["5757b7ee", "--purge-hub 要和 --purge 一起写"],
  needs_yes: ["1130835e", "不是在终端里执行的：batolin uninstall 要加 --yes"],
  for_operators: ["4cd86e65", "batolin uninstall 只能由你自己执行"],
  warning: ["8f55b2b6", "batolin: 警告：{what}"],

  purge: [
    "41006f2f",
    "加了 --purge，这台电脑上 batolin 的数据会删掉，找不回来：上面所有的 line、席位、消息、规则，和这台电脑的密钥。",
  ],
  purge_joined: [
    "b5324911",
    "放在中枢上的 line 还在，你别的电脑和别人照常用，但这台电脑的席位在那里的名字会放掉，等着它们的消息会丢。",
  ],
  purge_joined_forced: [
    "3cd60319",
    "放在中枢上的 line 还在，你别的电脑和别人照常用。确认吊销这台电脑以后，它的席位在那里的名字会放掉，等着它们的消息会丢。",
  ],
  over_to: ["905f4bb0", "这台电脑的中枢已经移交给 {to}：网络在那边照常。"],
  another: ["3fbd2756", "另一台电脑"],
  is_hub: ["00333827", "这台电脑是局域网中枢：卸载以后，别的电脑都没有中枢可连。"],
  hand_over: [
    "39c9ab4b",
    "先移交出去：batolin hub handover <电脑>（再在那台上执行 batolin hub accept）",
  ],
  will: ["26f5f754", "batolin uninstall 会依次做："],
  hooks: ["c8f6213a", "从这几个账号的设置文件里，拿掉这个数据目录的 hook："],
  and_agy: ["66555379", "还有 batolin 的 Antigravity 插件：{dir}"],
  and_dsh: ["d0014307", "还有 {dir} 的 {profile} 里 batolin 的 dsh 插件"],
  revoke_hub: ["2532a464", "在中枢上吊销这台电脑（用 batolin confirm 确认）"],
  revoke_cloud: ["26fba22b", "在云端吊销这台电脑（在浏览器里确认）"],
  stop: ["305d3026", "停掉后台进程，和 batolin 启动的会话；你自己开的会话照常"],
  stop_hub: ["a9f21292", "停掉中枢的进程（hub/ 里的数据不动）"],
  stop_hub_goes: ["dfef3f47", "停掉中枢的进程"],
  keep: ["54fdb0c3", "留着数据目录 {dir}（以后执行 batolin start 接着用）"],
  keep_hub: [
    "8d358826",
    "留着数据目录 {dir}：里面有中枢的数据（hub/）；加 --purge-hub 连它一起删，网络就没有了",
  ],
  keep_hub_left: [
    "ec0a192f",
    "留着数据目录 {dir}：里面有移交以后剩下的中枢数据（hub/）；加 --purge-hub 连它一起删",
  ],
  delete: ["ee3dfdd6", "删掉数据目录 {dir}"],
  delete_hub_left: [
    "c597a4ca",
    "删掉数据目录 {dir}，连同移交以后剩下的中枢数据（hub/）。网络在 {to} 那边照常",
  ],
  delete_hub_points: [
    "067fc773",
    "删掉数据目录 {dir}，连同移交以后剩下的中枢数据（hub/）。网络在 {to} 那边照常。还没跟过去的电脑，在这里问不到去处了，要重新加入",
  ],
  delete_hub_no_backup: [
    "e090b041",
    "删掉数据目录 {dir}，连同中枢的数据（hub/）：没有备份，网络从此没有了，恢复不了。每台电脑都要重新加入一个新的。想先备份：batolin hub backup <文件>",
  ],
  delete_hub_old_backup: [
    "06ee535c",
    "删掉数据目录 {dir}，连同中枢的数据（hub/）：网络到此为止。最近一份备份是 {time} 做的，在换证书以前。那个文件和它的口令都还在的话，能恢复出当时的账号、line 和规则，但每台电脑都要重新加入。想现在再备份一份：batolin hub backup <文件>",
  ],
  delete_hub_old_backup_at: [
    "3f7e5ce5",
    "删掉数据目录 {dir}，连同中枢的数据（hub/）：网络到此为止。最近一份备份是 {time} 做的，在换证书以前。那个文件（{path}）和它的口令都还在的话，能恢复出当时的账号、line 和规则，但每台电脑都要重新加入。想现在再备份一份：batolin hub backup <文件>",
  ],
  delete_hub_old_backup_gone: [
    "7322cf35",
    "删掉数据目录 {dir}，连同中枢的数据（hub/）：网络到此为止。最近一份备份是 {time} 做的，在换证书以前，而且那个文件现在不在 {path} 了：别处也没有的话，网络就恢复不了。想现在再备份一份：batolin hub backup <文件>",
  ],
  delete_hub_backup: [
    "0c890dd6",
    "删掉数据目录 {dir}，连同中枢的数据（hub/）：网络到此为止。{time} 做过一份备份，那个文件和它的口令都还在的话，能恢复成当时的样子：batolin hub restore <文件>",
  ],
  delete_hub_backup_at: [
    "4f496e00",
    "删掉数据目录 {dir}，连同中枢的数据（hub/）：网络到此为止。{time} 做过一份备份，那个文件（{path}）和它的口令都还在的话，能恢复成当时的样子：batolin hub restore <文件>",
  ],
  backup_inside: ["86611657", "备份 {path} 就在这个目录里，会一起删掉：先拷到别处"],
  go_on: ["fd2b59c5", "继续吗？"],
  nothing_done: ["46f046f7", "什么都没做"],

  hook_removed: ["e0a7d4bd", "{file}：已经拿掉 batolin 的 hook（原来的文件在 {backup}）"],
  hook_none: ["3998cea2", "{file}：没有这个数据目录的 hook"],
  hook_failed: ["fe426ec6", "{file}：{result}：{why}"],
  backup_at: ["512d82d0", "  原来的文件在 {backup}"],
  skill_removed: ["8d6bb256", "  已经拿掉 batolin 的 skill"],
  skill_other: ["f5401757", "  batolin 的 skill：{result}"],
  allowed_removed: ["cf4deda2", "  batolin 的命令不再放行，以后会照常问你"],
  allowed_kept: ["80189c27", "  batolin 的命令还放行着：不知道是不是 batolin 加的，没有动"],
  allowed_failed: ["531bddde", "  batolin 的命令还放行着：没能改掉"],
  agy_removed: ["d4bfff54", "{dir}：已经拿掉 batolin 的 Antigravity 插件"],
  dsh_removed: ["d3ec5f2b", "已经从 {dir} 的 {profile} 里拿掉 batolin 的 dsh 插件"],
  dsh_still: ["a549ab70", "{dir} 的 {profile} 里还有 batolin 的 dsh 插件：{why}"],
  dsh_by_hand: ["c49e5117", "{why}：执行 {command}，或者加 --dsh <路径> 再卸载一次"],
  agy_not_looked: ["0c8c955c", "没有去看 batolin 的 Antigravity 插件：{why}"],
  dsh_not_looked: ["f87ad4b3", "没有去找 batolin 的 dsh 插件：{why}"],
  dsh_not_json: ["6dedf683", "{file} 不是 JSON，没有去找 batolin 的 dsh 插件"],
  accounts_unknown: ["3e8c6928", "不知道常驻进程用的是哪些账号：{why}"],
  sessions_unknown: ["ce8638a4", "不知道你开着哪些会话：{why}"],
  sessions_full: ["bbedfc02", "不知道你开着哪些会话：连接数满了"],

  no_answer: ["76c4549e", "它没有回应"],
  not_asked: ["2487125a", "没能让后台进程停下来：{why}"],
  stopping: ["0918edcc", "正在停 {seat}（{instance}）"],
  still_seat: ["bed54f41", "{seat} 是你自己开的会话（{id}），还占着这个席位：关掉它，或者给它改名"],
  not_stopped: ["92a6b022", "没停下来：{seat}。自己关掉它"],
  local_not_stopped: ["50466235", "后台进程没有停下来"],
  hub_stopped: ["580a98f4", "中枢停了（数据留着）"],
  hub_stopped_goes: ["b0023712", "中枢停了"],
  hub_not_stopped: ["e0e890a2", "中枢的进程（{pid}）没有停下来：执行 batolin hub stop"],
  disabled: ["428ba5b3", "batolin 停了，也不会再自己起来。想再用，执行 batolin start"],
  still_running: [
    "3bb3f7cb",
    "batolin 不会再自己起来，但后台进程还在运行：先执行 batolin local stop，再执行这条",
  ],
  holder: [
    "5fb6f80d",
    "batolin 不会再自己起来，但进程 {pid} 还占着数据目录（锁文件 {lock} 里写着它），又没有回应。等它退出了再执行一次。用 ps -p {pid} -o command= 看它是什么；不是这个数据目录的 batolin，就删掉那个锁文件，再执行一次",
  ],
  kept_not_revoked: ["5f1ed607", "数据目录留着：这台电脑没有吊销"],
  kept_not_stopped: ["5eee563c", "数据目录留着：后台进程没有停下来"],
  kept_hub: ["7dcb0e82", "数据目录留着：里面有中枢的数据（加 --purge-hub 一起删）"],
  kept_hub_runs: ["ab776dfa", "数据目录留着：中枢的进程没有停下来"],
  deleted: ["3c689fec", "删掉了 {dir}"],
  npm: ["6add1078", "连命令也不要了：npm uninstall --global @fluxvita/batolin"],
  not_revoked_yet: [
    "87a04fa6",
    "这台电脑还没有吊销：在你另一台电脑上执行 batolin device revoke {name}",
  ],
  deleted_not_revoked: [
    "e9b4d8a2",
    "数据目录删掉了；这台电脑还没有吊销：在你另一台电脑上执行 batolin device revoke {name}",
  ],

  unrevoked_hub: [
    "bf638752",
    "batolin: 警告：这台电脑没有吊销。中枢上还有它，名字还占着；确认吊销之前，谁有它的私钥，谁就能冒充它连上。",
  ],
  unrevoked_cloud: [
    "be80f6fa",
    "batolin: 警告：这台电脑没有吊销。云端还有它，名字还占着；确认吊销之前，谁有它的私钥，谁就能冒充它连上。",
  ],
  stays_registered: [
    "a98c2f0f",
    "batolin: {why}：这台电脑没有吊销。它还登记在 {origin} 上，名字也还占着，要在另一台电脑上吊销：batolin device revoke {name}",
  ],
  offline: ["210e5299", "现在连不上{at}"],
  slow: ["99274427", "{seconds} 秒内没连上{at}"],
  unreached: ["b40db561", "连不上{at}：{why}"],
  not_submitted: ["956938eb", "没能提交对 {id} 的吊销：{why}"],
  maybe_hub: [
    "c6092683",
    "对 {id} 的吊销可能已经交上去了，但没有等到回音：{why}；在等确认的话，batolin confirm 里会有它",
  ],
  maybe_cloud: [
    "dddf1da0",
    "对 {id} 的吊销可能已经交上去了，但没有等到回音：{why}；到云端的页面上看",
  ],
  not_shown: ["67b564a5", "后台进程对 cloud.propose 的答复显示不了"],
  confirm_at: ["6c57d2e7", "要在 {origin} 上吊销这台电脑（{id}），在这里确认："],
  revocation: ["14c3e23b", "吊销这台电脑"],
  kept: ["377a0294", "数据目录留着"],
};

export const uninstallWords = (language: Language) => speaker(en, zh, language);
export type UninstallWords = ReturnType<typeof uninstallWords>;
