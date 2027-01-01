// The words of `batolin device reset-key` (4.13, 5.10; 8.2): the old key revoked first, and what goes
// with it, or the warning that it was not. Both languages are reviewed: who holds the old key can
// pass for this computer until then.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  timeout_form: "--timeout is whole seconds",
  unrevoked:
    "batolin: WARNING: the old key is not revoked. Until its revocation is confirmed, whoever has the old private key can still connect to {at} as this computer.",
  not_known:
    "batolin: The hub does not know this computer any more, so there was nothing to revoke on it",
  no_local: "the local process: {why}",
  not_submitted: "the revocation of {id} could not be submitted: {why}",
  maybe_submitted:
    "the revocation of {id} may have been submitted already, but no answer came: {why}",
  not_submitted_then:
    "{what}. Nothing changed. If this computer is revoked already, or cannot reach {at}, --force replaces the key without the revocation",
  look_hub:
    "{what}. Nothing changed here: batolin confirm lists it if it is waiting to be confirmed, and once it is confirmed run this again (--force replaces the key without waiting)",
  look_cloud:
    "{what}. Nothing changed here: look on the cloud's pages, and once it is confirmed run this again (--force replaces the key without waiting)",
  not_shown: "the local process's answer to cloud.propose cannot be shown",

  confirm_at:
    "To replace this computer's key, it is first taken off {origin} ({id}): its names on every line are released, and messages waiting there for it are dropped. Confirm at:",
  confirm_at_forced:
    "The key is replaced now. To revoke the old one, take this computer off {origin} ({id}): once that is confirmed, its names there are released on every line, and messages waiting there for it are dropped. Confirm at:",
  waiting: "Waiting for the confirmation… (the old key stays in use until then)",
  not_waiting: "Not waiting for it (--force).",
  revocation: "the revocation",
  stays: "the old key stays in use",
  stays_then: "the old key stays in use: once it is confirmed, run this again",
  not_yet:
    "the revocation is not confirmed yet; nothing changed, the old key stays in use (the proposal can still be confirmed; run this again afterwards)",
  too_late:
    "{at} cannot be reached, and the time to confirm the revocation is over; nothing changed on this computer, the old key stays in use. If it was confirmed elsewhere in time, run this again once connected: the computer is then seen revoked",
  unknown:
    "{at} cannot be reached, so it is not known whether the revocation was confirmed; nothing changed on this computer, the old key stays in use. Run this again once connected",

  replaced: "this computer's key is replaced: {id}",
  left: "it has left {origin}",
  retired:
    "its confirm key went with the old key (kept as {path}); joining makes a new one under a new passphrase",
  join: "join again with: batolin device join {where}",
  other_address: "--lan <the other hub's address>",
  hub_address: "--lan <hub address>",
  cloud_address: "<cloud address>",
} as const;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "不带参数"],
  timeout_form: ["7c8aeac4", "--timeout 是整数，单位是秒"],
  unrevoked: [
    "630742ac",
    "batolin: 警告：旧的密钥没有吊销。确认吊销之前，谁有旧的私钥，谁就能冒充这台电脑连上{at}。",
  ],
  not_known: ["fef4730c", "batolin: 中枢已经不认识这台电脑，没有什么要吊销的"],
  no_local: ["3008ea2b", "后台进程：{why}"],
  not_submitted: ["956938eb", "没能提交对 {id} 的吊销：{why}"],
  maybe_submitted: ["c2fc1581", "对 {id} 的吊销可能已经交上去了，但没有等到回音：{why}"],
  not_submitted_then: [
    "e0bcb455",
    "{what}。什么都没有变。这台电脑已经被吊销，或者连不上{at}的，加 --force 直接换密钥，不吊销旧的",
  ],
  look_hub: [
    "76f7d72c",
    "{what}。这台电脑上什么都没有变：在等确认的话，batolin confirm 里会有它；确认以后再执行一次（加 --force 不等，直接换）",
  ],
  look_cloud: [
    "5ba15f7b",
    "{what}。这台电脑上什么都没有变：到云端的页面上看；确认以后再执行一次（加 --force 不等，直接换）",
  ],
  not_shown: ["67b564a5", "后台进程对 cloud.propose 的答复显示不了"],

  confirm_at: [
    "1c79383a",
    "换密钥之前，先把这台电脑从 {origin} 上去掉（{id}）：它在每条 line 上的名字都放掉，在那里等着它的消息丢掉。在这里确认：",
  ],
  confirm_at_forced: [
    "a28ff3a5",
    "密钥现在就换。要吊销旧的，把这台电脑从 {origin} 上去掉（{id}）：确认以后，它在那里每条 line 上的名字都放掉，等着它的消息丢掉。在这里确认：",
  ],
  waiting: ["038ed7a3", "在等确认……（在那之前，旧密钥照常用）"],
  not_waiting: ["23cae8cf", "不等确认（--force）。"],
  revocation: ["14c3e23b", "吊销旧的密钥"],
  stays: ["4aa777eb", "旧密钥照常用"],
  stays_then: ["ddeb9c23", "旧密钥照常用：确认以后再执行一次"],
  not_yet: [
    "f5ce7c21",
    "还没有确认吊销。什么都没有变，旧密钥照常用（之后仍可以确认；确认以后再执行一次）",
  ],
  too_late: [
    "c0b3288b",
    "连不上{at}，确认吊销的时限也过了。这台电脑上什么都没有变，旧密钥照常用。要是在别处及时确认过，连上以后再执行一次，就看得出已经吊销",
  ],
  unknown: [
    "83d63d4f",
    "连不上{at}，不知道吊销确认了没有。这台电脑上什么都没有变，旧密钥照常用。连上以后再执行一次",
  ],

  replaced: ["13081d61", "这台电脑的密钥换好了：{id}"],
  left: ["fb49a812", "它已经离开 {origin}"],
  retired: [
    "3afb75fb",
    "原来的确认密钥跟着旧密钥作废（留在 {path}）；重新加入时另设一个，口令也要新的",
  ],
  join: ["4efb88cf", "重新加入：batolin device join {where}"],
  other_address: ["5576bb77", "--lan <另一个中枢的地址>"],
  hub_address: ["ff4a6da1", "--lan <中枢的地址>"],
  cloud_address: ["8d224985", "<云端的地址>"],
};

export const resetKeyWords = (language: Language) => speaker(en, zh, language);
