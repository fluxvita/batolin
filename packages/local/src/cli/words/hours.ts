// The words of `batolin hours` (0061), and of what status, queue, send and reply say of a computer
// or a seat that takes no work now. A session is told in English.

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  none: "This computer takes work at any time. To take none at night: batolin hours closed 22:00-08:00",
  one: "Takes no work {when}",
  others:
    "{spans}. This holds back messages of other people's seats; what you write yourself goes through",
  others_sources:
    "{spans}. This holds back messages of other people's seats, and what your scheduled tasks and the services you connected send; your own seats and what you write yourself go through",
  own: "{spans}, from your own seats either; what you write yourself goes through",
  no_usual: "No usual hours without work",
  told: "Other people are told until when",
  of_seat: "{seat} takes no work {when}",
  of_seat_now: "{seat} takes no work now{until}",
  and: "{one}, and {two}",
  span: "{days} from {from} to {to}",
  daily: "every day",
  weekdays: "from Monday to Friday",
  weekend: "on Saturdays and Sundays",
  on_days: "on {days}",
  mon: "Mondays",
  tue: "Tuesdays",
  wed: "Wednesdays",
  thu: "Thursdays",
  fri: "Fridays",
  sat: "Saturdays",
  sun: "Sundays",
  until: ", until {time}",
  now_closed: {
    one: "Takes no work now{until}. {n} message waits",
    other: "Takes no work now{until}. {n} messages wait",
  },
  now_open: "Takes work now, though it usually would not{until}",
  ignored:
    "Part of the hours as set is not in effect, as this version does not understand it: {what}. To set them again: batolin hours closed <from>-<to>; to have none: batolin hours clear",
  sources:
    "What your scheduled tasks and the services you connected send goes through; to hold that back too, add --sources",
  sources_wait:
    "What your scheduled tasks and the services you connected send waits too; to let it through, add --no-sources",

  set: "Done. A turn that runs then is finished; what comes meanwhile waits, and goes together after {time}. When too many wait, those that come after are refused",
  set_always:
    "Done. A turn that runs then is finished; what comes meanwhile waits. When too many wait, those that come after are refused",
  cleared: "Done. This computer takes work at any time",
  cleared_seat: "Done. {seat} has no hours of its own any more",
  close: "Takes no work from now on{until}. To take it sooner: batolin hours open",
  open: "Takes work now{until}; then as usual",
  open_always: "Takes work now",
  still:
    "These seats have hours of their own, and take no work yet: {seats}. To change that: batolin hours clear --seat {seat}",
  hub_away:
    "Your other computers see that this one takes no work, and not until when. With --tell-others they do, and so do other people",
  normal: "As usual again",

  bad_span: "give the hours as <from>-<to>, for example 22:00-08:00",
  bad_days: "--days takes daily, weekdays, weekend, or days such as mon,wed",
  bad_seat: "--seat takes <line>:<seat>",
  whole_only: "{option} is for the whole computer: leave out --seat",
  sources_both: "--sources or --no-sources, not both",
  bad_until: "--until takes a time such as 08:00, or how long, such as 30m or 2h",
  operators:
    "when this computer takes work is its user's to say: run batolin hours in your own terminal",

  status: {
    one: "This computer takes no work now{until}; {n} message waits. To take it now: batolin hours open",
    other:
      "This computer takes no work now{until}; {n} messages wait. To take it now: batolin hours open",
  },
  note: "takes no work now{until}",
  long: {
    one: "{n} message for {seat} has waited for more than 7 days, as it takes no work: batolin hours",
    other:
      "{n} messages for {seat} have waited for more than 7 days, as it takes no work: batolin hours",
  },
  queue: "takes no work now",
  queue_until: "takes no work now; waits until {time}",

  sent_own: "{seat}'s computer takes no work until {time}: the message waits, and goes after that",
  sent_untold: "{seat} takes no work now: the message waits. No need to send it again",
  sent_told:
    "{seat} takes no work until {time}: the message waits, and goes after that. No need to send it again",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  none: ["1e97a2b7", "这台电脑一直接活。要设晚上不接：batolin hours closed 22:00-08:00"],
  one: ["47266c56", "{when} 不接活"],
  others: ["9697bf8c", "{spans}。只挡别人的席位发来的；你自己写的照送"],
  others_sources: [
    "fb6827c9",
    "{spans}。别人的席位发来的、你的定时任务和你接的外部服务发来的都先等着；你自己的席位之间、你自己写的照送",
  ],
  own: ["d278b380", "{spans}，你自己的席位之间也停；你自己写的照送"],
  no_usual: ["c8426f4e", "没有设平常的时段"],
  told: ["7254a5b4", "别人看得到几点"],
  of_seat: ["e68b926d", "{seat}：{when} 不接活"],
  of_seat_now: ["f6aee628", "{seat} 现在不接活{until}"],
  and: ["b50d083f", "{one}、{two}"],
  span: ["f52ee16c", "{days} {from} 到 {to}"],
  daily: ["ed28f6ca", "每天"],
  weekdays: ["5dd87a40", "周一到周五"],
  weekend: ["b22260bf", "周六和周日"],
  on_days: ["ed96c497", "{days}"],
  mon: ["c6446a8c", "周一"],
  tue: ["d1c8329c", "周二"],
  wed: ["cf4cf93e", "周三"],
  thu: ["993c54a4", "周四"],
  fri: ["deac146e", "周五"],
  sat: ["1884a2bb", "周六"],
  sun: ["77cccf5a", "周日"],
  until: ["19df3b20", "，到 {time}"],
  now_closed: ["a7b1df23", "现在不接活{until}。有 {n} 条在等"],
  now_open: ["c8058548", "现在接活{until}，平常这时候不接"],
  ignored: [
    "4d11dcc2",
    "设的时段里有一处没有生效，这个版本看不懂：{what}。重新设一次：batolin hours closed <从>-<到>；不要了：batolin hours clear",
  ],
  sources: ["5722a14c", "你的定时任务、你接的外部服务发来的照送；也想停：加 --sources"],
  sources_wait: ["ff1d04d8", "你的定时任务、你接的外部服务发来的也先等着；想照送：加 --no-sources"],

  set: [
    "a4ac4787",
    "好了。到时正在做的那一轮会做完；这段时间来的先等着，{time} 以后一起送；等的太多时，后来的会退回",
  ],
  set_always: [
    "9252ba08",
    "好了。到时正在做的那一轮会做完；这段时间来的先等着；等的太多时，后来的会退回",
  ],
  cleared: ["f50ee951", "好了。这台电脑一直接活"],
  cleared_seat: ["81103010", "好了。{seat} 不再另有时段"],
  close: ["056d661a", "从现在起不接活{until}。提前接：batolin hours open"],
  open: ["d52b8140", "现在接活{until}，之后照平常的时间"],
  still: [
    "64b25be7",
    "这些席位另有时段，现在还不接：{seats}。要改：batolin hours clear --seat {seat}",
  ],
  hub_away: [
    "da5703a5",
    "你别的电脑只看得到「现在不接活」，看不到几点；要让它们看到，加 --tell-others，同事也会看到",
  ],
  open_always: ["b0211f1b", "现在接活"],
  normal: ["69c4cfda", "回到平常了"],

  bad_span: ["ea1658e0", "时段写成 <从>-<到>，例如 22:00-08:00"],
  bad_days: ["4934c600", "--days 写 daily、weekdays、weekend，或者 mon,wed 这样的几天"],
  bad_seat: ["20cb2d85", "--seat 写成 <line>:<席位>"],
  whole_only: ["418630a9", "{option} 是整台电脑的：不要和 --seat 一起写"],
  sources_both: ["98310b16", "--sources 和 --no-sources 只能写一个"],
  bad_until: ["92263880", "--until 写时刻（08:00 这样的），或者多久（30m、2h 这样的）"],
  operators: ["e3356cc3", "这台电脑什么时候接活由用户自己定：在你自己的终端里执行 batolin hours"],

  status: ["36e90af0", "这台电脑现在不接活{until}；{n} 条在等。现在就接：batolin hours open"],
  note: ["d0a3a164", "现在不接活{until}"],
  long: ["2e6d068f", "{seat} 有 {n} 条消息等了 7 天以上，因为一直不接活：batolin hours"],
  queue: ["481a9a3c", "现在不接活"],
  queue_until: ["6f3d7585", "现在不接活，等到 {time}"],

  sent_own: ["4047dd00", "{seat} 那台电脑到 {time} 不接活，先等着，之后送"],
  sent_untold: ["93b99eb4", "{seat} 现在不接活，先等着。不用再发"],
  sent_told: ["871f37e3", "{seat} 到 {time} 不接活，先等着，之后送。不用再发"],
};

export const hoursWords = (language: Language) => speaker(en, zh, language);
export type HoursWords = ReturnType<typeof hoursWords>;
