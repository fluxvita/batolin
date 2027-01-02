// The words of `batolin hub start`, `hub stop` and `hub status`. What sessions can do to the hub's
// data without the person, and what leaving a network costs, are said as fully in both languages.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  unexpected: "unexpected argument {given}",
  nothing_changed: "nothing changed",

  same_user:
    "Sessions of this user can change the hub's data directly: approve devices, change rules. Safer: run the hub as a separate user of this computer.",
  same_user_option: "{why} To go on anyway, give --same-user.",
  go_on: "Go on?",
  which_address: "Listen on which address?",
  which_number: "Listen on which address? [1-{most}] ",
  address: "{address} on {interface} ({network})",
  address_short: "{address} on {interface}",
  admin: "The administrator's account name: ",
  no_terminal_admin: "not in a terminal: give --admin <name>",
  several_addresses: "several addresses could be listened on ({list}): choose one with --listen",
  not_an_address:
    "--listen {given}: not an address of this machine to listen on ([<IPv6>]:<port> or <IPv4>[:<port>]; not 0.0.0.0 or ::)",
  not_private:
    "warning: {address} is not a private address: the hub will be reachable wherever that address is",
  no_address:
    "no private IPv4 address on this machine's Ethernet or wireless interfaces: give one with --listen <address>[:<port>] (127.0.0.1 for this machine only)",
  none_chosen: "no address chosen: give one with --listen",
  bad_admin:
    '{given} is not an account name: 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first',

  belongs_hub:
    "this device belongs to the hub at {origin}, and a device belongs to one: no hub is set up",
  belongs_cloud:
    "this device belongs to the cloud at {origin}, and a device belongs to one: no hub is set up",
  to_move:
    "To move that network's hub to this computer: its administrator runs, on their device, batolin hub handover <this device>; then here batolin hub accept. No device has to join again.",
  another_network:
    "To set up another network here: batolin device reset-key first. This device then leaves the one it is in: its seats' names there are let go, it is out of the shared lines, and to come back it has to join again. Its own seats and sessions stay.",
  has_key:
    "this device has a confirm key already (it joined a LAN hub before): batolin device reset-key first",
  not_started: "not started: {why}",
  not_wanted:
    "A hub nobody is connected to would run. If the old one is not wanted: batolin hub remove",
  set_up_already:
    "the hub is set up already: --{option} is for its first start (its administrator and this device's confirm key stay as they are; batolin hub status shows them)",
  stop_first:
    "the hub is running (pid {pid}): batolin hub stop first, then batolin hub start --listen {given}",
  keeps_port: "the hub's port is kept once chosen: give a port other than 0",
  files_gone: "the hub's files are gone",
  start_failed: "the hub did not start: {why}",
  start_silent: "the hub did not start: it did not answer within {seconds} s",
  start_exited: "the hub did not start: exited with code {code}",
  start_before:
    "the hub did not start: its process from before (pid {pid}) is there still and does not answer. batolin hub stop ends it; then batolin hub start",

  started: "the hub is running (pid {pid}), listening on {addresses}",
  fingerprint: "certificate fingerprint: {print}",
  join_with: "other devices join with: {command}",
  only_here:
    "it listens on 127.0.0.1 only: no other device can join (use --listen to give an address)",
  not_a_member:
    "this computer itself is not one of its devices any more: batolin device join --lan 127.0.0.1:{port}, approved on one that still is",
  member_unread:
    "whether this computer is one of its devices could not be read: run batolin hub start again",
  running_already: "the hub is running already (pid {pid})",
  sleep_allowed_next:
    "idle sleep will be allowed from its next start (batolin hub stop, then hub start)",
  sleep_held_next:
    "idle sleep will be held off from its next start (batolin hub stop, then hub start)",
  not_connected_yet:
    "this computer has not connected to its hub yet; batolin status shows when it has",
  not_connected: "this computer is not connected to its hub: {why}",
  sleep_allowed: "idle sleep: allowed (--allow-idle-sleep)",
  sleep_held_runs: "idle sleep: held off while it runs",
  sleep_held: "idle sleep: held off",
  sleep_not_held: "idle sleep: not held off: {why}",

  stopped: "stopped the hub (pid {pid})",
  was_not_running: "the hub is not running; it will not be started again until hub start",
  unsure_ask:
    "process {pid} does not answer. It runs a batolin hub, but its lock does not show for certain that it is this one (ps -p {pid} -o lstart=,command= shows it). Stop it?",
  unsure:
    "process {pid} holds the hub's lock and does not answer, and it is not certain that it is this hub: nothing was sent to it. See what it is (ps -p {pid} -o lstart=,command=), and if it is the hub: kill {pid}",
  force_ask:
    "the hub (pid {pid}) has not exited within {seconds} s: it does not react. End it by force? Its data is safe, and the devices send again what was on its way.",
  force_option:
    "the hub (pid {pid}) has not exited within {seconds} s; to end it by force: batolin hub stop --force",
  force_terminal:
    "the hub (pid {pid}) has not exited within {seconds} s; to end it by force: batolin hub stop, in your own terminal",
  forced: "ended the hub by force (pid {pid})",
  not_forced:
    "the hub (pid {pid}) could not be ended by force: see ps -p {pid} -o lstart=,command=",

  none_makes: "no hub on this machine: batolin hub start makes one",
  none: "no hub on this machine",
  runs: "running (pid {pid}), version {version}",
  runs_older: "running (pid {pid}), version not known (an older batolin's)",
  runs_silent: "running (pid {pid}), version not known (it does not answer now)",
  silent:
    "not answering (pid {pid}): its process is there, busy or stuck. If it stays so: batolin hub stop, then batolin hub start",
  not_running: "not running",
  not_running_stopped: "not running (stopped)",
  listening: "listening on: {addresses}",
  code: "certificate code: {code}",
  network: "network: {id}, epoch {epoch}",
  administrator: "administrator: {account}",
  administrator_unknown: "administrator: not known",
  administrator_none: "administrator: none yet",
  unread:
    "its storage could not be read (another process has it locked, or it is damaged): whether it is being handed over is not known",
  connected: "devices connected: {count}",
  no_joins: "joins waiting for approval: {count}",
  joins: "joins waiting for approval: {count} (batolin device approve --list)",
  no_backup: "last backup: none (batolin hub backup <file>)",
  backed_up: "last backup: {time}",
  backed_up_old:
    "last backup: {time}, of an earlier certificate: restored from it, every computer has to join again",
  log: "log: {path}",

  another_device: "another device",
  device: "device {name}",
  device_id: "device ({id})",
  device_both: "device {name} ({id})",
  at_address: "{device} at {address}",
  handing: "handing over to {to}, epoch {epoch}: this hub is frozen meanwhile",
  handed: "handed over to {to}, epoch {epoch}: this hub is frozen",
  tells_until:
    "it only tells devices still to come where the network went (hub.moved), until {time}",
  tells:
    "it only tells devices still to come where the network went (hub.moved), until its move expires",
  retired:
    "no hub on this machine: it was handed over to {to} at {time} (epoch {epoch}), and retired at {end}",
  member_now: "this device is now a member of that hub; batolin hub start here makes a new network",
  taking: "hand-over to this machine: {id}, {stage}",
  next: "next: {what}",
  taken_over_here: "a hub is being taken over here ({id}, {stage}): nothing changed",
  accept_goes_on: "batolin hub accept goes on with it",
  handing_over_to: "the hub is being handed over to {to}: nothing changed",
  handing_over_ends: "On {to}: batolin hub accept finishes it, or gives it up with --abandon",
  next_begun:
    "batolin hub accept goes on with it; or give it up with batolin hub accept --abandon (nothing was handed over yet)",
  next_committing:
    "the commit was sent and its answer not received: batolin hub accept sends it again (or takes the hub.moved the old hub pushes); batolin hub accept --abandon gives it up only once the old hub has unfrozen, or when it is gone",
  next_committed: "the network is this machine's: batolin hub accept finishes it",
  next_done: "done: this machine is the hub",

  others: "another hub of this network was seen, made with this one's key:",
  other_hub: "certificate {code}, at {origin}, since {time} by its own word",
  other_not_yours:
    "certificate {code}, at {origin}, since {time} by its own word; not yours, you said",
  others_goes_on: "This one goes on as it was: batolin hub superseded",
  others_waits:
    "This one waits for your answer, and takes nothing until then: batolin hub superseded",
  others_backup:
    "Somebody has a backup of this hub: batolin hub rekey, on a device of the administrator",
} as const;

export const zh: Chinese<typeof en> = {
  unexpected: ["4fefb0b8", "多了一个参数：{given}"],
  nothing_changed: ["6726a7a7", "什么都没有变"],

  same_user: [
    "bd2daf32",
    "这个系统用户名下的会话，不用你确认就能直接改中枢的数据：批准电脑、改规则。更稳妥的是在这台电脑上另建一个系统用户，专门跑中枢。",
  ],
  same_user_option: ["5ca1c788", "{why}仍要继续，加上 --same-user。"],
  go_on: ["fd2b59c5", "要继续吗？"],
  which_address: ["013a29d1", "中枢用哪个地址？"],
  which_number: ["c91ab717", "中枢用哪个地址？[1-{most}] "],
  address: ["e54813a3", "{address}，网卡 {interface}（{network}）"],
  address_short: ["21c55e2a", "{address}（网卡 {interface}）"],
  admin: ["f1b50712", "管理员的账号名："],
  no_terminal_admin: ["eb2f3d7f", "不在终端里：用 --admin <name> 给管理员的账号名"],
  several_addresses: ["5851e717", "有几个地址可以用（{list}）：用 --listen 选一个"],
  not_an_address: [
    "dd17ab3c",
    "--listen {given}：不是这台电脑上能监听的地址（写 [<IPv6>]:<port> 或 <IPv4>[:<port>]，不能是 0.0.0.0 或 ::）",
  ],
  not_private: ["32db9e23", "注意：{address} 不是内网地址，能连到这个地址的地方都能连到中枢"],
  no_address: [
    "1c93de75",
    "这台电脑的有线和无线网卡上都没有内网 IPv4 地址。用 --listen <address>[:<port>] 给一个（只给这台电脑自己用就写 127.0.0.1）",
  ],
  none_chosen: ["87c1a7ee", "没有选地址：用 --listen 给一个"],
  bad_admin: [
    "ba8c1b3e",
    "{given} 不能当账号名：1 到 32 个字符，只用 a-z、0-9、「.」「_」「-」，开头是字母或数字",
  ],

  belongs_hub: ["5debaafe", "这台电脑属于 {origin} 上的中枢，一台电脑只能属于一个：没有新建中枢"],
  belongs_cloud: ["38b3cfa0", "这台电脑属于云端 {origin}，一台电脑只能属于一个：没有新建中枢"],
  to_move: [
    "cf0a764c",
    "想把那个网络的中枢搬到这台电脑：管理员在自己的电脑上执行 batolin hub handover <this device>，再到这里执行 batolin hub accept。哪台电脑都不用重新加入。",
  ],
  another_network: [
    "5fbb7473",
    "想在这里另建一个网络：先执行 batolin device reset-key。这台电脑会退出现在的网络：它在那边的席位名都放掉，也不再参加共享的 line，要回去得重新加入。它自己的席位和会话都还在。",
  ],
  has_key: [
    "da725fe7",
    "这台电脑已经有确认密钥（以前加入过局域网中枢）：先执行 batolin device reset-key",
  ],
  not_started: ["e6036097", "没有启动：{why}"],
  not_wanted: [
    "8615c630",
    "启动它，只会跑起一个没有人连的中枢。旧的不要了就执行：batolin hub remove",
  ],
  set_up_already: [
    "6191c9bc",
    "中枢已经设好了，--{option} 只在第一次启动时用（管理员和这台电脑的确认密钥都不变，可以看 batolin hub status）",
  ],
  stop_first: [
    "65efe109",
    "中枢正在运行（pid {pid}）。先 batolin hub stop，再 batolin hub start --listen {given}",
  ],
  keeps_port: ["84f093fe", "中枢的端口选定后就不变了：写一个不是 0 的端口"],
  files_gone: ["23ed8b7b", "中枢的文件不见了"],
  start_failed: ["251812a7", "中枢没有起来：{why}"],
  start_silent: ["75c61caf", "中枢没有起来：{seconds} 秒内没有回应"],
  start_exited: ["1537a124", "中枢没有起来：退出了，退出码 {code}"],
  start_before: [
    "16e21fc2",
    "中枢没有起来：之前的进程（pid {pid}）还在，而且没有回应。先用 batolin hub stop 结束它，再 batolin hub start",
  ],

  started: ["92f8bd73", "中枢启动了（pid {pid}），监听 {addresses}"],
  fingerprint: ["b132645e", "证书指纹：{print}"],
  join_with: ["47c6ca0d", "别的电脑这样加入：{command}"],
  only_here: ["80643114", "只监听 127.0.0.1：别的电脑加入不了（用 --listen 给一个地址）"],
  not_a_member: [
    "ae589e87",
    "这台电脑自己已经不在这个中枢里了。要加回来：batolin device join --lan 127.0.0.1:{port}，再到还在里面的一台电脑上批准",
  ],
  member_unread: ["cde20d62", "没读出来这台电脑在不在这个中枢里：再执行一次 batolin hub start"],
  running_already: ["c86e1701", "中枢已经在运行（pid {pid}）"],
  sleep_allowed_next: [
    "995ab703",
    "下次启动起，允许闲置时自动睡眠（先 batolin hub stop，再 hub start）",
  ],
  sleep_held_next: [
    "7d910755",
    "下次启动起，不让电脑在闲置时自动睡眠（先 batolin hub stop，再 hub start）",
  ],
  not_connected_yet: ["a278c613", "这台电脑还没连上自己的中枢。连上了没有，看 batolin status"],
  not_connected: ["e7906412", "这台电脑没连上自己的中枢：{why}"],
  sleep_allowed: ["fcc3a63d", "闲置时自动睡眠：允许（--allow-idle-sleep）"],
  sleep_held_runs: ["53e07823", "闲置时自动睡眠：运行期间不让电脑睡"],
  sleep_held: ["c5fc54f3", "闲置时自动睡眠：现在不让电脑睡"],
  sleep_not_held: ["769c99bf", "闲置时自动睡眠：没能拦住：{why}"],

  stopped: ["bc5baace", "中枢已停下（pid {pid}）"],
  was_not_running: ["114d9eb0", "中枢没有在运行；执行 hub start 之前不会再启动它"],
  unsure_ask: [
    "4bac2ee8",
    "进程 {pid} 没有回应。它跑的是 batolin 中枢，但从锁文件看不准是不是这一个（用 ps -p {pid} -o lstart=,command= 看）。要停掉它吗？",
  ],
  unsure: [
    "d16bf0aa",
    "进程 {pid} 占着中枢的锁，又没有回应，看不准是不是这个中枢，所以没有动它。先看它是什么：ps -p {pid} -o lstart=,command=；确定是中枢再执行：kill {pid}",
  ],
  force_ask: [
    "22cc3d64",
    "中枢（pid {pid}）{seconds} 秒内没有退出，没有反应。要强制结束吗？它的数据不会丢，路上的消息，各台电脑会再发一次。",
  ],
  force_option: [
    "ed4e41d9",
    "中枢（pid {pid}）{seconds} 秒内没有退出。要强制结束：batolin hub stop --force",
  ],
  force_terminal: [
    "059ce233",
    "中枢（pid {pid}）{seconds} 秒内没有退出。要强制结束，在你自己的终端里执行：batolin hub stop",
  ],
  forced: ["71a73c8e", "已强制结束中枢（pid {pid}）"],
  not_forced: ["5ed9ae91", "没能强制结束中枢（pid {pid}）：看 ps -p {pid} -o lstart=,command="],

  none_makes: ["af3f9646", "这台电脑上没有中枢，要建一个：batolin hub start"],
  none: ["33969fe9", "这台电脑上没有中枢"],
  runs: ["61096c2e", "正在运行（pid {pid}），版本 {version}"],
  runs_older: ["b17a06e0", "正在运行（pid {pid}），版本不清楚（是旧版 batolin 的）"],
  runs_silent: ["3aa6e054", "正在运行（pid {pid}），版本不清楚（它现在没有回应）"],
  silent: [
    "e03ec3d8",
    "没有回应（pid {pid}）：进程还在，在忙或者卡住了。一直这样的话，先 batolin hub stop，再 batolin hub start",
  ],
  not_running: ["415ed734", "没有在运行"],
  not_running_stopped: ["4aebdd3d", "没有在运行（执行过 hub stop，不会自己再起来）"],
  listening: ["e10906c2", "监听：{addresses}"],
  code: ["7b35a8a3", "证书核对码：{code}"],
  network: ["1e3b9e70", "网络：{id}，纪元号 {epoch}"],
  administrator: ["583579b6", "管理员：{account}"],
  administrator_unknown: ["104e6012", "管理员：不清楚"],
  administrator_none: ["8ea6f069", "管理员：还没有"],
  unread: ["dfa118f4", "读不出它的数据（别的进程锁着，或者坏了）：不清楚它是不是正在移交"],
  connected: ["ff65d4ae", "连着的电脑：{count}"],
  no_joins: ["67442d22", "等批准的电脑：{count}"],
  joins: ["f83c622c", "等批准的电脑：{count}（batolin device approve --list）"],
  no_backup: ["20c8b647", "上次备份：还没有过（batolin hub backup <file>）"],
  backed_up: ["2811c18d", "上次备份：{time}"],
  backed_up_old: ["f0dbeea0", "上次备份：{time}，是换证书之前的，用它恢复，每台电脑都要重新加入"],
  log: ["10fa0ea1", "日志：{path}"],

  another_device: ["2fe5d7fa", "另一台电脑"],
  device: ["d7b4cd87", "电脑 {name}"],
  device_id: ["12991de9", "电脑（{id}）"],
  device_both: ["2a050c77", "电脑 {name}（{id}）"],
  at_address: ["c22c5497", "{device}，地址 {address}"],
  handing: ["4445e280", "正在移交给{to}，纪元号 {epoch}：这期间这个中枢是冻结的（不收改动）"],
  handed: ["93d03ce6", "已经移交给{to}，纪元号 {epoch}：这个中枢冻结了（不收改动）"],
  tells_until: [
    "ec023ef3",
    "它只负责告诉还没跟过去的电脑网络搬到了哪里（hub.moved），到 {time} 为止",
  ],
  tells: [
    "8d393442",
    "它只负责告诉还没跟过去的电脑网络搬到了哪里（hub.moved），到移交的记录过期为止",
  ],
  retired: [
    "bc6ec982",
    "这台电脑上没有中枢：它在 {time} 移交给了{to}（纪元号 {epoch}），已在 {end} 停用",
  ],
  member_now: [
    "4ed53694",
    "这台电脑现在是那个中枢里的一台；在这里执行 batolin hub start 会另建一个网络",
  ],
  taking: ["3d4bfd6d", "正在移交给这台电脑：{id}，{stage}"],
  next: ["0425bdce", "下一步：{what}"],
  taken_over_here: ["23d463f4", "这台电脑正在接收一个中枢（{id}，{stage}）：什么都没有变"],
  accept_goes_on: ["fbdb3461", "接着做：batolin hub accept"],
  handing_over_to: ["a55feef5", "中枢正在移交到 {to}：什么都没有变"],
  handing_over_ends: [
    "184ef6fd",
    "到 {to} 上执行 batolin hub accept 就做完；要放弃，加上 --abandon",
  ],
  next_begun: [
    "fd8fe180",
    "接着做：batolin hub accept；不要了：batolin hub accept --abandon（还什么都没有交过来）",
  ],
  next_committing: [
    "ac7ee975",
    "最后一步已经发出去，没收到答复。再发一次（或者收下原来的中枢送来的 hub.moved）：batolin hub accept。要等原来的中枢解冻了，或者它已经不在了，才能放弃：batolin hub accept --abandon",
  ],
  next_committed: ["4b5382d0", "网络已经归这台电脑，把它做完：batolin hub accept"],
  next_done: ["f8c44171", "做完了：这台电脑就是中枢"],

  others: ["3b0ea3a6", "看见另一个同一网络的中枢，是用这一个的钥匙做的："],
  other_hub: ["325838cc", "证书 {code}，在 {origin}，它自己说是 {time} 开始的"],
  other_not_yours: [
    "cc7fc182",
    "证书 {code}，在 {origin}，它自己说是 {time} 开始的；你说过不是你的",
  ],
  others_goes_on: [
    "7c10b53a",
    "这一个照常工作。它是不是你的，用这一条回答：batolin hub superseded",
  ],
  others_waits: ["b2041232", "这一个在等你回答，回答之前什么都不收：batolin hub superseded"],
  others_backup: [
    "027ee408",
    "有人手里有这个中枢的备份：在管理员的一台电脑上执行 batolin hub rekey",
  ],
};

export const hubWords = (language: Language) => speaker(en, zh, language);
export type HubWords = ReturnType<typeof hubWords>;
