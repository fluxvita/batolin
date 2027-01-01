// The words of `batolin seat rm` (4.13, decision 0051): what becomes of a seat taken out of
// config.json. What is lost comes first, and both languages are reviewed.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_name: "takes the seat's name, [<line>:]<name>",
  bad_name: "give [<line>:]<name>: a line name, one colon, then the seat's name",
  not_a_session:
    "a session does not take a declared seat away: run batolin seat rm in your own terminal",
  needs_yes: "not in a terminal: give --yes once you have read what goes",

  take_out: "{file}: take out the declared seat {seat}",
  out_already:
    "{seat} is out of {file} already; its name and what waits for it go now, not only later",
  dropped: {
    one: "{n} message not delivered is dropped. A sender on this computer is told, one on another computer is not",
    other:
      "{n} messages not delivered are dropped. Senders on this computer are told, those on other computers are not",
  },
  refused: "new messages to it are refused at once",
  ends: "what batolin started for it ({state}) ends its turn, then stops",
  waits:
    "it waits for an answer: until it has one it does not stop, and its name and its messages stay. To stop it now, first: batolin seat stop {name} --line {line}",
  session: "the session {name} goes on, and is the seat until it is idle",
  session_now: "the session that is it now goes on, and is the seat until it is idle",
  comes_back:
    "the session named {seat} comes back as that seat, one that is not declared; rename it, or run batolin leave in it",
  stays:
    "it stays a seat, with its name and its messages: it was registered as well, or a session joined it by itself. batolin does not start it any more; batolin seat unregister gives its name up",
  stays_ends:
    "what batolin started for it ({state}) ends its turn, then stops; messages wait for the next session that is the seat",
  star: "it is the seat every other writes to on line {line} (star, in its rules)",
  primary: "it is among those batolin ui puts first (ui.primary in config.json)",
  ask: "Take {seat} out?",
  nothing_changed: "batolin: nothing changed",

  done: "{seat} is no longer declared",
  done_backup: "{seat} is no longer declared (config.json as it was: {path})",
  not_declared: "{seat} is not declared in config.json",
  file_changed: "config.json is not as it was when this was shown: look at it again",
} as const;

export const zh: Chinese<typeof en> = {
  one_name: ["bed6937a", "写席位的名字：[<line>:]<名字>"],
  bad_name: ["b7f8a916", "写成 [<line>:]<名字>：line 名、一个冒号、席位的名字"],
  not_a_session: ["ced92f14", "会话不能去掉声明过的席位：在你自己的终端里执行 batolin seat rm"],
  needs_yes: ["5d331d37", "不是在终端里执行的：看过会没有什么以后，加 --yes"],

  take_out: ["ee91f77c", "从 {file} 里去掉席位 {seat} 的声明"],
  out_already: [
    "e08d061d",
    "{file} 里已经没有 {seat} 了；它的名字和等着它的消息本来要过一阵才清，现在就清",
  ],
  dropped: ["2cb2d3c1", "{n} 条没送到的消息会丢。这台电脑上发的会收到通知，别的电脑上发的不会"],
  refused: ["c33f9031", "再发给它的消息当场拒收"],
  ends: ["6be0898b", "batolin 替它启动的会话（{state}）做完这一轮就停"],
  waits: [
    "47ad015b",
    "它在等人答复：答复之前不会停，名字和消息也都还在。想现在就停，先执行 batolin seat stop {name} --line {line}",
  ],
  session: ["95e45bcd", "会话 {name} 照常，空下来之前还是这个席位"],
  session_now: ["749fb422", "现在是这个席位的会话照常，空下来之前还是"],
  comes_back: [
    "a1efca0d",
    "名叫 {seat} 的会话会再回到这个席位，只是不再是声明过的；不想这样，就给它改名，或者在它里面执行 batolin leave",
  ],
  stays: [
    "e0da5624",
    "它还是席位，名字和消息都在：它另外登记过，或者有会话自己加入了。只是 batolin 不再启动它；连名字也不要了，用 batolin seat unregister",
  ],
  stays_ends: [
    "8a52b9fb",
    "batolin 替它启动的会话（{state}）做完这一轮就停；消息留着，等下一个当这个席位的会话",
  ],
  star: ["1a7a756b", "line {line} 的规则里它是中心席位（star），别的席位都往它那里发"],
  primary: ["90776f1e", "batolin ui 把它排在最前面（config.json 的 ui.primary）"],
  ask: ["003c9d93", "去掉 {seat} 吗？"],
  nothing_changed: ["88522ab2", "batolin: 什么都没有变"],

  done: ["af10d082", "{seat} 不再声明了"],
  done_backup: ["d903c5e8", "{seat} 不再声明了（原来的 config.json 在 {path}）"],
  not_declared: ["b72e81df", "config.json 里没有声明 {seat}"],
  file_changed: ["9f48c388", "刚才给你看过以后，config.json 又变了：再执行一次，重新看一遍"],
};

export const seatRmWords = (language: Language) => speaker(en, zh, language);
