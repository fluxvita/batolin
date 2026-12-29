// The words of `batolin device join`, those of what it does in cloud/ among them (join.ts,
// lan-join.ts, own-hub.ts). What a hub or a cloud says of a refusal is given as it is, in English.
// A device left valid on a hub, and what leaving another one costs, are said as fully in both.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  lan_only: "--{option} goes with --lan",
  cloud_address: "takes the cloud's address",
  cloud_form: "the cloud's address is https://host[:port]",
  give_name: "{problem} (give one with --name)",
  key_from_stdin:
    "--join-key takes - and reads the key from standard input: on the command line it would stay in the shell's history and the process list",
  no_key: "no join key on standard input",
  timeout_form: "--timeout is whole seconds",
  name_empty: "the device name is empty",
  name_long: "the device name is over {bytes} bytes",
  name_unseen: "the device name has characters that are not seen as they are",
  pass_short: "a passphrase is at least {count} characters",
  pass_long: "a passphrase is at most {count} characters",

  already_cloud: "this device is registered with {cloud} already",
  name_stays: "its name stays the registered one, {name}",
  connecting: "Connecting this computer",
  registered: "registered with {cloud} as {name} ({id}); connected",
  open_page: "To register this device, open {url} and enter the code {code}",
  or_open: "  (or open {url})",
  page_code: "Check that the page shows this check code: {code}",
  page_wait: "If it shows another, refuse there. Waiting for the confirmation…",

  looking: "Looking for hubs on the local network",
  which: "Which hub do you want to join?",
  answered: "These answered on the local network. A check code is compared next.",
  hub_row: "{address}  certificate {print}…  network {id}…",
  no_terminal_hub:
    "not in a terminal: give the hub's address: batolin device join --lan <address>[:<port>]",
  no_terminal_account:
    "not in a terminal: say which account this device is to be approved into, with --account lan:<name>",
  none_nearby:
    "no LAN hub answered nearby: give its address (batolin device join --lan <address>[:<port>])",
  hub_form: "the hub's address is <address>[:<port>]",
  one_address: "takes one address",
  key_is_cloud: "--join-key is a public cloud's",
  rejoin_keeps: "--rejoin keeps the device's name and account: no --name, no --account",
  account_form: "--account is lan:<name>, the account as the hub names it",
  not_joined: "this device has not joined a LAN hub: nothing to rejoin (batolin device join --lan)",
  no_confirm_key: "this device has no confirm key: it joins anew (batolin device join --lan)",

  new_passphrase: "New batolin passphrase for this computer",
  passphrase: "Your batolin passphrase on this computer",
  not_sent: "{why}: nothing sent",
  forgotten:
    "{why}: nothing sent. A passphrase forgotten: on another device of yours, batolin device revoke <this device>; then here batolin device reset-key and batolin device join --lan again. With no other device, on the hub's machine as its administrator: batolin device confirm-key reset --local",
  nothing_chosen: "nothing chosen, nothing sent",
  nothing_sent: "nothing sent",

  compare: "Check code (compare it there, do not type it): {code}",
  where:
    "Look at the hub's computer: if batolin start waits there, it asks about this device now. If nothing asks there, run on that computer, or on another device of yours:",
  only_same: "Approve it only if the check code shown there is this one. Waiting for the approval…",
  yours: "This device was approved into the account {account}. Is it yours?",
  hub_here:
    "this computer is that hub, and is registered to it already: nothing changed. Run this command on the computer that is to join it, then batolin device approve here",
  already_hub: "this device has joined {hub} already",
  joined: "joined the LAN hub {hub} as {name} ({id}); connected",

  then_revoked: "cloud.json is written, but this device is revoked",
  then_not_admitted:
    "cloud.json is written, but this device's user is not on the cloud's admission list",
  then_reregister_required: "cloud.json is written, but this device must register again",
  then_replaced:
    "cloud.json is written, but another connection took this device's place: batolin device connect",
  not_yet:
    "cloud.json is written, but the local process is not connected yet ({state}); it keeps trying (batolin doctor shows how it goes)",

  record_unusable: "{why}",
  device_key_refused: "the device key is refused: {why} (batolin doctor)",
  hub_refused: "the hub did not take the join: {why}",
  cloud_refused: "the cloud did not take the device: {why}",
  key_refused: "the join key was not taken: {why}",
  not_approved: "the device was not approved: {why}",
  add_lan: "{said}; if this is a LAN hub, add --lan",
  expired_hub: "the user code expired before it was approved; run the command again",
  expired_cloud: "the user code expired before it was confirmed; run the command again",
  bad_commit: "the hub's reply to the commit is not one",
  bad_reveal: "the hub's reply to the reveal is not one",
  bad_n_h: "the hub's n_h is not 32 bytes",
  bad_authorization: "not a device authorization reply",
  bad_token: "{why}",
  no_certificate: "no certificate was seen",
  other_network:
    "this is another network than the one this device joined: join it anew (batolin device join --lan). Nothing was written",
  other_code:
    "the hub's check code is not the one this device computed: something between this device and the hub changed what was sent. Nothing was written",

  why_interrupted: "interrupted once approved",
  why_certificate: "the hub's token reply names another certificate than the one this join saw",
  why_network: "the hub's token reply names another network than the commit gave",
  why_no_account: "the hub's token reply names no account",
  why_no_epoch: "the hub's token reply gives no epoch",
  why_other_account: "approved into {account}, not {wanted} (--account)",
  why_not_yours: "approved into {account}, which was not recognized",
  as_it_was: "{why}: cloud.json is as it was",
  withdrawn:
    "{why}: this device withdrew itself, nothing was written; join again (batolin device reset-key first)",
  still_last:
    "{why}, and this device could not withdraw itself: it is still valid on the hub (the hub refused: not_allowed)",
  still_last_why:
    "{why}, and this device could not withdraw itself: it is still valid on the hub (the hub refused: not_allowed, {message})",
  still_refused:
    "{why}, and this device could not withdraw itself: it is still valid on the hub (the hub refused: {code}); have the account's owner revoke it from another device (batolin device revoke)",
  still_stopped:
    "{why}, and this device could not withdraw itself: it is still valid on the hub (stopped); have the account's owner revoke it from another device (batolin device revoke)",
  still_late:
    "{why}, and this device could not withdraw itself: it is still valid on the hub (the hub did not take it in time); have the account's owner revoke it from another device (batolin device revoke)",
  again_moving:
    "the hub is handing over: withdrawing this device again once it is done, until {time} at most; stopping now (Ctrl-C again) leaves this device valid on the hub",
  again_silent:
    "the hub does not answer: withdrawing this device again, until {time} at most; stopping now (Ctrl-C again) leaves this device valid on the hub",

  elsewhere:
    "this device is registered to {hub} as {id}, and a device belongs to one hub or cloud: nothing changed",
  to_move: "To move it:",
  fill_in: "Fill in <name>: your account on the hub joined (its first is its administrator's).",
  moves_away:
    "The first revokes it there (you confirm that): the names of its seats there are let go, and its lines are no longer synced; they stay on this computer.",
  own_hub:
    "this computer has a hub of its own and is registered to that one ({hub}), and a device belongs to one hub: nothing changed",
  to_give_up: "To give that hub up and join the other:",
  hub_stops:
    "The hub here then stays stopped: other devices on it can no longer connect to it, and the lines shared on it are no longer synced; they stay on this computer. --force, because a hub does not let its administrator's last device go.",
  to_keep:
    "To keep that network, hand its hub to another of its devices first: batolin hub handover <device>",

  pair_alone: "--pair says the account: no --{option}",
  pair_whole: "--pair takes the whole pairing code the administrator gave you",
  // Before anything is asked: what the person decides on (5.6, 8.2).
  pair_who_reads:
    "Whoever runs this hub can read what goes through it: the messages on its lines, the names of your seats and computers, what state your seats are in and what they ask you, and the names and usage of the agent accounts on this computer. If they mean to, they can also change the rules of those lines, and send messages to your sessions on them, which act on them. Join only the hub of somebody you trust. Not to join: Ctrl-C.",
  pair_asked: "The pairing code (what you paste is not shown): ",
  pair_not_hidden:
    "this terminal cannot hide what is typed: put the code in a file, and give that as standard input to --pair - (with --passphrase-file)",
  pair_no_hub: "cannot reach a hub at {hub} ({why}): nothing was sent",
  pair_other_hub:
    "the hub at {hub} is not the one this pairing code was made on: nothing was sent. Check the address; if the hub was moved to another computer since, ask its administrator for a new code",
  pair_bad_reply:
    "the hub registered this device, but its reply is not one this batolin reads: run the same command again, or tell the administrator",
  pair_no_answer: "the hub did not answer ({why}): run the same command again",
  pair_used:
    "SOMEBODY HAS JOINED WITH THIS PAIRING CODE ALREADY. If that was not you on another computer, tell the hub's administrator at once: whoever used it has your account",
  pair_expired:
    "this pairing code is no longer valid (it lasts 24 hours, and a newer one replaces it): ask the hub's administrator for a new one",
  pair_refused: "the hub did not take the pairing code ({why})",
  paired: "This computer is {account}'s.",
  paired_only: "It is the account's only device.",
  paired_others:
    "The account has other devices too: {devices}. One you do not know: tell the administrator at once.",
  check_code: "This computer has joined. Its check code: {code}",
  read_to:
    "Read it to {owner} now, in person or by phone, not by chat. Nothing gets through until they have checked it. batolin device list shows it again.",
  read_to_admin:
    "Read it to the hub's administrator now, in person or by phone, not by chat, so that they know it is you. batolin device list shows it again.",
  next: "If an agent gave you this command, go back to it: it goes on from here. If not: once they have checked it, open a new session of Claude Code and tell it: join batolin's line {line} as {prefix}desk",
} as const;

export const zh: Chinese<typeof en> = {
  lan_only: ["60d23e33", "--{option} 要和 --lan 一起用"],
  cloud_address: ["80f91f69", "写云端的地址"],
  cloud_form: ["34013cf4", "云端的地址写成 https://host[:port]"],
  give_name: ["8ca77626", "{problem}。用 --name 另起一个"],
  key_from_stdin: [
    "9bcacf58",
    "--join-key 只能写 -，从标准输入读：写在命令行上会留在 shell 的历史和进程列表里",
  ],
  no_key: ["2c41649e", "标准输入里没有加入密钥"],
  timeout_form: ["7c8aeac4", "--timeout 是整数，单位是秒"],
  name_empty: ["fd7a1167", "电脑的名字是空的"],
  name_long: ["cda1e8dc", "电脑的名字超过 {bytes} 字节"],
  name_unseen: ["b476cf19", "电脑的名字里有看不见的字符"],
  pass_short: ["eee40076", "口令至少 {count} 个字符"],
  pass_long: ["ac13e9c7", "口令最多 {count} 个字符"],

  already_cloud: ["e8c8eb3b", "这台电脑已经登记在 {cloud} 上了"],
  name_stays: ["bd6e2ce1", "名字还是登记时的 {name}"],
  connecting: ["002fbeb1", "连接这台电脑"],
  registered: ["6a22c51e", "已登记到 {cloud}，名字是 {name}（{id}），已连上"],
  open_page: ["4cb11784", "要登记这台电脑，打开 {url}，输入 {code}"],
  or_open: ["9a3d6503", "  （或者打开 {url}）"],
  page_code: ["e11ed462", "看页面上显示的核对码是不是这个：{code}"],
  page_wait: ["27fbce26", "不是的话，在页面上拒绝。在等确认……"],

  looking: ["7e10ca0c", "在局域网里找中枢"],
  which: ["d9f39945", "要加入哪个中枢？"],
  answered: ["1baee2b2", "这些是局域网里有回应的。下一步要比对核对码。"],
  hub_row: ["e6ac7d0b", "{address}  证书 {print}…  网络 {id}…"],
  no_terminal_hub: [
    "a9d08cbb",
    "不在终端里：写明中枢的地址：batolin device join --lan <address>[:<port>]",
  ],
  no_terminal_account: [
    "c4679e3d",
    "不在终端里：用 --account lan:<name> 写明这台电脑要加入哪个账号",
  ],
  none_nearby: [
    "0ab6bf77",
    "附近没有局域网中枢回应。写明它的地址：batolin device join --lan <address>[:<port>]",
  ],
  hub_form: ["5a3585a8", "中枢的地址写成 <address>[:<port>]"],
  one_address: ["a2617ec1", "只给一个地址"],
  key_is_cloud: ["a96c7c3f", "--join-key 是公网云端用的"],
  rejoin_keeps: ["3e230f16", "--rejoin 保留这台电脑的名字和账号，不能再写 --name、--account"],
  account_form: ["49a1e556", "--account 写成 lan:<name>，用中枢上的账号名"],
  not_joined: [
    "19529aad",
    "这台电脑没有加入过局域网中枢，不能重新加入。第一次加入用：batolin device join --lan",
  ],
  no_confirm_key: ["18d28c1d", "这台电脑没有确认密钥，要当作新电脑加入：batolin device join --lan"],

  new_passphrase: ["aa59f097", "给这台电脑定一个新的 batolin 口令"],
  passphrase: ["896c5a16", "输入这台电脑的 batolin 口令"],
  not_sent: ["5e34d15d", "{why}。什么都没有发出去"],
  forgotten: [
    "f6498035",
    "{why}。什么都没有发出去。忘了口令的话：先在你的另一台电脑上执行 batolin device revoke <this device>，再回到这里依次执行 batolin device reset-key、batolin device join --lan。没有别的电脑的，由管理员在中枢那台电脑上执行：batolin device confirm-key reset --local",
  ],
  nothing_chosen: ["c33a2f7b", "没有选，什么都没有发出去"],
  nothing_sent: ["32ea96a6", "什么都没有发出去"],

  compare: ["fe21c4a6", "核对码（到那边比对，不要在那边输入）：{code}"],
  where: [
    "80102638",
    "看中枢那台电脑：如果 batolin start 正在那里等着，它现在就会问起这台电脑。那边没有问的话，在那台电脑上，或者在你的另一台电脑上执行：",
  ],
  only_same: ["39f37232", "那边显示的核对码和这个一样，才批准。在等批准……"],
  yours: ["511d8f01", "这台电脑被批准加入账号 {account}。这是你的账号吗？"],
  hub_here: [
    "af8c6e8c",
    "这台电脑自己就是那个中枢，也已经登记在上面：什么都没有变。到要加入的那台电脑上执行这条命令，再回到这里执行 batolin device approve",
  ],
  already_hub: ["81ca774f", "这台电脑已经加入了 {hub}"],
  joined: ["096c5cee", "已加入局域网中枢 {hub}，名字是 {name}（{id}），已连上"],

  then_revoked: ["eb2b5ddd", "登记已经写下（cloud.json），但是这台电脑被吊销了"],
  then_not_admitted: ["b9190492", "登记已经写下（cloud.json），但是这个账号不在云端的准入名单里"],
  then_reregister_required: ["4f3e0bb8", "登记已经写下（cloud.json），但是这台电脑要重新登记"],
  then_replaced: [
    "4bd0adde",
    "登记已经写下（cloud.json），但是另一个连接顶替了这台电脑：batolin device connect",
  ],
  not_yet: [
    "25ded7ea",
    "登记已经写下（cloud.json），但还没有连上（{state}）。它会一直试，进展看 batolin doctor",
  ],

  record_unusable: ["1ab9c2eb", "登记的文件用不了：{why}"],
  device_key_refused: ["f0364d1f", "这台电脑的密钥用不了：{why}。详情看 batolin doctor"],
  hub_refused: ["a14be238", "中枢没有接受这次加入：{why}"],
  cloud_refused: ["a1c10b0c", "云端没有接受这台电脑：{why}"],
  key_refused: ["0bce91c3", "加入密钥没有被接受：{why}"],
  not_approved: ["f918c659", "这台电脑没有被批准：{why}"],
  add_lan: ["79c7d8ac", "{said}。如果这是局域网中枢，加上 --lan"],
  expired_hub: ["e5431897", "还没批准，加入码就过期了。再执行一次这条命令"],
  expired_cloud: ["21f3a4ff", "还没确认，加入码就过期了。再执行一次这条命令"],
  bad_commit: ["54d4b377", "中枢的回复不合格（commit）"],
  bad_reveal: ["14edeef4", "中枢的回复不合格（reveal）"],
  bad_n_h: ["581bddde", "中枢的回复不合格（n_h 不是 32 字节）"],
  bad_authorization: ["cc6c5adf", "云端的回复不合格（device authorization）"],
  bad_token: ["1ab9c2eb", "回复不合格：{why}"],
  no_certificate: ["2170a836", "没有看到证书"],
  other_network: [
    "fe42a54a",
    "这不是这台电脑原来加入的那个网络。要加入它，用 batolin device join --lan。什么都没有写下",
  ],
  other_code: [
    "b7393f12",
    "中枢的核对码和这台电脑算出来的不一样：两者之间有什么东西改动了发送的内容。什么都没有写下",
  ],

  why_interrupted: ["f1bd42a3", "批准之后中断了"],
  why_certificate: ["e47367ce", "中枢回复里的证书，和这次加入时看到的不是同一张"],
  why_network: ["634151a5", "中枢回复里的网络，和一开始给的不是同一个"],
  why_no_account: ["874c44c8", "中枢的回复里没有账号"],
  why_no_epoch: ["aca492fb", "中枢的回复里没有 epoch"],
  why_other_account: ["88c24ea2", "批准进了 {account}，不是 --account 写的 {wanted}"],
  why_not_yours: ["05f9d7c4", "批准进了 {account}，你没有确认这是你的账号"],
  as_it_was: ["f44f7061", "{why}。原来的登记没有变（cloud.json）"],
  withdrawn: [
    "ce5571c2",
    "{why}。这台电脑已经自己退出，什么都没有写下。要再加入，先执行 batolin device reset-key",
  ],
  still_last: [
    "78563a8a",
    "{why}。注意，这台电脑在中枢上仍然有效：它没能自己退出（中枢拒绝：not_allowed）",
  ],
  still_last_why: [
    "25c3138d",
    "{why}。注意，这台电脑在中枢上仍然有效：它没能自己退出（中枢拒绝：not_allowed，{message}）",
  ],
  still_refused: [
    "7cb3607b",
    "{why}。注意，这台电脑在中枢上仍然有效：它没能自己退出（中枢拒绝：{code}）。请那个账号的主人在另一台电脑上吊销它：batolin device revoke",
  ],
  still_stopped: [
    "74c3653d",
    "{why}。注意，这台电脑在中枢上仍然有效：它没能自己退出（中途停下）。请那个账号的主人在另一台电脑上吊销它：batolin device revoke",
  ],
  still_late: [
    "947d24f5",
    "{why}。注意，这台电脑在中枢上仍然有效：它没能自己退出（中枢没有及时处理）。请那个账号的主人在另一台电脑上吊销它：batolin device revoke",
  ],
  again_moving: [
    "b0ee9078",
    "中枢正在移交，移交完会再试着让这台电脑退出，最多到 {time}。现在停下（再按一次 Ctrl-C），这台电脑在中枢上仍然有效",
  ],
  again_silent: [
    "ff197269",
    "中枢没有回应，会再试着让这台电脑退出，最多到 {time}。现在停下（再按一次 Ctrl-C），这台电脑在中枢上仍然有效",
  ],

  elsewhere: [
    "42a5702f",
    "这台电脑已经登记在 {hub} 上（{id}），一台电脑只能属于一个中枢或云端：什么都没有变",
  ],
  to_move: ["f5a36cd4", "要换过去："],
  fill_in: ["87bf030c", "<name> 要自己填：你在那个中枢上的账号（第一个是管理员的）"],
  moves_away: [
    "c6725a90",
    "第一条会在原来那里吊销这台电脑（要你确认）：它在那边的席位名都放掉，line 不再同步；内容还留在这台电脑上",
  ],
  own_hub: [
    "26730e61",
    "这台电脑自己就有一个中枢，也登记在它上面（{hub}），一台电脑只能属于一个中枢：什么都没有变",
  ],
  to_give_up: ["77a16e32", "要放弃自己那个中枢、加入另一个："],
  hub_stops: [
    "fde1d2d8",
    "参加这个中枢的别的电脑再也连不上它：它就此停着，在它上面共享的 line 不再同步；内容还留在这台电脑上。要写 --force，是因为中枢不会放走管理员的最后一台电脑",
  ],
  to_keep: [
    "ffea39c8",
    "想保留那个网络，先把中枢移交给其中另一台电脑：batolin hub handover <device>",
  ],

  pair_alone: ["d269f726", "--pair 已经带着账号，不能再写 --{option}"],
  pair_whole: ["8a11954c", "--pair 要写管理员给你的整个配对码"],
  pair_who_reads: [
    "d9325c0f",
    "这个中枢的主人读得到经过它的东西：它的 line 上的消息，你的席位和电脑的名字，席位的状态和它们问你的问题，这台电脑上 Agent 账号的名字和用量。存心的话，还能改这些 line 的规则，往你在上面的会话里送消息，会话会照着做。只加入你信得过的人的中枢。不想加入：按 Ctrl-C。",
  ],
  pair_asked: ["dffa6133", "配对码（粘贴的内容不会显示）："],
  pair_not_hidden: [
    "4b0dfb99",
    "这个终端藏不住输入的内容：把配对码存进一个文件，作为 --pair - 的标准输入（同时用 --passphrase-file）",
  ],
  pair_no_hub: ["bc04fa19", "连不上 {hub} 的中枢（{why}）。什么都没有发出去"],
  pair_other_hub: [
    "5f8d7d0f",
    "{hub} 的中枢不是生成这个配对码的那一个。什么都没有发出去。检查一下地址；中枢后来换过电脑的话，请管理员给你一个新的配对码",
  ],
  pair_bad_reply: [
    "9ba4fe1d",
    "中枢已经登记了这台电脑，但是它的回复这个 batolin 读不懂：再执行一次这条命令，或者告诉管理员",
  ],
  pair_no_answer: ["4e2086ed", "中枢没有回应（{why}）。再执行一次这条命令"],
  pair_used: [
    "15ead959",
    "注意：这个配对码已经有人用过了。不是你在另一台电脑上用的话，马上告诉中枢的管理员：用它的人现在占着你的账号",
  ],
  pair_expired: [
    "4d80a5fa",
    "这个配对码已经失效（它只在 24 小时内有效，有了新的，旧的就作废）。请中枢的管理员给你一个新的",
  ],
  pair_refused: ["d07d1ad6", "中枢没有接受这个配对码（{why}）"],
  paired: ["f6e49fa9", "这台电脑现在属于 {account}。"],
  paired_only: ["204c32fc", "这个账号只有这一台电脑。"],
  paired_others: ["5c37da7a", "这个账号还有别的电脑：{devices}。有你不认识的，马上告诉管理员。"],
  check_code: ["7ebe99d0", "这台电脑加入了。核对码：{code}"],
  read_to: [
    "9cfa17ec",
    "现在当面或打电话念给 {owner}，不要用聊天发。TA 核对完，两边才通。以后再看：batolin device list。",
  ],
  read_to_admin: [
    "f7e71e4a",
    "现在当面或打电话念给中枢的管理员，不要用聊天发，好确认加入的是你。以后再看：batolin device list。",
  ],
  next: [
    "10f25b8f",
    "这条命令是 Agent 给你的：回到它那里，它会接着做。不是的：等 TA 核对完，开一个新的 Claude Code 会话，对它说：加入 batolin 的 {line} 这条 line，当 {prefix}desk",
  ],
};

export const joinWords = (language: Language) => speaker(en, zh, language);
export type JoinWords = ReturnType<typeof joinWords>;
