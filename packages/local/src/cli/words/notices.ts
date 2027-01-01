// What happened to the person's account, said before any command's own output (notices.ts), and that
// batolin is long in starting. A device's and a line's name come made visible and in quotation marks.

import type { Language } from "../language.ts";
import { type Chinese, type English, speaker } from "./catalogue.ts";

export const en = {
  from_hub: "notices from the hub about your account:",
  from_hub_plain: "notices from the hub:",
  from_cloud: "notices from the cloud about your account:",
  passkey_added: "a passkey was registered on your account",
  passkey_removed: "a passkey was removed from your account",
  passkey_reset: "your passkeys were reset by the deployment's administrator",
  passkey_counter:
    "a passkey's signature counter went back (it may have been copied); its confirmation was refused",
  device_added: "device {device} was registered on your account{how}",
  how_code: " (device code flow)",
  how_key: " (with a join key)",
  how_checked: " (approved with a check code on one of your devices)",
  how_paired: " (with the pairing code of your account)",
  how_restored: " (as the hub was restored from a backup, on that computer)",
  pair_used:
    "{account} joined with the pairing code you gave, on {device}, check code {code}: ask them whether it is the one their computer shows (batolin device list there). If it is not, somebody else has the account: remove it at once (batolin hub user remove {name}), then add them anew (batolin hub user add {name}, which says so if that name cannot be used again)",
  key_added: "a confirm key was registered for your device {device}{by}",
  key_revoked:
    "the confirm key of your device {device} was revoked{by}: it confirms nothing until it has another",
  user_reset:
    "your account's confirm keys were reset{by}: your devices confirm nothing until each has a new one",
  user_reset_by:
    "your account's confirm keys were reset by the hub's administrator{by}: your devices confirm nothing until one of them is given the reset code (batolin device confirm-key reset --code -). If you did not ask for it, ask them why at once",
  by_their_device: " (confirmed on their device {device})",
  how_reset: " (with the reset code of your account)",
  reset_used:
    "the reset code you gave {account} was used, on {device}, check code {code}: ask them whether that was them, on the computer that shows this code (batolin device list there). If it was not, somebody else confirms in their name: reset the account again, have them use the new code on another computer, and revoke that one there at once",
  reset_spoilt:
    "the reset code you gave {account} is void: five wrong ones were given, the last on {device}, check code {code}. Ask them whether that was them. If it was not, somebody else has that device: have them use the new code on another one, and revoke that one there at once. For a new code: batolin hub user reset {name}",
  first_key:
    "{name} set a batolin passphrase for the first time, on {device} (check code {code}). From now on, things can be confirmed there in their name. Ask whether it was them. If not, remove the account: batolin hub user remove {name}",
  first_key_owner:
    "{name} set a batolin passphrase for the first time, on {device} (check code {code}). From now on, things can be confirmed there in their name. Ask whether it was them. If not, tell the hub's administrator at once",
  on_hub: " on the hub's machine",
  by_device: " (confirmed on your device {device})",
  line_by_owner: "the line {line} was removed by its owner",
  line_with_owner:
    "the line {line} is gone from the hub: its owner {account} was removed by the hub's administrator",
  user_removed: "the account {account} was removed from this hub{by}",
  user_left:
    "the hub's administrator removed the account {account}: it no longer takes part in {lines}",
  left_yours: "{account} left your line {line}",
  stopped_asking:
    "{seat} now runs commands without asking, and it is open to {user}: it may do at once what they write. Put it back to a mode that asks you. Or close it to them: batolin rules explain {seat} --line {line} shows which rule opens it, and the rules file is where to change it",
  taken_off: "{account} took you off the line {line}",
  line_removed: "the line {line} was removed (confirmed on your device {device})",
  invite_waiting:
    "{account} invites you to the line {line}: batolin invite accept {line}, or batolin invite decline {line}",
  invite_accepted:
    "{account} accepted your invitation to {line}. Their seats and yours cannot write to each other until you allow it in the line's rules.",
  invite_accepted_open:
    "{account} accepted your invitation to {line}: your seats {names} and theirs can write to each other now",
  asks_to_join:
    "{name} asks to join {line}. Compare the check code, then let them in: batolin invite admit {name}",
  too_many_ask:
    "Too many are asking with {name}'s invitation, and no more get in. Have a look: batolin invite admit {name}",
  invite_opened:
    "{account} confirmed your computer: seats of theirs and yours on {line} can write to each other now",

  invite_declined: "{account} declined your invitation to {line}",
  invite_expired:
    "your invitation of {account} to {line} was not accepted in time. To ask again: batolin invite create {line} --to {name}",
  unknown: "notice {action}",
  not_you_hub:
    "if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)",
  not_you_cloud: "if this was not you, check your passkeys and devices on the cloud's pages",
  starting: "batolin is still starting; {n} seconds more at most",
  starting_waits: "batolin is still starting; waiting for it, {n} seconds more at most",
  hub_superseded:
    "another hub of your network runs, made with your hub's key: certificate {code}, at {origin}, since {time} by its own word. Your hub goes on as it was. On its computer, batolin hub superseded asks whether the other is one you restored; if not, somebody has a backup of your hub",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  from_hub: ["3a9aa4ed", "中枢的通知，关于你的账号："],
  from_hub_plain: ["6dfb3961", "中枢的通知："],
  from_cloud: ["601ae7f9", "云端的通知，关于你的账号："],
  passkey_added: ["105bec4d", "有一把通行密钥登记到了你的账号"],
  passkey_removed: ["cb167c48", "有一把通行密钥从你的账号里去掉了"],
  passkey_reset: ["ad6d527a", "这个部署的管理员重设了你的通行密钥"],
  passkey_counter: ["a3fda665", "一把通行密钥的签名计数倒退了，可能被人复制过；这次确认已经拒绝"],
  device_added: ["df2e0625", "电脑 {device} 登记到了你的账号{how}"],
  how_code: ["395733fb", "（用设备码）"],
  how_key: ["2f2e0c02", "（用入网密钥）"],
  how_checked: ["22f40c11", "（在你的一台电脑上比对核对码之后批准的）"],
  how_paired: ["690ec17d", "（用你账号的配对码）"],
  how_restored: ["2b51175f", "（在它上面从备份恢复中枢时登记的）"],
  pair_used: [
    "5a718584",
    "{account} 用你给的配对码加入了，电脑是 {device}，核对码 {code}。问一下对方，那台电脑显示的是不是这个（在那边执行 batolin device list）。不是的话，就是别人占了这个账号：马上删掉它（batolin hub user remove {name}），再重新添加对方（batolin hub user add {name}；这个名字不能再用的话，它会说明）",
  ],
  key_added: ["9dcd2dd7", "你的电脑 {device} 有了一把新的确认密钥{by}"],
  key_revoked: ["ab46f0e1", "你的电脑 {device} 的确认密钥作废了{by}：有新的之前，它什么都确认不了"],
  user_reset: ["82207c6f", "你账号的确认密钥全都重设了{by}：每台电脑有新的之前，什么都确认不了"],
  user_reset_by: [
    "15f370b9",
    "中枢的管理员重设了你账号的确认密钥{by}。在你的一台电脑上用掉重设码之前，每台都什么都确认不了：batolin device confirm-key reset --code -。不是你要求的话，马上去问管理员为什么",
  ],
  by_their_device: ["74fe3093", "（在管理员的电脑 {device} 上确认的）"],
  how_reset: ["28fa99ef", "（用你账号的重设码）"],
  reset_used: [
    "638b75ff",
    "你给 {account} 的重设码用掉了，电脑是 {device}，核对码 {code}。问一下对方，是不是本人在显示这个核对码的电脑上用的（在那边执行 batolin device list）。不是的话，有人在以对方的名义确认：再重设一次这个账号，让对方换一台电脑用新的重设码，然后马上用那台把 {device} 吊销",
  ],
  first_key: [
    "8e8df8d4",
    "{name} 第一次设了 batolin 口令，在电脑 {device} 上（核对码 {code}）。从现在起，那里能以 TA 的名义确认事情。问一句是不是 TA 本人；不是的话，去掉这个账号：batolin hub user remove {name}",
  ],
  first_key_owner: [
    "a651db18",
    "{name} 第一次设了 batolin 口令，在电脑 {device} 上（核对码 {code}）。从现在起，那里能以 TA 的名义确认事情。问一句是不是 TA 本人；不是的话，马上告诉中枢的管理员",
  ],
  reset_spoilt: [
    "fb9cfee0",
    "你给 {account} 的重设码作废了：有人输错了五次，最后一次在电脑 {device} 上，核对码 {code}。问一下对方，是不是本人输的。不是的话，{device} 在别人手里：让对方换一台电脑用新的重设码，然后马上用那台把 {device} 吊销。要新的重设码：batolin hub user reset {name}",
  ],
  on_hub: ["c7f8d7a6", "（在中枢那台电脑上做的）"],
  by_device: ["35c38969", "（在你的电脑 {device} 上确认的）"],
  line_by_owner: ["a242e35a", "line {line} 被它的所有者删除了"],
  line_with_owner: [
    "29908b42",
    "中枢上已经没有 line {line} 了：它的所有者 {account} 被中枢的管理员删掉了",
  ],
  user_removed: ["b8a56eaf", "账号 {account} 从这个中枢上删掉了{by}"],
  user_left: ["cc15c6e2", "中枢的管理员删掉了账号 {account}：它不再参加这些 line：{lines}"],
  left_yours: ["66dca2ef", "{account} 退出了你的 line {line}"],
  stopped_asking: [
    "175fe028",
    "{seat} 现在不问你就执行，而它放开给了 {user}：TA 写来的话它可能直接照做。改回会问你的模式；或者不再放开：先看是规则里哪一条，batolin rules explain {seat} --line {line}，再到规则文件里改",
  ],
  taken_off: ["f0489e83", "{account} 把你从 line {line} 上移除了"],
  line_removed: ["e1afefd6", "line {line} 被删除了（在你的电脑 {device} 上确认的）"],
  invite_waiting: [
    "a6ad62e0",
    "{account} 邀请你参加 line {line}：接受用 batolin invite accept {line}，谢绝用 batolin invite decline {line}",
  ],
  invite_accepted: [
    "a0ebbaf5",
    "{account} 接受了你的邀请，参加了 line {line}。对方的席位和你的还不能互相发消息，要你在这条 line 的规则里放开",
  ],
  invite_accepted_open: [
    "e859c6b0",
    "{account} 接受了你的邀请，参加了 line {line}：你的席位 {names} 和对方的现在可以互相发消息了",
  ],
  asks_to_join: [
    "cd31f0f9",
    "{name} 申请加入 {line}。对一下核对码，再放行：batolin invite admit {name}",
  ],
  too_many_ask: [
    "b9c1e27d",
    "用 {name} 这份邀请来申请的太多了，后来的进不来。看一看：batolin invite admit {name}",
  ],
  invite_opened: [
    "4d3a1af0",
    "{account} 确认了你的电脑：对方在 line {line} 上的一些席位和你的，现在可以互相发消息了",
  ],

  invite_declined: ["5abe2e47", "{account} 谢绝了你的邀请，没有参加 line {line}"],
  invite_expired: [
    "3370d32b",
    "你邀请 {account} 参加 line {line}，对方没有及时接受，邀请过期了。要再邀请：batolin invite create {line} --to {name}",
  ],
  unknown: ["b00f4668", "通知 {action}"],
  not_you_hub: [
    "ba939c2e",
    "不是你做的话：看看你有哪些电脑（batolin device list），把不认识的吊销（batolin device revoke <name>）",
  ],
  not_you_cloud: ["40651cc6", "不是你做的话：到云端的页面上看看你的通行密钥和电脑"],
  starting: ["924149d1", "batolin 还在启动，最多再等 {n} 秒"],
  starting_waits: ["08f4c99d", "batolin 还在启动，最多再等 {n} 秒"],
  hub_superseded: [
    "10d71d69",
    "你的网络里有另一个中枢在运行，是用你的中枢的钥匙做的：证书 {code}，在 {origin}，它自己说是 {time} 开始的。你的中枢照常工作。到中枢那台电脑上执行 batolin hub superseded，回答那一个是不是你恢复的；不是的话，就是有人手里有你的中枢的备份",
  ],
};

export const noticeWords = (language: Language) => speaker(en, zh, language);
