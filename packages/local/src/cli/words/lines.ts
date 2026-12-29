// The words of `batolin line share` and `batolin device lines add`. What of a line is seen by
// everyone who takes part in it is told before it is shared, as fully in both languages.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  one_line: "takes one line",
  some_lines: "takes one line or more",
  bad_line: "{given} is not a line name",
  timeout_form: "--timeout is whole seconds",
  not_joined: "this device has not joined a cloud or a LAN hub: batolin device join first",

  default_stays: "the default line is every device's own: it is not shared",
  shared_already: "line {line} is on {at} already: its rules change with rules push",
  no_rules: "line {line} has no rules file to share (lines/{line}/rules.json)",
  long_rules: "the rules file of {line} is longer than {kib} KiB",
  bad_rules: "the rules file of {line} is not valid: nothing submitted",
  star_unbound: "/star/hub: the hub {seat} must be bound to a device in devices",
  goes_along:
    "When you share {line}, its name and description go along. Everyone who takes part in the line sees them:",
  its_name: "  name: {title}",
  its_about: "  about: {about}",
  change_first:
    "To change them, do not confirm this: run batolin line describe {line}, then share it again.",
  seats_along: "its seats here go on {at} too: {names}",
  // On another person's line (5.11): a name that does not begin with one's prefix there.
  not_by_prefix:
    "these seats do not go along, as their names do not begin with {prefix}: {names}. Once this computer takes part they are no seats here either: their sessions go on without one, and messages that wait for them are DROPPED. To keep those, have them dealt with first (batolin queue {line}:<seat>)",
  not_by_some_prefix:
    "seats whose names do not begin with the prefix this line gave you do not go along. Once this computer takes part they are no seats here either: their sessions go on without one, and messages that wait for them are DROPPED. To keep those, have them dealt with first (batolin queue {line}:<seat>)",
  whose_unknown:
    "whose line {line} is could not be read. If it is another person's, seats whose names do not begin with the prefix it gave you do not go along: once this computer takes part they are no seats here either, their sessions go on without one, and messages that wait for them are DROPPED. To keep those, have them dealt with first (batolin queue {line}:<seat>)",
  seats_here: "its seats here: {names}",
  with_waiting: { one: "{name} ({n} message waits)", other: "{name} ({n} messages wait)" },
  sources_along: "its sources here go on {at} too: {names}",
  not_by_rules:
    "not registered by the rules of {line} as they are, and can send nothing there: {names} (list each in sources, and bind it to this device, {device}, in devices)",
  in_none: "this device takes part in no line on {at}",
  no_arguments: "takes no arguments (add or remove a line)",
  share_at: "To put {line} on {at}, confirm at:",
  sharing: "putting {line} on {at}",
  put_here:
    'Put "{line}" on the hub of this computer? Only this computer is on it for now. Inviting somebody, or another computer taking part, is confirmed by you separately',
  put_there:
    'Put "{line}" on the hub at {address}? The owner of that hub can read its messages. Only this computer is on it for now. Inviting somebody, or another computer taking part, is confirmed by you separately',
  not_put: "Not put on the hub: nothing has changed",
  needs_key: "This one takes a look and your passphrase:",
  ask_somebody: "To let a colleague in: batolin hub user add <name> --line {line}",
  put_taken:
    'Not put on the hub: it has a line called "{line}" already. Begin one with another name: batolin line init <name>',
  put_rules:
    "Not put on the hub: it does not take these rules. To see what is wrong: batolin rules check",
  put_failed:
    "Not put on the hub, and nothing has changed. Try again in a while; if it goes on, run batolin doctor",
  stays_own: "{line} stays this device's own",
  shared:
    "{line} is on {at}, and this device takes part in it (confirmed); lines/{line}/rules.json is now the draft of its rules",
  shared_soon:
    "{line} is on {at} (confirmed); this device takes part in it once its local process hears of it",
  registered: "registered on {at}: {count} ({names})",
  not_registered: "not registered on {at}: {kind} {name}: {why}",
  stayed:
    "no seats of {line} any more, as their names do not begin with {prefix}: {names}. Messages that waited for them are dropped; the seats that sent them are told. For a seat there, take another name: batolin join {line}:{prefix}<name>",
  no_answer: "no answer yet (batolin doctor says how it stands)",
  kind_seat: "seat",
  kind_source: "source",

  // A line of this computer's own that the hub lists for it (5.0), as it joins. The person was shown
  // these words before they were made (2026-12-28): changed, they are shown again.
  own_here:
    "The hub has a line {line} for this computer, and this computer has a line {line} of its own already{seats}.",
  own_seats: ", with the seats {names}",
  own_ask: "Have your own take part in it, with what is on it?",
  own_stays:
    "It stays as it is, on this computer alone. To have it take part later: batolin device lines add {line}",
  own_takes_part: "This computer takes part in {line}.",
  own_no_key:
    "this computer's confirm key is gone, so it cannot be told that it is you: nothing was changed. For a new one, the hub's administrator runs batolin hub user reset <your account>, and you batolin device confirm-key reset --code - here. If you are the administrator: --local, on the hub's computer",
  own_apart:
    "{mine} is on the hub's list for this computer already, {rest} is not. One after the other: batolin device lines add {first}, then batolin device lines add {next}",

  takes_part: "this device takes part in {line} already",
  of_line: "{line}: {text}",
  part_at: "To have this device take part in {lines}, confirm at:",
  taking_part: "taking part in {lines}",
  lines_stay: "this device's lines stay as they are",
  takes_part_now: "this device takes part in {lines} (confirmed)",
  lines_changed:
    "this device's lines changed before it was confirmed; nothing changed: run batolin device lines add {lines} again",
} as const;

export const zh: Chinese<typeof en> = {
  one_line: ["a06b9ef4", "只写一条 line"],
  some_lines: ["9a425a00", "至少写一条 line"],
  bad_line: ["48fd3361", "{given} 不能当 line 的名字"],
  timeout_form: ["7c8aeac4", "--timeout 是整数，单位是秒"],
  not_joined: ["de02054f", "这台电脑没有加入云端或局域网中枢：先执行 batolin device join"],

  default_stays: ["51ca7137", "default 这条 line 是每台电脑自己的，不共享"],
  shared_already: ["4f05d0ac", "line {line} 已经在{at}上。要改它的规则，用 rules push"],
  no_rules: ["df0b72a6", "line {line} 没有规则文件，没法共享（lines/{line}/rules.json）"],
  long_rules: ["3a1acd03", "{line} 的规则文件超过 {kib} KiB"],
  bad_rules: ["f7c2746e", "{line} 的规则文件有错，什么都没有提交（上面几条是英文）"],
  star_unbound: ["ebab3bdb", "/star/hub：中心席位 {seat} 要在 devices 里绑定到一台电脑"],
  goes_along: [
    "08cd5b62",
    "共享 {line} 时，它的名称和说明会一起放上去，参加这条 line 的人都看得到：",
  ],
  its_name: ["38169d4d", "  名称：{title}"],
  its_about: ["57a54e6a", "  说明：{about}"],
  change_first: [
    "251b3ef5",
    "想先改，这次就不要确认：执行 batolin line describe {line} 改好，再共享一次。",
  ],
  seats_along: ["b6e89692", "它在这台电脑上的席位也会登记到{at}：{names}"],
  not_by_prefix: [
    "72ed2feb",
    "这些席位不会一起参加，因为名字不以 {prefix} 开头：{names}。注意：这台电脑参加以后，它们在这里也不再是席位，会话照常，等着它们的消息会丢掉。不想丢的，先处理完再参加（看有什么：batolin queue {line}:<席位>）",
  ],
  not_by_some_prefix: [
    "db7c09dc",
    "名字不以这条 line 给你的前缀开头的席位，不会一起参加。注意：这台电脑参加以后，它们在这里也不再是席位，会话照常，等着它们的消息会丢掉。不想丢的，先处理完再参加（看有什么：batolin queue {line}:<席位>）",
  ],
  whose_unknown: [
    "397a3022",
    "没能读到 line {line} 是谁的。它要是别人的，名字不以它给你的前缀开头的席位，不会一起参加：这台电脑参加以后，它们在这里也不再是席位，会话照常，等着它们的消息会丢掉。不想丢的，先处理完再参加（看有什么：batolin queue {line}:<席位>）",
  ],
  seats_here: ["3f8bdec2", "它在这台电脑上的席位：{names}"],
  with_waiting: ["ee77788b", "{name}（{n} 条在等）"],
  sources_along: ["22914d7e", "它在这台电脑上的来源也会登记到{at}：{names}"],
  not_by_rules: [
    "4ee1d3ee",
    "照 {line} 现在的规则，这几个来源登记不了，在那边什么都发不了：{names}（把每个都写进 sources，并在 devices 里绑定到这台电脑 {device}）",
  ],
  in_none: ["b0496c6e", "这台电脑没有参加{at}上的任何 line"],
  no_arguments: ["cb6627b1", "不带参数（要加或者退出，用 device lines add、remove）"],
  share_at: ["46491a51", "要把 {line} 放到{at}上，到这里确认："],
  sharing: ["33887077", "把 {line} 放到{at}上"],
  put_here: [
    "72815cbc",
    "把「{line}」放到这台电脑的中枢上？现在只有这台电脑在上面。请人、让别的电脑参加，以后各要你另外确认",
  ],
  put_there: [
    "8f70456e",
    "把「{line}」放到 {address} 的中枢上？中枢的主人读得到上面的消息。现在只有这台电脑在上面。请人、让别的电脑参加，以后各要你另外确认",
  ],
  not_put: ["d3948ef3", "没有放上去，什么都没变"],
  needs_key: ["97bbc1ce", "这一次要你看过再输口令："],
  ask_somebody: ["fa26e727", "请同事进来：batolin hub user add <名字> --line {line}"],
  put_taken: [
    "92bcf723",
    "没有放上去：中枢上已经有一条叫「{line}」的 line 了。换一个名字新建一条：batolin line init <名字>",
  ],
  put_rules: ["fa468062", "没有放上去：中枢不收这份规则。看看哪里不对：batolin rules check"],
  put_failed: ["a213324d", "没有放上去，什么都没变。过一会儿再试；还是不行，执行 batolin doctor"],
  stays_own: ["6758984d", "{line} 还只在这台电脑上。"],
  shared: [
    "e6c11e27",
    "{line} 已经放到{at}上，这台电脑参加了它（已确认）。lines/{line}/rules.json 现在是它规则的草稿",
  ],
  shared_soon: [
    "49138fcb",
    "{line} 已经放到{at}上（已确认）。后台进程得知之后，这台电脑就会参加它",
  ],
  registered: ["bf961e2c", "已在{at}登记 {count} 个（{names}）"],
  not_registered: ["63a488b1", "没有在{at}登记：{kind} {name}：{why}"],
  stayed: [
    "2e62d66a",
    "这些不再是 line {line} 上的席位，因为名字不以 {prefix} 开头：{names}。等着它们的消息丢掉了，发来的席位会收到通知。要在那里有席位，另用一个名字：batolin join {line}:{prefix}<name>",
  ],
  no_answer: ["d7688aa5", "还没有答复（进展看 batolin doctor）"],
  kind_seat: ["5d2c13d6", "席位"],
  kind_source: ["41cf6794", "来源"],

  own_here: [
    "94b6b559",
    "中枢上有一条给这台电脑的 line {line}，而这台电脑上已经有一条自己的 line {line}{seats}。",
  ],
  own_seats: ["421ae7e7", "，上面有席位 {names}"],
  own_ask: ["bb122567", "要让你自己的这条，带着上面的东西一起参加吗？"],
  own_stays: ["6eeaa438", "它照旧，只在这台电脑上。以后要参加：batolin device lines add {line}"],
  own_takes_part: ["99211324", "这台电脑参加了 {line}。"],
  own_no_key: [
    "0b704f7d",
    "这台电脑的确认密钥不见了，没法核对是不是你本人，什么都没有变。要一把新的：请中枢的管理员执行 batolin hub user reset <your account>，再在这里执行 batolin device confirm-key reset --code -。你就是管理员的：在中枢那台电脑上用 --local",
  ],
  own_apart: [
    "d7a7e088",
    "中枢已经给这台电脑列了 {mine}，还没有列 {rest}：分两次执行，先 batolin device lines add {first}，再 batolin device lines add {next}",
  ],

  takes_part: ["279fe422", "这台电脑已经参加了 {line}"],
  of_line: ["72338381", "{line}：{text}"],
  part_at: ["c1e3bd9a", "要让这台电脑参加 {lines}，到这里确认："],
  taking_part: ["465294f4", "参加 {lines}"],
  lines_stay: ["491d281a", "这台电脑参加的 line 还和原来一样。"],
  takes_part_now: ["ba5c4c49", "这台电脑参加了 {lines}（已确认）"],
  lines_changed: [
    "f4657fc9",
    "确认之前，这台电脑参加的 line 变了，所以这次什么都没有改：再执行一次 batolin device lines add {lines}",
  ],
};

export const linesWords = (language: Language) => speaker(en, zh, language);
export type LinesWords = ReturnType<typeof linesWords>;
