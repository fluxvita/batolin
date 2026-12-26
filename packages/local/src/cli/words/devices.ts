// The words of `batolin device list` and `batolin device revoke`, which the notices about the
// account send to. The page to confirm a revocation is in confirm-page.ts.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  no_list: "cloud.devices gave no list",
  none: "no devices",
  this_one: "this device",
  last_seen: "last seen {time}",
  never: "last seen never connected",
  revoked: "revoked",

  which: "give the device: by its name, or by --id=<device id>",
  id_form: "a device id is 43 base64url characters",
  itself: "that is this device: batolin device reset-key revokes it and then replaces its key",
  to_confirm: "To revoke the device {device}, confirm at:",
  revocation: "the revocation of {device}",
  unchanged: "the device is not revoked",
  done: "the device {device} is revoked",
  no_such: "you have no such device",
  no_such_admin:
    "you have no such device. Another person's computer is theirs to revoke; to take a person off this hub: batolin hub user remove <name>",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "不带参数"],
  no_list: ["ff781d18", "cloud.devices 没有给出列表"],
  none: ["07afdd3b", "没有电脑"],
  this_one: ["cf3cc23e", "这台电脑"],
  last_seen: ["766823bb", "上次连上 {time}"],
  never: ["44040004", "从没连上过"],
  revoked: ["4bb47f18", "已吊销"],

  which: ["bcad2a0f", "写明是哪台电脑：写名字，或者 --id=<device id>"],
  id_form: ["3e7895f6", "电脑的标识是 43 个字符（字母、数字、- 和 _）"],
  itself: ["9f12d710", "这就是你正在用的这台：batolin device reset-key 会吊销它，并换一把新的密钥"],
  to_confirm: ["edfba20c", "要吊销电脑 {device}，到这里确认："],
  revocation: ["0be96be8", "吊销电脑 {device}"],
  unchanged: ["2302f70e", "这台电脑没有吊销"],
  done: ["8ee6eb0d", "电脑 {device} 已经吊销"],
  no_such: ["cac16a39", "你没有这台电脑"],
  no_such_admin: [
    "1c580d68",
    "你没有这台电脑。别人的电脑由对方自己吊销；要让一个人离开这个中枢：batolin hub user remove <name>",
  ],
};

export const deviceWords = (language: Language) => speaker(en, zh, language);
