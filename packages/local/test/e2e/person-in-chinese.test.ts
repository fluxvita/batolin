import assert from "node:assert/strict";
import { it } from "node:test";
import { freePort } from "../hub/ports.ts";
import { type Answer, type Device, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { connected, hubUp, localsUp } from "./steps.ts";

// The commands about another person on a LAN hub (0053) for whoever reads Chinese (0054), from the
// one the notice of a code used by somebody else sends to, to the removal that cannot be undone.

// Fails if one of these commands says a sentence in English on the way: a refusal, a question, the
// page, or what was done.
it("added, invited, removed: nothing in English", {
  skip: NOT_AMONG_FEW,
  timeout: 240_000,
}, async (t) => {
  const all = devices(t);
  const [box, laptop] = [all.device("box"), all.device("laptop")];
  const port = await freePort("127.0.0.1");
  await localsUp(all, [box, laptop]);
  await hubUp(all, box, port);
  await box.ok(["line", "init", "team"]);
  const MINE: Answer[] = [
    { when: /输入这台电脑的 batolin 口令来确认[^\n]*：$/, type: PASS, optional: true },
  ];
  const said: string[] = [];
  const zh = async (d: Device, argv: string[], answers: Answer[] = MINE, ok = true) => {
    const r = await d.cli(argv, { answers, env: { BATOLIN_LANG: "zh" } });
    assert.equal(r.code === 0, ok, `${argv.join(" ")}\n${r.all}`);
    said.push(`$ ${argv.join(" ")}\n${r.all}`);
    // What is no sentence of ours: a command with its options and what stands for their values.
    const rest = r.all.replace(
      /(?:batolin|btl) [a-z-]+(?: [a-z-]+)*(?: (?:--[a-z-]+|<[^>]*>|\S+))*/g,
      "·",
    );
    assert.doesNotMatch(rest, /[A-Za-z][a-z']+(?: [A-Za-z][a-z']+){2,}/, argv.join(" "));
    return r.all;
  };
  await zh(box, ["line", "share", "team"]);
  const added = await zh(box, ["hub", "user", "add", "bob", "--line", "team"]);
  const code = /\n {2}([0-9A-Z-]{92})\n/.exec(added)?.[1] ?? "";
  await zh(
    laptop,
    ["device", "join", "--lan", `127.0.0.1:${port}`, "--pair", "-", "--name", "laptop"],
    [
      { when: /配对码[^\n]*：$/, type: code },
      { when: /定一个新的 batolin 口令：$/, type: PASS },
      { when: /定一个新的 batolin 口令，再输一遍：$/, type: PASS },
      { when: /接受这份邀请吗？[^◇]*$/, type: "n" },
    ],
  );
  await connected(all, laptop);
  await zh(laptop, ["invite", "ls"]);
  await zh(laptop, ["invite", "decline", "team"]);
  await zh(box, ["invite", "create", "team", "--to", "bob"]);
  await zh(box, ["invite", "revoke", "team", "--to", "bob"]);
  await zh(box, ["invite", "revoke", "team", "--to", "bob"], [], false);
  await zh(box, ["hub", "user", "ls"]);
  await zh(box, ["hub", "user", "add", "bob"], [], false);
  // Where the notices about the account send to.
  await zh(box, ["device", "list"]);
  await zh(box, ["device", "revoke", "laptop"], [], false);
  await laptop.ok(["local", "stop"]);
  await all.wait("removed, once it is not connected", async () => {
    const r = await box.cli(["hub", "user", "remove", "bob"], {
      answers: [],
      env: { BATOLIN_LANG: "zh" },
    });
    return r.all.includes("撤不回") ? true : null;
  });
  await zh(box, ["hub", "user", "remove", "bob"]);
  await zh(box, ["hub", "user", "remove", "bob"], [], false);
  if (process.env["BL_TEST_SAID"] !== undefined) console.error(said.join("\n"));
  all.done();
});
