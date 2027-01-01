// The words of `batolin hub remove` (5.11): a hub put aside, or what is left of one handed over
// deleted. Which of the two it is, and who is left without a hub, is said before the question.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  unexpected: "unexpected argument {given}",
  none: "no hub on this machine",
  none_now: "no hub on this machine (one was here, and was handed over)",
  unread:
    "the hub's storage could not be read, so what would be removed is not known: nothing changed",
  unread_then: "Try again in a moment; batolin hub status says how it stands.",
  running: "the hub is running: nothing changed",
  running_then: "batolin hub stop first, then batolin hub remove",
  started: "the hub has started meanwhile: nothing changed",
  started_then: "batolin hub stop first",

  no_hub_more: {
    one: "Once this is done, this computer is no hub any more. Now it is the hub of network {id} (administrator {admin}), with {n} computer registered in it",
    other:
      "Once this is done, this computer is no hub any more. Now it is the hub of network {id} (administrator {admin}), with {n} computers registered in it",
  },
  no_admin: "none",
  used_mine:
    "It is in use: this computer belongs to it. Every computer in it is left without a hub, and what they share stops.",
  used_ran:
    "It is in use: it ran in the last 7 days, with other computers registered in it. Every computer in it is left without a hub, and what they share stops.",
  used_both:
    "It is in use: this computer belongs to it, and it ran in the last 7 days, with other computers registered in it. Every computer in it is left without a hub, and what they share stops.",
  hand_over: "To keep the network, hand the hub over first: batolin hub handover <device>",
  later:
    "The network has another hub since, at {origin}, and this computer belongs to that one: it goes on without this one.",
  not_deleted: "Nothing is deleted: the hub's data is put aside on this computer.",
  in_terminal: "a hub in use is removed only in a terminal, by typing its network's id",
  in_terminal_then: "--yes does not stand for that: run batolin hub remove in your own terminal",
  needs_yes: "not in a terminal: give --yes once you have read what goes",
  type_id: "Type the first {n} characters of its network's id to remove it: ",
  put_aside: "Put the hub aside?",
  nothing_changed: "batolin: nothing changed",

  aside: "the hub is put aside: {path}",
  aside_holds:
    "It holds the hub's private key and all its state. Delete it yourself once you are sure.",
  still_registered:
    "This computer is still registered to that hub: batolin device reset-key --force lets it join another, or set one up",

  deleted_for_good:
    "The private key and the data of this hub are deleted, for good. It was handed over to {to}, and only tells computers that have not followed yet where the network went: those have to join again. The network itself goes on there.",
  delete: "Delete it?",
  not_stopped:
    "the hub (pid {pid}) has not stopped: nothing removed. batolin hub stop, then this again",
  retired: "the hub handed over to {to} is removed; batolin hub status says where it went",
} as const;

export const zh: Chinese<typeof en> = {
  unexpected: ["4fefb0b8", "多了一个参数 {given}"],
  none: ["33969fe9", "这台电脑不是中枢"],
  none_now: ["b915f7d8", "这台电脑不是中枢（以前是，已经移交出去了）"],
  unread: ["c242735e", "读不出中枢的数据，不知道会去掉什么：什么都没有变"],
  unread_then: ["42ba8752", "过一会儿再试；batolin hub status 看现在怎样。"],
  running: ["8715552d", "中枢还在运行：什么都没有变"],
  running_then: ["8f5a3458", "先执行 batolin hub stop，再执行 batolin hub remove"],
  started: ["a877d32d", "中枢刚才又起来了：什么都没有变"],
  started_then: ["ef3a9655", "先执行 batolin hub stop"],

  no_hub_more: [
    "7da6225d",
    "做完以后，这台电脑就不再是中枢。它现在是网络 {id} 的中枢（管理员 {admin}），登记着 {n} 台电脑",
  ],
  no_admin: ["140bedbf", "没有"],
  used_mine: [
    "0ab7e142",
    "它还在用：这台电脑用的就是它。去掉以后，登记在上面的电脑都没有中枢可连，它们共享的就断了。",
  ],
  used_ran: [
    "7b290c18",
    "它还在用：最近 7 天运行过，还登记着别的电脑。去掉以后，这些电脑都没有中枢可连，它们共享的就断了。",
  ],
  used_both: [
    "fea05e60",
    "它还在用：这台电脑用的就是它，最近 7 天也运行过，还登记着别的电脑。去掉以后，登记在上面的电脑都没有中枢可连，它们共享的就断了。",
  ],
  hand_over: ["1ffbdb03", "想让网络接着用，先把中枢移交出去：batolin hub handover <电脑>"],
  later: [
    "3a8ccf44",
    "这个网络后来有了别的中枢（{origin}），这台电脑用的是那个：没有这一个，它照常。",
  ],
  not_deleted: ["7558a753", "数据不删：中枢的数据挪到旁边，还在这台电脑上。"],
  in_terminal: ["80071ca3", "还在用的中枢，只能在终端里输入网络编号才能去掉"],
  in_terminal_then: ["de786312", "--yes 不能代替：在你自己的终端里执行 batolin hub remove"],
  needs_yes: ["5d331d37", "不是在终端里执行的：看过会去掉什么以后，加 --yes"],
  type_id: ["d3bf4f5e", "要去掉，输入网络编号的前 {n} 个字符："],
  put_aside: ["8892d9ca", "把中枢挪开吗？"],
  nothing_changed: ["88522ab2", "batolin: 什么都没有变"],

  aside: ["d74aedd2", "中枢已经挪开：{path}"],
  aside_holds: ["ab8ec1d3", "里面有中枢的私钥和全部数据。确定不要了，自己把它删掉。"],
  still_registered: [
    "094c1a44",
    "这台电脑还登记在那个中枢上：要加入别的，或者自己另建一个，先执行 batolin device reset-key --force",
  ],

  deleted_for_good: [
    "c7d8349c",
    "这个中枢的私钥和数据会删掉，找不回来。它已经移交给 {to}，现在只给还没跟过去的电脑指路：删掉以后，那几台要重新加入。网络在那边照常。",
  ],
  delete: ["57de90ec", "删掉吗？"],
  not_stopped: [
    "53baef7e",
    "中枢（pid {pid}）没有停下来：什么都没删。先执行 batolin hub stop，再执行这条",
  ],
  retired: ["c0bcc103", "移交给 {to} 的中枢已经从这台电脑上删掉；batolin hub status 看它去了哪里"],
};

export const hubRemoveWords = (language: Language) => speaker(en, zh, language);
