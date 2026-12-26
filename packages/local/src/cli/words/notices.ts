// What happened to the person's account, said before any command's own output (notices.ts), and that
// batolin is long in starting. A device's and a line's name come made visible and in quotation marks.

import type { Language } from "../language.ts";
import { type Chinese, type English, speaker } from "./catalogue.ts";

export const en = {
  from_hub: "notices from the hub about your account:",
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
  pair_used:
    "{account} joined with the pairing code you gave, on {device}, check code {code}: ask them whether it is the one their computer shows (batolin device list there). If it is not, somebody else has the account",
  key_added: "a confirm key was registered for your device {device}{by}",
  key_revoked:
    "the confirm key of your device {device} was revoked{by}: it confirms nothing until it has another",
  user_reset:
    "your account's confirm keys were reset{by}: your devices confirm nothing until each has a new one",
  on_hub: " on the hub's machine",
  by_device: " (confirmed on your device {device})",
  line_by_owner: "the line {line} was removed by its owner",
  line_removed: "the line {line} was removed (confirmed on your device {device})",
  unknown: "notice {action}",
  not_you_hub:
    "if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)",
  not_you_cloud: "if this was not you, check your passkeys and devices on the cloud's pages",
  starting: "batolin is still starting; {n} seconds more at most",
  starting_waits: "batolin is still starting; waiting for it, {n} seconds more at most",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  from_hub: ["3a9aa4ed", "中枢的通知，关于你的账号："],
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
  pair_used: [
    "863c25a1",
    "{account} 用你给的配对码加入了，电脑是 {device}，核对码 {code}。问一下对方，和那台电脑显示的是不是一样（在那边执行 batolin device list）。不一样，就是别人拿到了这个账号",
  ],
  key_added: ["9dcd2dd7", "你的电脑 {device} 有了一把新的确认密钥{by}"],
  key_revoked: ["ab46f0e1", "你的电脑 {device} 的确认密钥作废了{by}：有新的之前，它什么都确认不了"],
  user_reset: ["82207c6f", "你账号的确认密钥全都重设了{by}：每台电脑有新的之前，什么都确认不了"],
  on_hub: ["c7f8d7a6", "（在中枢那台电脑上做的）"],
  by_device: ["35c38969", "（在你的电脑 {device} 上确认的）"],
  line_by_owner: ["a242e35a", "line {line} 被它的所有者删除了"],
  line_removed: ["e1afefd6", "line {line} 被删除了（在你的电脑 {device} 上确认的）"],
  unknown: ["b00f4668", "通知 {action}"],
  not_you_hub: [
    "ba939c2e",
    "不是你做的话：看看你有哪些电脑（batolin device list），把不认识的吊销（batolin device revoke <name>）",
  ],
  not_you_cloud: ["40651cc6", "不是你做的话：到云端的页面上看看你的通行密钥和电脑"],
  starting: ["924149d1", "batolin 还在启动，最多再等 {n} 秒"],
  starting_waits: ["08f4c99d", "batolin 还在启动，最多再等 {n} 秒"],
};

export const noticeWords = (language: Language) => speaker(en, zh, language);
