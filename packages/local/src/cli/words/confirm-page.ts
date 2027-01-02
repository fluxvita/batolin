// The words of the page a proposal is confirmed on (confirm-page.ts), and of the line said again
// before the passphrase. Which lines there are is decided there, once, for both languages.
// A Chinese page that says less than the English one has a person agree to what they were not
// told: both are reviewed, as a matter of security (decision 0054, 3).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  proposal: "Id {id} ({kind})",
  proposed: "proposed by {user}, asked for at {created}, open until {exp}",
  from_device: "on the device named:",
  joins:
    "a new device asks to join {user}; compare the check code (asked for at {created}, open until {exp})",
  rejoins:
    "a device asks to join {user} again; compare the check code (asked for at {created}, open until {exp})",
  device: "{name} (check code {code})",
  device_revoked: "{name} (check code {code}) (REVOKED)",
  not_shown: "(not shown)",
  not_written: "(not written)",
  the_owner: "the owner",
  key: "its key: {key}",
  confirm_key: "its confirm key: {key}",
  check_code: "check code: {code} (refuse if the device is not at hand)",
  device_name: "device name:",

  approve:
    "Once approved, it is a computer of yours: it can take part in every line of yours, give your sessions work and, with a passphrase of its own, change rules, invite people, and approve or revoke computers of yours. Approve only computers of your own.",
  own_name: "the name it gives itself:",
  rejoin_same:
    "a device of {user} joins again: the same device, its name, lines and confirm key kept",
  known_name: "the name it goes by:",
  on_behalf: "you approve it ON BEHALF OF {user}, whose device it is",

  handover: "hand this LAN hub over to a device of {user}",
  handover_then:
    "once it is confirmed on that device (batolin hub accept), this hub freezes, hands its state over and stops serving",
  handover_admin: "the administrator's identity goes to {user}",
  handover_until: "until then it can be withdrawn (batolin confirm --reject)",

  rekey:
    "the hub takes a new certificate, at the same address, and starts anew; what waits for a confirmation is cancelled",
  rekey_then:
    "the computers connected follow at once, the others within 30 days; with a backup made before, every computer would have to join again",
  mark_rejoin: "mark a device of {user} to join again, for 24 hours",
  mark_rejoin_then:
    "it then joins with its own keys and a check code someone of that account (or the administrator) compares",

  add_user: "add the account {account} to this LAN hub, with a pairing code for its first device",
  add_user_code: "the code is shown here once: hand it to the person yourself, by a way you trust",
  add_user_first:
    "whoever uses it first within 24 hours is that account; a code given for it before is void",
  both_account: "FIRST, the account:",
  both_invite: "AND, at the same time, the invitation:",
  never_connected:
    "a device came in by a code given before and never connected: it is let go, and may come in with the new one",
  its_check_code: "its check code: {code}",

  reset:
    "reset the confirm keys of {account}: whoever uses the code can confirm everything in {account}'s name",
  reset_ask:
    "for a person who forgot the passphrase on every computer of theirs, and asked you: ask them yourself first",
  reset_void:
    "their confirm keys are void at once; their computers send and receive as before, and confirm nothing until the code is used",
  reset_code:
    "the code is shown here once, works once, for an hour, on any of these computers of theirs:",
  reset_unknown:
    "one of these they do not know: do not confirm; have them revoke it, or ask who has it. If the whole account is in somebody else's hands: batolin hub user remove {name} instead",
  reset_told: "their computers are told at once that you did this, and on which device",

  invite: "invite {user} to the line {line}",
  invite_names: "their seats there get names that begin with {prefix}",
  invite_until: "they accept it on their own computer, until {time}",
  invite_then:
    "once they accept, you see their seats on this line, by name and state; their seats and yours still cannot write to each other",
  invite_no_device:
    "{user} has no device yet: they see the invitation once their first one has joined",
  invite_replaces:
    "it takes the place of the invitation you made at {time} (names with {prefix}), which is void then",
  invite_then_see: "once they accept, you see their seats on this line, by name and state",
  invite_open:
    "once they accept, these seats of yours and all of theirs can write to each other: {names}",
  invite_open_later: "these seats of yours and all of theirs can write to each other: {names}",
  // What a session may do with what it is sent (8.2): words the person in charge approved.
  open_note:
    "NOTE: what {user} writes there, the sessions of these seats may do, with all they are allowed to do on the computer they run on: read files, run commands. Open only seats that you would let {user} give work to",
  another_person: "another person",
  invite_seen: "they see these seats of yours, by name and state",
  invite_open_when:
    "this is opened only once you have confirmed which computer is theirs (batolin invite open {line} --to {name}); you are told when they have accepted",
  invite_unchecked:
    'nobody has checked yet that these computers are {user}\'s. ASK THEM FIRST, in person or by phone, not by batolin: does "batolin device list" on their computer show the same check code?',
  wakes:
    "such messages WAKE sessions on both sides: your sessions use your usage, theirs use theirs",
  wakes_none: "such messages do not wake a session: they come with its next turn",
  open: "let these seats of yours and all of {user}'s on the line {line} write to each other: {names}",
  open_ask:
    'ASK {user} FIRST, in person or by phone, not by batolin: does "batolin device list" on their computer show this check code?',
  code_joined: "its check code: {code}, joined at {time}",
  ask_wrong:
    "another code, or a computer they do not know: somebody else may have used their pairing code. Do not confirm, and tell this hub's administrator",
  rules_unchecked:
    'these rules let messages of {user}\'s through, and nobody has checked yet that these computers are theirs. ASK {user} FIRST, in person or by phone, not by batolin: does "batolin device list" on their computer show the same check code?',
  accept_not_once: "not at once: {user} first asks you which computer is yours, and confirms it",
  accept_open:
    "from then on these seats of {user} and all of yours can write to each other: {names}",
  accept_wakes: "such messages WAKE your sessions, which uses your usage",
  accept_no_wake: "such messages do not wake your sessions: they come with the next turn",
  accept_more: "{user} can open more later, WITHOUT ASKING YOU AGAIN",
  accept_note:
    "NOTE: what is written to your seats there, by {user} or by others {user} opens to them, your sessions may do, with all they are allowed to do on your computer: read files, run commands. Have only sessions there that you would let {user} give work to",

  uninvite: "take back the invitation of {user} to the line {line}: they cannot accept it any more",
  accept: "accept the invitation of {user} to the line {line}",
  accept_names: "your seats there get names that begin with {prefix}",
  accept_seen:
    "{user} sees your account's name, and your seats there with their state; of other people's seats you see only those opened between them and yours, by name and state",
  accept_later:
    "nobody's seats and yours can write to each other yet. {user} can allow that later, and let such messages wake your sessions, WITHOUT ASKING YOU AGAIN",
  off_line: "take {user} off the line {line}; {user} is told, not asked",
  // From a hub of 0.4.1, which tells nobody of it, nor whose line it is.
  off_line_untold: "take {user} off the line {line}; {user} is not asked",
  off_seats:
    "their computers take part in it no more, and these seats of theirs go from it: {names}",
  off_no_seats: "their computers take part in it no more; they have no seat on it",
  off_sources: "these sources of theirs go from it: {names}",
  off_rules: "what the line's rules give them, and what was opened to them, is taken out",
  off_messages:
    "messages between them and others on the line that are not delivered yet are dropped; what was delivered to their computers stays there, and cannot be taken back",
  off_stays: "what is on their computers stays there, and their sessions go on",
  off_back: "to have them back, invite them again",
  leave_line: "leave the line {line} of {user}, with all your computers",
  leave_line_only: "leave the line {line}, with all your computers",
  leave_seats: "these seats of yours are on it no more: {names}",
  leave_sources: "these sources of yours are on it no more: {names}",
  leave_stays:
    "on your computers they stay, with their messages, on a line {line} of each computer's own; their sessions go on",
  leave_messages:
    "messages between you and others on the line that are not delivered yet are dropped",
  leave_back: "to come back you need a new invitation",
  leave_told: "{user} is told. To come back you need a new invitation",
  accept_leave: "you can leave at any time: batolin line leave {line}",
  accept_here:
    "this computer, {device}, takes part in the line; another of yours: batolin device lines add {line}, there",
  accept_not_here:
    "the computer {device} has a line {line} of its own already, so it does NOT take part yet: its seats and messages stay as they are",

  account_goes:
    "FOR GOOD: remove the account {user} from this LAN hub. This cannot be undone, and {user} is not asked",
  account_devices: "the devices of {user}, which can no longer connect:",
  account_device: "check code {code}",
  account_stays:
    "what is on those devices already stays there, messages from others too: nothing here can take it back",
  account_lines: "THE LINES OF {user} ARE REMOVED, with the seats other people have on them:",
  line_nobody_else: "{line}: nobody else's",
  line_seats_of: "{line}: seats of {users}",
  user_devices: { one: "{user} ({n} device)", other: "{user} ({n} devices)" },
  user_no_devices: "{user} (no devices)",
  account_leaves: "{user} leaves these lines of others, and the seats there go:",
  account_left: "{line} of {user}",
  account_name_free:
    "the name {name} can be given to a new account, which gets nothing of this one",
  account_name_kept:
    "the name {name} cannot be given to an account again: computers that are off may still take a new one for this one",
  account_more:
    "whatever {user} adds before you confirm goes as well; if that takes more of what is other people's, nothing is done, and you are shown it first",
  revoke: "revoke a device, for good:",
  revoke_then:
    "its names on every line released, what the relay holds for it dropped, its token and its confirm key void",
  revoke_again: "to be used again, it joins anew",

  create_default:
    "create line {line} with the default rules (this batolin's): any device may register any seat name, seats may write to each other, no source publishes",
  create: "create line {line}; what its rules give by name:",
  create_joins: "and the device {device}, which submitted it, joins it",
  its_rules: "its rules:",
  rules_below: "(the rules below)",
  source: "the source {name} publishes to {where}; bound to {device}",
  source_unbound:
    "the source {name} publishes to {where}; bound to no device: only an inbound channel can use it",
  star: "the hub {seat}; bound to {device}",
  star_unbound: "the hub {seat}; bound to no device",
  only: "only {device} can register {names}",
  names_starting: "names starting {prefix}",
  nothing_by_name: "nothing: every name has the default rights",

  widens: "MAY GIVE MORE THAN BEFORE:",
  widens_nothing: "nothing that may give more than before",
  other_changes: "other changes:",
  not_compared: "(the rules cannot be compared: see the full texts)",
  released: "names released:",
  released_seat: "{name} (seat)",
  released_source: "{name} (source)",
  released_other: "{name} ({kind})",
  new_rules: "new rules:",
  rules_now: "rules now:",
  change: "{what}: {before} -> {after}",
  change_about: "{what}: {about}: {before} -> {after}",

  bound: "names bound to a device",
  unbound: "a binding removed",
  rebound: "a device's names changed",
  key_changed: "{key} changed",
  grant_added: "a grant added",
  grant_removed: "a grant removed",
  grant_changed: "a grant changed",
  opening_added: "an opening added",
  opening_removed: "an opening removed",
  names_removed: "names removed: any name may be used",
  names_widened: "names widened",
  names_narrowed: "names narrowed",
  limit_written: "limits.{limit} written at its effective value",
  limit_removed: "limits.{limit} removed: back to {initial}",
  limit_raised: "limits.{limit} raised",
  limit_lowered: "limits.{limit} lowered",
  subscriptions_changed: "static subscriptions changed",
  version_changed: "version changed",

  takes_part: "it takes part in exactly: {lines}",
  will_join: "will join: {lines}",
  will_leave: "will leave: {lines}",
  will_leave_names: "will leave: {lines} (its names on each are unregistered)",
  none: "(none)",

  remove:
    "REMOVE line {line}, for good: its rules, its names and what waits on the hub; this cannot be undone",
  remove_no_device: "no device of yours takes part in it",
  remove_devices:
    "your devices on it, each clearing its own seats and queues 7 days after it hears of this (at once where you ran the command):",
  remove_collaborators: "collaborators, who only leave it (nothing is cleared on their devices):",
  collaborator: {
    one: "{who}: {n} device, names starting {prefix}",
    other: "{who}: {n} devices, names starting {prefix}",
  },
  remove_name: "the line's name can be used again",

  // What a proposal does, in a line of its own: in the list of those that wait, before the
  // passphrase, and as the title in the inbox of batolin ui.
  what_approve: "Make the computer {device} one of yours",
  what_rejoin: "Let the computer {device} of {user} join the hub again",
  what_mark_rejoin: "Let the computer {device} of {user} ask to join the hub again",
  what_handover: "Hand the hub over to the computer {device} of {user}",
  what_rekey: "Renew the hub's certificate",
  what_add_user: "Add {account} to the hub",
  what_add_user_invited: "Add {account} to the hub, and invite them to the line {line}",
  what_admit: "Let {name} in, on the line {line}",
  what_reset: "Give {account} a code to set a new passphrase with",
  what_remove_user: "Remove the account {account}, for good",
  what_invite: "Invite {user} to the line {line}",
  what_open: "Let seats of yours and of {user} write to each other on the line {line}",
  what_accept: "Take part in the line {line} of {user}",
  what_uninvite: "Take back the invitation of {user} to the line {line}",
  what_off_line: "Take {user} off the line {line}",
  what_leave: "Leave the line {line}",
  what_revoke: "Revoke the computer {device}: it cannot connect any more",
  what_create: "Put the line {line} on the hub",
  what_rules: "Change the rules of the line {line}",
  what_device_lines: "Change which lines the computer {device} takes part in",
  what_remove_line: "Remove the line {line}, for good",
  what_unknown:
    "Something this version of batolin does not know ({kind}): do not confirm it; upgrade and look again",
  asked_on: "asked for on {device}, open until {time}",
  open_until: "open until {time}",

  summary_widens_nothing: "{what}: nothing that may give more than before",
  summary_widens: {
    one: "{what}: {n} change that MAY GIVE MORE THAN BEFORE",
    other: "{what}: {n} changes that MAY GIVE MORE THAN BEFORE",
  },
  summary_not_compared: "{what}: the rules cannot be compared",
} as const;

export const zh: Chinese<typeof en> = {
  proposal: ["770fb8d6", "编号 {id}（{kind}）"],
  proposed: ["4e758b93", "{user} 在 {created} 提出，{exp} 之前有效"],
  from_device: ["6a68f04b", "提出它的电脑："],
  joins: [
    "5d2ebb42",
    "一台新电脑要加入 {user} 的账号，先比对下面的核对码（{created} 提出，{exp} 之前有效）",
  ],
  rejoins: [
    "ed755732",
    "一台电脑要重新加入 {user} 的账号，先比对下面的核对码（{created} 提出，{exp} 之前有效）",
  ],
  device: ["06f57b76", "{name}（核对码 {code}）"],
  device_revoked: ["3440c6e0", "{name}（核对码 {code}）（已吊销）"],
  not_shown: ["e7d6147d", "（没有给出名字）"],
  not_written: ["d93bc64a", "（没有写）"],
  the_owner: ["60d70758", "所有者"],
  key: ["48254344", "它的密钥：{key}"],
  confirm_key: ["1894b796", "它的确认密钥：{key}"],
  check_code: ["03ef4ac1", "核对码：{code}（那台电脑不在手边，就不要批准）"],
  device_name: ["fdf473ca", "电脑的名字："],

  approve: [
    "b63652b9",
    "批准之后，它就是你的电脑：能参加你的每一条 line，给你的会话派活，还能用它自己的口令改规则、请人、再批准或去掉你的电脑。只批你自己的电脑。",
  ],
  own_name: ["274858cb", "它给自己起的名字："],
  rejoin_same: [
    "79581a1e",
    "{user} 的电脑重新加入：还是原来那台，名字、参加的 line 和确认密钥都不变",
  ],
  known_name: ["1e0bee6a", "它现在的名字："],
  on_behalf: ["14c261de", "替别人批准：这台电脑是 {user} 的，你在替 {user} 批准"],

  handover: ["9bcebccd", "把这个局域网中枢移交给 {user} 的一台电脑"],
  handover_then: [
    "6917da1b",
    "那台电脑上也确认之后（batolin hub accept），这个中枢先冻结（不再收改动），把数据交过去，然后停止服务",
  ],
  handover_admin: ["f6e9f414", "管理员换成 {user}"],
  handover_until: ["169cc25a", "在那之前可以撤回（batolin confirm --reject）"],

  rekey: ["923a4f2e", "中枢换一张新证书，地址不变，然后重新启动；还在等确认的提案全部作废"],
  rekey_then: [
    "7fc4b93e",
    "连着的电脑马上跟过去，其余的 30 天内跟过去；这之前做的备份，以后再用它恢复，每台电脑都要重新加入",
  ],
  mark_rejoin: ["8995bba8", "允许 {user} 的一台电脑在 24 小时内重新加入"],
  mark_rejoin_then: ["bd38695d", "它用自己原来的密钥加入，由这个账号的人（或管理员）比对核对码"],

  add_user: ["9aaab963", "在这个局域网中枢上添加账号 {account}，并生成配对码，给它的第一台电脑用"],
  add_user_code: ["7cc69169", "配对码只在这里显示一次：用你信得过的办法亲自交给对方"],
  add_user_first: ["dfb9aae3", "24 小时内谁先用它，谁就是这个账号；以前给它的配对码作废"],
  both_account: ["7e635bd0", "一是账号："],
  both_invite: ["7baa3580", "二是同时发出的邀请："],
  never_connected: [
    "37c50239",
    "有一台电脑用以前的配对码加入过，但从没连上过：它的登记会去掉，可以用新的配对码再加入",
  ],
  its_check_code: ["55f8c908", "它的核对码：{code}"],

  reset: [
    "cba9bf18",
    "重设 {account} 的确认密钥：谁用了重设码，谁就能以 {account} 的名义确认任何事",
  ],
  reset_ask: ["1c07614c", "给这样的人用：在自己每台电脑上都忘了口令，来找你帮忙。先亲自问过本人"],
  reset_void: [
    "5e8df823",
    "对方的确认密钥马上全部作废；那些电脑照常收发消息，但是用掉重设码之前，什么都确认不了",
  ],
  reset_code: [
    "08e4156c",
    "重设码只在这里显示一次，一小时内有效，只能用一次，在对方的下面任何一台电脑上都能用：",
  ],
  reset_unknown: [
    "843d6db1",
    "其中有对方不认识的，就不要确认：让对方先吊销它，或者问清楚它在谁手里。要是整个账号都在别人手里：改用 batolin hub user remove {name}",
  ],
  reset_told: ["bfe224b4", "对方的电脑会马上收到通知：是你做的，在哪台电脑上做的"],

  invite: ["5c7ea12e", "邀请 {user} 参加 line {line}"],
  invite_names: ["4d146be7", "对方在那里的席位，名字以 {prefix} 开头"],
  invite_until: ["07a9a36d", "对方在自己的电脑上接受，{time} 之前有效"],
  invite_then: [
    "126034f3",
    "对方接受之后，你看得到对方在这条 line 上的席位：名字和状态；对方的席位和你的仍然不能互相发消息",
  ],
  invite_no_device: ["ade43653", "{user} 还没有电脑：第一台加入之后，就看得到这份邀请"],
  invite_replaces: [
    "223d4191",
    "它顶替你在 {time} 发的那份邀请（名字以 {prefix} 开头），那份随即作废",
  ],
  invite_then_see: ["487a39af", "对方接受之后，你看得到对方在这条 line 上的席位：名字和状态"],
  invite_open: ["870f0e01", "对方接受之后，你的这些席位和对方的所有席位可以互相发消息：{names}"],
  invite_open_later: ["21cca2a2", "你的这些席位和对方的所有席位可以互相发消息：{names}"],
  invite_seen: ["24a9d486", "对方看得到你的这些席位：名字和状态"],
  invite_open_when: [
    "3b6c9da4",
    "要等你确认了哪台电脑是对方的，才会放开（batolin invite open {line} --to {name}）；对方接受时会通知你",
  ],
  invite_unchecked: [
    "4347b555",
    '注意：还没有人核对过这些电脑是不是 {user} 的。先当面或打电话问本人，不要用 batolin 问：在对方的电脑上执行 "batolin device list"，显示的核对码是不是一样？',
  ],
  wakes: ["86054fd0", "这些消息会叫醒两边的会话：你的会话花你的额度，对方的花对方的"],
  wakes_none: ["82ca780c", "这些消息不会叫醒会话：等会话下一轮时才送到"],
  open_note: [
    "daf19d79",
    "注意：{user} 写来的话，这些席位的会话可能照着做，读文件、执行命令，会话在它所在的那台电脑上能做的都算。只放开你愿意让对方使唤的席位",
  ],
  another_person: ["aaf44329", "别人"],
  open: ["49d70f18", "让你的这些席位和 {user} 在 line {line} 上的所有席位互相发消息：{names}"],
  open_ask: [
    "f8d09de1",
    '注意：先当面或打电话问 {user}，不要用 batolin 问：在对方的电脑上执行 "batolin device list"，显示的是不是这个核对码？',
  ],
  code_joined: ["b4fb2a7f", "它的核对码：{code}，{time} 加入"],
  ask_wrong: [
    "b00e80db",
    "核对码不一样，或者有对方不认识的电脑：可能是别人用了给对方的配对码。不要确认，并告诉这个中枢的管理员",
  ],
  rules_unchecked: [
    "391d2d8b",
    '注意：这份规则会放 {user} 的消息进来，而还没有人核对过这些电脑是不是 {user} 的。先当面或打电话问本人，不要用 batolin 问：在对方的电脑上执行 "batolin device list"，显示的核对码是不是一样？',
  ],
  accept_not_once: ["0f7590a6", "不是马上就通：{user} 要先问你哪台电脑是你的，再确认"],
  accept_open: ["aa36c2a8", "从那以后，{user} 的这些席位和你的所有席位可以互相发消息：{names}"],
  accept_wakes: ["e926a30b", "这些消息会叫醒你的会话，花你的额度"],
  accept_no_wake: ["2b88958e", "这些消息不会叫醒你的会话：等下一轮时才送到"],
  accept_note: [
    "78b4e356",
    "注意：{user}，还有 {user} 以后放开给你的别人，写给你在那里的席位的话，你的会话可能照着做，读文件、执行命令，它在你电脑上能做的都算。只让你愿意给对方使唤的会话到那里当席位",
  ],
  accept_more: ["f55cee6e", "注意：以后 {user} 可以放开更多，不会再问你"],

  uninvite: ["04827fd3", "收回给 {user} 的邀请（line {line}）：对方不能再接受"],
  accept: ["c66c5973", "接受 {user} 的邀请，参加 line {line}"],
  accept_names: ["a452b0bb", "你在那里的席位，名字以 {prefix} 开头"],
  accept_seen: [
    "790abb9f",
    "{user} 看得到你的账号名，和你在那里的席位及其状态；别人的席位，你只看得到和你的席位之间放开了的那些：名字和状态",
  ],
  accept_later: [
    "3211e17c",
    "现在，任何人的席位都不能和你的互相发消息。注意：以后 {user} 可以放开，也可以让这些消息叫醒你的会话，不会再问你",
  ],
  off_line: ["09f525b9", "把 {user} 从 line {line} 上移除：会通知对方，不会先问"],
  off_line_untold: ["695bb63c", "把 {user} 从 line {line} 上移除：不会先问对方"],
  off_seats: ["ea11d532", "对方的电脑都退出这条 line，对方的这些席位从上面去掉：{names}"],
  off_no_seats: ["eb385a1a", "对方的电脑都退出这条 line；对方在上面没有席位"],
  off_sources: ["f440d5aa", "对方的这些来源也从上面去掉：{names}"],
  off_rules: ["1d1f6392", "规则里给对方的权限和放开的席位，一并去掉"],
  off_messages: [
    "c309460a",
    "对方和这条 line 上别人之间还没送到的消息丢掉；已经送到对方电脑上的留在那里，收不回",
  ],
  off_stays: ["470eb5c3", "对方电脑上的东西都留在那里，会话不断"],
  off_back: ["00d855eb", "以后要对方回来，得重新邀请"],
  leave_line: ["0d89e6fa", "退出 {user} 的 line {line}，你的电脑全部退出"],
  leave_line_only: ["69da9f7f", "退出 line {line}，你的电脑全部退出"],
  leave_seats: ["f6c3eacf", "你的这些席位不再在那条 line 上：{names}"],
  leave_sources: ["8a639a48", "你的这些来源不再在那条 line 上：{names}"],
  leave_stays: [
    "56fda6d5",
    "它们和消息都留在你的电脑上，在各台电脑自己的 line {line} 里；会话不断",
  ],
  leave_messages: ["461d32d1", "你和这条 line 上别人之间还没送到的消息丢掉"],
  leave_back: ["adda5325", "要再回来，得有新的邀请"],
  leave_told: ["76422b44", "会通知 {user}。要再回来，得有新的邀请"],
  accept_leave: ["66e1e8d7", "你随时可以退出：batolin line leave {line}"],
  accept_here: [
    "cde487b6",
    "这台电脑 {device} 会参加这条 line；要让你的另一台也参加，在那台上执行 batolin device lines add {line}",
  ],
  accept_not_here: [
    "ee851447",
    "电脑 {device} 上已经有一条自己的 line {line}，所以它先不参加：席位和消息都不变",
  ],

  account_goes: ["bf48e3cf", "撤不回：从这个局域网中枢上永久删掉账号 {user}，也不会先问对方"],
  account_devices: ["f38fcc1e", "{user} 的电脑，以后都连不上了："],
  account_device: ["63f6f8d5", "核对码 {code}"],
  account_stays: [
    "2446a6ed",
    "已经在那些电脑上的东西会留在那里，别人发来的消息也是：在这里收不回来",
  ],
  account_lines: ["b2c8cc86", "注意：{user} 的 line 全部删除，别人在上面的席位也一起删除："],
  line_nobody_else: ["4e6e218f", "{line}：没有别人的席位"],
  line_seats_of: ["25db19c1", "{line}：有这些人的席位：{users}"],
  user_devices: ["2106c9aa", "{user}（{n} 台电脑）"],
  user_no_devices: ["b5c0544c", "{user}（没有电脑）"],
  account_leaves: ["d5ab644b", "{user} 退出别人的这些 line，在上面的席位也删除："],
  account_left: ["afd33f9a", "{line}，属于 {user}"],
  account_name_free: [
    "a8e94ef2",
    "名字 {name} 以后可以给新的账号用，新账号得不到这个账号的任何东西",
  ],
  account_name_kept: [
    "589bfbaa",
    "名字 {name} 以后不能再给任何账号用：现在关着的电脑可能会把新账号当成这一个",
  ],
  account_more: [
    "34d72968",
    "你确认之前 {user} 又加的东西也会一起删除。要是会因此多删别人的东西，就什么都不做，先给你看",
  ],
  revoke: ["7a6e5ddb", "撤不回，吊销一台电脑："],
  revoke_then: [
    "4a90c683",
    "它在每条 line 上的名字都放掉，中枢上等着送给它的消息丢掉，它的凭证和确认密钥作废",
  ],
  revoke_again: ["9de870f4", "要再用这台电脑，得重新加入"],

  create_default: [
    "1c4a74ec",
    "建立 line {line}，用默认规则（这一版 batolin 的）：任何电脑都可以登记任何席位名，席位之间可以互相发消息，外部来源不能发布",
  ],
  create: ["eebe29f3", "建立 line {line}；它的规则按名字给出的权限："],
  create_joins: ["028638dd", "提交它的电脑 {device} 同时参加这条 line"],
  its_rules: ["3d2afd6b", "它的规则："],
  rules_below: ["922b31a2", "（见下面的规则）"],
  source: ["0b80f1eb", "来源 {name} 可以发布到 {where}；绑定到 {device}"],
  source_unbound: ["9bbf4fc2", "来源 {name} 可以发布到 {where}；没有绑定电脑：只有入站通道能用它"],
  star: ["1ba63efa", "中心席位 {seat}；绑定到 {device}"],
  star_unbound: ["2de45a2d", "中心席位 {seat}；没有绑定电脑"],
  only: ["73ff970b", "只有 {device} 能登记 {names}"],
  names_starting: ["34e2020c", "以 {prefix} 开头的名字"],
  nothing_by_name: ["d1e24fc5", "没有：每个名字都是默认的权限"],

  widens: ["e74fe71e", "可能比以前给出更多权限："],
  widens_nothing: ["957c31c7", "没有哪处可能给出更多权限"],
  other_changes: ["6fd4ea23", "其他改动："],
  not_compared: ["f0b56f7b", "（两份规则没法比较：请看下面的全文）"],
  released: ["dc628807", "放掉的名字："],
  released_seat: ["01fcf929", "{name}（席位）"],
  released_source: ["edf314e0", "{name}（来源）"],
  released_other: ["b034cd5a", "{name}（{kind}）"],
  new_rules: ["597f80c0", "新的规则："],
  rules_now: ["c54cafd7", "现在的规则："],
  change: ["a0213309", "{what}：{before} -> {after}"],
  change_about: ["f86d2290", "{what}：{about}：{before} -> {after}"],

  bound: ["3644fdc3", "把名字绑定到一台电脑"],
  unbound: ["a487589c", "去掉一处绑定"],
  rebound: ["1576c622", "一台电脑绑定的名字变了"],
  key_changed: ["1c541bab", "{key} 变了"],
  grant_added: ["419075de", "增加一项授权"],
  grant_removed: ["6acda4b1", "去掉一项授权"],
  grant_changed: ["a1c455ee", "改动一项授权"],
  opening_added: ["4bffeaf9", "增加一处放开"],
  opening_removed: ["8409a9ef", "去掉一处放开"],
  names_removed: ["8669ecc8", "去掉了 names：任何名字都可以用"],
  names_widened: ["a4cfa23c", "names 放宽"],
  names_narrowed: ["76f63911", "names 收窄"],
  limit_written: ["83010f2f", "写明 limits.{limit}，值和现在生效的一样"],
  limit_removed: ["c10559b8", "去掉 limits.{limit}：回到 {initial}"],
  limit_raised: ["44e28535", "limits.{limit} 调高"],
  limit_lowered: ["6b19aa5f", "limits.{limit} 调低"],
  subscriptions_changed: ["a44af533", "静态订阅变了"],
  version_changed: ["dd92b027", "version 变了"],

  takes_part: ["e2f4d783", "改完以后它参加的 line 只有：{lines}"],
  will_join: ["6dd782ba", "新参加：{lines}"],
  will_leave: ["f77d3adc", "退出：{lines}"],
  will_leave_names: ["d10ba691", "退出：{lines}（它在这些 line 上的名字会注销）"],
  none: ["552e4230", "（没有）"],

  remove: ["b37e07cd", "撤不回：删除 line {line}，连同它的规则、名字和中枢上还没送到的消息"],
  remove_no_device: ["3f6caa3a", "你没有电脑参加它"],
  remove_devices: [
    "83a02ab4",
    "你参加这条 line 的电脑，每台在得知之后 7 天清掉自己的席位和排队的消息（执行命令的这台立刻清）：",
  ],
  remove_collaborators: ["4cee6ced", "协作者只是退出，他们电脑上的东西不清："],
  collaborator: ["a0625e51", "{who}：{n} 台电脑，名字以 {prefix} 开头"],
  remove_name: ["e442dea2", "这条 line 的名字以后可以再用"],

  what_approve: ["beef3da7", "让电脑 {device} 成为你的电脑"],
  what_rejoin: ["55cd2fa1", "让 {user} 的电脑 {device} 重新加入中枢"],
  what_mark_rejoin: ["110f3178", "允许 {user} 的电脑 {device} 重新申请加入中枢"],
  what_handover: ["806db8d5", "把中枢移交给 {user} 的电脑 {device}"],
  what_rekey: ["44dc4aa2", "更换中枢的证书"],
  what_add_user: ["fdb001f7", "在中枢上添加 {account}"],
  what_add_user_invited: ["412c6d75", "在中枢上添加 {account}，并邀请 TA 参加 line {line}"],
  what_admit: ["6dbc6799", "让 {name} 进来，参加 line {line}"],
  what_reset: ["90cf97a0", "给 {account} 一个重设码，用来设新口令"],
  what_remove_user: ["049972a4", "删除账号 {account}，撤不回"],
  what_invite: ["e00fe1b4", "邀请 {user} 参加 line {line}"],
  what_open: ["09377e77", "让你的席位和 {user} 的席位在 line {line} 上互相发消息"],
  what_accept: ["089f9716", "参加 {user} 的 line {line}"],
  what_uninvite: ["aa89bdbc", "收回对 {user} 的邀请（line {line}）"],
  what_off_line: ["0fac5895", "让 {user} 不再参加 line {line}"],
  what_leave: ["5b0c0d97", "退出 line {line}"],
  what_revoke: ["596e9d72", "去掉电脑 {device}，它再也连不上"],
  what_create: ["cacb21d9", "把 line {line} 放到中枢上"],
  what_rules: ["2be5ffac", "修改 line {line} 的规则"],
  what_device_lines: ["bb20c70a", "修改电脑 {device} 参加哪些 line"],
  what_remove_line: ["6798a003", "删除 line {line}，撤不回"],
  what_unknown: [
    "6043f14d",
    "这个版本的 batolin 不认识的一件事（{kind}）：先不要确认，升级以后再看",
  ],
  asked_on: ["fb5ed304", "在电脑 {device} 上提出，{time} 前有效"],
  open_until: ["a134b051", "{time} 前有效"],
  summary_widens_nothing: ["495e8a54", "{what}：没有哪处可能给出更多权限"],
  summary_widens: ["23181929", "{what}：有 {n} 处可能比以前给出更多权限"],
  summary_not_compared: ["dfa62f06", "{what}：两份规则没法比较"],
};

export const pageWords = (language: Language) => speaker(en, zh, language);
export type PageWords = ReturnType<typeof pageWords>;
