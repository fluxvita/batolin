// The words of `batolin device connect`: looking for the hub now, going over to another made with
// its key, and going back (decision 0052).

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  two_things: "--certificate and --back are two things: give one",
  connecting: "connecting to {upstream} again; see batolin local status",
  looking: "Looking for the hub on this network",
  replaced:
    "another connection took this device's place again: this data directory is in use on another computer too, or somebody has its key. If it is not you, revoke this device from another of yours: batolin device revoke <this device>",
  none_found: "no hub of this network was found: nothing changed",
  connected: "connected to the hub at {origin}",
  not_found: "the hub was not found; it is looked for again at intervals: see batolin doctor",

  not_that_code: "--certificate {given}: none found has that code ({codes}): nothing changed",
  found_one:
    "The hub this device knows, at {origin}, is not there. Another was found, made with its key:",
  found_more:
    "The hub this device knows, at {origin}, is not there. {count} others were found, made with its key:",
  other: "certificate {code}, at {origin}",
  other_left: "certificate {code}, at {origin}; this device went back from it once",
  whose:
    "It is yours if you restored the hub from a backup, or gave it a new certificate, and batolin hub status on that computer shows the same code. If not, somebody has a backup of your hub, and could read what this device sends.",
  no_terminal: "not in a terminal: give --certificate <certificate code>",
  does_it: "Does it show {code} there, and shall this device go to it?",
  which: "The one that shows its code there, by number (Enter for none): ",
  not_one: "{given} is none of them: nothing changed",
  nothing_changed: "nothing changed",
  stays: "the hub this device knows is there again: it stays with it",
  goes: "this device goes to the hub at {origin} now, certificate {code}",
  mistake: "Should this have been a mistake: batolin device connect --back, within 30 days",

  older: "nothing changed: the local process is of an older version. batolin start first",
  back: "this device is back with the hub at {origin}, certificate {code}, and does not follow the other one again",
  sent_there:
    "What this device sent meanwhile went to the other hub, and could be read there: going back does not undo that.",
  not_yours:
    "If the other hub was not yours, somebody has a backup of your hub: batolin hub rekey, on a device of the administrator",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "不带参数"],
  two_things: ["bc0501d7", "--certificate 和 --back 是两件事：只给一个"],
  connecting: ["b80690dd", "正在重新连接{upstream}；看 batolin local status"],
  looking: ["20f7a92d", "正在这个网络里找中枢"],
  replaced: [
    "32a77c65",
    "又有另一条连接顶替了这台电脑：这个数据目录在另一台电脑上也在用，或者有人拿到了它的密钥。不是你的话，在你的另一台电脑上吊销这一台：batolin device revoke <this device>",
  ],
  none_found: ["7f92a8bc", "没有找到这个网络的中枢：什么都没有变"],
  connected: ["3a54b5f8", "连上中枢了，在 {origin}"],
  not_found: ["35779eea", "没有找到中枢；隔一段时间会再找：看 batolin doctor"],

  not_that_code: [
    "2874b4df",
    "--certificate {given}：找到的里面没有这个核对码（{codes}）：什么都没有变",
  ],
  found_one: ["bb826680", "这台电脑认得的中枢（{origin}）不在。找到了另一个，是用它的钥匙做的："],
  found_more: [
    "200290e1",
    "这台电脑认得的中枢（{origin}）不在。找到了另外 {count} 个，是用它的钥匙做的：",
  ],
  other: ["85ee13cb", "证书 {code}，在 {origin}"],
  other_left: ["a342ce30", "证书 {code}，在 {origin}；这台电脑从它那里退回来过一次"],
  whose: [
    "20549a18",
    "你从备份恢复过中枢，或者给它换过证书，而且那台电脑上 batolin hub status 显示的核对码一样，才是你的。不是的话，就是有人拿到了你中枢的备份，跟过去之后，这台电脑发的消息那边读得到。",
  ],
  no_terminal: ["b7674e6d", "不在终端里：给 --certificate <certificate code>"],
  does_it: ["1ea2d455", "那边显示的是 {code} 吗？要这台电脑跟过去吗？"],
  which: ["018fd2ee", "那边显示的核对码一样的是哪一个？写编号（都不是就直接按回车）："],
  not_one: ["046c5484", "{given} 不是其中的一个：什么都没有变"],
  nothing_changed: ["6726a7a7", "什么都没有变"],
  stays: ["413d7d52", "这台电脑认得的中枢又在了：不跟过去"],
  goes: ["dbd0a68a", "这台电脑现在跟到 {origin} 的中枢，证书 {code}"],
  mistake: ["3f16a7cb", "要是弄错了：30 天内执行 batolin device connect --back"],

  older: ["c2a16ef1", "什么都没有变：本机进程还是旧版本。先执行 batolin start"],
  back: ["165c12b0", "这台电脑退回到 {origin} 的中枢，证书 {code}，不会再跟着另一个走"],
  sent_there: ["9475dd13", "这期间它发的消息去了另一个中枢，那边读得到，退回来也收不回。"],
  not_yours: [
    "ffc82cd5",
    "另一个中枢不是你的话，就是有人拿到了你中枢的备份：在管理员的一台电脑上执行 batolin hub rekey",
  ],
};

/** Says these texts in `language`. */
export const connectWords = (language: Language) => speaker(en, zh, language);
