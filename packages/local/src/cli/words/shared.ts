// What `batolin status` and `batolin doctor` both say of a seat, a line, a session or a hub: how a
// start failed, why a session cannot answer, what is about to be cleared here.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  day_near: "this computer has {left} of {max} wake-ups left today on line {line}",
  day_used: "this computer has used all {max} wake-ups of the last 24 hours on line {line}",
  comes_back: "; the earliest of them comes back at {time}, the others after it",

  covered: "is not started: {why}",
  // The program of a seat's host is not here (4.14 `no_adapter` with its `command`).
  no_program:
    "{command} was not found on this computer, so its messages wait. Install it, then run batolin start in a terminal that has it",
  no_code: "no code",
  // A seat blocked on a turn that a host error ended, by its class (4.16).
  turn_account: "its last turn stopped: its account or key was not accepted",
  turn_quota: "its last turn stopped: its account's quota is used up",
  turn_transient: "its last turn stopped: the model's service had an error",
  turn_request: "its last turn stopped: the model's service refused the request",
  turn_unknown: "its last turn stopped: its host reported an error",
  // As the dsh adapter gives them (adapters/dsh/failures.ts), word for word.
  dsh_no_key: "dsh has no API key for this seat's provider: store it in dsh (dsh web, Models)",
  dsh_signed_out: "dsh is not signed in to DeepSeek: sign in with dsh",
  dsh_key_refused: "dsh's API key was refused: put in one that works",
  // As the OpenCode adapter gives them (adapters/opencode/rules.ts), word for word.
  opencode_account:
    "OpenCode is logged in to an OpenCode account, which brings settings of its own, so this seat is not started. Log out: opencode auth logout opencode (your own OpenCode is logged out too). Then log in with a provider's key: opencode auth login opencode-go",
  opencode_server:
    "OpenCode is logged in to {server}, which brings settings of its own, so this seat is not started. Log out of it in OpenCode (yours is logged out too), and log in with a provider's key",
  // As every adapter gives it (adapters/start-error.ts), word for word.
  no_directory: "its directory {dir} does not exist",
  // As the OpenCode adapter gives them (adapters/opencode/prepare.ts), word for word.
  program_not_there: "its program {exe} is not there",
  program_does_not_run: "its program {exe} does not run: {exe} --version in a terminal shows why",
  start_backoff:
    "could not be started at {at} ({why}); it is tried again at {time}, or now with {command}",
  start_on_message:
    "could not be started at {at} ({why}); it is tried again when a message can wake it, or now with {command}",
  start_restarts:
    "could not be started at {at} ({why}) after {restarts} restarts within {minutes} minutes, and is failed: it is not tried again; once the cause is dealt with, run {command}",
  start_failed:
    "could not be started at {at} ({why}) and is failed: it is not tried again; once the cause is dealt with, run {command}",
  waits_session:
    "waiting since {since} for its session {session}, which is open elsewhere (looked at again at {next}): close it there and the seat goes on in it; or give that session the seat with batolin seat rebind; or give its conversation up and start a new one with batolin seat start {seat} --line {line} --new-session",

  mute_no_tool:
    "the mode of its dsh session has no batolin tool (dsh's Chat mode has none): it cannot answer, so its messages wait; open a session in Standard mode and have it join this seat, which it can once this one has been so for 3 minutes",
  mute: "it receives messages and cannot answer them: {why}; {fix}",
  mute_cause: "it receives messages and cannot answer them: {why} ({cause}); {fix}",
  mute_unknown:
    "its session cannot answer, for a reason this command does not know ({reason}): update batolin",
  mute_tool:
    "it receives messages and cannot answer them, as batolin's tool does not work for it: {why}; {fix}",
  mute_tool_cause:
    "it receives messages and cannot answer them, as batolin's tool does not work for it: {why} ({cause}); {fix}",
  note_no_tool: "cannot answer: its mode has no batolin tool; messages wait",
  note: "receives only, cannot answer: {why}",
  note_tool: "receives only: batolin's tool does not work for it: {why}",
  note_unknown: "cannot answer ({reason})",
  why_declared: "its start.options.batolin_socket is deny",
  fix_declared: "take that out of config.json to let it answer",
  why_collaborators: "other people take part in its line",
  fix_collaborators:
    'it can answer again by itself once they have all left. For it to answer while they are there: set start.options.batolin_socket to "allow" in config.json, if its session, which can read your files, may send to them',
  why_line_pending: "who takes part in its line is not known yet",
  fix_line_pending: "it can answer again once the line has been read from its cloud or hub",
  why_platform: "its host's sandbox is let through on macOS only so far",
  fix_platform:
    "only start.permission_mode danger-full-access, which has no sandbox at all, lets it answer here",
  why_socket_path: "the path of its endpoint would be longer than the system takes",
  fix_socket_path: "have batolin's data directory (BATOLIN_HOME) at a shorter path",
  why_socket_failed: "its endpoint could not be made",
  fix_socket_failed: "it is tried again when the seat is next started",
  why_tool_platform: "this system has no such endpoint",
  fix_tool_platform: "have this seat on another computer, or of another host",

  host_retrying: "the model's service does not answer; it tries again by itself",
  host_read_only_for_now:
    "runs read-only for now: its directory is too large to be checked in time. If it stays so, give it a smaller one (start.cwd)",
  host_unknown: "its host: {note}",
  host_read_only_long:
    "{where} could not change files in its last {batches} batches, and runs read-only for now: its directory is too large to be checked in time. If it stays so, give it a smaller one (start.cwd)",

  off_line:
    "you take part in the line {line} of {user} no more, since {time}. What is on this computer stays, as a line of its own: batolin line remove {line} clears it, batolin line keep {line} keeps it and says no more",
  not_taken:
    "{hub} no longer takes this computer: it was revoked, or its account was removed. What is on this computer stays; it exchanges nothing with other computers. To join anew: batolin doctor tells how",
  gone_with_owner:
    "the line {line} is gone from the hub: its owner {owner} was removed by the hub's administrator. What is on this computer stays, as a line of its own: batolin line remove {line} clears it, batolin line keep {line} keeps it and says no more",
  gone_by_owner:
    "line {line} was removed by its owner; what is on this computer stays, as a line of its own: batolin line remove {line} clears it, batolin line keep {line} keeps it and says no more",
  clears_by:
    "line {line} was removed on your computer {device}: its seats and messages here are cleared on {time}. To keep it, on this computer only: batolin line keep {line}; to clear it now: batolin line remove {line}",
  clears:
    "line {line} was removed on another of your computers: its seats and messages here are cleared on {time}. To keep it, on this computer only: batolin line keep {line}; to clear it now: batolin line remove {line}",
  removal_cleared:
    "removing line {line} stopped half-way: {why}; its seats and messages are gone already, and the rest goes on by itself once that is mended",
  removal: "removing line {line} stopped half-way: {why}; it goes on by itself once that is mended",
  undeclared: "seat {seat} is no longer in config.json",
  undeclared_at: {
    one: "seat {seat} is no longer in config.json: its {n} message is dropped at {time}; put it back to keep them, or batolin seat rm {seat} to have it done now",
    other:
      "seat {seat} is no longer in config.json: its {n} messages are dropped at {time}; put it back to keep them, or batolin seat rm {seat} to have it done now",
  },
  undeclared_stopped: {
    one: "seat {seat} is no longer in config.json: its {n} message is dropped once it has stopped; put it back to keep them, or batolin seat rm {seat} to have it done now",
    other:
      "seat {seat} is no longer in config.json: its {n} messages are dropped once it has stopped; put it back to keep them, or batolin seat rm {seat} to have it done now",
  },

  session: "the {host} session {name}",
  another_session: "another session",
  join_superseded:
    "{who} is {seat} no more: {other} took the seat while it was closed; to have it back: batolin join {seat} in it, once the other is closed or to wait for that, or at once: {command}",
  join_rebound:
    "{who} is not {seat}: the seat was given to another session (seat rebind); to have it back: batolin join {seat} in it, or {command}",
  was_named: "{who} is named like a seat, and is none: {why}",
  was_on: " on {date}",
  was_left: "it left{on}; the seat is still there: batolin join {seat} in it takes it again",
  was_removed:
    "the seat was removed{on}, and what waited for it is gone: batolin join {seat} in it makes the seat anew",
  was_given: "another session was given the seat{on}: batolin join {seat} in it waits for it",
  was_free:
    "another session had the seat, and it is free now: batolin join {seat} in it takes it again",
  was_held: "another session is that seat now: batolin join {seat} in it waits for it",
  join_admin:
    "{who} is not {seat} again by itself, a seat with management rights; to give it the seat again: {command}",
  join_line_missing: "{who} is not {seat} again: the line {line} is not on this computer any more",
  join_not_allowed:
    "{who} is not {seat} again: the line's rules, or this computer's configuration, do not allow it (batolin rules show --line {line}, batolin doctor)",
  join_name_taken: "{who} is not {seat} again: another computer on the line has that seat",
  join_offline:
    "{who} is not {seat} again yet: the line is on a hub or cloud that is not reached, where the seat has to be registered; tried again once it is",
  join_unknown:
    "{who} is not {seat} again, for a reason this command does not know (update batolin)",

  name_bad_as:
    '{who} is no seat: a line\'s and a seat\'s name are lowercase letters, digits, "-" and "_"; rename it, to {example} for example, or have it run batolin join <line>:<name>',
  name_bad:
    '{who} is no seat: a line\'s and a seat\'s name are lowercase letters, digits, "-" and "_"; rename it, or have it run batolin join <line>:<name>',
  name_not_allowed:
    "{who} is no seat: the line's rules, or this computer's configuration, do not allow it (batolin rules show --line {line}, batolin doctor)",
  name_line_removed:
    "{who} is no seat: the line {line} was removed from this computer, and a name alone does not make it again (batolin line init {line} does)",
  name_no_tool:
    "{who} is no seat: its mode has no batolin tool (dsh's Chat mode has none), so it could not answer; open a session in Standard mode",
  name_taken: "{who} is no seat: another computer on the line has that seat",
  name_offline:
    "{who} is no seat yet: the line is on a hub or cloud that is not reached, where the seat has to be registered; tried again once it is",
  name_unknown: "{who} is no seat, for a reason this command does not know (update batolin)",

  for_you_waits: {
    one: "{n} message from your sessions waits for your answer: batolin ui",
    other: "{n} messages from your sessions wait for your answer: batolin ui",
  },
  for_you: {
    one: "{n} message from your sessions not read: batolin ui",
    other: "{n} messages from your sessions not read: batolin ui",
  },
  for_you_one_waits: {
    one: "{n} message from your sessions not read, 1 waits for your answer: batolin ui",
    other: "{n} messages from your sessions not read, 1 waits for your answer: batolin ui",
  },
  for_you_some_wait: {
    one: "{n} message from your sessions not read, {questions} wait for your answer: batolin ui",
    other: "{n} messages from your sessions not read, {questions} wait for your answer: batolin ui",
  },

  starts: "{command} in {dir}",
  starts_mode: "{command} in {dir}, permission mode {mode}",
  hold_refused: "refused: {why}",
  wildcard:
    "wildcard seat {prefix}… on line {line}: {starts}; running {running}/{most}, names {names}; hold {hold}",
  wildcard_elsewhere:
    "wildcard seat {prefix}… on line {line}: on another device (a new name under it is started there)",
  wildcard_info:
    "the wildcard seat {prefix}… on line {line} starts {starts} for any name it matches a message is sent to (at most {most} running, {names} names)",
  wildcard_reserved:
    "the wildcard seat {prefix}… on line {line}: {name} is reserved, so it is never one of its names (its other names are)",
  wildcard_refused:
    "the wildcard seat {prefix}… on line {line}: the hub refused its prefix ({why}): messages to its names from other devices do not start it",
  wildcard_skips:
    "the wildcard seat {prefix}… on line {line} runs in permission mode {mode}, which skips confirmation: any seat that may send to its names makes it run, and the rules and the configuration are mostly changed by agents",

  left_network:
    "the hub in this data directory is of another network ({id}), {known}; this device belongs to the hub at {hub}",
  left_earlier:
    "the hub in this data directory is an earlier one of this network ({id}), whose hub has moved since, {known}; this device belongs to the hub at {hub}",
  left_ran: "last run {date}, {devices}",
  left_devices: {
    one: "{n} device registered in it",
    other: "{n} devices registered in it",
  },
  hub_newer:
    "it runs version {its}, and its data is newer than this batolin ({ours}) knows: update batolin here",
  hub_newer_opens:
    "it runs the newer version {its}, and goes on working. To have this version ({ours}) run it: batolin hub stop, then {start}; the other computers are cut off for that while",
  hub_newer_busy: "it runs the newer version {its}",
  hub_other:
    "it runs version {its}, this batolin is {ours}: batolin start restarts it (the devices connect again by themselves)",
  hub_older:
    "it runs an older version, this batolin is {ours}: batolin start restarts it (the devices connect again by themselves)",

  path_gone: "{path} is not there",
  path_owned: "{path} is owned by uid {uid}",
  path_writable: "{path} is writable by group or other (mode {mode})",

  // Another hub was made with this one's key, and the person has not said whose it is (0052).
  hub_waits:
    "this computer's hub waits for your answer, and takes nothing until then: another hub was made with its key, by you or by somebody else. Run batolin hub superseded in your own terminal",
  hub_waits_works:
    "this computer's hub waits for your answer, it goes on meanwhile, and does not start again before you answer: another hub was made with its key, by you or by somebody else. Run batolin hub superseded in your own terminal",
  hub_knows_not:
    "the hub at {hub} does not know this computer: an earlier backup was probably restored. If the hub is somebody else's, ask them first. To join it again, run batolin device reset-key --force, then batolin device join --lan {address}, and approve it on another computer of yours that is on this hub. If you have none there, ask the hub's owner for a pairing code before you run anything",
  hub_waits_there:
    "the LAN hub at {hub} waits for its person's answer and takes nothing until then: another hub was made with its key. On the hub's computer: batolin hub superseded",
  // A device that is not with its hub and has found another made with its key (0052).
  other_hub_waited:
    "the LAN hub at {hub} is not online. Another hub made with its key is at {origin}, certificate {code}: this device looks for the hub it knows first, and goes to the other one after {time} at the soonest. If batolin hub status on that computer shows the same code, batolin device connect here goes to it now",
  other_hub_left:
    "the LAN hub at {hub} is not online. Another hub made with its key is at {origin}, certificate {code}: this device went back from it, and does not follow it by itself. If batolin hub status on that computer shows the same code, batolin device connect here goes to it now",
  kept_off:
    "the hub at {address} cannot be reached. This Mac may be keeping batolin off the local network, which has nothing to do with the hub's computer. In System Settings, Privacy & Security, Local Network, turn on every app you run sessions in; then, in one of them, run batolin local stop and batolin start: the switch alone changes nothing. If your app is not in that list, run the two commands in the system's own Terminal: that holds until the computer is restarted. If neither helps, see whether the hub's computer is on",
  kept_off_again: "{what}. Then run this command again",
  seated:
    'The session {session} now gets the messages on "{line}" for you, as the seat {seat}. To stop that, tell it: run batolin leave',
  seated_not_woken:
    'The session {session} now gets the messages on "{line}" for you, as the seat {seat}. Go back to it and tell it that you are in: it goes on only then. To stop that, tell it: run batolin leave',
  not_seated_never:
    'You are on "{line}". The session {session} now runs commands without asking you, so it was not given the messages. To use it all the same, tell it: run batolin join {line}:{seat}',
  not_seated:
    'You are on "{line}", but the session {session} has not gone on yet. Go back to it and tell it that you are in',
  hub_followed:
    "this device went over to another hub of your network, made with your hub's key: certificate {code}, at {origin} (before: {before}). It is yours if batolin hub status on that computer shows the same code. If not, somebody has a backup of your hub and can read what this device sends: batolin device connect --back here, until {time}",

  invites_you:
    "{who} invites you to the line {line}, until {time}: batolin invite accept {line} (it says what that means first), or batolin invite decline {line}",
} as const;

export const zh: Chinese<typeof en> = {
  day_near: ["d5518fc1", "这台电脑今天在 line {line} 上还能叫醒 {left} 次（上限 {max} 次）"],
  day_used: ["552261ac", "这台电脑最近 24 小时在 line {line} 上的 {max} 次叫醒都用完了"],
  comes_back: ["29d76cfa", "；最早的一次在 {time} 恢复，其余的在它之后"],

  covered: ["69067928", "没有启动：{why}"],
  no_program: [
    "88832a2f",
    "这台电脑上没找到 {command}，消息先等着。装好它，再在用得了它的终端里执行一次 batolin start",
  ],
  no_code: ["c08cc470", "没有错误码"],
  turn_account: ["8f21b6ca", "上一轮没做完：账号或密钥没有被接受"],
  turn_quota: ["b0b74f63", "上一轮没做完：账号的额度用完了"],
  turn_transient: ["d8bb87cd", "上一轮没做完：模型服务出错"],
  turn_request: ["c2f89d1e", "上一轮没做完：模型服务拒绝了这次请求"],
  turn_unknown: ["49d4e3ba", "上一轮没做完：它的宿主报了错"],
  dsh_no_key: [
    "789733f5",
    "dsh 里没有这个席位要用的 API 密钥：在 dsh 里存一个（dsh web 的 Models）",
  ],
  dsh_signed_out: ["e09ec814", "dsh 没有登录 DeepSeek：先用 dsh 登录"],
  dsh_key_refused: ["2ea3ad1a", "dsh 的 API 密钥被拒绝了：换一个能用的"],
  opencode_account: [
    "566b235b",
    "OpenCode 登录着一个 OpenCode 账号，它会带来自己的设置，所以不启动这个席位。先退出：opencode auth logout opencode（你自己平时用的 OpenCode 也会退出）。再用模型服务的 key 登录，例如 opencode auth login opencode-go",
  ],
  opencode_server: [
    "a0993b38",
    "OpenCode 登录着 {server}，它会带来自己的设置，所以不启动这个席位。先在 OpenCode 里退出它（你自己平时用的 OpenCode 也会退出），再用模型服务的 key 登录",
  ],
  no_directory: ["ca7a5faa", "它的目录 {dir} 不存在"],
  program_not_there: ["5eabf170", "它的程序 {exe} 不在那里"],
  program_does_not_run: [
    "89eebdd7",
    "它的程序 {exe} 跑不起来。在终端里执行 {exe} --version，看是什么原因",
  ],
  start_backoff: ["841c1cbe", "{at} 没能启动（{why}）；{time} 再试，想现在就试：{command}"],
  start_on_message: [
    "bc97e233",
    "{at} 没能启动（{why}）；有消息能叫醒它时再试，想现在就试：{command}",
  ],
  start_restarts: [
    "2eedbe99",
    "{at} 没能启动（{why}），{minutes} 分钟内重启了 {restarts} 次，状态是 failed（已失败）：不会再试了，处理好原因之后执行 {command}",
  ],
  start_failed: [
    "4309cc2d",
    "{at} 没能启动（{why}），状态是 failed（已失败）：不会再试了，处理好原因之后执行 {command}",
  ],
  waits_session: [
    "f162ddab",
    "从 {since} 起在等它的会话 {session}，那个会话在别处开着（{next} 再看一次）。三个办法：在那边关掉它，席位就接着用；把席位交给那个会话：batolin seat rebind；放弃原来的对话，另开一个新的：batolin seat start {seat} --line {line} --new-session",
  ],

  mute_no_tool: [
    "450eb70c",
    "它回不了，消息先等着：它的 dsh 会话所在的模式没有 batolin 工具（dsh 的 Chat 模式就没有）。用 Standard 模式打开一个会话，让它加入这个席位；要等现在这个这样满 3 分钟才行",
  ],
  mute: ["f7a163f0", "它收得到消息，但回不了：{why}。{fix}"],
  mute_cause: ["25f3ad2c", "它收得到消息，但回不了：{why}（{cause}）。{fix}"],
  mute_unknown: ["0381146b", "它的会话回不了，原因这条命令不认识（{reason}）：更新一下 batolin"],
  mute_tool: ["083f4ac9", "它收得到消息，但回不了，batolin 的工具在这个席位上用不了：{why}。{fix}"],
  mute_tool_cause: [
    "53c048e5",
    "它收得到消息，但回不了，batolin 的工具在这个席位上用不了：{why}（{cause}）。{fix}",
  ],
  note_no_tool: ["f747278d", "回不了：它的模式里没有 batolin 工具，消息先等着"],
  note: ["8891e5d0", "只收得到，回不了：{why}"],
  note_tool: ["8b4f9e42", "只收得到，batolin 的工具在这个席位上用不了：{why}"],
  note_unknown: ["3626bfde", "回不了（{reason}）"],
  why_declared: ["49d6620e", "它的 start.options.batolin_socket 是 deny"],
  fix_declared: ["4c3597c6", "要让它能回，从 config.json 里去掉这一项"],
  why_collaborators: ["473da8c1", "它的 line 有别人参加"],
  fix_collaborators: [
    "c19686a5",
    '他们都走了，它自己就又能回。要在他们还在的时候就能回，得在 config.json 里把 start.options.batolin_socket 设成 "allow"：那样它就能给那些人发消息，而它的会话读得到你的文件，你同意才设',
  ],
  why_line_pending: ["1d9a2993", "还不知道它的 line 有谁参加"],
  fix_line_pending: ["09d41177", "从云端或中枢读到这条 line 之后就能回了"],
  why_platform: ["4fc78b53", "目前只有在 macOS 上，才能从宿主的沙箱里回"],
  fix_platform: [
    "ecb5924b",
    "在这台电脑上，只有完全不用沙箱才能回：start.permission_mode 写 danger-full-access",
  ],
  why_socket_path: ["a7cc59da", "它的专用端点路径会超过系统允许的长度"],
  fix_socket_path: ["83fcab56", "把 batolin 的数据目录（BATOLIN_HOME）放到短一点的路径"],
  why_socket_failed: ["042a0d49", "没能建立它的专用端点"],
  fix_socket_failed: ["82039977", "席位下次启动时再试"],
  why_tool_platform: ["ef3ff924", "这个系统上开不了专用端点"],
  fix_tool_platform: ["ac78b118", "把这个席位放到别的电脑上，或者换一种宿主"],

  host_retrying: ["a88e6717", "模型的服务没有回应，它自己在重试"],
  host_read_only_for_now: [
    "7d664733",
    "现在按只读在跑：目录太大，没来得及核对完。一直这样的话，给它换一个小一点的目录（start.cwd）",
  ],
  host_unknown: ["a3017051", "它的宿主：{note}"],
  host_read_only_long: [
    "97c8a1ff",
    "{where} 最近 {batches} 批都改不了文件，现在按只读在跑：目录太大，没来得及核对完。一直这样的话，给它换一个小一点的目录（start.cwd）",
  ],

  off_line: [
    "51f5fa31",
    "从 {time} 起，你不再参加 {user} 的 line {line}。这台电脑上的都留着，成了它自己的一条 line：batolin line remove {line} 清掉，batolin line keep {line} 留着、不再提",
  ],
  not_taken: [
    "2ea08365",
    "{hub}不再接受这台电脑：它被吊销了，或者账号被删掉了。这台电脑上的都还在，只是不再和别的电脑相通。要重新加入，看 batolin doctor 怎么说",
  ],
  gone_with_owner: [
    "1cc15f36",
    "中枢上已经没有 line {line} 了：它的所有者 {owner} 被中枢的管理员删掉了。这台电脑上的内容还在，成了只在这里的一条 line。清掉：batolin line remove {line}；留着、不再提醒：batolin line keep {line}",
  ],
  gone_by_owner: [
    "5768b056",
    "所有者删除了 line {line}。这台电脑上的内容还在，成了只在这里的一条 line。清掉：batolin line remove {line}；留着、不再提醒：batolin line keep {line}",
  ],
  clears_by: [
    "a65d55fc",
    "这里的席位和消息会在 {time} 清掉：你在电脑 {device} 上删除了 line {line}。想留着（只留在这台电脑上）：batolin line keep {line}；现在就清掉：batolin line remove {line}",
  ],
  clears: [
    "059e1f31",
    "这里的席位和消息会在 {time} 清掉：你在另一台电脑上删除了 line {line}。想留着（只留在这台电脑上）：batolin line keep {line}；现在就清掉：batolin line remove {line}",
  ],
  removal_cleared: [
    "1cc226b5",
    "删除 line {line} 做到一半停下了：{why}。它的席位和消息已经没有了，修好之后剩下的会自己做完",
  ],
  removal: ["92dcfa50", "删除 line {line} 做到一半停下了：{why}。修好之后会自己接着做"],
  undeclared: ["c1662be4", "config.json 里已经没有席位 {seat}"],
  undeclared_at: [
    "355ffbb1",
    "config.json 里已经没有席位 {seat}：它的 {n} 条消息会在 {time} 丢掉。想留着就把它写回去；现在就清掉：batolin seat rm {seat}",
  ],
  undeclared_stopped: [
    "e65dcb64",
    "config.json 里已经没有席位 {seat}：它停下之后，它的 {n} 条消息就会丢掉。想留着就把它写回去；现在就清掉：batolin seat rm {seat}",
  ],

  session: ["08c01702", "{host} 会话 {name}"],
  another_session: ["d885d2d3", "另一个会话"],
  join_superseded: [
    "a3d6766a",
    "{who} 不再是 {seat}：它关着的时候，{other} 占用了这个席位。要拿回来，在它里面执行 batolin join {seat}（要等那个会话关掉）；马上拿回来：{command}",
  ],
  join_rebound: [
    "88b9a44e",
    "{who} 不是 {seat}：这个席位交给了另一个会话（seat rebind）。要拿回来，在它里面执行 batolin join {seat}，或者 {command}",
  ],
  was_named: ["3838200c", "{who} 的名字像席位，其实不是：{why}"],
  was_on: ["e8a6241b", " {date} "],
  was_left: ["a71277af", "它{on}离开了，席位还在。要坐回去，在它里面执行 batolin join {seat}"],
  was_removed: [
    "8a4f1cda",
    "席位{on}删掉了，以前排队的消息不会回来。要重新建一个，在它里面执行 batolin join {seat}",
  ],
  was_given: ["ab205d40", "席位{on}给了别的会话。要它等着接，在它里面执行 batolin join {seat}"],
  was_free: ["598f2226", "席位给过别的会话，现在空着。要坐回去，在它里面执行 batolin join {seat}"],
  was_held: ["07c2bb47", "席位现在是别的会话的。要它等着接，在它里面执行 batolin join {seat}"],
  join_admin: ["a71529a0", "{who} 不会自己回到 {seat}，这个席位有管理权。要再交给它：{command}"],
  join_line_missing: ["b7a7b83b", "{who} 没有回到 {seat}：这台电脑上已经没有 line {line}"],
  join_not_allowed: [
    "88cdc978",
    "{who} 没有回到 {seat}：这条 line 的规则或这台电脑的配置不允许（看 batolin rules show --line {line}、batolin doctor）",
  ],
  join_name_taken: ["4d5d7934", "{who} 没有回到 {seat}：这个席位在参加这条 line 的另一台电脑上"],
  join_offline: [
    "c1229e83",
    "{who} 还没有回到 {seat}：席位要在这条 line 所在的中枢或云端登记，现在连不上，连上之后再试",
  ],
  join_unknown: ["c50fad2a", "{who} 没有回到 {seat}，原因这条命令不认识（更新一下 batolin）"],

  name_bad_as: [
    "d62ec291",
    "{who} 不是席位：line 和席位的名字只能用小写字母、数字、「-」和「_」。给它改名，例如 {example}；或者让它执行 batolin join <line>:<name>",
  ],
  name_bad: [
    "ea3df816",
    "{who} 不是席位：line 和席位的名字只能用小写字母、数字、「-」和「_」。给它改名，或者让它执行 batolin join <line>:<name>",
  ],
  name_not_allowed: [
    "320ba250",
    "{who} 不是席位：这条 line 的规则或这台电脑的配置不允许（看 batolin rules show --line {line}、batolin doctor）",
  ],
  name_line_removed: [
    "074bb818",
    "{who} 不是席位：这台电脑上的 line {line} 已经删除，光靠名字不会重新建立（要重建：batolin line init {line}）",
  ],
  name_no_tool: [
    "37347c87",
    "{who} 不是席位：它的模式里没有 batolin 工具（dsh 的 Chat 模式就没有），收到了也回不了。用 Standard 模式打开一个会话",
  ],
  name_taken: ["0f7b4301", "{who} 不是席位：这个席位在参加这条 line 的另一台电脑上"],
  name_offline: [
    "1bfe9589",
    "{who} 还不是席位：席位要在这条 line 所在的中枢或云端登记，现在连不上，连上之后再试",
  ],
  name_unknown: ["07b8ec49", "{who} 不是席位，原因这条命令不认识（更新一下 batolin）"],

  for_you_waits: ["1a98dc27", "你的会话有 {n} 条消息在等你回答：batolin ui"],
  for_you: ["f0ba9412", "你的会话有 {n} 条消息你还没有看：batolin ui"],
  for_you_one_waits: ["7d671c82", "你的会话有 {n} 条消息你还没有看，1 条在等你回答：batolin ui"],
  for_you_some_wait: [
    "5efeec26",
    "你的会话有 {n} 条消息你还没有看，{questions} 条在等你回答：batolin ui",
  ],

  starts: ["a44dad3f", "{command}，目录 {dir}"],
  starts_mode: ["e871b309", "{command}，目录 {dir}，权限模式 {mode}"],
  hold_refused: ["4b609bff", "被拒绝：{why}"],
  wildcard: [
    "f5300ecc",
    "line {line} 上的通配席位 {prefix}…：{starts}；在运行 {running}/{most}，名字 {names}；占用 {hold}",
  ],
  wildcard_elsewhere: [
    "facab883",
    "line {line} 上的通配席位 {prefix}…：在另一台电脑上（它的新名字在那边启动）",
  ],
  wildcard_info: [
    "933f58d9",
    "line {line} 上的通配席位 {prefix}…：消息发给任何一个对得上的名字，就会启动 {starts}（最多同时运行 {most} 个，最多 {names} 个名字）",
  ],
  wildcard_reserved: [
    "6748267c",
    "line {line} 上的通配席位 {prefix}…：{name} 是保留的名字，不会算在它里面（别的名字照算）",
  ],
  wildcard_refused: [
    "82335a49",
    "别的电脑发来的消息启动不了 line {line} 上的通配席位 {prefix}…：中枢拒绝了它的前缀（{why}）",
  ],
  wildcard_skips: [
    "9acf2e24",
    "它做什么都不会先问你：line {line} 上的通配席位 {prefix}… 的权限模式 {mode} 跳过确认。任何能给它那些名字发消息的席位，都能让它跑起来；而规则和配置多半是会话改的",
  ],

  left_network: [
    "dfe04d50",
    "这个数据目录里的中枢属于另一个网络（{id}），{known}；这台电脑现在属于 {hub} 上的中枢",
  ],
  left_earlier: [
    "daf33ac9",
    "这个数据目录里的是这个网络（{id}）以前的中枢，中枢后来搬走了，{known}；这台电脑现在属于 {hub} 上的中枢",
  ],
  left_ran: ["7f439a60", "上次运行 {date}，{devices}"],
  left_devices: ["284941a8", "里面登记了 {n} 台电脑"],
  hub_newer: [
    "71501a05",
    "它是 {its} 版，它的数据比这里的 batolin（{ours}）认得的新：把这里的 batolin 更新一下",
  ],
  hub_newer_opens: [
    "26bf795f",
    "它在用较新的 {its} 版运行，照常能用。想换成这个版本（{ours}）来运行：先 batolin hub stop，再 {start}；停的那一会儿，别的电脑连不上",
  ],
  hub_newer_busy: ["68ca3fcc", "它在用较新的 {its} 版运行"],
  hub_other: [
    "fa1d090d",
    "它是 {its} 版，这里的 batolin 是 {ours}：执行 batolin start 会重启它（各台电脑会自己再连上）",
  ],
  hub_older: [
    "8b005a8d",
    "它是旧版本，这里的 batolin 是 {ours}：执行 batolin start 会重启它（各台电脑会自己再连上）",
  ],

  path_gone: ["8bbb8b42", "{path} 不存在"],
  path_owned: ["e87e307f", "{path} 属于别的用户（uid {uid}）"],
  path_writable: ["d45ba25f", "同组的人或者别的用户能改 {path}（权限 {mode}）"],

  hub_waits: [
    "2bba5162",
    "这台电脑上的中枢在等你回答，回答之前什么都不收：有人用它的钥匙另做了一个中枢，可能是你，也可能是别人。在你自己的终端里执行：batolin hub superseded",
  ],
  hub_waits_works: [
    "54c2806d",
    "这台电脑上的中枢在等你回答。这期间它照常工作，但是停了以后，回答之前不会再启动：有人用它的钥匙另做了一个中枢，可能是你，也可能是别人。在你自己的终端里执行：batolin hub superseded",
  ],
  hub_knows_not: [
    "6ec01f3a",
    "中枢 {hub} 不认识这台电脑，多半是恢复过以前的备份。中枢是别人的，先问 TA 一句。重新加入：先执行 batolin device reset-key --force，再执行 batolin device join --lan {address}，在你另一台连着这个中枢的电脑上批准。你在那里没有别的电脑的，先请中枢的主人给一个配对码，再动手",
  ],
  hub_waits_there: [
    "cc810891",
    "{hub} 上的局域网中枢在等它的主人回答，回答之前什么都不收：有人用它的钥匙另做了一个中枢。到中枢那台电脑上执行：batolin hub superseded",
  ],
  other_hub_waited: [
    "96663eeb",
    "{hub} 上的局域网中枢不在线。{origin} 上有另一个中枢，是用它的钥匙做的，证书 {code}：这台电脑会先找原来认的那个，最早 {time} 以后才跟过去。如果在那台电脑上 batolin hub status 显示的核对码一样，在这里执行 batolin device connect，现在就跟过去",
  ],
  other_hub_left: [
    "10ceaa5a",
    "{hub} 上的局域网中枢不在线。{origin} 上有另一个中枢，是用它的钥匙做的，证书 {code}：这台电脑从它那里退回来过，不会自己跟过去。如果在那台电脑上 batolin hub status 显示的核对码一样，在这里执行 batolin device connect，现在就跟过去",
  ],
  kept_off: [
    "457f85f0",
    "连不上 {address} 的中枢。可能是这台 Mac 没有让 batolin 访问本地网络，和中枢那台电脑无关。在「系统设置 → 隐私与安全性 → 本地网络」里，把你开会话用的程序都打开，再在其中一个里面依次执行 batolin local stop、batolin start：只打开开关不管用。列表里没有你的程序，就在系统自带的「终端」里执行这两条，管到下次重启电脑。还是不行，看看中枢那台电脑开着没有",
  ],
  kept_off_again: ["1fb02059", "{what}。再执行一次这条命令"],
  seated: [
    "d9ac8a61",
    "会话 {session} 现在替你收「{line}」上的消息，席位名是 {seat}。不想让它收，就跟它说：执行 batolin leave",
  ],
  seated_not_woken: [
    "60765659",
    "会话 {session} 现在替你收「{line}」上的消息，席位名是 {seat}。回到那里说一声「放行了」，它才接着做。不想让它收，就跟它说：执行 batolin leave",
  ],
  not_seated_never: [
    "b195543e",
    "你已经进了「{line}」。会话 {session} 现在执行命令之前不会问你，所以没有让它收消息。还是要用它，就在那个会话里说：执行 batolin join {line}:{seat}",
  ],
  not_seated: [
    "234c0a6a",
    "你已经进了「{line}」，但会话 {session} 还没有接着做。回到那里说一声「放行了」",
  ],
  hub_followed: [
    "62927bba",
    "这台电脑跟到了你的网络里的另一个中枢，它是用你的中枢的钥匙做的：证书 {code}，在 {origin}（之前在 {before}）。如果在那台电脑上 batolin hub status 显示的核对码一样，它就是你的。不一样的话，就是有人手里有你的中枢的备份，读得到这台电脑发的消息：{time} 之前，在这里执行 batolin device connect --back",
  ],

  invites_you: [
    "ec756ebe",
    "{who} 邀请你参加 line {line}，{time} 之前有效。接受用 batolin invite accept {line}（会先说明接受意味着什么），谢绝用 batolin invite decline {line}",
  ],
};

export const sharedWords = (language: Language) => speaker(en, zh, language);
