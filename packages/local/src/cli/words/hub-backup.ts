// The words of `batolin hub backup`, and why a hub cannot be backed up or a backup not be used,
// which `batolin hub restore` says too (hub/lan/backup.ts).

import { type Chinese, type English, type Language, speaker } from "./catalogue.ts";

export const en = {
  which_file: "which file? batolin hub backup <file>",
  unexpected: "unexpected argument {given}",
  shown:
    "This is the backup's passphrase. It is shown this once and kept nowhere: write it down now, and keep it apart from the file. Without it the backup cannot be opened by anyone.",
  its_end: "Its last {count} characters, from what you wrote down: ",
  not_same: "Not the same: look at what you wrote down, and correct it.",
  nothing: "nothing was backed up",
  prompt: "A passphrase for this backup",
  why: "Choose a passphrase for this backup alone, not one used elsewhere. The backup cannot be opened without it, and batolin cannot recover it.",
  done: "the hub is backed up: {path}",
  holds:
    "It holds the network's key, accounts, devices, lines and rules; no messages, and nobody's passphrase.",
  whoever:
    "Whoever has both the file and its passphrase can pass for this hub. What changes from now on is not in it.",

  there: "{path} is there already: nothing was written",
  another_name: "Give another name: a backup never replaces a file",
  one_of: "--own-passphrase is typed, --passphrase-file is read: give one of them",
  no_terminal:
    "not in a terminal, where the passphrase would be shown: give one of your own in a file only you can read, with --passphrase-file <path>",
  too_short: "a backup's passphrase is at least {count} characters",
  too_long: "a passphrase is at most {count} characters",

  no_hub: "there is no hub on this computer to back up",
  no_hub_in: "there is no hub in {path}",
  handing_over: "the hub is being handed over: back it up once that has ended",
  handed_over: "the hub was handed over: back it up on the computer that has it now",
  accept_first: "a hand-over to this computer is not finished: batolin hub accept first",
  not_whole: "the hub's storage refers to what it does not have: not backed up",
  scrypt: "the passphrase could not be worked on: {why}",

  newer: "the backup was made by a newer batolin: upgrade this one first",
  newer_by: "the backup was made by a newer batolin ({version}): upgrade this one first",
  no_backup: "this is not a backup of a batolin hub",
  not_opened: "that is not this backup's passphrase, or the file was changed",
  holds_no_hub: "the backup cannot be used: it does not hold a hub",
  no_time: "the backup cannot be used: it does not say when it was made, or by which batolin",
  no_device: "the backup cannot be used: it does not say which device had the hub",
  no_network: "the backup cannot be used: it names no network",
  bad_epoch: "the backup cannot be used: its epoch is not one",
  no_listen: "the backup cannot be used: it does not say where the hub listened",
  bad_certificate: "the backup cannot be used: its certificate: {why}",
  no_certificate: "the backup cannot be used: it has no certificate",
  other_certificate: "the backup cannot be used: its certificate is not the hub's",
  other_key: "the backup cannot be used: its private key is not the certificate's",
  no_state: "the backup cannot be used: its state is not there",
  bad_state: "the backup cannot be used: its state is not whole",
} as const satisfies Record<string, English>;

export const zh: Chinese<typeof en> = {
  which_file: ["d1c66581", "写到哪个文件？batolin hub backup <file>"],
  unexpected: ["4fefb0b8", "多出来的参数 {given}"],
  shown: [
    "08de8722",
    "这是备份的口令，只显示这一次，哪里都不存。现在就抄下来，和文件分开放。没有它，谁都打不开这份备份。",
  ],
  its_end: ["e6573b65", "照你抄下来的，输入最后 {count} 个字符："],
  not_same: ["db10fa21", "对不上：看看你抄的，改对。"],
  nothing: ["2d25491a", "这次没有做备份"],
  prompt: ["c666da62", "给这份备份定一个口令"],
  why: [
    "5e69788b",
    "单独给这份备份定一个口令，不要和别处用同一个。没有它打不开备份，batolin 也找不回来。",
  ],
  done: ["e515e407", "中枢备份好了：{path}"],
  holds: ["cfd7e3fd", "里面有网络的密钥、账号、电脑、line 和规则；没有消息，也没有任何人的口令。"],
  whoever: ["bb399627", "文件和口令都拿到的人，能冒充这个中枢。从现在起的改动不在里面。"],

  there: ["f638b9f6", "{path} 已经存在：什么都没有写"],
  another_name: ["a4297c10", "换一个名字：备份从不覆盖文件"],
  one_of: ["f932a4f8", "--own-passphrase 是当场输入，--passphrase-file 是从文件读：只给一个"],
  no_terminal: [
    "1f4e9070",
    "不在终端里，口令没有地方显示：自己定一个，写在只有你能读的文件里，用 --passphrase-file <path> 给出",
  ],
  too_short: ["b5472a0f", "备份的口令至少 {count} 个字符"],
  too_long: ["ac13e9c7", "口令最多 {count} 个字符"],

  no_hub: ["c5bdb99e", "这台电脑上没有可以备份的中枢"],
  no_hub_in: ["5391bb97", "{path} 里没有中枢"],
  handing_over: ["cabe028f", "中枢正在移交：移交结束以后再备份"],
  handed_over: ["787a7336", "中枢已经移交出去了：到它现在所在的那台电脑上备份"],
  accept_first: ["5771f2f3", "移交到这台电脑还没有做完：先执行 batolin hub accept"],
  not_whole: ["364bf939", "中枢的数据缺了一部分，对不上：这次没有做备份"],
  scrypt: ["05d3e3f7", "口令处理不了：{why}"],

  newer: ["aed52d95", "这份备份是更新的 batolin 做的：先升级这台的"],
  newer_by: ["8f104acc", "这份备份是更新的 batolin（{version}）做的：先升级这台的"],
  no_backup: ["81fdcd41", "这不是 batolin 中枢的备份"],
  not_opened: ["98c3c65d", "这不是这份备份的口令，或者文件被改过"],
  holds_no_hub: ["26b8aba5", "这份备份用不了：里面没有中枢"],
  no_time: ["6273501e", "这份备份用不了：没有写是什么时候、哪一版 batolin 做的"],
  no_device: ["1bd36a4b", "这份备份用不了：没有写中枢原来在哪台电脑上"],
  no_network: ["f412826a", "这份备份用不了：没有写是哪个网络"],
  bad_epoch: ["65f135e5", "这份备份用不了：纪元号不对"],
  no_listen: ["96bb5372", "这份备份用不了：没有写中枢听在哪里"],
  bad_certificate: ["95abfd8b", "这份备份用不了：证书有问题：{why}"],
  no_certificate: ["c8392f54", "这份备份用不了：里面没有证书"],
  other_certificate: ["e13e141b", "这份备份用不了：证书不是这个中枢的"],
  other_key: ["4284b491", "这份备份用不了：私钥和证书对不上"],
  no_state: ["753c003f", "这份备份用不了：里面没有中枢的数据"],
  bad_state: ["59eac260", "这份备份用不了：中枢的数据不完整"],
};

/** Says these texts in `language`. */
export const backupWords = (language: Language) => speaker(en, zh, language);
