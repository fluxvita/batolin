// The words of `batolin device confirm-key reset`: with a reset code of the administrator's
// (confirm-key-by-code.ts), or on the hub's machine, for the administrator (--local).

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  code_or_local:
    "--code with the reset code the hub's administrator gave you, or --local, for the administrator on the hub's machine",
  yes_with_local: "--yes goes with --local",
  passphrase: "New batolin passphrase for this computer",
  nothing_changed: "nothing changed",
  key_failed: "{why}: nothing changed",

  code_asked: "The reset code (what you paste is not shown): ",
  code_not_hidden:
    "this terminal cannot hide what is typed: put the code in a file, and give that as standard input to --code - (with --passphrase-file)",
  code_whole: "--code takes the whole reset code the administrator gave you",
  other_hub:
    "this reset code is not of the hub this device is on (or the hub was set up anew since): nothing was sent",
  same_key:
    "the hub did not answer the last time: the key made then is handed over again, under the passphrase you gave it",
  key_void:
    "the hub had that key, and it is void since the account was reset again: a new one is needed",
  no_answer:
    "the hub did not answer: the new key may be registered or not. Run the same command again, within the hour the code lasts",
  confirms: "This device confirms with its new passphrase now.",
  old_kept: "The old key is of no use any more; it is kept as {path}.",
  others:
    "Your other devices send and receive as before, but confirm nothing. For one to confirm again, revoke it here (batolin device revoke <name>), then on it: batolin device reset-key, and batolin device join --lan.",

  yes_needed:
    "not in a terminal: say --yes to replace this device's confirm key (it confirms nothing until the hub registers the new one)",
  not_joined: "this device has not joined a LAN hub: there is no confirm key to reset",
  replace:
    "Replace this device's confirm key with a new one? Until the hub registers it (batolin hub user reset --local on this machine), this device confirms nothing",
  made: "A new confirm key is made; the old one is kept as {path}.",
  none_before: "(there was none)",
  until_registered:
    "This device confirms nothing until the hub registers the new key. On this machine,",
  owner_runs: "the owner of the hub's data directory runs (with the administrator's name):",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "不带参数"],
  code_or_local: [
    "d2646236",
    "--code 写管理员给你的重设码；管理员自己在中枢那台电脑上，用 --local",
  ],
  yes_with_local: ["336740bd", "--yes 要和 --local 一起用"],
  passphrase: ["aa59f097", "给这台电脑定一个新的 batolin 口令"],
  nothing_changed: ["6726a7a7", "什么都没有变"],
  key_failed: ["f296de6e", "{why}。什么都没有变"],

  code_asked: ["46f59568", "重设码（粘贴的内容不会显示）："],
  code_not_hidden: [
    "4f0208a4",
    "这个终端藏不住输入的内容：把重设码存进一个文件，作为 --code - 的标准输入（同时用 --passphrase-file）",
  ],
  code_whole: ["46e0b2ce", "--code 要写管理员给你的整个重设码"],
  other_hub: [
    "f6a3b120",
    "这个重设码不是这台电脑所在的中枢给的（或者中枢后来重新建过）。什么都没有发出去",
  ],
  same_key: ["f12aa4e5", "上次中枢没有回应：这次再交一遍当时生成的密钥，口令还是你当时定的那个"],
  key_void: ["cad08133", "那把密钥中枢收到过，但是账号后来又重设了一次，它已经作废：要再生成一把"],
  no_answer: [
    "c834b3fd",
    "中枢没有回应：新密钥可能登记了，也可能没有。重设码一小时内有效，在这之前再执行一次同样的命令",
  ],
  confirms: ["6b7b6f8c", "这台电脑现在用新口令确认。"],
  old_kept: ["ca8a0a99", "旧的密钥已经没有用了，留在 {path}。"],
  others: [
    "4c5e6ee4",
    "你的其他电脑照常收发消息，但是什么都确认不了。要让其中一台重新能确认：先在这里吊销它（batolin device revoke <name>），再到那台上依次执行 batolin device reset-key、batolin device join --lan。",
  ],

  yes_needed: [
    "ecc76850",
    "不在终端里：加 --yes 才更换这台电脑的确认密钥（中枢登记新的之前，它什么都确认不了）",
  ],
  not_joined: ["9b6b0ee5", "这台电脑没有加入局域网中枢，没有可以重设的确认密钥"],
  replace: [
    "95e98760",
    "给这台电脑换一把新的确认密钥吗？中枢登记它之前（在这台电脑上执行 batolin hub user reset --local），这台电脑什么都确认不了",
  ],
  made: ["1905c75e", "新的确认密钥已经生成，旧的留在 {path}。"],
  none_before: ["82f1fb10", "（原来没有）"],
  until_registered: ["a4ccc8e8", "中枢登记新密钥之前，这台电脑什么都确认不了。在这台电脑上，"],
  owner_runs: ["7e9f8d9b", "由中枢数据目录所属的系统用户执行（写管理员的账号名）："],
};

export const confirmKeyWords = (language: Language) => speaker(en, zh, language);
