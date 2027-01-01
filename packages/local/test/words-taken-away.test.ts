import assert from "node:assert/strict";
import { test } from "node:test";
import { hereLines, hubLines } from "../src/cli/commands/line-remove.ts";
import { whatGoes } from "../src/cli/commands/seat-rm.ts";
import { ours } from "../src/cli/words/catalogue.ts";
import { en as hubRemove, hubRemoveWords } from "../src/cli/words/hub-remove.ts";
import { en as resetKey, resetKeyWords } from "../src/cli/words/reset-key.ts";

// What cannot be undone, as a person reads it before they agree (#695): whole in both languages, the
// loss before what stays. Samples to read, one language beside the other.

const HERE = {
  ...{ line: "team", joined: true, view: "owner" as const, current: false, declared: 1 },
  seats: [
    { seat: "dev", state: "working", started: true, declared: true },
    { seat: "qa", state: "idle", started: false, declared: false },
  ],
  ...{ sources: ["ci", "gh"], queued: 4, rules_file: "/d/lines/team/rules.json" },
};
const ON_HUB = {
  devices: [
    { device_name: "box", connected: true, seats: ["dev", "qa"], sources: ["ci", "gh"] },
    { device_name: "laptop", connected: false, seats: ["ops"], sources: ["cron"] },
  ],
  collaborators: [
    { user: "lan:bo", name: "Bo", devices: 2, seats: ["bo-dev"], sources: [] },
    { user: "lan:cy", name: null, devices: 1, seats: [], sources: [] },
  ],
  queued: 3,
};

// Fails if the Chinese leaves out one of the lines, has English left in it, or puts what stays
// before what is lost.
test("line remove, in Chinese", () => {
  assert.deepEqual(hubLines("team", ON_HUB, "box", HERE, "zh"), [
    "从中枢上删掉 line team，找不回来：它的规则和上面的名字都没有了，这个名字以后可以再用",
    "  中枢上还有 3 条没送到的消息，会丢",
    "  你的另一台电脑，7 天以后清掉自己那份；想留的，在那台上执行 batolin line keep team：",
    '    "laptop"（现在没连着）：席位 ops；来源 cron',
    "  协作者只是退出，他们电脑上的什么都不清：",
    '    "Bo"：2 台电脑，席位 bo-dev',
    "    lan:cy：1 台电脑，没有席位",
  ]);
  assert.deepEqual(hereLines(HERE, "zh"), [
    "从这台电脑上删掉 line team，找不回来：",
    "  4 条还没送到的消息会丢，发的那边不会知道",
    "  2 个席位：dev（working，是 batolin 启动的，现在就停掉）；qa（idle）",
    "  2 个来源：ci、gh",
    "  config.json 里的 1 处声明（先留一份备份）",
    "  规则文件只挪开，不删：/d/lines/team/rules.json",
    "  你自己开的会话照常，只是不再是席位",
  ]);
  assert.equal(hubLines("team", ON_HUB, "box", HERE, "en").length, 7);
  assert.equal(hereLines(HERE, "en").length, 7);
});

// Fails if it is not said, in either language, whose sender hears of it and whose does not.
test("seat rm, in both", () => {
  const now = {
    ...{ running: "working", queued: 2, stays: false, drops_at: null },
    session: { name: "team:dev", comes_back: true },
  };
  assert.deepEqual(whatGoes("team", "dev", now, "zh"), [
    "2 条没送到的消息会丢。这台电脑上发的会收到通知，别的电脑上发的不会",
    "再发给它的消息当场拒收",
    "batolin 替它启动的会话（working）做完这一轮就停",
    "会话 team:dev 照常，空下来之前还是这个席位",
    "名叫 team:dev 的会话会再回到这个席位，只是不再是声明过的；不想这样，就给它改名，或者在它里面执行 batolin leave",
  ]);
  assert.match(whatGoes("team", "dev", now)[0] ?? "", /^2 messages .* computers are not$/);
  assert.equal(whatGoes("team", "dev", now).length, 5);
});

// Fails if a warning is none in Chinese, or what is deleted is not told from what is put aside.
test("the key and the hub: what is warned of, and what is deleted", () => {
  const at = ours("局域网中枢");
  assert.equal(
    resetKeyWords("zh")("unrevoked", { at }),
    "batolin: 警告：旧的密钥没有吊销。确认吊销之前，谁有旧的私钥，谁就能冒充这台电脑连上局域网中枢。",
  );
  assert.match(resetKey.unrevoked, /WARNING: the old key is not revoked/);
  const say = resetKeyWords("zh")("confirm_at", { origin: "https://192.168.1.9:1", id: "K" });
  assert.match(say, /名字都放掉.*消息丢掉/);
  assert.match(resetKey.confirm_at, /names on every line are released, and messages .* dropped/);
  const hub = hubRemoveWords("zh");
  assert.match(hub("not_deleted"), /^数据不删：/);
  assert.match(hubRemove.not_deleted, /^Nothing is deleted:/);
  assert.match(hub("deleted_for_good", { to: '"desk"' }), /私钥和数据会删掉，找不回来.*重新加入/);
  assert.match(hubRemove.deleted_for_good, /are deleted, for good.*have to join again/);
});
