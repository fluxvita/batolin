// The words of `batolin device approve`; the page it shows is confirm-page.ts's.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  list_alone: "--list and --reject <index> take nothing else",
  reject_index: "--reject takes an index from batolin device approve --list",
  not_terminal:
    "not in a terminal: approving a device is comparing its check code, which a person does",
  one_code: "takes the user code the new device shows, or nothing",
  is_check_code:
    "that is the check code, which is for comparing: type the user code the new device shows (XXXX-XXXX, 8 letters); this command then shows the check code to compare",
  bad_code:
    "a user code is 8 letters (BCDFGHJKLMNPQRSTVWXZ), as the new device shows it: XXXX-XXXX",
  no_such_code:
    "no join is waiting with this user code. Wrong codes are counted: five lock this device for a quarter of an hour, so copy it from the new device rather than try again",
  not_waiting:
    "that join is no longer waiting (claimed, cleared or expired meanwhile): run this again",
  none_first:
    "no join is waiting for approval: run batolin device join --lan <hub address> on the new device first",
  bad_join: "the hub listed a join that is not one",

  which: "Which device do you want to approve?",
  compared_next: "Its check code is compared next.",
  waiting: "{index}  {name}  from {address}  since {time}",
  waiting_rejoin: "{index}  {name}  from {address}  since {time}  (rejoining)",
  // Of a device that joins again, which stays whose it is; of a new one, whose.
  at_hand: "Is that device at hand, and does it show the check code {code}?",
  compare:
    "A check code proves that the two computers are talking to each other, with nobody in between. Compare it on both screens, all of it.",
  whose: "Does that computer show {code} too, and whose is it?",
  whose_mine: "The same, and it is mine",
  whose_theirs: "It is somebody else's",
  whose_no: "It is not the same, or I am not adding a computer",
  not_theirs:
    "Not approved. To let somebody else in, the hub's administrator (you, it may be) runs: batolin hub user add <name>, and gives them the pairing code",

  none: "no join is waiting",
  cleared: "the join {index} is cleared",
  none_chosen: "none chosen: nothing claimed",
  left: "Not approved. Its request ends by itself at {time}",
  // After not_theirs, which says the first half.
  left_theirs: "Its request ends by itself at {time}",
  approved: "approved, it joins your account: {name}",
  refused: "refused: the device was not approved; it can join again",
  other: "proposal {id}: {state}",
  other_why: "proposal {id}: {state} ({reason})",
} as const;

export const zh: Chinese<typeof en> = {
  list_alone: ["cdf9623c", "--list 和 --reject <index> 后面不能再写别的"],
  reject_index: ["31e69b38", "--reject 后面写 batolin device approve --list 里的序号"],
  not_terminal: ["eaac6ca0", "不在终端里：批准电脑要由人来比对核对码"],
  one_code: ["67a77fa5", "写新电脑显示的加入码，或者什么都不写"],
  is_check_code: [
    "40d4a268",
    "这是核对码，是用来比对的。要输入的是新电脑显示的加入码（XXXX-XXXX，8 个字母），之后这条命令会显示核对码让你比对",
  ],
  bad_code: ["84866ae7", "加入码是 8 个字母（BCDFGHJKLMNPQRSTVWXZ），照新电脑显示的写：XXXX-XXXX"],
  no_such_code: [
    "a09d6830",
    "没有电脑在用这个加入码等。输错会计数，错五次这台电脑会锁一刻钟：照新电脑上的抄，不要反复试",
  ],
  not_waiting: [
    "89bc2e96",
    "那台电脑已经不在等了（别处处理了、清掉了，或者过期了）。再执行一次这条命令",
  ],
  none_first: [
    "df62dcd4",
    "没有电脑在等批准。先在新电脑上执行：batolin device join --lan <hub address>",
  ],
  bad_join: ["76322480", "中枢列出的一个申请不合格"],

  which: ["19402896", "要批准哪一台电脑？"],
  compared_next: ["40a857b0", "下一步要比对它的核对码。"],
  waiting: ["07488bf7", "{index}  {name}  来自 {address}  {time} 起在等"],
  waiting_rejoin: ["7ac292ff", "{index}  {name}  来自 {address}  {time} 起在等  （重新加入）"],
  at_hand: ["474d7f76", "那台电脑在你手边，显示的核对码也是 {code}，对吗？"],
  compare: [
    "de3400a4",
    "核对码用来证明两台电脑是直接在和对方通信，中间没有别人。在两边屏幕上比对，每一位都要一样。",
  ],
  whose: ["e1585834", "那台电脑显示的核对码也是 {code} 吗？它是谁的？"],
  whose_mine: ["1c50d327", "一样，是我自己的电脑"],
  whose_theirs: ["553dbaf3", "是同事或别人的电脑"],
  whose_no: ["f860ae65", "不一样，或者我没有在加电脑"],
  not_theirs: [
    "59502cbd",
    "没有批准。要请别人加入，请中枢的管理员（可能就是你）执行：batolin hub user add <名字>，再把配对码给 TA",
  ],

  none: ["249933b9", "没有电脑在等批准"],
  cleared: ["e2a55767", "第 {index} 个申请清掉了"],
  none_chosen: ["16784897", "没有选，什么都没有动"],
  left: ["6b686d4c", "没有批准。它的申请到 {time} 自己过期"],
  left_theirs: ["96c24ec8", "它的申请到 {time} 自己过期"],
  approved: ["765de5e6", "已批准，它加入了你的账号：{name}"],
  refused: ["84247e15", "已拒绝：那台电脑没有被批准，它可以再申请"],
  other: ["97cdefb6", "提案 {id}：{state}"],
  other_why: ["1d34b9d8", "提案 {id}：{state}（{reason}）"],
};

export const approveWords = (language: Language) => speaker(en, zh, language);
