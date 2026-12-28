// The words of `batolin hub superseded`, and of what hub start asks when it meets another hub made
// with this one's key: whose it is, what follows from each answer, and what is lost with it.

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  unexpected: "unexpected argument {given}",
  one_answer: "--restored and --not-me are two answers: give one",
  no_hub: "no hub on this machine",
  handed_over: "this hub was handed over: the other one is its successor",
  handed_over_see: "batolin hub status says where it went",
  none_seen: "no other hub made with this one's key has been seen",
  none_how: "It is looked for by mDNS: on a network that does not pass it, none is found",
  not_that_code: "--restored {given}: none of them has that code ({codes}): nothing changed",

  seen_one:
    "Another hub of this network was seen, made with this one's key. Where it is and since when are by its own word:",
  seen_more:
    "Other hubs of this network were seen, made with this one's key: {count} of them. Where they are and since when are by their own word:",
  other: "certificate {code}, at {origin}, since {time}",
  compare:
    "If you restored this hub from a backup, run batolin hub status on that computer: it is yours only if it shows the same code.",
  no_terminal: "not in a terminal: give --restored <certificate code>, or --not-me",
  did_you: "Did you restore it, and does it show {code} there?",
  which: "The one you restored, which shows its code there, by number (Enter for none): ",
  not_one: "{given} is none of them: nothing changed",
  then_somebody:
    "Then somebody has a backup of this hub, or its key. This one goes on, and is to get a new certificate.",
  for_certain: "Is none of them yours, for certain?",
  nothing_changed: "nothing changed",

  files_gone: "the hub's files are gone: nothing changed",
  not_stopped:
    "the hub (pid {pid}) has not stopped: nothing changed. batolin hub stop, then this again",
  over: "this hub is over: the network's hub is the one at {origin}, certificate {code}",
  aside:
    "Its files are put aside: {path}. They hold its private key and all its state; batolin deletes nothing of it. Delete it yourself once you are sure.",
  undelivered: {
    one: "{n} message it had not delivered stays there, and its sender is not told. What was changed on this hub since the backup is not in the other one either.",
    other:
      "{n} messages it had not delivered stay there, and their senders are not told. What was changed on this hub since the backup is not in the other one either.",
  },
  others_follow:
    "Its other devices look for the new hub by themselves, and follow it once they have not found this one for 10 minutes; at once with batolin device connect on them.",
  cannot_follow:
    "This computer cannot follow by itself any more (more than 30 days): batolin device rejoin <this device> on another of your devices, then batolin device join --lan {address} --rejoin here",
  not_yours:
    "Not yours: {others}. Somebody has a backup of this hub. The new one has another certificate; have your devices on soon, so that each finds it before the other.",
  code_at: "{code} at {origin}",
  mistake: "Should this have been a mistake: batolin hub restore {path} --stale",

  kept_not_yet:
    "the answer is kept, and the hub has not gone on yet: batolin hub status (its log: {path})",
  kept_not_started: "the answer is kept, and the hub did not start: {why}",
  goes_on: "this hub goes on",
  kept_stopped: "the answer is kept; the hub is stopped, and batolin hub start starts it",
  rekey:
    "Somebody has a backup of it, and can pass for it. Give it a new certificate now: batolin hub rekey, on a device of the administrator. Until then batolin doctor goes on saying so.",
  went_with_it:
    "A device that went with the other one joins again: batolin device rejoin <device>, then batolin device join --lan <address> --rejoin on it.",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  unexpected: ["4fefb0b8", "多了一个参数：{given}"],
  one_answer: ["2b71ce97", "--restored 和 --not-me 是两种回答：只给一个"],
  no_hub: ["33969fe9", "这台电脑上没有中枢"],
  handed_over: ["3c2b3467", "这个中枢已经移交走了：另一个是接替它的"],
  handed_over_see: ["5f4a1bd5", "移交到了哪里，看 batolin hub status"],
  none_seen: ["e44310df", "没有看见别的用这个中枢的钥匙做的中枢"],
  none_how: ["7d16fd6e", "是用 mDNS 找的：网络不让 mDNS 通过时，有也找不到"],
  not_that_code: [
    "06c02931",
    "--restored {given}：没有哪一个是这个核对码（{codes}）：什么都没有变",
  ],

  seen_one: [
    "d2af8059",
    "看见另一个同一网络的中枢，是用这一个的钥匙做的。它在哪里、什么时候开始的，都是它自己说的：",
  ],
  seen_more: [
    "bb4aa9d3",
    "看见另外 {count} 个同一网络的中枢，是用这一个的钥匙做的。它们在哪里、什么时候开始的，都是它们自己说的：",
  ],
  other: ["0dc519fa", "证书 {code}，在 {origin}，{time} 开始"],
  compare: [
    "78fd3024",
    "如果你从备份恢复过这个中枢，到那台电脑上执行 batolin hub status：显示的核对码一样，才是你的。",
  ],
  no_terminal: ["911bd3cd", "不在终端里：给 --restored <certificate code>，或者 --not-me"],
  did_you: ["bbdba7cc", "是你恢复的，而且那边显示的核对码是 {code} 吗？"],
  which: ["2be5855c", "哪一个是你恢复的，而且那边显示的核对码一样？写编号（都不是就直接按回车）："],
  not_one: ["046c5484", "{given} 不是其中的一个：什么都没有变"],
  then_somebody: [
    "93f1aa7f",
    "那就是有人手里有这个中枢的备份，或者它的钥匙。这一个继续工作，但是要换一张新证书。",
  ],
  for_certain: ["8f5479f4", "确定没有一个是你的吗？"],
  nothing_changed: ["6726a7a7", "什么都没有变"],

  files_gone: ["b3b2d995", "中枢的文件不见了：什么都没有变"],
  not_stopped: [
    "aedd008a",
    "中枢（pid {pid}）没有停下来：什么都没有变。先执行 batolin hub stop，再执行一次这条命令",
  ],
  over: ["faa60b97", "这个中枢到此为止：这个网络的中枢是 {origin} 上的那个，证书 {code}"],
  aside: [
    "187024bb",
    "它的文件挪到了 {path}，里面有它的私钥和全部数据，batolin 一样都不删。确定不要了，由你自己删。",
  ],
  undelivered: [
    "b89cc8f0",
    "有 {n} 条消息它还没有送到，留在那里面，发消息的席位不会收到通知。备份之后在这个中枢上改过的，另一个里也没有。",
  ],
  others_follow: [
    "47852dc4",
    "别的电脑会自己找新的中枢，有 10 分钟找不到这一个，就跟过去。想马上跟：在那台电脑上执行 batolin device connect。",
  ],
  cannot_follow: [
    "f465dd8d",
    "这台电脑自己跟不过去了（超过了 30 天）：先在你的另一台电脑上执行 batolin device rejoin <this device>，再到这里执行 batolin device join --lan {address} --rejoin",
  ],
  not_yours: [
    "00c57e44",
    "不是你的：{others}。有人手里有这个中枢的备份。新的中枢用的是另一张证书；尽快把你的电脑都打开，让每一台先找到它，而不是那一个。",
  ],
  code_at: ["f8ae4715", "{origin} 上的 {code}"],
  mistake: ["9ed57f54", "如果是弄错了：batolin hub restore {path} --stale"],

  kept_not_yet: [
    "d0d230d7",
    "你的回答记下了，中枢还没有接着工作：看 batolin hub status（日志：{path}）",
  ],
  kept_not_started: ["e7d22995", "你的回答记下了，中枢没有起来：{why}"],
  goes_on: ["9bf8437f", "这个中枢继续工作"],
  kept_stopped: ["b812476f", "你的回答记下了；中枢现在停着，要启动它：batolin hub start"],
  rekey: [
    "cc687981",
    "有人手里有它的备份，能冒充它。现在就给它换一张新证书：在管理员的一台电脑上执行 batolin hub rekey。换之前，batolin doctor 会一直提醒。",
  ],
  went_with_it: [
    "71d87f51",
    "跟着另一个走了的电脑要重新加入：先执行 batolin device rejoin <device>，再在那台电脑上执行 batolin device join --lan <address> --rejoin。",
  ],
};

export const supersededWords = (language: Language) => speaker(en, zh, language);
export type SupersededWords = ReturnType<typeof supersededWords>;
