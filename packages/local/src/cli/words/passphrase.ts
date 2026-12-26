// The words around the batolin passphrase of this computer: how it is asked for, a file it is read
// from, and what is wrong with it or with the confirm key it opens.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  why: "Choose a passphrase for batolin on this computer, not the one you log in with. It protects the confirm key, which confirms changes to the network. batolin cannot recover it.",
  asked: "{prompt}: ",
  again: "{prompt}, again",
  not_same: "the two passphrases typed are not the same",
  not_terminal:
    "not in a terminal: give the passphrase in a file only you can read, with {option} <path>",
  not_hidden: "this terminal cannot hide what is typed: give the passphrase with {option} <path>",

  file_unusable: "the passphrase file cannot be used: {why}",
  file_others: "the passphrase file {path} may be read by others (mode {mode}): make it 600",
  file_large: "the passphrase file {path} is too large to be one",
  file_not_text: "the passphrase file {path} is not UTF-8 text",
  file_empty: "the passphrase file {path} is empty",
  file_lines: "the passphrase file {path} has more than one line: it holds the passphrase alone",
  file_mark: "the passphrase file {path} starts with a byte order mark: save it without one",

  wrong:
    "that is not the batolin passphrase of this computer (it is not the one you log in with), or the confirm key file was changed",
  key_file: "{path} is not a confirm key file batolin can use",
  memory:
    "the passphrase could not be checked: scrypt with N={cost}, r={r} needs about {mib} MiB ({why})",
  key_gone: "this device's confirm key is gone",
} as const;

export const zh: Chinese<typeof en> = {
  why: [
    "3b6a8d9c",
    "给这台电脑上的 batolin 定一个口令，不要用电脑的登录密码。它保护确认密钥，改动网络都靠它确认。忘了找不回来。",
  ],
  asked: ["868131e9", "{prompt}："],
  again: ["7c361854", "{prompt}，再输一遍"],
  not_same: ["1ef37036", "两次输的口令不一样"],
  not_terminal: ["854e4db2", "不在终端里：把口令放进只有你能读的文件，用 {option} <path> 给"],
  not_hidden: ["290def74", "这个终端没法隐藏输入的字：用 {option} <path> 给口令"],

  file_unusable: ["6378a0ea", "口令文件用不了：{why}"],
  file_others: ["6bb2d0e1", "口令文件 {path} 别人也能读（权限 {mode}）：改成 600"],
  file_large: ["540316a4", "口令文件 {path} 太大，不像是口令"],
  file_not_text: ["a9f432b1", "口令文件 {path} 不是 UTF-8 文本"],
  file_empty: ["8f62d0ea", "口令文件 {path} 是空的"],
  file_lines: ["1c14fa80", "口令文件 {path} 不止一行：里面只放口令"],
  file_mark: ["2426aa3f", "口令文件 {path} 开头有字节顺序标记（BOM）：存成不带它的"],

  wrong: [
    "855e4ee6",
    "口令不对，或者确认密钥的文件被改过。要的是这台电脑的 batolin 口令，不是登录密码",
  ],
  key_file: ["029bf27e", "{path} 不是能用的确认密钥文件"],
  memory: ["2305b0d7", "没能检查口令：需要大约 {mib} MiB 内存（scrypt，N={cost}，r={r}；{why}）"],
  key_gone: ["e2c71b11", "这台电脑的确认密钥不见了"],
};

export const passphraseWords = (language: Language) => speaker(en, zh, language);
