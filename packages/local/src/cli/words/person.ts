// What the commands about other people on a LAN hub say of themselves (0053): hub user add, ls,
// reset and remove, and invite. The pages they confirm are in confirm-page.ts, the codes they give
// in confirm.ts, what whoever is invited reads in invited.ts.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_account: "takes the account's name",
  account_form: 'an account\'s name is 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first',
  one_line: "takes one line",
  a_line: "takes a line name",
  no_arguments: "takes no arguments",
  no_terminal: "not in a terminal: the code is shown to who confirms, so give --passphrase-file",
  submitted: "submitted: {id}",
  key_with_local: "--key goes with --local",
  key_names: "--key names the reset file batolin device confirm-key reset --local wrote",

  old_add:
    "the batolin on the hub's computer cannot add an account yet: upgrade it there. Nothing was done, and no account was added",
  old_both:
    "the batolin on the hub's computer cannot do both at once: upgrade it there. Nothing was done, and no account was added",
  old_reset:
    "the batolin on the hub's computer cannot give a reset code yet: upgrade it there. Nothing was done",
  old_remove:
    "the batolin on the hub's computer cannot remove an account yet: upgrade it there. Nothing was removed",
  old_list: "the batolin on the hub's computer cannot list its accounts yet: upgrade it there",
  old_invites: "the batolin on the hub's computer does not take invitations yet: upgrade it there",

  undone: "{why}. Nothing was done, and no account was added",
  not_done: "not done ({why}); nothing was changed",
  account_state: "the account {name}: {state}",
  account_rejected: "the account {name}: rejected",
  lost_add:
    "the account may have been added, but its pairing code did not arrive: batolin hub user add {name} gives a new one",
  lost_both:
    "the account may have been added, and invited to {line}, but its pairing code did not arrive: batolin hub user add {name} gives a new one",
  lost_reset:
    "the account may have been reset, but its code did not arrive: batolin hub user reset {name} gives a new one",
  // Each of the three is followed by what to do, below: what is lost by it first (#1246).
  in_use: {
    one: "{account} is in use already, on {n} computer. Another computer of theirs joins with the check code, approved on that one. If that computer is not left to them, or somebody else used the pairing code, the account can be removed. {remove}",
    other:
      "{account} is in use already, on {n} computers. Another computer of theirs joins with the check code, approved on one of those. If none of those is left to them, or somebody else used the pairing code, the account can be removed. {remove}",
  },
  in_use_none:
    "{account} was in use and has no computer left, so it gets no new pairing code. {remove}",
  remove_owner:
    "Removing the account deletes the lines it owns ({lines}), with other people's seats on them, takes it off other people's lines, whose owners then have to invite the new one, and cannot be undone: batolin hub user remove {name}, then batolin hub user add with another name, as this one cannot be used again. To keep those lines, remove nothing, and only add them under another name: others go on using the lines, but nobody can manage them any more, and the new account cannot get into them",
  remove_plain:
    "Removing the account takes it off other people's lines, whose owners then have to invite the new one, and cannot be undone: batolin hub user remove {name}, then batolin hub user add {name}, or another name if this one cannot be used any more",
  // A hub before 0.7.3 does not say which lines.
  remove_unknown:
    "Removing the account deletes the lines it owns, if any, with other people's seats on them, takes it off other people's lines, whose owners then have to invite the new one, and cannot be undone: batolin hub user remove {name}, then batolin hub user add {name}, or another name if this one cannot be used any more. To keep such lines, remove nothing, and only add them under another name: others go on using the lines, but nobody can manage them any more, and the new account cannot get into them",
  // The hub's own refusals, by the word for each it gives beside its English (`why`).
  add_admin: "lan:{name} is this hub's administrator",
  add_kept:
    'the name "{name}" belonged to an account that owned a line or was let into somebody\'s rules: computers that are off may still take a new one for it. Choose another name',
  add_let_through:
    "lan:{name} is let through in the rules of: {lines}. A new code would let whoever uses it reach seats there. The owner of each line takes lan:{name} out of its rules first, and lets them in again once they are back",
  admin_adds: "only the administrator adds accounts",
  admin_removes: "only the administrator removes accounts",
  admin_resets: "only the administrator resets an account",
  remove_none:
    "there is no account lan:{name} on this hub: batolin hub user ls shows those there are",
  remove_admin:
    "lan:{name} is this hub's administrator: hand the hub over to somebody else first (batolin hub handover <device>)",
  remove_hub_there:
    "the hub runs on a computer of lan:{name}: hand it over first (batolin hub handover <device>)",
  reset_none: "there is no account lan:{name}",
  reset_admin:
    "you are the administrator: with a passphrase you know on one device, revoke the other device and have it join again; with none, reset on the hub's machine (batolin hub user reset <name> --local)",
  reset_no_device: "lan:{name} has no computer left to use a code on. {remove}",
  with_line: "--prefix, --expires, --open and --wake are about an invitation: they go with --line",
  line_form: "--line is a line's name",
  still_invited: "Their invitation to {line} is still there, until {time}.",
  not_here:
    "this computer does not take part in {line}: nothing was done. Run this on one that does, or: batolin device lines add {line}",
  not_yours:
    "{line} is not yours, so you cannot invite to it: nothing was done, and no account was added. Add the account alone (batolin hub user add {name}); the line's owner invites them",

  administrator: "administrator",
  devices: { one: "{n} device", other: "{n} devices" },
  code_unused: "pairing code not used yet, until {time}",

  no_hub: "no hub runs on this machine: start it first (batolin hub start), then run this again",
  reset_local:
    "{name}'s confirm keys are revoked; the new one is registered for the device {device}.",
  reset_local_now:
    "That device confirms with its new passphrase now. The administrator's other devices confirm",
  reset_local_others: "nothing until they are revoked and join again (batolin device join --lan).",

  lost_remove:
    "the account lan:{name} may be removed, but the hub's answer did not arrive: batolin hub user ls shows whether it is there still",
  not_removed: "nothing was removed: {why}",
  more_would_go:
    "more of what is other people's would go with lan:{name} than the page showed. Run it again to see it",
  no_such_account: "there is no account lan:{name} on this hub any more",
  name_kept_now:
    'the name "{name}" can no longer be given to an account again, which the page did not say. Run it again to see it',
  removed: "removed the account {account}: {devices}, {its}, and {others}.",
  no_devices: "no devices",
  no_own_lines: "no lines of its own",
  own_lines: { one: "{n} line of its own ({lines})", other: "{n} lines of its own ({lines})" },
  no_others_lines: "on no line of others",
  others_lines: {
    one: "its seats on {n} line of others ({lines})",
    other: "its seats on {n} lines of others ({lines})",
  },
  told_people: "Told of it: the people whose seats went",
  told_owners: {
    one: "Told of it: the owner of {lines}",
    other: "Told of it: the owners of {lines}",
  },
  told_both: {
    one: "Told of it: the people whose seats went, and the owner of {lines}",
    other: "Told of it: the people whose seats went, and the owners of {lines}",
  },
  added_since: "since the page was shown {account} had added {more}: removed too",
  and: "{one} and {two}",
  its_line: 'the line "{line}", with nobody else\'s seats on it',
  its_part: 'its part in the line "{line}"',

  to_required: "--to is required: the name of the person's account on this LAN hub",
  to_not_bind: "on a LAN hub, --to <name> says who it is for, not --bind",
  wake_with_open: "--wake goes with --open",
  open_form: "--open is a seat of yours, or the beginning of some and *: api, 'qa-*'",
  prefix_form: "--prefix is what their seats' names begin with ([a-z0-9_-]+)",
  no_account:
    "there is no account lan:{name} on this hub: its administrator adds it first (batolin hub user add {name})",
  prefix_taken: 'names that begin with "{prefix}" are taken on {line}: give another with --prefix',
  invited:
    "invited lan:{name} to {line}. They see it on their computers, and accept it with: batolin invite accept {line}",
  told_shut: "You are told when they do. Their seats and yours cannot write to each other yet.",
  told_then_ask:
    "You are told when they do. Then ask them whether that computer is theirs, and confirm it: until you have, no message passes.",
  told_open:
    "Once they accept, your seats {seats} and theirs can write to each other. You are told when they do.",
  not_invited:
    "not invited: what was asked of lan:{name} for {line} changed since. batolin invite ls shows what there is",
  already_there: "not invited: lan:{name} takes part in {line} already",
  the_invitation: "the invitation",
  taking_back: "taking the invitation back",
  accepting: "accepting the invitation",
  opening: "opening the seats",
  taking_off: "taking them off the line",
  leaving: "leaving the line",
  off_done: "{user} is off the line {line}",
  left_done: "you left the line {line}",
  // Left at once (0063), and not by a proposal confirmed (left_done).
  leave_done: "You have left {line}. {owner} is told",
  leave_ask: "Leave {line}?",
  leave_all:
    "All your computers leave it, nobody there can reach your seats any more, and you are back only if {owner} invites you again. Messages between you and them that are not delivered yet are dropped. Your sessions stay, and work on your own computers as before.",
  leave_here: "For this computer alone: batolin device lines remove {line}",
  leave_yes: "not in a terminal: --yes says that you leave it",
  not_left: "Not left: nothing has changed",
  leave_old_hub:
    "the batolin on the hub's computer asks for your batolin passphrase for this, and this computer has none yet: ask the owner of {line} to take you off it",
  line_and_user: "takes a line and a person",
  user_form: "a person is given by their account, as in batolin collaborator ls",
  off_asked: "To take {user} off {line}",
  leave_asked: "To leave {line}",
  own_line: "you own {line}: its owner cannot leave it",
  not_reached_leave: "the hub cannot be reached: connect first, then leave",
  self_unknown: "who this computer's user is there is not known yet: connect first",
  self_not_listed:
    "who takes part in {line} is not up to date here yet for this computer's user: try again shortly",
  still_on: "{user} still takes part",
  still_part: "you still take part",
  what_unchanged: "{what} is not done",
  what_failed: "{what}: not done ({why}); nothing was changed",
  what_rejected: "{what}: rejected",
  none_to_take_back:
    "lan:{name} has no invitation to {line} to take back: batolin invite ls shows those there are",
  taken_back: "the invitation of lan:{name} to {line} is taken back",
  not_taken_back:
    "not taken back: that invitation of lan:{name} to {line} is not the one there is now. batolin invite ls shows what there is",

  h_line: "LINE",
  h_from: "FROM",
  h_to: "TO",
  h_names: "NAMES",
  h_until: "UNTIL",
  to_you: "to you:",
  none_to_you: "no invitation to you",
  by_you: "made by you:",
  none_by_you: "none made by you",

  which_open: "Which of your seats on {line} can write to {name}'s, and {name}'s to them?",
  which_note:
    "The session of a seat you open may do what they write to it, with all it is allowed to do. Choose only seats you would let them give work to.",
  which_typed: "{question} ({seats}; Enter alone: nothing is opened) ",
  your_seats: "these are your seats on {line}: {seats}",
  open_later: "Later: in the line's rules",
  open_none: "nothing is opened",
  open_wake:
    "Can those messages wake sessions, on both sides? Each turn then uses the usage of whoever's session it is.",
  wake_note:
    '"No" only means later: the messages come with the session\'s next turn, and it may do what they say all the same.',
  none_to_open:
    "nothing is waiting to be opened for lan:{name} on {line}: batolin invite ls shows what there is",
  opened: "done: your seats {seats} and lan:{name}'s on {line} can write to each other",
  another_computer:
    "not opened: lan:{name} has another computer on this hub since. Run it again to see which",
  rules_moved:
    "the line's rules changed, and what you chose does not fit them any more: nothing was opened. Look at them with: batolin rules pull {line}",
  declined: "declined: you do not take part in {line}. {who} is told.",

  // On a public deployment.
  lan_only: "--{option} is for a LAN hub",
  lan_only_to: "--to is for a LAN hub; here --bind says who it is for",
  prefix_required:
    "--prefix is required: the names the collaborator may use start with it ([a-z0-9_-]+)",
  bind_form:
    "--bind is a stable user identifier, <provider id>:<account>; to find someone by name or email, invite on the cloud's page",
  expires_form: "--expires is a whole number of hours or days (12h, 7d), 1h to 30d",
  timeout_form: "--timeout is whole seconds",
  cloud_asked:
    "To invite a collaborator to {line} with the prefix {prefix} (not bound to an account: anyone with the link can accept)",
  cloud_asked_bound:
    "To invite a collaborator to {line} with the prefix {prefix} (bound to {user})",
  cloud_unchanged: "no invitation was made",
  cloud_done:
    "the invitation is made: copy its link from the page you confirmed on (it is shown there once, and never here)",
  confirm_at: "{asked}, confirm at:",
  waiting: "Waiting for the confirmation…",
} as const;

export const zh: Chinese<typeof en> = {
  one_account: ["2f822c39", "写一个账号名"],
  account_form: ["74289941", '账号名是 1 到 32 个字符：a-z、0-9、"."、"_"、"-"，以字母或数字开头'],
  one_line: ["a06b9ef4", "写一条 line"],
  a_line: ["cffa6836", "写 line 的名字"],
  no_arguments: ["7c312e47", "不带参数"],
  no_terminal: ["5b111c85", "不在终端里：码只给确认的人看，所以要用 --passphrase-file"],
  submitted: ["b5de9e7b", "已提交：{id}"],
  key_with_local: ["1498fccd", "--key 要和 --local 一起用"],
  key_names: ["81be301a", "--key 写 batolin device confirm-key reset --local 写出的那个文件"],

  old_add: [
    "38701b2f",
    "中枢那台电脑上的 batolin 还不能添加账号：先在那台上升级。什么都没有做，也没有添加账号",
  ],
  old_both: [
    "bc2bb54d",
    "中枢那台电脑上的 batolin 还不能两样一起做：先在那台上升级。什么都没有做，也没有添加账号",
  ],
  old_reset: ["8124a409", "中枢那台电脑上的 batolin 还不能给重设码：先在那台上升级。什么都没有做"],
  old_remove: ["65243ce2", "中枢那台电脑上的 batolin 还不能删除账号：先在那台上升级。什么都没有删"],
  old_list: ["7f9976cd", "中枢那台电脑上的 batolin 还不能列出账号：先在那台上升级"],
  old_invites: ["de874115", "中枢那台电脑上的 batolin 还不支持邀请：先在那台上升级"],

  undone: ["85d94569", "{why}。什么都没有做，也没有添加账号"],
  not_done: ["27926752", "没有做成（{why}）。什么都没有变"],
  account_state: ["fb644285", "账号 {name}：{state}"],
  account_rejected: ["6ec72068", "账号 {name}：这份提案已拒绝"],
  lost_add: [
    "36b13f1e",
    "账号可能已经添加，但是配对码没有收到。要一个新的：batolin hub user add {name}",
  ],
  lost_both: [
    "e032bac0",
    "账号可能已经添加，也邀请了参加 line {line}，但是配对码没有收到。要一个新的：batolin hub user add {name}",
  ],
  lost_reset: [
    "f87c94ae",
    "账号可能已经重设，但是重设码没有收到。要一个新的：batolin hub user reset {name}",
  ],
  in_use: [
    "911c0c0e",
    "{account} 已经在用，有 {n} 台电脑。对方的另一台电脑用核对码加入，在其中一台上批准。对方一台都不剩了，或者是别人抢先用了配对码，可以删掉这个账号。{remove}",
  ],
  in_use_none: ["8a6a9356", "{account} 用过，现在一台电脑都不剩，给不了新的配对码。{remove}"],
  remove_owner: [
    "a61b6197",
    "删除账号会带走它自己的 line（{lines}），连同别人在上面的席位；它参加的别人的 line，要由那边的所有者重新邀请新账号。删了撤不回。要删：先 batolin hub user remove {name}，再用别的名字 batolin hub user add，原来的名字不能再用。想留着这些 line，就不要删，只用别的名字再加一个：这些 line 别人照常用，但是再没有人能管，新账号也进不去",
  ],
  remove_plain: [
    "ce092a68",
    "删除账号撤不回；它参加的别人的 line，要由那边的所有者重新邀请新账号。要删：先 batolin hub user remove {name}，再 batolin hub user add {name}，这个名字不能再用的就换一个",
  ],
  remove_unknown: [
    "363ffb5b",
    "它要是有自己的 line，删除账号会一起带走，连同别人在上面的席位；它参加的别人的 line，要由那边的所有者重新邀请新账号。删了撤不回。要删：先 batolin hub user remove {name}，再 batolin hub user add {name}，这个名字不能再用的就换一个。想留着它的 line，就不要删，只用别的名字再加一个：这些 line 别人照常用，但是再没有人能管，新账号也进不去",
  ],
  add_admin: ["07f903ab", "lan:{name} 是这个中枢的管理员"],
  add_kept: [
    "9fdecca2",
    '名字 "{name}" 的账号以前有过 line，或者进过别人的规则：现在关着的电脑可能会把新账号当成它。请换一个名字',
  ],
  add_let_through: [
    "c728299b",
    "这些 line 的规则放 lan:{name} 进来：{lines}。给了新的配对码，谁用了它，谁就能给那里的席位发消息。请每条 line 的所有者先把 lan:{name} 从规则里去掉，等本人回来了再放进来",
  ],
  admin_adds: ["96f49266", "只有管理员能添加账号"],
  admin_removes: ["bed2649d", "只有管理员能删除账号"],
  admin_resets: ["f6aefbe2", "只有管理员能重设账号"],
  remove_none: ["5e07343b", "这个中枢上没有账号 lan:{name}。有哪些，用 batolin hub user ls 看"],
  remove_admin: [
    "62b7f183",
    "lan:{name} 是这个中枢的管理员：先把中枢移交给别人（batolin hub handover <device>）",
  ],
  remove_hub_there: [
    "0b2c4a35",
    "中枢就在 lan:{name} 的一台电脑上运行：先移交（batolin hub handover <device>）",
  ],
  reset_none: ["77dc3f6d", "没有账号 lan:{name}"],
  reset_admin: [
    "cc2e1569",
    "你就是管理员。还有一台电脑记得口令的：在那台上吊销另一台，让它重新加入。都不记得的：在中枢那台电脑上重设（batolin hub user reset <name> --local）",
  ],
  reset_no_device: ["9b61e24f", "lan:{name} 一台电脑都不剩，没有地方用重设码。{remove}"],
  with_line: ["512707c3", "--prefix、--expires、--open、--wake 是邀请用的，要和 --line 一起用"],
  line_form: ["5d2a46bf", "--line 写 line 的名字"],
  still_invited: ["4522483b", "以前给对方的邀请还在：line {line}，{time} 之前有效。"],
  not_here: [
    "39d0a7ae",
    "这台电脑没有参加 line {line}，什么都没有做。到参加了的那台上执行，或者先执行 batolin device lines add {line}",
  ],
  not_yours: [
    "0f838ce0",
    "line {line} 不是你的，你不能邀请别人参加。什么都没有做，也没有添加账号。可以只添加账号（batolin hub user add {name}），由 line 的所有者邀请对方",
  ],

  administrator: ["4194d170", "管理员"],
  devices: ["ff7f3e81", "{n} 台电脑"],
  code_unused: ["76a9aef6", "配对码还没有用，{time} 之前有效"],

  no_hub: [
    "c5977594",
    "这台电脑上没有在运行的中枢。先启动它（batolin hub start），再执行一次这条命令",
  ],
  reset_local: ["e0f73a58", "{name} 的确认密钥全部作废了，新的那把登记给了电脑 {device}。"],
  reset_local_now: ["1f7aab43", "那台电脑现在用新口令确认。管理员的其他电脑"],
  reset_local_others: [
    "25b5c219",
    "什么都确认不了，要先吊销，再重新加入（batolin device join --lan）。",
  ],

  lost_remove: [
    "d4a258f8",
    "账号 lan:{name} 可能已经删除，但是没有收到中枢的回复。还在不在，用 batolin hub user ls 看",
  ],
  not_removed: ["eb9c871e", "什么都没有删：{why}"],
  more_would_go: ["b756350f", "删 lan:{name} 会比页面上列的多删别人的东西。再执行一次，重新看一遍"],
  no_such_account: ["466af003", "这个中枢上已经没有账号 lan:{name}"],
  name_kept_now: [
    "802d71f1",
    '名字 "{name}" 现在不能再给别的账号用了，页面上没有写到这一点。再执行一次，重新看一遍',
  ],
  removed: ["e406dad5", "已删除账号 {account}：{devices}；{its}；{others}。"],
  no_devices: ["07afdd3b", "没有电脑"],
  no_own_lines: ["1a4d29a7", "没有自己的 line"],
  own_lines: ["2075fdc8", "自己的 {n} 条 line（{lines}）"],
  no_others_lines: ["f400edc9", "没有参加别人的 line"],
  others_lines: ["600f4820", "在别人的 {n} 条 line 上的席位（{lines}）"],
  told_people: ["4f54d93d", "已经通知：席位没了的人"],
  told_owners: ["2c1a5706", "已经通知：{lines} 的所有者"],
  told_both: ["dd5db6fb", "已经通知：席位没了的人，和 {lines} 的所有者"],
  added_since: ["a033bab5", "页面显示之后 {account} 又加了 {more}，也一起删除了"],
  and: ["11003271", "{one}、{two}"],
  its_line: ["858b8b01", 'line "{line}"（上面没有别人的席位）'],
  its_part: ["b85ecea0", 'line "{line}" 上的席位'],

  to_required: ["65788344", "要写 --to：对方在这个局域网中枢上的账号名"],
  to_not_bind: ["78f20bf4", "局域网中枢上用 --to <name> 写明邀请谁，不用 --bind"],
  wake_with_open: ["816abf6a", "--wake 要和 --open 一起用"],
  open_form: ["d5c3a5cd", "--open 写你的一个席位，或者几个席位共同的开头加 *：api、'qa-*'"],
  prefix_form: ["8e3a85ce", "--prefix 写对方席位名字的开头（[a-z0-9_-]+）"],
  no_account: [
    "1c52a2a8",
    "这个中枢上没有账号 lan:{name}：要先由管理员添加（batolin hub user add {name}）",
  ],
  prefix_taken: ["6c34d4f4", 'line {line} 上已经有 "{prefix}" 开头的名字：用 --prefix 换一个'],
  invited: [
    "39bbd80e",
    "已邀请 lan:{name} 参加 line {line}。对方在自己的电脑上看得到，接受用 batolin invite accept {line}",
  ],
  told_shut: ["674715c0", "对方接受时会通知你。对方的席位和你的还不能互相发消息。"],
  told_then_ask: [
    "185f7543",
    "对方接受时会通知你。到时先问对方那台电脑是不是自己的，再确认：在那之前，一条消息都过不去。",
  ],
  told_open: [
    "39940415",
    "对方接受之后，你的席位 {seats} 和对方的可以互相发消息。对方接受时会通知你。",
  ],
  not_invited: [
    "03ca95ef",
    "没有发出邀请：刚才这段时间里，给 lan:{name} 的 line {line} 的邀请有了变化。现在有哪些，用 batolin invite ls 看",
  ],
  already_there: ["7c1b6ba0", "没有发出邀请：lan:{name} 已经参加了 line {line}"],
  the_invitation: ["a99cf0bd", "发出邀请"],
  taking_back: ["5a62f197", "收回邀请"],
  accepting: ["a38b11be", "接受邀请"],
  opening: ["cedca785", "放开席位"],
  taking_off: ["fa680191", "移除对方"],
  leaving: ["f29ab600", "退出这条 line"],
  off_done: ["28959b09", "已把 {user} 从 line {line} 上移除"],
  left_done: ["9f52591d", "你已退出 line {line}"],
  leave_done: ["38a17b3d", "离开了 {line}。{owner} 会知道"],
  leave_ask: ["d3dec068", "离开 {line}？"],
  leave_all: [
    "a3b14f3a",
    "你所有的电脑一起离开，那边的人再也找不到你的席位，要 {owner} 重新请你才回得来。你们之间还没送到的消息会丢掉。你的会话都还在，在自己的电脑上照常用。",
  ],
  leave_here: ["71fcec52", "只是这台电脑不参加，用 batolin device lines remove {line}"],
  leave_yes: ["de68a0d8", "不在终端里：带上 --yes，表示确实要退出"],
  not_left: ["55e4667b", "没有退出，什么都没有变"],
  leave_old_hub: [
    "a59dc1d4",
    "中枢那台电脑上的 batolin 版本旧，退出要用你的 batolin 口令，而这台电脑还没有设：请 {line} 的所有者把你去掉",
  ],
  line_and_user: ["d7cf87a1", "写一条 line 和一个人"],
  user_form: ["9c33741d", "人要写账号，见 batolin collaborator ls"],
  off_asked: ["2c3d3fea", "要把 {user} 从 {line} 上移除"],
  leave_asked: ["6187af82", "要退出 {line}"],
  own_line: ["c5c8e04e", "{line} 是你的：所有者不能退出自己的 line"],
  not_reached_leave: ["c5fe7b3d", "连不上中枢：先连上，再退出"],
  self_unknown: ["f6ace839", "还不知道这台电脑在那边是谁的：先连上"],
  self_not_listed: ["92340205", "这台电脑上，参加 {line} 的人的名单还没更新到你：过一会儿再试"],
  still_on: ["fe9c8bb6", "{user} 还在这条 line 上"],
  still_part: ["607b839f", "你还参加着这条 line"],
  what_unchanged: ["fccbe551", "没有{what}"],
  what_failed: ["fdb5ca9c", "没有{what}（{why}）。什么都没有变"],
  what_rejected: ["bd1d2cc7", "没有{what}：已拒绝"],
  none_to_take_back: [
    "f97b1496",
    "line {line} 没有给 lan:{name} 的邀请可以收回。有哪些，用 batolin invite ls 看",
  ],
  taken_back: ["c4eb8f46", "给 lan:{name} 的邀请收回了（line {line}）"],
  not_taken_back: [
    "128e9313",
    "没有收回：line {line} 给 lan:{name} 的邀请，已经不是刚才那一份。现在有哪些，用 batolin invite ls 看",
  ],

  h_line: ["81a0d84c", "LINE"],
  h_from: ["f4383c66", "邀请人"],
  h_to: ["c3bd7d9e", "被邀请人"],
  h_names: ["356e3d43", "席位名字"],
  h_until: ["bc7e8e6d", "有效到"],
  to_you: ["b1db5abb", "给你的邀请："],
  none_to_you: ["2c6eb7cf", "没有给你的邀请"],
  by_you: ["b834b0fc", "你发出的邀请："],
  none_by_you: ["d938f6e2", "你没有发出邀请"],

  which_open: ["f8e86fb8", "你在 line {line} 上的哪些席位，可以和 {name} 的席位互相发消息？"],
  which_note: [
    "3db5e47f",
    "放开的席位，会话可能照对方写来的话去做，它能做的都算。只选你愿意让对方使唤的。",
  ],
  which_typed: ["f38d948e", "{question}（{seats}；直接回车：都不放开）"],
  your_seats: ["db2cf19c", "你在 line {line} 上的席位有：{seats}"],
  open_later: ["8bdd239d", "以后再放开：改这条 line 的规则"],
  open_none: ["a0da8f83", "都不放开"],
  wake_note: ["5596b533", "选「否」只是晚一点：消息等会话下一轮时送到，它照样可能照着做。"],
  open_wake: ["ab4bd5f1", "这些消息可以叫醒两边的会话吗？叫醒之后，每一轮花会话所属的人的额度。"],
  none_to_open: [
    "a634ac56",
    "line {line} 上没有要给 lan:{name} 放开的。有哪些，用 batolin invite ls 看",
  ],
  opened: [
    "79ff8dc8",
    "好了：在 line {line} 上，你的席位 {seats} 和 lan:{name} 的可以互相发消息了",
  ],
  another_computer: [
    "6cb87e2c",
    "没有放开：lan:{name} 在这个中枢上又多了一台电脑。再执行一次，看看是哪台",
  ],
  rules_moved: [
    "624a4910",
    "没有放开：这条 line 的规则变了，你当时选的已经不适用。看现在的规则：batolin rules pull {line}",
  ],
  declined: ["b6acd9c3", "已谢绝：你不参加 line {line}。会通知 {who}。"],

  lan_only: ["d51a6fe9", "--{option} 只用在局域网中枢上"],
  lan_only_to: ["80c3d340", "--to 只用在局域网中枢上；这里用 --bind 写明邀请谁"],
  prefix_required: ["7641b0ab", "要写 --prefix：协作者能用的名字以它开头（[a-z0-9_-]+）"],
  bind_form: [
    "ac3227ed",
    "--bind 写稳定的用户标识，<provider id>:<account>；要按名字或邮箱找人，到云端的页面上邀请",
  ],
  expires_form: ["2ec1b044", "--expires 写整数的小时或天（12h、7d），1h 到 30d"],
  timeout_form: ["7c8aeac4", "--timeout 是整数，单位是秒"],
  cloud_asked: [
    "9406e942",
    "要邀请一个协作者参加 line {line}，名字以 {prefix} 开头（没有绑定账号：拿到链接的人都能接受）",
  ],
  cloud_asked_bound: [
    "cf5c31aa",
    "要邀请一个协作者参加 line {line}，名字以 {prefix} 开头（绑定到 {user}）",
  ],
  cloud_unchanged: ["0eab4e5c", "没有发出邀请"],
  cloud_done: [
    "333568f4",
    "邀请好了：链接在你确认的那个页面上，去那里复制（只显示一次，这里不会显示）",
  ],
  confirm_at: ["ce1233df", "{asked}，到这里确认："],
  waiting: ["0ecc3732", "在等确认……"],
};

export const personWords = (language: Language) => speaker(en, zh, language);
