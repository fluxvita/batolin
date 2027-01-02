// The words of `batolin hub restore`: what the backup is of, what is asked, what is refused, and
// what is said at the end. What makes a backup of no use is in hub-backup.ts.

import { RESTORE_SAYS, type RestoreError } from "../../hub/lan/backup-says.ts";
import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  // What the hub's own code refuses, by the same keys.
  ...RESTORE_SAYS,

  which_file: "which file? batolin hub restore <file>",
  unexpected: "unexpected argument {given}",
  lost_or_kept: "--old-computer is lost or kept",
  taken_not_gone:
    "--old-hub-taken is for a hub in somebody else's hands, which may come back: not with --old-hub-gone",
  unreadable: "{path} cannot be read: {why}",
  passphrase: "The backup's passphrase",
  nothing_changed: "nothing changed",

  is_of:
    "The backup is of network {id}, made at {time} by batolin {version}: administrator {name}, {devices}, {lines}.",
  aside_is_of:
    "The hub put aside is of network {id}, epoch {epoch}: administrator {name}, {devices}, {lines}.",
  devices: { one: "{n} device", other: "{n} devices" },
  lines: { one: "{n} line", other: "{n} lines" },
  goes_back:
    "The network goes back to then. What was changed since is not in it, and is to be done again:",
  again_revoked:
    "- a device revoked, a collaborator removed, rules made stricter: as before that change, until it is made again",
  again_account:
    "- an account removed: valid again, and its devices with it: say so when asked (or with --removed-user), and it is removed again before the hub starts",
  again_unknown:
    "- an account made and removed since: the backup knows nothing of it; name it with --removed-user <name>, so that its name is not given to anybody else",
  again_invited: "- an invitation taken back: open again, until it expires or is taken back again",
  again_line: "- a line removed: there again, until its owner removes it again",
  again_added:
    "- a line, an account or a device added: not there; the line stays on its computers and can be shared again",
  again_name:
    "- a name given up and taken again: its session is let go once, and what it had waiting to be sent is refused",
  messages_lost:
    "Messages that were waiting in the old hub are lost, and their senders are not told.",
  too_old:
    "With an older batolin than a restore needs when the backup was made, or not known which: {names}. A line removed since the backup comes back on them: upgrade them first, if they are not yet, or remove the line again afterwards.",
  aside_as_it_was:
    "It comes back as it was when it stopped, with a new certificate. What was changed on the other hub since is not in it, and the messages it had not delivered are lost.",
  aside_rejoin:
    "A device that went with the other hub joins again: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it.",

  clock_behind:
    "This computer's clock ({time}) is behind the time the backup was made: certificates and tokens go by it. Set it right first, unless you know better.",
  clock_go_on: "Go on with this clock?",
  is_it_lost:
    "The hub was on {device}. Is that computer lost or stolen? Its device is revoked then",
  whose_hands: "Is it, or its key, in somebody else's hands (stolen, or opened from this backup)?",
  two_hubs:
    "Two hubs of one network at once lose messages: the old one must not run any more, and not come back. If somebody else has its computer or its key, answer no, and run this again with --old-hub-taken.",
  is_it_gone: "Is the old hub stopped for good, or gone?",
  gone_option: "--old-hub-gone, or --old-hub-taken when somebody else has it",
  other_accounts: "The other accounts in the backup, with their devices:",
  account_row: "lan:{name}: {devices}",
  no_device: "no device",
  device_row: "{device} ({seen})",
  device_row_of: "{device}, of {whose} ({seen})",
  another_account: "another account",
  last_seen: "last seen {time}",
  never_seen: "last seen never",
  which_removed:
    "Those you removed since, by number, and by lan:<name> any made and removed since (Enter for none): ",
  removed_again: "Removed again, before the hub starts:",
  not_in_backup: "lan:{name} is not in the backup: its name is not given again",
  is_that_right: "Is that right?",
  other_devices: "The other devices in the backup; those of other accounts say whose:",
  which_revoked: "Those revoked since, or lost, by number (Enter for none): ",
  new_passphrase: "New batolin passphrase for this computer",

  another_runs: "Another hub of this network is running, made with the key in this backup:",
  another_row: "- {origin}, certificate {code}, since {time} by its own word",
  another_whose:
    "If you moved the hub or restored it yourself, batolin hub status there shows the same code: use that one. If not, somebody has this backup and passes for your hub.",
  is_one_yours: "Is one of them yours (the same code shown there)?",
  has_its_hub: "the network has its hub already: nothing changed",
  move_that_one:
    "Its devices follow it. To move it here: batolin hub handover <this device>, there",
  went_with_other:
    "Devices that went with the other one have to join again: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it. The others follow yours.",
  yours_all_same: "Restore yours all the same?",
  another_refused: "another hub of this network is running: nothing changed",
  another_stale:
    "If it is not yours: --stale restores beside it, and the devices that went with it join again",
  still_there: "the hub is still there, at {origins}: nothing is to be restored",
  move_it:
    "To move it to this computer: batolin hub handover <this device>, there. Nothing is lost then",
  rekey_it:
    "If it is yours, and somebody may have a backup of it: batolin hub rekey, on a device of the administrator",
  if_taken: "If it is in somebody else's hands: --old-hub-taken",
  not_seen_now: "The old hub was not found now. It may come back, and while it runs:",
  seen_now: "The hub is still there, at {origins}. While it runs:",
  stays_with_it:
    "- a device connected to it stays with it, and does not come to yours by itself. What it sends meanwhile can be read there",
  bring_each:
    "- on each of them, once yours runs: batolin device join --lan <address of yours> --rejoin, approved here. They are marked for it for 24 hours, and listed at the end",
  lost_revoked: "- the device of the computer it was on ({device}) is revoked, before yours starts",
  stop_own:
    "the hub on {device} itself is yours to stop, or it runs again once that computer is on: batolin hub stop, on it. Then have it join yours, as any other",
  if_still_yours:
    "If it is still yours, do not restore: hand it over (batolin hub handover), or renew its certificate (batolin hub rekey).",

  back: "the hub is back, on this computer: {address} port {port}, epoch {epoch}",
  its_code: "its certificate's code: {code} (batolin hub status shows it again)",
  done_before: "Done before it started:",
  put_aside: "the hub that was here is put aside: {path}",
  old_key: "{path} still holds the old private key: delete it once you are sure",
  name_kept: "The name lan:{name} is not given again",
  no_lines:
    "This computer takes part in none of the lines yet. To have it take part: batolin device lines add <line>. Yours: {names}",
  no_lines_more:
    "This computer takes part in none of the lines yet. To have it take part: batolin device lines add <line>. Yours: {names}, and {count} more",
  yet_to_come:
    "Yet to come: {names}. They follow by themselves within 30 days, once they are on and find it on the network, after looking for the old hub for 10 minutes; at once with batolin device connect on them, where you compare the code above.",
  connected_elsewhere:
    "One connected to the other hub does not, and what it sends is read there. They are marked to join again, for 24 hours: until then the first of the two commands is not needed.",
  one_that_does_not:
    "One that does not: batolin device rejoin <device> here, then batolin device join --lan {address} --rejoin, on it.",
  not_yet_done: "Not yet done here: {what}",
  backup_again:
    "Your computers would not follow a hub restored from an earlier backup. Make a new one now: batolin hub backup <file>",
  not_started: "the hub is restored, and did not start: {why}. batolin hub start starts it",

  started_as_is:
    "The hub was restored from this backup on this computer already, and does not run: it is started, as it is, with what was changed since. To make it from the backup once more: --stale",
  others_follow:
    "Your other devices follow by themselves within 30 days of the restore, once they are on and find it on the network. One that does not: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it",
  one_not_done:
    "The hub was restored from this backup on this computer already, and {what} is not done in it: nothing was changed",
  more_not_done:
    "The hub was restored from this backup on this computer already, and {what} are not done in it: nothing was changed",
  device_revoked: "device {name} revoked",
  account_removed: "account lan:{name} removed",
  name_kept_from: "the name lan:{name} kept from others",
  listening_on: "listening on {address}",
  without: "To start it as it is, run this again without {options}",
  once_it_runs: "Once it runs: {commands}",
  listen_there: "To have it listen there: batolin hub start --listen {address}",
  once_more: "To make it from the backup once more, losing what was changed since: --stale",

  own_hub: "that is the hub of this computer itself",
  own_hub_start: "batolin hub start starts it",
  was_revoked: "this computer's device was revoked in the backup, for good",
  reset_key: "batolin device reset-key first; then this again: it is registered anew",
  collaborators: "this computer's device is a collaborator's: the hub is the administrator's",
  administrators:
    "Restore on one of the administrator's computers, or on one that is not in this network yet",
  taken_back: "a hub handed over from here is still being taken back",
  taken_back_see: "batolin hub status says where it stands",
  hub_runs: "a hub is running on this computer: nothing changed",
  hub_runs_stop:
    "batolin hub stop first. To move a hub that runs, hand it over: batolin hub handover <device>; nothing is lost then",
  other_network: "this computer has the hub of another network ({id})",
  other_network_remove: "If it is not wanted any more: batolin hub remove, then this again",
  handed_over: "this network's hub was handed over to {to}: it is there, not lost",
  cloud_unusable: "cloud.json cannot be used: {why}",
  belongs_elsewhere: "this device belongs to another hub, at {origin}",
  belongs_where: "Restore on a computer of the backup's network, or on one that is in none",
  later_hub:
    "the network has had another hub since this backup was made (epoch {now}; the backup's is {then})",
  later_backup: "Use a backup made since, if there is one",
  only_one_left:
    "If this is the only one left: --stale. Accounts, lines and rules come back, and every device that went with the later hub joins again: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it",
  not_one: "{given} is none of them: nothing changed",
  not_a_name: "{given} is not an account's name: nothing changed",
  is_admin: "lan:{name} is the administrator, who is not removed: nothing changed",
  several_devices: "--revoke {given}: several have that name: give one's id ({ids})",
  listen_busy: "{address} port {port} cannot be listened on ({why}): nothing changed",
  another_listen: "Another with --listen",
  no_terminal_said: "not in a terminal: {said}",
  no_terminal_give: "not in a terminal: give {option}",
  no_terminal_computer:
    "not in a terminal: say what became of the computer the hub was on ({device}), with --old-computer lost or --old-computer kept",
  not_asked:
    "Not asked which accounts were removed since the backup: {names} valid again. For one that was: --removed-user <name>",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  which_file: ["ce1e8406", "从哪个文件恢复？batolin hub restore <file>"],
  unexpected: ["4fefb0b8", "多出来的参数 {given}"],
  lost_or_kept: ["65ce8a19", "--old-computer 写 lost 或 kept"],
  taken_not_gone: [
    "8ecb5e3f",
    "--old-hub-taken 是说中枢在别人手里、可能还会回来：不能和 --old-hub-gone 一起用",
  ],
  unreadable: ["0ca7319a", "{path} 读不了：{why}"],
  passphrase: ["e60b02bb", "备份的口令"],
  nothing_changed: ["6726a7a7", "什么都没有变"],

  is_of: [
    "2bcebe1b",
    "这是网络 {id} 的备份，{time} 由 batolin {version} 做的：管理员 {name}，{devices}，{lines}。",
  ],
  aside_is_of: [
    "1e9d5ead",
    "挪开的这个中枢属于网络 {id}，纪元号 {epoch}：管理员 {name}，{devices}，{lines}。",
  ],
  devices: ["ff7f3e81", "{n} 台电脑"],
  lines: ["4c4a6b23", "{n} 条 line"],
  goes_back: ["190917a9", "网络会回到那个时候。之后的改动都不在里面，要重新做："],
  again_revoked: ["e125ff45", "- 吊销过的电脑、移除过的人、收紧过的规则：都回到改之前，要再做一次"],
  again_account: [
    "de9c20c9",
    "- 删掉过的账号：它和它的电脑又都有效。问到时说出来（或者用 --removed-user），中枢启动之前就会再删掉",
  ],
  again_unknown: [
    "e35625f0",
    "- 之后才建、又删掉的账号：备份里没有它。用 --removed-user <name> 写明，免得这个名字又给了别人",
  ],
  again_invited: ["790f9274", "- 收回过的邀请：又有效了，直到过期，或者再收回一次"],
  again_line: ["ded49d7d", "- 删掉过的 line：又有了，要由所有者再删一次"],
  again_added: [
    "1e2aafa0",
    "- 之后加的 line、账号、电脑：里面没有。line 还在原来的电脑上，可以再共享",
  ],
  again_name: [
    "440470c0",
    "- 放掉过、又重新登记的席位名：它的会话会断开一次，等着发的消息会被拒收",
  ],
  messages_lost: ["e3d8a1d9", "原来的中枢里还排着的消息都没有了，发消息的一方不会收到通知。"],
  too_old: [
    "d87d2db2",
    "备份的时候，这几台的 batolin 太旧，或者不知道是哪一版：{names}。备份之后删掉的 line，会在它们上面回来：还没升级的先升级，或者之后再删一次。",
  ],
  aside_as_it_was: [
    "c4dca6b4",
    "它会回到停下时的样子，换一张新证书。之后在另一个中枢上的改动不在里面，它还没送到的消息也没有了。",
  ],
  aside_rejoin: [
    "c063a827",
    "跟着另一个中枢走了的电脑要重新加入：先在这里执行 batolin device rejoin <device>，再在那台电脑上执行 batolin device join --lan <address> --rejoin。",
  ],

  clock_behind: [
    "8086086d",
    "这台电脑的时间（{time}）比做备份的时候还早，证书和令牌都按它算。先把时间调准，除非你确定它是对的。",
  ],
  clock_go_on: ["aad3f391", "就用这个时间继续吗？"],
  is_it_lost: [
    "0dc0226a",
    "中枢原来在 {device} 上。那台电脑是丢了，或者被偷了吗？是的话，会吊销它",
  ],
  whose_hands: [
    "4a81d25a",
    "它，或者它的钥匙，在别人手里吗（被偷了，或者有人拿这份备份开了一个）？",
  ],
  two_hubs: [
    "e18845a1",
    "同一个网络有两个中枢同时在跑，会丢消息：原来的那个不能再跑，也不能再回来。它的电脑或者钥匙在别人手里的，这里答「否」，再带 --old-hub-taken 执行一次。",
  ],
  is_it_gone: ["4dfc9d6b", "原来的中枢彻底停了，或者已经没有了吗？"],
  gone_option: ["0f11de80", "--old-hub-gone；在别人手里的，给 --old-hub-taken"],
  other_accounts: ["060b11da", "备份里别的账号，和它们的电脑："],
  account_row: ["3902b783", "lan:{name}：{devices}"],
  no_device: ["a88e5003", "没有电脑"],
  device_row: ["4be5cb70", "{device}（{seen}）"],
  device_row_of: ["5959dbdc", "{device}，属于 {whose}（{seen}）"],
  another_account: ["bacf3f3d", "别的账号"],
  last_seen: ["766823bb", "最后连上是 {time}"],
  never_seen: ["b4318a09", "从没连上过"],
  which_removed: [
    "2494e8f4",
    "备份之后删掉过哪些？写编号；备份之后才建又删掉的，写 lan:<name>（没有就直接按回车）：",
  ],
  removed_again: ["6ca93f6f", "中枢启动之前，会再删掉这些："],
  not_in_backup: ["f18c731f", "备份里没有 lan:{name}：这个名字不会再给别人"],
  is_that_right: ["974fa8a0", "对吗？"],
  other_devices: ["fb82ec89", "备份里别的电脑（别的账号的，写明是谁的）："],
  which_revoked: ["dd9eb88b", "备份之后吊销过，或者丢了的，写编号（没有就直接按回车）："],
  new_passphrase: ["aa59f097", "给这台电脑定一个新的 batolin 口令"],

  another_runs: ["e5ed8280", "这个网络有另一个中枢在跑，是用这份备份里的钥匙做的："],
  another_row: ["1e9462dc", "- {origin}，证书 {code}，它自己说从 {time} 开始"],
  another_whose: [
    "6b7ae0ea",
    "如果是你自己移交或恢复的，在那台电脑上执行 batolin hub status，会显示一样的核对码：那就用那一个。不是的话，就是有人拿到了这份备份，在冒充你的中枢。",
  ],
  is_one_yours: ["5cc60dc3", "其中有你的吗（那边显示的核对码一样）？"],
  has_its_hub: ["3a43ae13", "这个网络已经有中枢了：什么都没有变"],
  move_that_one: [
    "7e74871a",
    "别的电脑会跟着它。要搬到这台来：在那边执行 batolin hub handover <this device>",
  ],
  went_with_other: [
    "3332f682",
    "跟着另一个走了的电脑要重新加入：先在这里执行 batolin device rejoin <device>，再在那台电脑上执行 batolin device join --lan <address> --rejoin。别的会跟着你的。",
  ],
  yours_all_same: ["f7e20984", "还是要恢复你的吗？"],
  another_refused: ["1540d472", "这个网络有另一个中枢在跑：什么都没有变"],
  another_stale: ["2bdeaa15", "不是你的：带 --stale 照样恢复，跟着它走了的电脑要重新加入"],
  still_there: ["18dd7a6c", "中枢还在，在 {origins}：不用恢复"],
  move_it: [
    "a6e743c6",
    "要搬到这台来：在那边执行 batolin hub handover <this device>，什么都不会丢",
  ],
  rekey_it: [
    "c075b986",
    "是你的，而别人可能拿到了它的备份：在管理员的一台电脑上执行 batolin hub rekey",
  ],
  if_taken: ["b0151ac4", "它在别人手里：带 --old-hub-taken"],
  not_seen_now: ["7e24624c", "现在没有找到原来的中枢，它可能还会回来。它在跑的时候："],
  seen_now: ["17b86967", "中枢还在，在 {origins}。它在跑的时候："],
  stays_with_it: [
    "7e01daa1",
    "- 连着它的电脑留在它那里，不会自己到你的这边来；这期间发的消息，那边读得到",
  ],
  bring_each: [
    "46c66fce",
    "- 你的中枢跑起来以后，在每一台上执行 batolin device join --lan <address of yours> --rejoin，在这里批准。24 小时内有效，最后会列出是哪几台",
  ],
  lost_revoked: ["b0596ce6", "- 它原来所在的电脑（{device}）会先吊销，再启动你的"],
  stop_own: [
    "5cb36843",
    "{device} 上原来的中枢要你自己停，不然那台一开机它又会跑：在那台上执行 batolin hub stop，再让它像别的电脑一样加入",
  ],
  if_still_yours: [
    "5dd245d0",
    "它还在你手里的话，不要恢复：移交（batolin hub handover），或者换证书（batolin hub rekey）。",
  ],

  back: ["08b20547", "中枢恢复好了，就在这台电脑上：{address}，端口 {port}，纪元号 {epoch}"],
  its_code: ["5193c3c8", "它的证书核对码：{code}（以后再看：batolin hub status）"],
  done_before: ["ec9512e7", "启动之前做完的："],
  put_aside: ["e7c99cf9", "这里原来的中枢挪到了 {path}"],
  old_key: ["8d3cfd0e", "{path} 里还有原来的私钥：确定不要了，自己删掉"],
  name_kept: ["82ccb683", "lan:{name} 这个名字不会再给别人"],
  no_lines: [
    "0f911ff6",
    "这台电脑还没有参加哪条 line。要参加：batolin device lines add <line>。你的有：{names}",
  ],
  no_lines_more: [
    "4cf4c989",
    "这台电脑还没有参加哪条 line。要参加：batolin device lines add <line>。你的有：{names}，还有 {count} 条",
  ],
  yet_to_come: [
    "289b7f19",
    "还没过来的：{names}。30 天内，它们开着、在网络里找得到，就会自己跟过来，会先花 10 分钟找原来的中枢，所以不是马上。想马上跟：在那台上执行 batolin device connect，比对上面的核对码。",
  ],
  connected_elsewhere: [
    "5a48aa95",
    "连着另一个中枢的不会过来，它发的消息那边读得到。它们 24 小时内可以直接重新加入，不用先执行下面两条里的第一条。",
  ],
  one_that_does_not: [
    "eaa56e46",
    "没有跟过来的：先在这里执行 batolin device rejoin <device>，再在那台上执行 batolin device join --lan {address} --rejoin。",
  ],
  not_yet_done: ["29b8aecc", "还没有做的：{what}"],
  backup_again: [
    "0adce89f",
    "从以前的备份恢复出来的中枢，你的电脑都不认了。现在就再备份一次：batolin hub backup <file>",
  ],
  not_started: ["5003c538", "中枢恢复好了，但是没有起来：{why}。要启动它：batolin hub start"],

  started_as_is: [
    "31a47887",
    "这台电脑上已经从这份备份恢复过，只是现在没有在跑：照现在的样子启动它，之后的改动都在。要从备份重新做一个：带 --stale",
  ],
  others_follow: [
    "a7a802cf",
    "别的电脑在恢复之后 30 天内，开着、在网络里找得到它，就会自己跟过来。没有跟过来的：先在这里执行 batolin device rejoin <device>，再在那台上执行 batolin device join --lan <address> --rejoin",
  ],
  one_not_done: [
    "e69db0fb",
    "这台电脑上已经从这份备份恢复过，而这一样在里面还没有做：{what}。什么都没有变",
  ],
  more_not_done: [
    "eb3b09fe",
    "这台电脑上已经从这份备份恢复过，而这几样在里面还没有做：{what}。什么都没有变",
  ],
  device_revoked: ["6289ef9a", "吊销电脑 {name}"],
  account_removed: ["d826a6ef", "删掉账号 lan:{name}"],
  name_kept_from: ["7ed00bd3", "不再把名字 lan:{name} 给别人"],
  listening_on: ["1dd13f97", "听 {address}"],
  without: ["59586191", "要照现在的样子启动：去掉 {options} 再执行一次"],
  once_it_runs: ["1affbeb2", "跑起来以后：{commands}"],
  listen_there: ["3263dfb5", "要让它听那里：batolin hub start --listen {address}"],
  once_more: ["869bf184", "要从备份重新做一个（之后的改动都会没有）：带 --stale"],

  own_hub: ["817ebfe4", "那就是这台电脑自己的中枢"],
  own_hub_start: ["1151cd29", "要启动它：batolin hub start"],
  was_revoked: ["0b8c3526", "在备份里，这台电脑已经吊销了"],
  reset_key: ["0450b72b", "先执行 batolin device reset-key，再执行一次这条命令：它会重新登记"],
  collaborators: ["397baf20", "这台电脑是别的参加的人的，中枢只能在管理员的电脑上"],
  administrators: ["49f6a315", "换到管理员的一台电脑上，或者还不在这个网络里的电脑上恢复"],
  taken_back: ["13ba9cc5", "从这里移交走的中枢还在收回"],
  taken_back_see: ["239f0fe2", "到了哪一步，看 batolin hub status"],
  hub_runs: ["c31af962", "这台电脑上有中枢在跑：什么都没有变"],
  hub_runs_stop: [
    "a66cecbf",
    "先执行 batolin hub stop。要搬一个在跑的中枢，用移交：batolin hub handover <device>，什么都不会丢",
  ],
  other_network: ["7122c218", "这台电脑上有另一个网络（{id}）的中枢"],
  other_network_remove: ["9c12a23c", "不要它了：先执行 batolin hub remove，再执行一次这条命令"],
  handed_over: ["dbab017f", "这个网络的中枢已经移交到 {to}：它在那里，没有丢"],
  cloud_unusable: ["5b6d3de1", "cloud.json 用不了：{why}"],
  belongs_elsewhere: ["0841e8e3", "这台电脑在另一个中枢里（{origin}）"],
  belongs_where: ["6cae7f7e", "换到备份的那个网络里的电脑，或者哪个中枢都没加入的电脑上恢复"],
  later_hub: ["704c5c18", "做这份备份之后，这个网络换过中枢（纪元号 {now}，备份的是 {then}）"],
  later_backup: ["13f0a08a", "有更新的备份就用那一份"],
  only_one_left: [
    "1746e3e9",
    "只剩这一份的话：带 --stale。账号、line、规则都会回来，但是跟着后来那个中枢走的电脑都要重新加入：先在这里执行 batolin device rejoin <device>，再在那台上执行 batolin device join --lan <address> --rejoin",
  ],
  not_one: ["046c5484", "{given} 不是其中的一个：什么都没有变"],
  not_a_name: ["26dc548e", "{given} 不是账号名：什么都没有变"],
  is_admin: ["e20047f6", "lan:{name} 是管理员，不能删：什么都没有变"],
  bad_address: ["1ab9c2eb", "{why}"],
  no_such_device: ["8a1ed3ee", "--revoke {given}：备份里没有这台电脑"],
  several_devices: ["57356368", "--revoke {given}：有几台叫这个名字：写它的标识（{ids}）"],
  needs_address: ["bf11e2c3", "中枢要有别的电脑连得到的地址和端口：--listen"],
  listen_busy: ["5e7721a5", "{address} 端口 {port} 用不了（{why}）：什么都没有变"],
  another_listen: ["fe8b5d08", "用 --listen 换一个"],
  no_admin: ["300d8270", "备份里没有管理员"],
  in_place: ["76636106", "{path} 已经存在：没有动它"],
  no_terminal_said: ["a04b7836", "不在终端里：{said}"],
  no_terminal_give: ["1c91bbb5", "不在终端里：给 {option}"],
  no_terminal_computer: [
    "46265493",
    "不在终端里：用 --old-computer lost（丢了）或 --old-computer kept（还在）说明中枢原来那台电脑（{device}）怎样了",
  ],
  not_asked: [
    "6df5ccc7",
    "没有问备份之后删过哪些账号：{names} 又都有效了。删过的，用 --removed-user <name> 写明",
  ],
};

/** Says these texts in `language`. */
export const restoreWords = (language: Language) => speaker(en, zh, language);

/** Why the hub refused, as it carries it, in `language`. */
export const restoreSaysWhy = (e: RestoreError, language: Language): string =>
  (restoreWords(language) as (key: string, given: object) => string)(e.why, e.given);
