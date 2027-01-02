// The words of `batolin hub rekey`.

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  no_arguments: "takes no arguments",
  not_shown: "the hub's answer names no proposal: nothing to confirm",
  rejected: "the new certificate {id}: rejected",
  failed: "the new certificate {id}: failed",
  submitted: "submitted: {id}. batolin confirm confirms it",
  not_connected:
    "the hub took a new certificate, and this computer is not connected to it yet: batolin status shows when it is, batolin hub status on the hub's computer how it stands",
  done: "the hub has a new certificate: epoch {epoch}, code {code}",
  not_back:
    "Not back yet: {names}. Until each has connected once it still goes by the old key, and could be led away with it: turn them on soon. They follow by themselves within 30 days.",
  led_away:
    "One led away: batolin device connect --back on it, within 30 days. If it does not find the hub then: batolin device rejoin <device> here, then batolin device join --lan <address> --rejoin on it.",
  backup_again:
    "Your computers would not follow a hub restored from an earlier backup. Make a new one now, with another passphrase, on the hub's computer: batolin hub backup <file>",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  no_arguments: ["7c312e47", "不带参数"],
  not_shown: ["9c0f0c73", "中枢的回答里没有提案：没有可以确认的"],
  rejected: ["7a069d1c", "换证书 {id}：已拒绝"],
  failed: ["4bb28f75", "换证书 {id}：没有做成"],
  submitted: ["35150b1c", "已经提出：{id}。确认用 batolin confirm"],
  not_connected: [
    "ab87e7af",
    "中枢换了新证书，这台电脑还没有连上它：连上没有看 batolin status；中枢怎样了，在它那台电脑上看 batolin hub status",
  ],
  done: ["51321f5e", "中枢换了新证书：纪元号 {epoch}，核对码 {code}"],
  not_back: [
    "4d5be746",
    "还没回来的：{names}。每一台在连上一次之前，都还认旧的钥匙，可能被拿着旧钥匙的人带走：尽快开机。30 天内它们会自己跟过来。",
  ],
  led_away: [
    "04dd8bef",
    "被带走的：30 天内，在那台上执行 batolin device connect --back。还是找不到中枢的：先在这里执行 batolin device rejoin <device>，再在那台上执行 batolin device join --lan <address> --rejoin。",
  ],
  backup_again: [
    "194e331c",
    "从以前的备份恢复出来的中枢，你的电脑都不认了。现在就在中枢那台电脑上再备份一次，用另一个口令：batolin hub backup <file>",
  ],
};

/** Says these texts in `language`. */
export const rekeyWords = (language: Language) => speaker(en, zh, language);
