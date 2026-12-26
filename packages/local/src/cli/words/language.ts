// The words of `batolin language`: the first a person reads after choosing one.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  one: "takes one language at most",
  one_of: "the language is one of {choices}",
  is_en: "English (en, from {from})",
  is_zh: "Chinese (zh, from {from})",
  chosen_en: "English (en, your choice)",
  chosen_zh: "Chinese (zh, your choice)",
} as const;

export const zh: Chinese<typeof en> = {
  one: ["56645cc6", "最多写一种语言"],
  one_of: ["6237f860", "语言只能写这几个之一：{choices}"],
  is_en: ["dc244b78", "英文（en，依据 {from}）"],
  is_zh: ["da772f25", "中文（zh，依据 {from}）"],
  chosen_en: ["3391ba9e", "英文（en，你选的）"],
  chosen_zh: ["61b5ec57", "中文（zh，你选的）"],
};

export const languageWords = (language: Language) => speaker(en, zh, language);
