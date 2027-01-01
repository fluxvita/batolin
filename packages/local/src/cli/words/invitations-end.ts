// What the administrator is told before and after the hub takes another certificate, or goes on as
// another hub (0063): the invitations that end with it, each to be sent again.

import { type Chinese, type Language, speaker } from "./catalogue.ts";

export const en = {
  ending: "Invitations not used yet end with this, and have to be sent again: {names}",
  one: "{name} ({line})",
  // The hub does not say, or a backup, which has none of them: not whose. Said before and after.
  unknown:
    "Invitations sent before and not used yet end with this: send a new text to whoever you still want to let in",
} as const;

export const zh: Chinese<typeof en> = {
  unknown: ["2a58780a", "以前发出去、还没用掉的邀请都会作废，还要请的人重新发一段"],
  ending: ["c98c67a8", "发出去还没用掉的邀请都会作废，要重新发：{names}"],
  one: ["d5f9c9e2", "{name}（{line}）"],
};

export const endingWords = (language: Language) => speaker(en, zh, language);
