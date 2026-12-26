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
  at_hand: "Is that device at hand, and does it show the check code {code}?",

  none: "no join is waiting",
  cleared: "the join {index} is cleared",
  none_chosen: "none chosen: nothing claimed",
  nothing_sent: "nothing sent; the approval stays pending until it expires",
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

  none: ["249933b9", "没有电脑在等批准"],
  cleared: ["e2a55767", "第 {index} 个申请清掉了"],
  none_chosen: ["16784897", "没有选，什么都没有动"],
  nothing_sent: ["efe05c0f", "什么都没有发出去。这份申请还在，到过期为止"],
  approved: ["765de5e6", "已批准，它加入了你的账号：{name}"],
  refused: ["84247e15", "已拒绝：那台电脑没有被批准，它可以再申请"],
  other: ["97cdefb6", "提案 {id}：{state}"],
  other_why: ["1d34b9d8", "提案 {id}：{state}（{reason}）"],
};

export const approveWords = (language: Language) => speaker(en, zh, language);
