// The words of `batolin local go-back` (4.13, decision 0066). What is gone by it, and what stays
// closed, a person agrees to: both languages are reviewed, as a page to confirm is.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  one_or_other: "--undo goes alone",
  goes: "This goes back to how it was before the upgrade from {from}. What came after {time} is gone: changes of rules, accounts, seats' names on the hub",
  hub_messages:
    "Messages that have not reached other computers yet are gone, and those waiting on this computer from or to seats registered since the upgrade may be gone too. The other computers connect by themselves after a while",
  again:
    "People let in since then have to be invited again, with a pairing code: {people}. Run batolin hub user add <name> --line <line>. In their own terminal they run, in turn: batolin device reset-key --force, batolin device join --lan <address> --pair -, batolin device lines add <line>",
  computers: "Computers that came since then have to join again: {devices}",
  still: "Of what you closed since then, this stays closed:",
  limits:
    "This does not stay closed: limits you added to the rules since (who may not write to whom, narrower subjects, lower numbers). These lines have their rules of before the upgrade; add the limits again once you are back: {lines}",
  revoked: "computers you revoked: {devices}",
  accounts_gone: "accounts you removed: {people}",
  off_line: "people taken off a line: {people}",
  lines_gone: "lines that were removed: {lines}",
  closed:
    "on {lines}, what was open then and is not just the same now is closed: open it again if you want it",
  reset:
    "Whoever had their passphrase reset since then needs that once more before they can confirm anything: {people}. This computer goes on with its present one",
  stale:
    "The hub got a new certificate (or was handed over) after the upgrade: none of the other computers connects by itself, and all {n} have to join again. Go back all the same?",
  stale_terminal:
    "the hub got a new certificate (or was handed over) after the upgrade, and every other computer has to join again: run this in a terminal, where it is asked",
  question: "Go back?",
  not_terminal: "not in a terminal: give --yes to go back",
  nothing_changed: "nothing changed",
  hub_stays:
    "the hub could not be stopped (pid {pid}): nothing changed. batolin hub stop, then run this again",
  local_stays:
    "the local process could not be stopped (pid {pid}): nothing changed. batolin local stop, then run this again",
  done: "The hub's data is as it was before the upgrade. Now run these in turn, and no other batolin command in between:",
  change_mind: "If you change your mind: batolin local go-back --undo, until {date}",
  aside:
    "The data from after the upgrade is in {dir}, with messages and the hub's key in it. {from} does not delete it for you: once you no longer need it, delete that directory yourself",
  not_needed:
    "This computer does not need this: install {from} again, and it goes on with the same data",
  hub_too:
    "The hub on this computer goes on with the newer version until you have {from} run it: batolin hub stop, then {start}. It cannot go back to {older} or earlier: those cannot read its data, and no copy from before that upgrade is here",
  handed_over:
    "This computer's hub was handed over to {to} and goes on there, so there is nothing to go back to here, and nothing changed. To have {from} on this computer again, install it: npm install --global @fluxvita/batolin@{from}",
  points_no_more:
    "One thing stops then: computers that have not connected since the hand-over find the new hub through the old one here until {date}, and {from} cannot do that. Have each of them on and connected once before you install it",
  handing_over:
    "the hub is being handed over to another computer: nothing changed. Run this again once that is done or has failed",
  no_copy:
    "There is no data from before an upgrade: none was kept, the {days} days are over, or it was deleted along with a line or an account that you removed",
  too_old:
    "There is no going back to {from}: that version has no way to restore a hub. Nothing changed",
  stopped:
    "Not gone back, and no data has changed, but the hub and batolin are stopped now: {why}. Run batolin start to start them",
  why_unreadable: "the hub's present data cannot be read",
  why_gone: "the copy from before the upgrade is not there any more",
  unreadable:
    "Nothing changed. The hub's present data cannot be read, so it is not known whom you revoked or removed since, and they could come in again",
  under_way:
    "Going back to {from} is under way. Go on with the commands below, or: batolin local go-back --undo",
  undone: "Not going back: the hub is as it was. batolin start starts it",
  nothing_to_undo: "there is no going back under way: nothing to undo",

  // Said by batolin start, once: a going back that is over, and no hub is here (go-back.ts).
  unfinished:
    "Going back to {from} was not finished, and the hub was not restored. Its data is still in {dir}. To go on with it, run: batolin hub restore {dir}",
  left_aside:
    "The hub's data of before you went back to {from} is still in {dir}. If you restored a hub after that, do not use it: computers revoked and people removed since could come in again; delete it yourself once you do not want it.",
  left_go_on: " If you did not, and want to go on with that hub: batolin hub restore {dir}",

  kept: "Your data from before the upgrade is kept until {date}. To go back to {from}: do not uninstall yet, and run batolin local go-back",
  no_room:
    "this computer's hub is stopped now, not upgraded, and its data has not changed: a copy of it is kept first, and {size} MB more is needed for that. Make room and run batolin start again. To do without the copy, add --no-copy: then there is no way back",
  copy_failed:
    "this computer's hub is stopped now, not upgraded, and its data has not changed: a copy of it is kept first, and that did not work ({why}). Run batolin start again. To do without the copy, add --no-copy: then there is no way back",
  goes_too:
    "The copy of your data from before the upgrade is deleted as well: after that there is no going back to {from}",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "不带参数"],
  one_or_other: ["850a938a", "--undo 要单独用"],
  goes: [
    "08948526",
    "退回 {from} 升级前的样子。{time} 以后的都没有了：改过的规则、账号、席位在中枢上的名字",
  ],
  hub_messages: [
    "f5729c58",
    "还没送到别的电脑的消息没有了；升级以后才登记的席位收发的、这台电脑上还没取走的，也可能没有了。别的电脑过一会儿会自己连上",
  ],
  again: [
    "a437b326",
    "之后请进来的人要用配对码重新请：{people}。执行 batolin hub user add <name> --line <line>。TA 们在自己的终端里依次执行 batolin device reset-key --force、batolin device join --lan <address> --pair -、batolin device lines add <line>",
  ],
  computers: ["e30e2e97", "之后加入的电脑要重新加入：{devices}"],
  still: ["01fd88e4", "之后收紧过的，这几样仍然算数："],
  limits: [
    "ed1e1a70",
    "不算数的：之后给规则加的限制（不许发给谁、收窄的范围、次数）。这几条 line 回到升级前的规则，退回以后请重新加：{lines}",
  ],
  revoked: ["f246d094", "吊销的电脑：{devices}"],
  accounts_gone: ["8d08a4a6", "删除的账号：{people}"],
  off_line: ["a1fa5c74", "从 line 上移除的人：{people}"],
  lines_gone: ["5870dd36", "去掉的 line：{lines}"],
  closed: ["622ee9c5", "{lines} 上，当时放开、现在不是一模一样的，都关上：还要的，请你重新放开"],
  reset: [
    "03ca023c",
    "之后重设过口令的人，要再重设一次才能确认事情：{people}。这台电脑照旧用现在的口令",
  ],
  stale: [
    "59b805fb",
    "升级以后中枢换过证书（或移交过），别的电脑都不会自己连上，{n} 台都要重新加入。还是要退？",
  ],
  stale_terminal: [
    "8c21e3a1",
    "升级以后中枢换过证书（或移交过），别的电脑都要重新加入：请在终端里执行，那里会问",
  ],
  question: ["19f46b48", "退回去吗？"],
  not_terminal: ["7f292c84", "不在终端里：要退回，加 --yes"],
  nothing_changed: ["6726a7a7", "什么都没改"],
  hub_stays: [
    "6ec35f53",
    "中枢停不下来（pid {pid}）：什么都没改。先执行 batolin hub stop，再执行一次这条命令",
  ],
  local_stays: [
    "97b7f9f0",
    "本机进程停不下来（pid {pid}）：什么都没改。先执行 batolin local stop，再执行一次这条命令",
  ],
  done: ["6c9cb971", "中枢的数据已经换回去了。接着依次执行，中间不要执行别的 batolin 命令："],
  change_mind: ["3182902c", "后悔了：batolin local go-back --undo，{date} 之前都行"],
  aside: [
    "142609ab",
    "升级以后的数据挪到了 {dir}，里面有消息和中枢的密钥，{from} 不会替你删。不再需要时，自己把这个目录删掉",
  ],
  not_needed: ["8360109c", "这台电脑不用这条命令：直接装回 {from} 就行，数据照旧能用"],
  hub_too: [
    "ffa9bfe6",
    "这台电脑上的中枢会接着用新版本，要让 {from} 来运行它：先执行 batolin hub stop，再执行 {start}。退不到 {older} 或更早：那些版本读不了现在的数据，这里也没有那次升级之前的副本",
  ],
  handed_over: [
    "db46d739",
    "这台电脑上的中枢已经移交给 {to}，在那边接着用，这里没有要退回的，什么都没有改。这台想用回 {from}，直接装：npm install --global @fluxvita/batolin@{from}",
  ],
  points_no_more: [
    "4f6a82dc",
    "装回以后有一件事会停：移交以后还没连上过的电脑，在 {date} 以前靠这台上的旧中枢找到新的，{from} 做不到。先让那些电脑都开机连上一次，再装",
  ],
  handing_over: [
    "f458f01d",
    "中枢正在移交给另一台电脑，什么都没有改。等移交完成或者失败了，再执行一次",
  ],
  no_copy: [
    "528084ad",
    "没有升级前的数据可以退回：没有留，或者过了 {days} 天，或者你移除 line、账号的时候一起删掉了",
  ],
  too_old: ["7bab7a59", "退不回 {from}：那个版本没有恢复中枢的办法。什么都没改"],
  stopped: [
    "843ed9aa",
    "没有退回，数据没有变，但中枢和 batolin 已经停了：{why}。执行 batolin start 把它们启动起来",
  ],
  why_unreadable: ["eaced88c", "现在的中枢数据读不出来"],
  why_gone: ["b85a6925", "升级前的那一份不在了"],
  unreadable: [
    "d08f282e",
    "什么都没改。现在的中枢数据读不出来，不知道之后吊销、移除过谁，恢复了他们就又进得来",
  ],
  under_way: [
    "3505130c",
    "正在退回 {from}。接着执行下面几条，或者不退了：batolin local go-back --undo",
  ],
  undone: ["8b69a8a4", "不退了：中枢还是原来那样。batolin start 把它启动起来"],
  nothing_to_undo: ["81eb7b80", "没有正在进行的退回：没有可以撤销的"],

  unfinished: [
    "c62e386a",
    "上次退回 {from} 没有做完，中枢没有恢复。它的数据还在 {dir}：要接着用，执行 batolin hub restore {dir}",
  ],
  left_aside: [
    "83de33e0",
    "{dir} 里还有上次退回 {from} 之前的中枢数据。那以后恢复过中枢的，不要用它：之后吊销的电脑、移除的人会重新进得来，不要了就自己删掉。",
  ],
  left_go_on: ["09541c65", "没有恢复过、想接着用的，执行 batolin hub restore {dir}"],
  kept: [
    "58fe0855",
    "升级前的数据留了一份，到 {date}。想退回 {from}：先不要卸载，执行 batolin local go-back",
  ],
  no_room: [
    "86ae92d8",
    "这台电脑的中枢现在停着，没有升级，数据也没有变：升级前要先留一份，还差 {size} MB 的地方。腾出地方，再执行一次 batolin start。不要这一份，加 --no-copy，那样就退不回去了",
  ],
  copy_failed: [
    "7c094627",
    "这台电脑的中枢现在停着，没有升级，数据也没有变：升级前要先留一份，没有留成（{why}）。再执行一次 batolin start。不要这一份，加 --no-copy，那样就退不回去了",
  ],
  goes_too: ["57c5ca97", "升级前留的那份数据也会整份删掉，之后就退不回 {from} 了"],
};

export const goingBackWords = (language: Language) => speaker(en, zh, language);
