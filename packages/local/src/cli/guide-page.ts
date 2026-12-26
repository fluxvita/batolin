// What `batolin guide` shows a person in their terminal (4.13 "guide 按宿主给"; decisions 0054, 0056):
// one page of what they do most, or how to use one host. A session reads guide.ts's text instead.

import { GUIDE_PARTS } from "./guide-parts.ts";
import type { Language } from "./language.ts";

/** The first line of each page, for an agent in a terminal of a host batolin does not know. */
const FOR_SESSIONS: Readonly<Record<Language, string>> = {
  en: "For an agent in a session:",
  zh: "给会话读的那份：",
};

const PAGE: Readonly<Record<Language, string>> = {
  en: `batolin lets your agent sessions hand work to each other. Each one that takes part is a seat, with
a name; a group of seats is a line.

Begin
  btl start                     connects your accounts; run it again after each upgrade
  Then say in a session: Join batolin's line default as dev.

See what they are doing
  btl status                    who is there, and what each is doing
  btl ui                        the same in a browser; write to them there, and read what they
                                wrote to you
  btl log                       how far each message has got

When something is not right
  btl doctor                    what is wrong, and what to do

A seat that starts when a message comes, and need not stay open
  btl seat add <name> --host <host>

Several computers
  btl start --several

When you no longer want it
  btl uninstall                 takes out what it put into your hosts, and stops it, with the
                                sessions it started

By host: how to take it in, what you will be asked, what it costs
  btl guide --host claude       also agy, dsh, codex

The whole guide:
  https://github.com/fluxvita/batolin/blob/main/docs/getting-started.md`,
  zh: `batolin 让你的几个 Agent 会话互相派活。每个参加的会话是一个席位，有自己的名字；一组席位叫一条 line。

开始用
  btl start                     接入你的账号。升级以后再执行一次
  然后在一个会话里说：加入 batolin 的 default 这条 line，当 dev。

看它们在做什么
  btl status                    有哪些席位，各在做什么
  btl ui                        在浏览器里看，在那里给它们发消息；它们写给你的也在那里
  btl log                       每条消息到了哪一步

不对劲的时候
  btl doctor                    哪里不对，怎么办

让席位有消息才启动，不用一直开着
  btl seat add <名字> --host <宿主>

几台电脑一起用
  btl start --several

不用了
  btl uninstall                 拿掉它在各宿主里装的东西，停掉它；batolin 启动的会话也一起停

各宿主怎么接入、会问你什么、花不花额度
  btl guide --host claude       还有 agy、dsh、codex

完整的指南：
  https://github.com/fluxvita/batolin/blob/main/docs/zh-CN/getting-started.md`,
};

/** The page for a person: of `host`, or the one of what they do most. */
export function guidePage(language: Language, host: string | null): string {
  const part = host === null ? undefined : GUIDE_PARTS[host];
  const more = part === undefined ? "" : ` --host ${host}`;
  const first = `${FOR_SESSIONS[language]}${language === "en" ? " " : ""}batolin guide --for-session${more}`;
  return `${first}\n\n${part === undefined ? PAGE[language] : part.person[language]}\n`;
}
