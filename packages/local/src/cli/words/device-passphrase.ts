// The words of `batolin device passphrase` (4.13, 5.11 "人在场", "第一把确认密钥"), and what is said
// wherever a passphrase is needed and none has been set yet.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  none_yet:
    "This takes a passphrase, and you have none yet. In your own terminal, run: batolin device passphrase",
  no_key:
    "this device has no confirm key: it is made when the device joins a LAN hub (batolin device join)",
  old: "Your batolin passphrase on this computer, the one until now",
  next: "New batolin passphrase for this computer",
  nothing_changed: "nothing changed",
  changed: "The batolin passphrase of this computer is changed",
  first:
    "Set a batolin passphrase for this computer: it is asked for when you agree to something. Do not use the password you log in with. It cannot be recovered",
  last_time: "The hub did not answer the last time. Your batolin passphrase on this computer",
  set: "Your passphrase is set. It is asked for when you agree to something on this computer",
  not_set: "not set: {why}. Nothing has changed",
  no_answer:
    "the hub did not answer, and may have taken it. Run this again, with the same passphrase",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "后面不带参数"],
  none_yet: [
    "b3660ad2",
    "这件事要用口令，你还没有设。在自己的终端里执行：batolin device passphrase",
  ],
  no_key: ["ec9a437f", "这台电脑没有确认密钥。加入局域网中枢时会生成：batolin device join"],
  old: ["2c86d309", "这台电脑的 batolin 口令，现在用的"],
  next: ["aa59f097", "这台电脑的 batolin 新口令"],
  nothing_changed: ["6726a7a7", "什么都没有变"],
  changed: ["156cf65f", "这台电脑的 batolin 口令改好了"],
  first: [
    "57e3d654",
    "给这台电脑设一个 batolin 口令，以后你点头答应什么事时会问。不要用电脑的登录密码。忘了找不回来",
  ],
  last_time: ["c0096b6a", "上次中枢没有回答。这台电脑的 batolin 口令"],
  set: ["dcfd8540", "口令设好了。以后在这台电脑上点头答应什么事时会问"],
  not_set: ["4cbf7d55", "没有设成：{why}。什么都没有变"],
  no_answer: ["7e1eaea5", "中枢没有回答，可能已经收下了。再执行一次，用同一个口令"],
};

export const devicePassphraseWords = (language: Language) => speaker(en, zh, language);
