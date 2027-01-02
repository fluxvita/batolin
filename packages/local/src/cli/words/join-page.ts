// The page on which a person answers an invitation (5.11 "一段话加入", decision record 0063), and the
// same in their terminal. The names in it are the inviter's own: what the text says of them, batolin
// cannot check, and the first sentence says so.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  title: "Join {from}'s hub?",
  title_waiting: "Waiting for {from} to let you in",
  title_in: "You are in",
  title_there: "You are on {from}'s hub already",
  title_not: "You have not joined {from}'s hub",
  unchecked:
    "The text you were sent says that this is {from}'s hub. batolin cannot check that. Ask them first: did you send me this?",
  can_do: "What {from} can do once you have joined",
  sees: "See what goes through this hub: the messages on this line, the names of your seats and of this computer, what the seats are doing and what they ask you, and the names and usage of the agent accounts on this computer",
  writes:
    "Write to your session and wake it, which uses your usage. The session may do what they say: read files, run commands, whatever it can do on this computer",
  trust: "So join only the hub of somebody you trust. To leave later: btl line leave {line}",
  how: "How you will join",
  name: "You are called {name} there",
  line: "You take part in {line}",
  session: "This session gets the messages for you: {session}, in {directory}",
  reach:
    "It and {from}'s {seats} can write to each other. batolin brings their messages to none of your other sessions",
  never_asks:
    "This session runs commands without asking you, and may do at once what others write to it.",
  i_know: "I know, use it",
  may_not_ask:
    "batolin does not know whether this session asks you before it runs a command. Let it get the messages only if it does",
  answer_session: "Join, and let this session get the messages",
  answer_only: "Join only, and choose a session later",
  answer_no: "Do not join",

  code: "Check code: {code}",
  read_code: "Read it to {from} now, in person or by phone, not by chat",
  by_itself:
    "This page changes by itself once they have let you in. There is nothing else for you to do",
  waiting: "Waiting for {from}, for {n} minutes so far, until {time} at the latest",
  if_closed: "What if I close this page?",
  closed:
    "You can close this page, and the computer too: it goes on waiting. To see the code again, tell that session: open the page for joining again",
  step_join: "Join",
  step_read: "Read out the code",
  step_let_in: "{from} lets you in",
  step_in: "You are in",
  seat_later: "To let a session get the messages, tell it: run batolin join {line}:{prefix}desk",
  code_changed:
    "The check code has changed, and {old} is no longer good. Read the new one to {from}",
  away: "{from}'s hub cannot be reached for now, and batolin goes on trying. You have to be on the same network, and their computer has to be on",

  another_there:
    "The hub at that address is not the one you asked. If you changed networks, go back to the one before. Or {from} has changed the hub: ask them. If so, this check code is of no use any more, and they have to send a new text",
  carries:
    "There is nothing else for you to do. That session goes on from here, and tells you when it is done",
  title_one_more: "You are in, with one thing left to do",
  skips_now:
    "That session now runs commands without asking you, so it was not given the messages. To use it all the same, tell it: run batolin join {line}:{prefix}desk",
  being_told: "That session is being told to go on",
  tell_it: "Go back to that session and tell it that you are in",
  not_them: "{from} said that this is not you. Call them, and have them send a new text",
  invite_cancelled:
    "{from} took this invitation back. If you still want to join, have them send a new text",
  another_admitted:
    "{from} let another computer in with this invitation. If it is not yours, call them at once",
  hub_changed:
    "{from}'s hub has changed, and this invitation is no longer good. Have them send a new text",
  waited:
    "Nobody let you in within 24 hours, and this request has ended. Have {from} send a new text",
  declined: "You have not joined, and they were not told",
  differs:
    "{from} changed this when letting you in. Look again: {changes}. Do you still want to join?",
  now_name: "You are now called {name} there",
  now_line: 'The line is now "{line}"',
  now_prefix: "The names of your seats there now begin with {prefix}",
  now_seats: "It can now exchange messages with {seats}",
  now_wake: "You can now wake each other, which uses your usage",
  now_no_wake:
    "You no longer wake each other: messages come with the next thing you write in the session",
  now_devices:
    'The account {name} has another computer already. If that is not yours, choose "Do not join", and call {from}',
  unclear:
    "You have not joined: {from}'s hub did not say clearly what you were let in to. Have them upgrade batolin and send a new text",
  session_changed: "Another session is asking now. Please look again",
  mode_changed: "Whether this session asks before running commands has changed. Please look again",
  view_changed: "What is shown here has changed. Please look again",

  no_hub:
    "Not asked yet: {from}'s hub cannot be reached. You have to be on the same network, and their computer has to be on. Then click again",
  kept_off:
    "If you are on the same network and their computer is on, this Mac may be keeping batolin off the local network. In System Settings, Privacy & Security, Local Network, turn on every app you run sessions in; then, in one of them, run batolin local stop and batolin start: the switch alone changes nothing. {after}",
  kept_off_page:
    "This page closes with it: go back to that session, and have it run the command again",
  kept_off_here: "Once that is done, run this command again",
  kept_off_unlisted:
    "If your app is not in that list, run the two commands in the system's own Terminal: that holds until the computer is restarted",
  failed:
    "Not asked yet, and nothing has changed. Click again; if it goes on, show this page to {from}",
  full: "Others are asking with this invitation already. Call {from} and say so",
  same_line:
    "This computer has a line called {line} already, and two cannot have the same name. Have {from} invite you to another line",
  other_hub:
    "This computer has joined the hub at {address} already, and cannot join another. Tell {from}, and do not leave that one by yourself",
  this_hub:
    'This computer is on {from}\'s hub already, and need not join again. Have them invite you to "{line}"',
  not_known:
    "{from}'s hub does not know this computer any more: they have probably restored an earlier backup. Ask them first. If so, have them invite you again with a pairing code (an invitation like this one does not work here). In your own terminal, run batolin device reset-key --force first, then join with the code. If another computer of yours is on their hub, you need no code: after reset-key, join with batolin device join --lan, and approve it there",
  this_line:
    'You are in already, on "{line}". To let a session get the messages, tell it: run batolin join {line}:{prefix}desk',
  elsewhere: "This computer joined another hub meanwhile, and this request has ended",
  no_reason: "You were not let in, and the hub did not say why. Call {from} and ask",
  too_late: "This invitation has expired. Have {from} send a new text",
  replaces:
    'You are still waiting for {from} to let you in to "{line}". Joining here ends that request',
} as const;

export const zh: Chinese<typeof en> = {
  title: ["d35c82fd", "加入 {from} 的中枢？"],
  title_waiting: ["d9cb8d2a", "等 {from} 放行"],
  title_in: ["0c6dac04", "你进来了"],
  title_there: ["1ba4ce78", "你已经在 {from} 的中枢上了"],
  title_not: ["5a5fe52e", "没有加入 {from} 的中枢"],
  unchecked: [
    "03da4938",
    "这段话说，这是 {from} 的中枢。batolin 核实不了。先问 TA 一句：是你发给我的吗？",
  ],
  can_do: ["3ece23e4", "加入以后，{from} 能做什么"],
  sees: [
    "816f503f",
    "看到经过这个中枢的东西：这条 line 上的消息，你的席位和这台电脑的名字，席位在忙什么、问你什么，这台电脑上 Agent 账号的名字和用量",
  ],
  writes: [
    "765978bc",
    "给你的会话写消息，叫醒它，花你的额度。会话可能照着做：读文件、执行命令，它在这台电脑上能做的都算",
  ],
  trust: ["6ac75dce", "所以，只加入你信得过的人的中枢。以后想退出：btl line leave {line}"],
  how: ["ad386039", "你会这样加入"],
  name: ["4077a9fa", "你在那里叫 {name}"],
  line: ["8e7e898f", "参加 {line}"],
  session: ["3b8c9352", "替你收消息的是这个会话：{session}，开在 {directory}"],
  reach: ["b30cafd3", "它和 {from} 的 {seats} 能互发消息。batolin 不会把 TA 的消息送给你别的会话"],
  never_asks: ["e3349bd7", "这个会话执行命令之前不会问你，别人写来的话它可能直接照做。"],
  i_know: ["a2310777", "我知道，就用它"],
  may_not_ask: ["c5b1dfe6", "batolin 不知道这个会话执行命令之前问不问你。会问你的，才让它收消息"],
  answer_session: ["5bf88d10", "加入，让这个会话收消息"],
  answer_only: ["d216d59a", "只加入，会话以后再说"],
  answer_no: ["816d5299", "不加入"],

  code: ["05994789", "核对码：{code}"],
  read_code: ["97597fe7", "现在当面或打电话念给 {from}，不要用聊天发"],
  by_itself: ["fa03a4f3", "TA 放行以后这一页会自己变，你不用再做什么"],
  waiting: ["99541e36", "正在等 {from}，已经等了 {n} 分钟。最晚等到 {time}"],
  if_closed: ["4652af5a", "关了这一页怎么办"],
  closed: [
    "4f7c5009",
    "关了这一页、合上电脑都不要紧，会接着等。想再看核对码，就跟那个会话说：再打开加入那一页",
  ],
  step_join: ["fd30fe68", "加入"],
  step_read: ["5aeb2907", "念核对码"],
  step_let_in: ["7d0f6aca", "等 {from} 放行"],
  step_in: ["0c6dac04", "进来了"],
  seat_later: [
    "a6c6bcc6",
    "要让哪个会话收消息，就在那个会话里说：执行 batolin join {line}:{prefix}desk",
  ],
  code_changed: ["b8042c81", "核对码变了，原来的 {old} 不能用了。请把新的重新念给 {from}"],
  away: [
    "7b08458a",
    "现在连不上 {from} 的中枢，会接着试。你们要在同一个网络里，对方的电脑也要开着",
  ],

  another_there: [
    "0ada471f",
    "那个地址上现在不是原来的中枢。要是你换了网络，回到原来的网络就好；也可能 {from} 换过中枢，问 TA 一句：换过的话，这个核对码就没用了，请 TA 重新发一段",
  ],
  carries: ["3509c751", "不用再做什么。那个会话会接着做，好了会告诉你"],
  title_one_more: ["7df42879", "你进来了，还差一步"],
  skips_now: [
    "d037d414",
    "那个会话现在执行命令之前不会问你，所以没有让它收消息。还是要用它，就在那个会话里说：执行 batolin join {line}:{prefix}desk",
  ],
  being_told: ["149c46ae", "正在叫那个会话接着做"],
  tell_it: ["9e60e3f3", "回到那个会话说一声「放行了」"],
  not_them: ["3d30e0d4", "{from} 说这不是你。打电话问一声，请 TA 重新发一段"],
  invite_cancelled: ["93b69061", "{from} 撤回了这份邀请。还要加入的，请 TA 重新发一段"],
  another_admitted: [
    "ead17d59",
    "{from} 用这份邀请放行了另一台电脑。那台不是你的，马上打电话告诉 TA",
  ],
  hub_changed: ["a63bb940", "{from} 的中枢换过了，这份邀请不能用了。请 TA 重新发一段"],
  waited: ["f05d93fe", "等了 24 小时没有放行，这次申请作废了。请 {from} 重新发一段"],
  declined: ["d9dd9d3f", "没有加入，也没有告诉对方"],
  differs: ["f7bc2c35", "{from} 放行时改了这些，再看一遍：{changes}。还加入吗？"],
  now_name: ["04e4660c", "你在那里改叫 {name}"],
  now_line: ["cbaef961", "参加的 line 改成「{line}」"],
  now_prefix: ["82fafff1", "你在那里的席位，名字改成以 {prefix} 开头"],
  now_seats: ["b00c8dd4", "能和它互发消息的改成 {seats}"],
  now_wake: ["d04bdd99", "现在能互相叫醒，会花你的额度"],
  now_no_wake: ["0a8feb06", "不再互相叫醒，消息等你下次在会话里说话时送到"],
  now_devices: [
    "b25c4945",
    "{name} 这个账号下已经有别的电脑。那不是你的，就选「不加入」，打电话告诉 {from}",
  ],
  unclear: [
    "fa83da7d",
    "没有加入：{from} 的中枢没有说清楚放行了什么。请 TA 升级 batolin，再重新发一段",
  ],
  session_changed: ["1416561d", "来申请的换了一个会话，请再看一遍"],
  mode_changed: ["0301c522", "这个会话执行命令之前问不问你已经变了，请再看一遍"],
  view_changed: ["7178f3a7", "这里显示的内容已经变了，请再看一遍"],

  no_hub: [
    "03a80e50",
    "还没有申请成：连不上 {from} 的中枢。你们要在同一个网络里，对方的电脑也要开着。好了以后再点一次",
  ],
  kept_off: [
    "e7a7747b",
    "你们在同一个网络、对方的电脑也开着的话，可能是这台 Mac 没有让 batolin 访问本地网络。在「系统设置 → 隐私与安全性 → 本地网络」里，把你开会话用的程序都打开，再在其中一个里面依次执行 batolin local stop、batolin start：只打开开关不管用。{after}",
  ],
  kept_off_page: ["39e41070", "这一页会跟着关掉：回到那个会话，让它把命令再执行一次"],
  kept_off_here: ["a2acdc72", "做完以后，把这条命令再执行一次"],
  kept_off_unlisted: [
    "e83fbdec",
    "列表里没有你的程序，就在系统自带的「终端」里执行这两条，管到下次重启电脑",
  ],
  failed: ["365dc12f", "还没有申请成，什么都没变。再点一次试试；还是不行，把这一页给 {from} 看"],
  full: ["86032c76", "已经有别人用这份邀请在申请了。打电话告诉 {from}"],
  same_line: [
    "120bed41",
    "这台电脑上已经有一条叫 {line} 的 line，两条不能同名。请 {from} 换一条 line 来邀请你",
  ],
  other_hub: [
    "9a3d05ee",
    "这台电脑已经加入了 {address} 的中枢，不能再加入一个。先告诉 {from}，不要自己退出那一个",
  ],
  this_hub: [
    "6f6a08dc",
    "这台电脑已经在 {from} 的中枢上了，不用再加入。请 TA 直接邀请你参加「{line}」",
  ],
  not_known: [
    "9bb08596",
    "{from} 的中枢已经不认识这台电脑，多半是 TA 恢复过以前的备份。先问 TA 一句；是的话，请 TA 用配对码重新请你（这样的邀请这次用不了），你在自己的终端里先执行 batolin device reset-key --force，再用配对码加入。你另有电脑连着 TA 的中枢的，不用配对码：执行完 reset-key，用 batolin device join --lan 加入，在那台上批准",
  ],
  this_line: [
    "5a7021e6",
    "你已经进来了，在「{line}」上。要让哪个会话收消息，就在那个会话里说：执行 batolin join {line}:{prefix}desk",
  ],
  elsewhere: ["eb68ea44", "等的时候，这台电脑加入了别的中枢，这次申请就作废了"],
  no_reason: ["a4217ee4", "这次没有让你进来，中枢没有说为什么。打电话问一下 {from}"],
  too_late: ["b614c5c5", "这份邀请已经过期了。请 {from} 重新发一段"],
  replaces: ["198440fc", "你还在等 {from} 放行你进「{line}」。在这里加入，那次申请就作废了"],
};

export const joinPageWords = (language: Language) => speaker(en, zh, language);
export type JoinPageWords = ReturnType<typeof joinPageWords>;
